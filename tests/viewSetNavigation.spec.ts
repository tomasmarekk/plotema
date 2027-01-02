import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})

const bar = (page: Page) => page.locator(".workbench-bar")
const tab = (page: Page, name: string) => bar(page).getByRole("tab", { name, exact: true })
const switcher = (page: Page) => bar(page).getByRole("button", { name: /^Switch tab set · .+/ })
const dialog = (page: Page) => page.getByRole("dialog")
const writing = ["Script", "Structure", "Scene cards", "Storylines"]
const production = [
  "Script",
  "Dialogue",
  "Breakdown",
  "Storyboard",
  "Timing",
  "Recording",
  "Localization",
  "Delivery",
]

async function request(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function open(page: Page) {
  const saved = await request(page, "save", { project: example() })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · All views")
  await expect(bar(page).getByRole("tab")).toHaveCount(22)
  return saved
}

async function choose(page: Page, name: string) {
  await switcher(page).click()
  await page.getByRole("menuitem", { name, exact: true }).click()
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · " + name)
}

test("a temporary character tab restores the exact passage and leaves this account's presets intact", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const saved = await open(page)
  const tabs = bar(page).getByRole("tab")
  await choose(page, "Writing")
  await expect(tabs).toHaveText(writing)

  const input = page.locator(".manuscript textarea[id^='b-']").nth(2)
  await input.focus()
  await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(3, 14))
  await page.keyboard.press("Control+g")
  const field = dialog(page).getByRole("textbox", { name: "Go to" })
  await field.fill("Eli Ward")
  await field.press("Enter")
  await expect(page.locator(".cast-roster")).toBeVisible()
  await expect(tabs).toHaveText([...writing, "Characters"])
  await expect(bar(page).locator("[role=tab][data-extra]")).toHaveAccessibleName("Characters")
  await expect(tab(page, "Characters")).toHaveAttribute("aria-selected", "true")
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · Writing")
  await button(page, "Go back").click()
  await expect(input).toBeFocused()
  expect(
    await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
  ).toEqual([3, 14])
  await expect(tabs).toHaveText(writing)
  await expect(bar(page).locator("[data-extra]")).toHaveCount(0)

  await choose(page, "Production")
  await expect(tabs).toHaveText(production)
  await page.reload()
  await button(page, saved.title).click()
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · Production")
  await expect(tabs).toHaveText(production)
  expect(await request(page, "get", { id: saved.id })).toEqual(saved)

  // Keep the browser profile and the project identical. Only the account changes.
  await button(page, "Settings").click()
  await button(dialog(page), "Sign out").click()
  await expect(page.getByLabel("Username")).toBeVisible()
  await signIn(page, "admin")
  await button(page, saved.title).click()
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · All views")
  await expect(tabs).toHaveCount(22)
})

async function selectedTabFits(page: Page, name: string) {
  await expect(tab(page, name)).toHaveAttribute("aria-selected", "true")
  const strip = bar(page).locator(".vs-strip")
  await expect(strip.locator(".vs-arrow:visible")).toHaveCount(2)
  await expect
    .poll(() =>
      strip.evaluate(async (host) => {
        await document.fonts.ready
        await new Promise(requestAnimationFrame)
        const [prev, next] = host.querySelectorAll(".vs-arrow")
        const list = host.querySelector(".tabs__list")!.getBoundingClientRect()
        const active = host.querySelector('[role="tab"][aria-selected="true"]')!.getBoundingClientRect()
        return {
          left: active.left >= Math.max(0, list.left, prev.getBoundingClientRect().right) - 1,
          right: active.right <= Math.min(innerWidth, list.right, next.getBoundingClientRect().left) + 1,
          visible: active.width > 0 && active.height > 0,
          noOverflow: document.body.scrollWidth <= innerWidth + 1,
        }
      }),
    )
    .toEqual({ left: true, right: true, visible: true, noOverflow: true })
}

test("tab paging preserves the current view and jumps reveal the selected tab between the arrows", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const saved = await open(page)
  await page.setViewportSize({ width: 1240, height: 800 })
  await selectedTabFits(page, "Script")
  const list = bar(page).locator(".vs-strip .tabs__list")
  const previous = button(bar(page), "Previous tabs")
  await expect(previous).toBeDisabled()
  await button(bar(page), "Next tabs").click()
  await expect.poll(() => list.evaluate((el) => Math.abs(el.scrollLeft - el.clientWidth))).toBeLessThan(2)
  await expect(tab(page, "Script")).toHaveAttribute("aria-selected", "true")
  await previous.click()
  await selectedTabFits(page, "Script")
  await tab(page, "Script").focus()
  await page.keyboard.press("ArrowRight")
  await expect(tab(page, "Structure")).toBeFocused()
  await selectedTabFits(page, "Structure")

  await page.keyboard.press("Control+g")
  await button(dialog(page), "Story tests").click()
  await selectedTabFits(page, "Story tests")
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 820 })
    await selectedTabFits(page, "Story tests")
    await page.keyboard.press("Control+[")
    await selectedTabFits(page, "Structure")
    await page.keyboard.press("Control+]")
    await selectedTabFits(page, "Story tests")
  }
  await page.setViewportSize({ width: 1240, height: 800 })
  await selectedTabFits(page, "Story tests")
  await page.keyboard.press("Control+[")
  await selectedTabFits(page, "Structure")
  expect(await request(page, "get", { id: saved.id })).toEqual(saved)
})

test("shortcuts return to the script while a dismissed tab set menu animates out", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await open(page)
  // Hold the real popover in its exit animation so this does not depend on
  // how quickly keyboard input follows the click on a particular machine.
  await page.addStyleTag({ content: `
    @keyframes slow-dismiss { from { opacity: 1 } to { opacity: 0 } }
    .vs-list[data-exiting] { animation: slow-dismiss 60s linear !important }
  ` })
  await switcher(page).click()
  const item = page.getByRole("menuitem", { name: "Writing", exact: true })
  await expect(item).toBeVisible()
  const field = dialog(page).getByRole("textbox", { name: "Go to" })
  await page.keyboard.press("Control+g")
  await expect(field).toHaveCount(0)
  await item.click()
  await expect(bar(page).getByRole("tab")).toHaveText(writing)
  await page.locator(".manuscript textarea[id^='b-']").nth(2).focus()
  await expect(page.locator(".vs-list[data-exiting]")).toHaveCount(1)
  await page.keyboard.press("Control+g")
  await expect(field).toBeVisible()
})
