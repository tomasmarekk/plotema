import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import messages from "../src/messages.json" with { type: "json" }
import type { Project } from "../src/model"
import type { BookmarksData } from "../src/navigation"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
async function invoke<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}

async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")

  return saved
}

const dialog = (page: Page) => page.getByRole("dialog")
const field = (page: Page) => dialog(page).getByRole("textbox", { name: "Go to" })
const tab = (page: Page, name: string) =>
  page.locator(".workbench-bar").getByRole("tab", { name, exact: true })
async function jump(page: Page, query: string) {
  await page.keyboard.press("Control+g")
  await field(page).fill(query)
  await field(page).press("Enter")
}
const books = (page: Page, p: Project) => invoke<BookmarksData>(page, "bookmarkList", { id: p.id })
const lines = (page: Page) => page.locator(".manuscript textarea[id^='b-']")
const title = (page: Page) => page.locator(".scene-title")
const done = (page: Page) => expect(dialog(page)).toHaveCount(0)
async function add(page: Page, label: string, note: string, folder?: string) {
  const form = dialog(page)
  await form.getByLabel("Custom label").fill(label)
  await form.getByLabel("Bookmark note").fill(note)
  if (folder) {
    await button(form, "New folder").click()
    await form.getByRole("textbox", { name: /^Name/ }).fill(folder)
  }
  await button(form, "Save").click()
  await done(page)
}

for (const [key, tabName, action] of [
  ["Control+g", "All", "open"],
  ["Meta+Shift+p", "Commands", "open"],
  ["Control+g", null, "cancel"],
  ["Control+g", null, "retry"],
] as const) {
  test(`project navigation handles ${key} during loading (${action})`, async ({ page, signIn }) => {
    await signIn(page, "editor")
    const project = await invoke(page, "save", { project: example() })
    await button(page, "Refresh projects").click()
    const ready = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let first = true
    await page.route("**/api/call", async (route) => {
      if (route.request().postDataJSON().action === "openProject" && first) {
        first = false
        ready.resolve()
        await resume.promise
        if (action === "retry") return route.fulfill({ status: 403, json: { code: "forbidden" } })
      }
      await route.continue()
    })
    try {
      await button(page, project.title).click()
      await ready.promise
      await page.keyboard.press(key)
      if (action === "cancel") await page.keyboard.press("Escape")
    } finally {
      resume.resolve()
    }
    if (action === "retry") {
      await expect(page.getByRole("alert")).toBeVisible()
      await button(page, project.title).click()
    }
    if (tabName) {
      await expect(field(page)).toBeFocused()
      const selected = dialog(page).getByRole("tab", { name: tabName, exact: true })
      await expect(selected).toHaveAttribute("aria-selected", "true")
      await page.keyboard.press("Escape")
    }
    await expect(title(page)).toHaveText("The Night Watch")
    await done(page)
  })
}

test("navigation restores the selection after visiting a character and distinguishes history from script undo", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page, example())
  const input = lines(page).nth(2)
  await input.focus()
  await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(3, 14))
  await jump(page, "Eli Ward")
  await expect(tab(page, "Characters")).toHaveAttribute("aria-selected", "true")
  await expect(page.locator(".cast-roster")).toBeVisible()
  await page.keyboard.press("Control+[")
  await expect(input).toBeFocused()
  expect(
    await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
  ).toEqual([3, 14])
  await page.keyboard.press("Control+]")
  await expect(page.locator(".cast-roster")).toBeVisible()
  await jump(page, "#5")
  await expect(title(page)).toHaveText("The Reef")
  await button(page, "Go back").click()
  await expect(tab(page, "Characters")).toHaveAttribute("aria-selected", "true")
  await tab(page, "Scene cards").click()
  await expect(button(page, "Go forward")).toBeDisabled()
  await page.getByRole("button", { name: /^Go to (Ctrl |⌘)G$/ }).click()
  await dialog(page).getByRole("tab", { name: "Recent" }).click()
  await expect(dialog(page).getByRole("button", { name: /^Eli Ward/ })).toBeVisible()
  await button(dialog(page), "Clear recent places").click()
  await page.keyboard.press("Escape")
  await expect(button(page, "Go back")).toBeDisabled()
  expect(await invoke(page, "get", { id: original.id })).toEqual(original)
})

test("commands and numbered scenes are available from the same keyboard launcher and a narrow layout", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  project.scenes[4].productionNumber = "81A"
  await enter(page, project)
  await page.keyboard.press("Control+Shift+p")
  await expect(dialog(page).getByRole("tab", { name: "Commands" })).toHaveAttribute("aria-selected", "true")
  await field(page).fill("New project")
  await field(page).press("Enter")
  await expect(dialog(page).getByLabel("Title")).toBeVisible()
  await page.keyboard.press("Escape")
  await jump(page, "#81A")
  await expect(title(page)).toHaveText("The Reef")
  await jump(page, ">Settings")
  await expect(dialog(page).getByText("Language", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 370, height: 830 })
  await page.getByRole("button", { name: /^Go to (Ctrl |⌘)G$/ }).click()
  await expect(dialog(page).locator(".nav-tile")).toHaveCount(22)
  await expect(dialog(page).locator(".nav-tile").filter({ hasText: "Knowledge" })).toHaveCount(1)
  expect(await dialog(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await button(dialog(page), "Story tests").click()
  await expect(tab(page, "Story tests")).toHaveAttribute("aria-selected", "true")
  await button(page, "Go back").click()
  await expect(title(page)).toHaveText("The Reef")
})

test("a named line bookmark follows a move between scenes, keeps notes on deletion and reconnects on restore", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  const input = lines(page).nth(2)
  await input.focus()
  await page.keyboard.press("Control+Alt+b")
  await add(page, "Motif", "Check the callback", "Pass two")
  const saved = await books(page, p)
  const b = p.scenes[0].blocks[2]
  expect(saved.items[0]).toMatchObject({
    kind: "block",
    targetId: b.id,
    note: "Check the callback",
    folderId: saved.folders[0].id,
  })
  expect(await invoke(page, "get", { id: p.id })).toEqual(p)
  async function reopen() {
    await page.reload()
    await button(page, p.title).click()
    await expect(button(page, "Bookmarks")).toBeVisible()
  }
  const next = structuredClone(p)
  next.scenes[4].blocks.push(...next.scenes[0].blocks.splice(2, 1))
  const moved = await invoke(page, "save", { project: next })
  await reopen()
  await jump(page, "Motif")
  await expect(title(page)).toHaveText("The Reef")
  await expect(page.locator('[id="b-' + b.id + '"]')).toBeFocused()
  const modified = structuredClone(moved)
  modified.scenes[4].blocks.pop()
  const removed = await invoke(page, "save", { project: modified })
  await reopen()
  await button(page, "Bookmarks").click()
  await expect(dialog(page).getByText("Target unavailable", { exact: true })).toBeVisible()
  await expect(dialog(page)).toContainText("Check the callback")
  await button(dialog(page), "Edit · Motif").click()
  await dialog(page).getByLabel("Bookmark note").fill("Check this on restore")
  await button(dialog(page), "Save").click()
  await expect(page.getByRole("dialog", { name: "Edit bookmark" })).toHaveCount(0)
  await expect(page.getByRole("dialog", { name: "Bookmarks", exact: true })).toContainText(
    "Check this on restore",
  )
  await invoke(page, "save", { project: { ...moved, revision: removed.revision } })
  await reopen()
  await button(page, "Bookmarks").click()
  await button(dialog(page), "Pass two").click()
  await button(dialog(page), "Open · Motif").click()
  await expect(page.locator('[id="b-' + b.id + '"]')).toBeFocused()
})

test("a conflicting bookmark edit retains a local draft and merges an untouched label only after review", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  await button(page, "Bookmark here").click()
  await add(page, "Signal", "Original")
  await button(page, "Bookmarks").click()
  await button(dialog(page), "Edit · Signal").click()
  const note = dialog(page).getByLabel("Bookmark note")
  await note.fill("Local draft")
  const saved = await books(page, p)
  saved.items[0].label = "Elsewhere"
  await invoke(page, "bookmarkSave", { id: p.id, ...saved })
  await button(dialog(page), "Save").click()
  await button(dialog(page).getByRole("alert"), "Reload bookmarks").click()
  await expect(note).toHaveValue("Local draft")
  await expect(dialog(page).getByLabel("Custom label")).toHaveValue("Elsewhere")
  expect((await books(page, p)).items[0].note).toBe("Original")
  await button(dialog(page), "Save").click()
  await expect(button(dialog(page), "Open · Elsewhere")).toBeVisible()
  expect((await books(page, p)).items[0]).toMatchObject({ note: "Local draft", label: "Elsewhere" })
})

test("the palette bookmarks a result without opening it and groups can be deleted without losing their contents", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  await page.keyboard.press("Control+g")
  await field(page).fill("Eli Ward")
  await field(page).press("Control+d")
  await add(page, "The caller", "Check motivation", "Notes")
  await expect(title(page)).toHaveText("The Night Watch")
  await button(page, "Bookmarks").click()
  await button(dialog(page), "Notes").click()
  await button(dialog(page), "More actions · Notes").click()
  await page.getByRole("menuitem", { name: "Delete folder" }).click()
  await button(dialog(page), "Delete").click()
  await button(dialog(page), "Unfiled").click()
  await expect(dialog(page)).toContainText("Check motivation")
  const latest = await books(page, p)
  expect(latest.folders).toEqual([])
  expect(latest.items[0]).toMatchObject({ kind: "character", folderId: "", targetId: "eli" })
  await button(dialog(page), "Open · The caller").click()
  await expect(tab(page, "Characters")).toHaveAttribute("aria-selected", "true")
  await button(page, "Bookmark here").click()
  await expect(dialog(page).getByLabel("Custom label")).toHaveValue("The caller")
})

test("permanent cue and event lists leave shortcuts active while a modal keeps them inside", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  project.events = [
    {
      id: "evening",
      title: "Night watch",
      start: 1100,
      duration: 20,
      sceneId: "watch",
      characterIds: [],
      storylineIds: [],
      color: "#a4baff",
      description: "",
      status: "draft",
      branch: "",
      after: [],
    },
  ]
  await enter(page, project)
  for (const [view, selector] of [
    ["Timing", ".tt-body"],
    ["Chronology", ".cx-board"],
  ]) {
    await tab(page, view).click()
    const board = page.locator(selector)
    await expect(board).toBeVisible()
    await board.focus()
    await page.keyboard.press("Control+g")
    await expect(field(page)).toBeFocused()
    await field(page).press("Control+[")
    await expect(field(page)).toBeVisible()
    await field(page).press("Escape")
    await done(page)
    await expect(tab(page, view)).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("Control+[")
    await expect(title(page)).toHaveText("The Night Watch")
  }
})

for (const platform of ["MacIntel", "Win32", "Linux x86_64"]) {
  test(`keyboard help and command results agree on ${platform}`, async ({ page, signIn }) => {
    const apple = platform === "MacIntel"
    await page.addInitScript((value) => Object.defineProperty(navigator, "platform", { value }), platform)
    await signIn(page, "editor")
    await enter(page, example())
    await expect(page.locator(".global-search kbd")).toHaveText(apple ? "⌘K" : "Ctrl K")
    await page.keyboard.press(apple ? "Meta+Shift+p" : "Control+Shift+p")
    await field(page).fill("Replace")
    const replace = apple ? "⇧⌘F" : "Ctrl H"
    await expect(dialog(page).getByText(replace, { exact: true })).toHaveCount(1)
    await field(page).fill("Keyboard shortcuts")
    await field(page).press("Enter")
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" })
    await expect(help).toBeVisible()
    for (const key of [replace, apple ? "⇧⌘M" : "Ctrl Alt M", apple ? "⇧⌘Space" : "Ctrl Space"]) {
      await expect(help.getByText(key, { exact: true })).toHaveCount(1)
    }
    await expect(help).not.toContainText(apple ? "Ctrl /" : "⌘")
    const search = help.getByRole("searchbox", { name: "Search commands or keys" })
    await expect(search).toBeFocused()
    await search.fill(apple ? "cmd+shift+f" : "Control+H")
    const matches = help.locator("dt")
    await expect(matches).toHaveText(["Replace"])
    await search.fill("change speaker")
    await expect(matches).toHaveText(["Change speaker"])
    await search.fill("unassigned shortcut")
    await expect(help.getByRole("status")).toHaveText("No matches")
    await button(help, "Clear").click()
    await expect(help.locator("section")).toHaveCount(4)
    await page.setViewportSize({ width: 320, height: 640 })
    const results = help.locator(".shortcut-results")
    expect(await results.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await help.getByText("Page preview", { exact: true }).scrollIntoViewIfNeeded()
    await expect(search).toBeInViewport()
    await page.keyboard.press("Escape")
    await done(page)
  })
}

test("compact project search stays centered and leaves the entire header usable", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  await invoke(page, "save", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "ja" })))
  await page.reload()
  await button(page, project.title).click()
  const header = page.locator(".main-head")
  const apple = await page.evaluate(() => /^(Mac|iPhone|iPad|iPod)/.test(navigator.platform))
  const search = button(header, messages.ui.projectSearch.ja + (apple ? " ⌘K" : " Ctrl K"))
  await expect(search).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await page.setViewportSize({ width: 921, height: 720 })
  await expect(search.locator("span").first()).toBeVisible()
  for (const width of [920, 740, 410, 320]) {
    await page.setViewportSize({ width, height: 720 })
    await expect(search.locator("span").first()).toBeHidden()
    const { offset, size } = await search.evaluate((node) => {
      const area = node.getBoundingClientRect()
      const icon = node.querySelector("svg")!.getBoundingClientRect()
      return {
        offset: Math.abs(area.left + area.width / 2 - icon.left - icon.width / 2),
        size: area.width,
      }
    })
    expect.soft(size, "Compact button at " + width).toBe(30)
    expect.soft(offset, "Search icon at " + width).toBeLessThanOrEqual(0.5)
    const overflow = await header.evaluate((node) => node.scrollWidth - node.clientWidth)
    expect.soft(overflow, "Header at " + width).toBe(0)
  }
  await search.click()
  await expect(page.getByRole("dialog", { name: messages.ui.projectSearch.ja })).toBeVisible()
  await page.keyboard.press("Escape")
  await done(page)
})
