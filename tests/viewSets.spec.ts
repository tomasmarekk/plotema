import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { viewSetKey } from "../src/viewSets.ts"

test.use({ managed: true, trace: "off", screenshot: "off", video: "off" })

const bar = (page: Page) => page.locator(".workbench-bar")
const editor = (page: Page) => page.getByRole("dialog", { name: "Customize tabs" })
const switcher = (page: Page) => bar(page).getByRole("button", { name: /^Switch tab set · .+/ })
const tabs = (page: Page) => bar(page).getByRole("tab")
const key = viewSetKey(users.editor.username)
const state = (page: Page) => page.evaluate((name) => localStorage.getItem(name), key)
async function select(page: Page, name: string) {
  await switcher(page).click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}
async function customize(page: Page) {
  await select(page, "Customize tabs")
  await expect(editor(page)).toBeVisible()
  return editor(page)
}

test("workspace tabs expose the selected panel during keyboard navigation and after switching sets", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  const selected = bar(page).getByRole("tab", { selected: true })
  const panel = page.locator(".active-view")
  async function connected(name: string) {
    await expect(selected).toHaveAccessibleName(name)
    await expect(panel).toHaveAttribute("role", "tabpanel")
    await expect(panel).toHaveAccessibleName(name)
    await expect(selected).toHaveAttribute("aria-controls", (await panel.getAttribute("id"))!)
    await expect(panel).toHaveAttribute("aria-labelledby", (await selected.getAttribute("id"))!)
    await expect(bar(page).locator('[role=tab][aria-controls]')).toHaveCount(1)
  }
  await connected("Script")
  const checkPanels = async () => {
    await expect.poll(() => page.getByRole("tab", { selected: true }).evaluateAll((buttons) =>
      buttons.filter((button) => {
        const panel = document.getElementById(button.getAttribute("aria-controls") ?? "")
        return panel?.getAttribute("role") !== "tabpanel" || panel.getAttribute("aria-labelledby") !== button.id
      }).map((button) => button.getAttribute("aria-label") ?? button.textContent),
    )).toEqual([])
  }
  await expect(page.locator(".property-scroll")).toBeVisible()
  await checkPanels()
  await selected.focus()
  await page.keyboard.press("ArrowRight")
  await connected("Structure")
  await expect(selected).toBeFocused()
  for (const [view, content] of [
    ["world", ".world-table"],
    ["storyboard", ".sb-body, .sb-empty"],
    ["delivery", ".dl-body"],
    ["storyTests", ".qt-desk"],
  ]) {
    await bar(page).locator('[data-view="' + view + '"]').click()
    await expect(panel.locator(content).first()).toBeVisible()
    await checkPanels()
  }
  await select(page, "Writing")
  await tabs(page).first().click()
  await connected("Script")
})

test("edit, reorder, copy and delete personal tab sets with keyboard and mouse", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  await select(page, "Writing")
  const dialog = await customize(page)
  const name = dialog.getByRole("textbox", { name: "Tab set name" })
  const apply = button(dialog, "Save and use")
  const order = dialog.locator(".vs-order li")
  await expect(apply).toBeDisabled()
  await name.fill("writing")
  await expect(dialog.getByRole("alert")).toBeVisible()
  await expect(apply).toBeDisabled()
  await name.fill(" Notes desk ")
  await button(dialog, "Remove · Structure").click()
  await dialog.getByRole("textbox", { name: "Find a view" }).fill("character")
  await button(dialog, "Characters").click()
  await expect(order).toHaveText(["Script", "Scene cards", "Storylines", "Characters"])
  await order.last().dragTo(order.nth(1))
  await expect(order).toHaveText(["Script", "Characters", "Scene cards", "Storylines"])
  await button(dialog, "Move up · Characters").press("Alt+ArrowUp")
  await expect(order.first()).toHaveText("Characters")
  await button(dialog, "Move down · Characters").click()
  await expect(order).toHaveText(["Script", "Characters", "Scene cards", "Storylines"])
  await apply.click()
  await expect(tabs(page)).toHaveText(["Script", "Characters", "Scene cards", "Storylines"])
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · Notes desk")
  const first = await state(page)
  await customize(page)
  await name.fill("Ignored edit")
  await button(dialog, "Cancel").click()
  expect(await state(page)).toBe(first)
  await customize(page)
  await button(dialog, "Save as new").click()
  await name.fill("NOTES DESK")
  await expect(apply).toBeDisabled()
  await name.fill("Second")
  await apply.click()
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · Second")
  await customize(page)
  await name.fill("Renamed")
  await button(dialog, "Remove · Characters").click()
  await name.press("Enter")
  await expect(tabs(page)).toHaveText(["Script", "Scene cards", "Storylines"])
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · Renamed")
  await customize(page)
  await button(dialog, "Delete tab set").click()
  await button(dialog, "Cancel").click()
  await expect(name).toHaveValue("Renamed")
  await button(dialog, "Delete tab set").click()
  await button(dialog, "Delete").click()
  await expect(tabs(page)).toHaveCount(22)
  await select(page, "Notes desk")
  expect(await state(page)).toBe(first)
})

test("scroll a long tab set during a drag and cancel without closing the draft", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  const dialog = await customize(page)
  const list = dialog.locator(".vs-order")
  const rows = list.locator("li")
  await expect(rows).toHaveCount(22)
  const original = await rows.allTextContents()
  const name = dialog.getByRole("textbox", { name: "Tab set name" })
  await name.fill("Long set")
  const box = await list.boundingBox()
  if (!box) throw new Error("Missing tab order list")
  await rows.first().locator(".vs-grip").hover()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 13, { steps: 4 })
  await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBeGreaterThan(30)
  await expect(list.locator("[data-drop]")).toHaveCount(1)
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await expect(name).toHaveValue("Long set")
  await expect(list.locator("[data-drop]")).toHaveCount(0)
  await expect(rows).toHaveText(original)

  await rows.first().locator(".vs-grip").hover()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 13, { steps: 4 })
  await expect(rows.last()).toHaveAttribute("data-drop", "true")
  await page.mouse.up()
  await expect(rows).toHaveText([...original.slice(1), original[0]])
})

test("a second window cannot silently replace a saved set with an older draft", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  const draft = await customize(page)
  await button(draft, "New tab set").click()
  await draft.getByLabel("Tab set name").fill("First")
  const other = await page.context().newPage()
  await other.goto(page.url())
  await button(other, "The Last Signal").click()
  await button(bar(other), "Bottom panel").click()
  await expect(other.locator(".dock")).toHaveCount(0)
  const second = await customize(other)
  await button(second, "New tab set").click()
  await second.getByLabel("Tab set name").fill("Second")
  await button(second, "Save and use").click()
  await expect(switcher(other)).toHaveAccessibleName("Switch tab set · Second")
  const changed = await state(other)
  await button(draft, "Save and use").click()
  await expect(draft.getByRole("alert")).toContainText("Tab sets changed in another window")
  await expect(draft.getByLabel("Tab set name")).toHaveValue("First")
  await expect(button(draft, "Save and use")).toBeDisabled()
  expect(await state(page)).toBe(changed)
  await button(draft, "Cancel").click()
  await expect(switcher(page)).toHaveAccessibleName("Switch tab set · Second")
  await expect(tabs(page)).toHaveText(["Script"])
  await expect(page.locator(".dock")).toHaveCount(0)
  await other.close()
})

test("retains a draft when local preference storage fails and allows retry", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  await page.evaluate((name) => {
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === name) {
        Storage.prototype.setItem = save
        throw new DOMException("Test storage quota", "QuotaExceededError")
      }
      save.call(this, key, value)
    }
  }, key)
  await button(page, "View").click()
  await page.getByRole("menuitem", { name: "Customize tabs", exact: true }).click()
  const dialog = editor(page)
  await button(dialog, "New tab set").click()
  await dialog.getByLabel("Tab set name").fill("First read")
  await button(dialog, "Remove · Script").click()
  await expect(button(dialog, "Save and use")).toBeDisabled()
  await expect(dialog.getByRole("alert")).toHaveText("Add at least one view.")
  await button(dialog, "Characters").click()
  await button(dialog, "Save and use").click()
  await expect(dialog.getByRole("alert")).toContainText("Could not save")
  await expect(dialog.getByLabel("Tab set name")).toHaveValue("First read")
  expect(await state(page)).toBe(null)
  expect(
    await page.evaluate(
      (k) => Object.keys(localStorage).filter((key) => key.startsWith(k + "/panels/")),
      key,
    ),
  ).toEqual([key + "/panels/all"])
  await button(dialog, "Save and use").click()
  await expect(tabs(page)).toHaveText(["Characters", "Script"])
  await expect(bar(page).locator("[data-extra]")).toHaveAccessibleDescription("Open outside this set")
  await tabs(page).first().click()
  await expect(tabs(page)).toHaveText(["Characters"])
})

test("switching tabs and sets keeps pending session work and the compact toolbar usable", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  await bar(page).getByRole("tab", { name: "Recording", exact: true }).click()
  const desk = page.locator(".recording-workspace")
  await button(desk, "Prepare recording · Mara Vale · 4 Lines").click()
  const title = desk.getByLabel("Internal session name")
  await title.fill("Unissued session")
  await select(page, "Writing")
  await expect(title).toHaveValue("Unissued session")
  await bar(page).getByRole("tab", { name: "Script", exact: true }).click()
  await expect(desk).not.toBeVisible()
  await page.setViewportSize({ width: 320, height: 640 })
  await button(bar(page), "View controls").click()
  await expect(page.getByRole("menuitem", { name: "Toggle split view" })).toBeVisible()
  await page.keyboard.press("Escape")
  await select(page, "Production")
  await bar(page).getByRole("tab", { name: "Recording", exact: true }).click()
  await page.setViewportSize({ width: 1410, height: 840 })
  await expect(title).toHaveValue("Unissued session")
})

test("workspace controls name the open project and current tab set even when only icons fit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  const project = bar(page).locator(".project-select")
  const views = bar(page).locator(".vs-switch")
  const go = bar(page).locator(".nav-switch")
  const search = page.locator(".main-head .global-search")
  const apple = await page.evaluate(() => /^(Mac|iPhone|iPad|iPod)/.test(navigator.platform))
  const modifier = apple ? "Meta+" : "Control+"
  const display = apple ? "⌘" : "Ctrl "
  for (const width of [1800, 390]) {
    await page.setViewportSize({ width, height: 860 })
    await expect(project).toBeInViewport()
    await expect(project).toHaveAccessibleName("Projects · The Last Signal")
    await expect(views).toHaveAccessibleName("Switch tab set · All views")
    await expect(go).toHaveAccessibleName("Go to " + display + "G")
    await expect(go).toHaveText("Go to " + display + "G")
    await expect(search).toHaveText("Search project " + display + "K")
    await expect(go).toHaveAttribute("aria-keyshortcuts", modifier + "G")
    await expect(search).toHaveAccessibleName("Search project " + display + "K")
    await expect(search).toHaveAttribute("aria-keyshortcuts", modifier + "K")
    await views.press("Enter")
    await page.getByRole("menuitem", { name: "Writing", exact: true }).press("Enter")
    await expect(views).toHaveAccessibleName("Switch tab set · Writing")
    await expect(views).toBeFocused()
    await select(page, "All views")
  }
})

test("headings follow the workspace and action columns announce their purpose", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  const main = page.getByRole("main")
  const primary = main.getByRole("heading", { level: 1 })
  await expect(primary).toHaveText("The Night Watch")
  await expect(main.getByRole("complementary", { name: "Outline" })).toBeVisible()
  await expect(main.locator(".branch-list").getByRole("heading", { level: 2 })).toHaveText("Choices")

  for (const name of ["Structure", "Knowledge", "Objectives", "Dialogue"]) {
    await bar(page).getByRole("tab", { name, exact: true }).click()
    await expect(primary).toHaveAccessibleName(name + " · The Last Signal")
    await expect(primary).toHaveCSS("position", "absolute")
    expect((await primary.boundingBox())!.width).toBeLessThanOrEqual(1)
    if (name === "Knowledge") {
      await expect(main.getByRole("heading", { name: "Known at the start", level: 3 })).toHaveCount(1)
    }
  }
  const headers = main.getByRole("columnheader")
  for (const title of ["Line alternates", "Line history", "Open in script"]) {
    await expect(headers.filter({ hasText: title })).toHaveAccessibleName(title)
  }
  await bar(page).getByRole("tab", { name: "Script", exact: true }).click()
  await expect(primary).toHaveText("The Night Watch")
})

test("structure and storyline actions remain separate pointer targets in a compact workspace", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  for (const width of [1440, 880]) {
    await page.setViewportSize({ width, height: 760 })
    for (const [view, selectors] of [
      ["Structure", [".structure-sheet .group-entry > button.tool:not(.tree-more)"]],
      ["Storylines", [".arc-heading .tool", ".arc-caption .arc-more", ".arc-card .arc-tools .tool"]],
    ] as const) {
      await bar(page).getByRole("tab", { name: view, exact: true }).click()
      for (const selector of selectors) {
        const action = page.locator(selector).first()
        await expect(action).toBeVisible()
        await action.scrollIntoViewIfNeeded()
        const bounds = await action.evaluate((el) => {
          const { left, top, width, height } = el.getBoundingClientRect()
          const hit = document.elementFromPoint(left + width / 2, top + height / 2)
          return { size: Math.min(width, height), reachable: el.contains(hit) }
        })
        expect.soft(bounds.size, selector).toBeGreaterThanOrEqual(24)
        expect.soft(bounds.reachable, selector).toBe(true)
      }
    }
  }
})
