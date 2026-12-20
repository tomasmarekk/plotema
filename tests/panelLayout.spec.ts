import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { scriptTools } from "../src/panelLayout"
import { viewSetKey } from "../src/viewSets.ts"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
const bar = (page: Page) => page.locator(".workbench-bar")
const switcher = (page: Page) => bar(page).getByRole("button", { name: /^Switch tab set · .+/ })
const dock = (page: Page) => page.getByRole("tablist", { name: "Bottom panel" })
const choose = async (page: Page, name: string) => {
  await switcher(page).click()
  await page.getByRole("menuitem", { name, exact: true }).click()
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · " + name)
}

test("each set restores its panel sizes and open dock without losing a text selection or the current scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const old = JSON.stringify({ l: 264, dock: "flags", right: "corrupt", obsolete: "old" })
  await page.evaluate((value) => localStorage.setItem("layout", value), old)
  await button(page, "Sample project").click()
  const outline = page.getByRole("separator", { name: "Outline" })
  const line = page.locator(".manuscript textarea[id^='b-']").nth(2)
  const active = (name: string) => dock(page).getByRole("tab", { name, exact: true })
  await expect(active("Flags")).toHaveAttribute("aria-selected", "true")
  await expect(outline).toHaveAttribute("aria-valuenow", "264")
  await expect(page.locator(".properties")).toBeVisible()
  await choose(page, "Writing")
  await outline.press("ArrowRight")
  await expect(outline).toHaveAttribute("aria-valuenow", "276")
  await button(bar(page), "Toggle scene details").click()
  await expect(page.locator(".properties")).toHaveCount(0)
  await active("Issues").click()
  await page.keyboard.press("Control+j")
  await expect(dock(page)).toHaveCount(0)
  await line.focus()
  await line.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 9))
  await choose(page, "All views")
  await expect(page.locator(".properties")).toBeVisible()
  await expect(outline).toHaveAttribute("aria-valuenow", "264")
  await expect(active("Flags")).toHaveAttribute("aria-selected", "true")
  expect(await line.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([
    2, 9,
  ])
  await choose(page, "Writing")
  await expect(page.locator(".properties")).toHaveCount(0)
  await expect(dock(page)).toHaveCount(0)
  await expect(outline).toHaveAttribute("aria-valuenow", "276")
  await page.reload()
  await button(page, "The Last Signal").click()
  await expect(outline).toHaveAttribute("aria-valuenow", "276")
  await expect(dock(page)).toHaveCount(0)
  await page.keyboard.press("Control+j")
  await expect(active("Issues")).toHaveAttribute("aria-selected", "true")
  await button(page, "View").click()
  await page.getByRole("menuitem", { name: "Reset layout", exact: true }).click()
  await expect(outline).toHaveAttribute("aria-valuenow", "246")
  await expect(active("Story map")).toHaveAttribute("aria-selected", "true")
  await choose(page, "All views")
  await expect(active("Flags")).toHaveAttribute("aria-selected", "true")
  await expect(outline).toHaveAttribute("aria-valuenow", "264")
  const key = viewSetKey(users.editor.username)
  const saved = await page.evaluate(
    (key) => Object.entries(localStorage).filter(([id]) => id.startsWith(key + "/panels/")),
    key,
  )
  expect(saved).toHaveLength(2)
  for (const [, value] of saved) {
    const layout = JSON.parse(value)
    expect(layout.scriptTools).toEqual(scriptTools)
    expect(Object.keys(layout).sort()).toEqual([
      "bottom",
      "dock",
      "h",
      "l",
      "left",
      "r",
      "referenceHeight",
      "referenceWidth",
      "reviewsWidth",
      "right",
      "scriptTools",
      "stacked",
    ])
  }
  expect(await page.evaluate(() => localStorage.getItem("layout"))).toBe(old)
})

test("custom sets inherit panels once, remember orientation and release deleted settings", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  await button(bar(page), "Toggle split view").click()
  const split = page.getByRole("separator", { name: "References" })
  const pane = page.getByRole("complementary", { name: "References" })
  await expect(split).toHaveAttribute("aria-orientation", "vertical")
  await button(pane, "Stack vertically").click()
  await expect(split).toHaveAttribute("aria-orientation", "horizontal")
  const edit = async () => {
    await switcher(page).click()
    await page.getByRole("menuitem", { name: "Customize tabs", exact: true }).click()
    return page.getByRole("dialog", { name: "Customize tabs" })
  }
  const dialog = await edit()
  await button(dialog, "New tab set").click()
  await dialog.getByLabel("Tab set name").fill("Rehearsal")
  await button(dialog, "Save and use").click()
  await expect(bar(page).getByRole("tab")).toHaveCount(1)
  await expect(split).toHaveAttribute("aria-orientation", "horizontal")
  await button(pane, "Side by side").click()
  await expect(split).toHaveAttribute("aria-orientation", "vertical")
  await choose(page, "All views")
  await expect(split).toHaveAttribute("aria-orientation", "horizontal")
  await choose(page, "Rehearsal")
  await expect(split).toHaveAttribute("aria-orientation", "vertical")
  const key = viewSetKey(users.editor.username)
  const id = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).active, key)
  const read = () => page.evaluate((k) => localStorage.getItem(k), key + "/panels/" + id)
  expect(await read()).toBeTruthy()
  await edit()
  await button(dialog, "Delete tab set").click()
  await button(dialog, "Delete").click()
  await expect(split).toHaveAttribute("aria-orientation", "horizontal")
  expect(await read()).toBe(null)
})
