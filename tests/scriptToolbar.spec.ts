import { expect, type Page } from "@playwright/test"
import { test, button } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

const bar = (page: Page) => page.getByRole("toolbar", { name: "Script toolbar" })
const more = (page: Page) => button(bar(page), "More actions · Script")
const line = (page: Page) =>
  page.locator(".manuscript").getByRole("textbox", { name: "Dialogue 3", exact: true })

async function customize(page: Page) {
  await more(page).click()
  await page.getByRole("menuitem", { name: "Customize toolbar" }).click()
  return page.getByRole("dialog", { name: "Customize toolbar" })
}

test.beforeEach(async ({ page, signIn }) => {
  await signIn(page, "admin")
  await button(page, "Sample project").click()
  await line(page).focus()
})

test("navigate the toolbar from a text selection and return to the same characters", async ({ page }) => {
  const input = line(page)
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 15, "backward"))
  await input.press("Alt+F10")
  const type = button(bar(page), "Paragraph type · Dialogue")
  await expect(type).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(button(bar(page), "Bold")).toBeFocused()
  await page.keyboard.press("End")
  await expect(more(page)).toBeFocused()
  await page.keyboard.press("ArrowDown")
  const menu = page.getByRole("menu", { name: "More actions · Script" })
  await expect(menu).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(more(page)).toBeFocused()
  await page.keyboard.press("Home")
  await expect(type).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(input).toBeFocused()
  expect(
    await input.evaluate((el: HTMLTextAreaElement) => [
      el.selectionStart,
      el.selectionEnd,
      el.selectionDirection,
    ]),
  ).toEqual([2, 15, "backward"])
  await input.press("Alt+F10")
  await page.keyboard.press("Tab")
  await expect(bar(page).locator(":focus")).toHaveCount(0)
})

test("toolbar preferences persist per tab set and hidden tools still target the selected line", async ({
  page,
}) => {
  const tools = bar(page)
  const choose = async (name: string) => {
    await page.getByRole("button", { name: /^Switch tab set · .+/ }).click()
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  await expect(button(tools, "Read")).toBeVisible()
  // An unvisited set inherits the active arrangement on first use.
  await choose("Writing")
  await choose("All views")
  let dialog = await customize(page)
  await dialog.getByText("Read", { exact: true }).click()
  await expect(dialog.getByRole("checkbox", { name: "Read", exact: true })).not.toBeChecked()
  await button(dialog, "Move up · Select passage").click()
  await button(dialog, "Save").click()
  await expect(button(tools, "Read")).toHaveCount(0)
  await expect(tools.locator("button[data-tool]").first()).toHaveAttribute("aria-label", "Select passage")
  await choose("Writing")
  await expect(button(tools, "Read")).toBeVisible()
  await choose("All views")
  await expect(button(tools, "Read")).toHaveCount(0)
  await page.reload()
  await button(page, "The Last Signal").click()
  await expect(tools).toBeVisible()
  await expect(button(tools, "Read")).toHaveCount(0)
  dialog = await customize(page)
  await button(dialog, "Restore defaults").click()
  await button(dialog, "Cancel").click()
  await expect(button(tools, "Read")).toHaveCount(0)
  dialog = await customize(page)
  await button(dialog, "Restore defaults").click()
  await button(dialog, "Save").click()
  await expect(button(tools, "Read")).toBeVisible()
  await line(page).focus()
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(button(tools, "Line alternates")).toHaveCount(0)
  await more(page).click()
  await page.getByRole("menuitem", { name: "Line alternates" }).click()
  const variants = page.getByRole("dialog").last()
  await expect(variants).toBeVisible()
  await expect(variants).toContainText("North Point, this is the Meridian")
})

test("opening a scene alongside from Go to fits the toolbar and keeps the writing selection", async ({
  page,
}) => {
  const input = line(page)
  const tools = bar(page)
  const width = await tools.evaluate((el) => el.clientWidth)
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 10, "backward"))
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("Control+g")
    const field = page.getByRole("dialog").getByRole("textbox", { name: "Go to" })
    await field.fill("#2")
    await field.press("Control+Enter")
    await expect(page.getByRole("complementary", { name: "References" })).toBeVisible()
    await expect.poll(() => tools.evaluate((el) => el.clientWidth)).toBeLessThan(width)
    await expect(more(page)).toBeInViewport()
    await expect.poll(() => tools.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await expect(input).toBeFocused()
    expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([
      3, 10,
    ])
    await page.keyboard.press("Control+\\")
    await expect.poll(() => tools.evaluate((el) => el.clientWidth)).toBe(width)
  }
})

test("the toolbar fits the new editor width when a modal gives focus back", async ({ page }) => {
  const tools = bar(page)
  for (const width of [390, 1440]) {
    const dialog = await customize(page)
    await page.setViewportSize({ width, height: 800 })
    await button(dialog, "Cancel").click()
    await expect(dialog).toBeHidden()
    await expect(more(page)).toBeInViewport()
    await expect.poll(() => tools.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await expect(button(tools, "Line alternates")).toHaveCount(width === 390 ? 0 : 1)
  }
})

test("changing the editor width keeps all controls accessible and recovers displaced focus", async ({
  page,
}) => {
  const tools = bar(page)
  await button(tools, "Focus mode").focus()
  await page.setViewportSize({ width: 390, height: 740 })
  await expect(more(page)).toBeFocused()
  for (const width of [1920, 1440, 1280, 1140, 1024, 960, 800, 700, 600, 540, 480, 390, 340, 320]) {
    await page.setViewportSize({ width, height: 780 })
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    const clipped = await tools.evaluate((el) => {
      const bounds = el.getBoundingClientRect()
      return Array.from(el.querySelectorAll("button"))
        .filter((b) => {
          const area = b.getBoundingClientRect()
          return area.width < 24 || area.left < bounds.left || area.right > bounds.right + 1
        })
        .map((b) => b.getAttribute("aria-label"))
    })
    expect(clipped, String(width)).toEqual([])
    await expect(more(page)).toBeInViewport()
  }
  await more(page).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: "Story beats · Line 3" })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Focus mode" })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Customize toolbar" })).toBeVisible()
})
