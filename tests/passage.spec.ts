import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import type { Project } from "../src/model"
import { example } from "../src/example"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 910 },
})

async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

const tools = (page: Page) => page.locator(".script-pane .edit-tools")
const line = (page: Page, i: number) => page.locator(".script-pane .paragraph textarea").nth(i)
const row = (page: Page, i: number) => page.locator("#passage-" + i)
const dialog = (page: Page) => page.getByRole("dialog")
const selected = (page: Page) => page.locator(".passage-row[data-included=true]")
const get = (page: Page, p: Project) => call(page, "get", { id: p.id })
async function enter(page: Page, project = example()) {
  const saved = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(line(page, 0)).toHaveValue(saved.scenes[0].blocks[0].text)
  return saved
}

async function option(page: Page, label: string, text: string) {
  const input = dialog(page).getByRole("combobox", { name: label })
  await input.fill(text)
  await page.getByRole("option").filter({ hasText: text }).first().click()
}

test("move a passage into another scene with a precise insertion point and undo in one step", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const [src, dest] = p.scenes
  await line(page, 2).focus()
  await button(tools(page), "Select passage").click()
  await row(page, 4).click()
  await expect(selected(page)).toHaveCount(3)
  await button(tools(page), "Move passage").click()
  const move = button(dialog(page), "Move passage")
  await expect(move).toBeDisabled()
  await option(page, "Destination scene", dest.title)
  await option(page, "Insert before", dest.blocks[1].text.slice(0, 12))
  await expect(dialog(page).locator(".passage-place")).toContainText(dest.blocks[0].text.slice(0, 20))
  await move.click()
  await expect(page.locator(".script-pane .scene-title")).toHaveText(dest.title)
  await expect(line(page, 1)).toBeFocused()
  const saved = await get(page, p)
  const ids = src.blocks.slice(2, 5).map((b) => b.id)
  expect(saved.scenes[1].blocks.slice(1, 4).map((b) => b.id)).toEqual(ids)
  expect(saved.scenes[0].blocks).toHaveLength(4)
  expect(saved.revision).toBe(p.revision + 1)
  await button(tools(page), "Undo").click()
  await expect(line(page, 1)).toHaveValue(dest.blocks[1].text)
  await expect.poll(async () => (await get(page, p)).scenes).toEqual(p.scenes)
})

test("duplicate after a backwards selection resets approvals and a cancelled delete is inert", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const seed = example()
  seed.scenes[0].blocks[2].meta = {
    status: "final",
    voice: "recorded",
    assignee: "Evan",
    translations: { de: { text: "Funkkontakt", status: "final" } },
  }
  const p = await enter(page, seed)
  await line(page, 3).press("Alt+Shift+ArrowUp")
  await expect(row(page, 2)).toBeFocused()
  await button(tools(page), "Duplicate passage").click()
  await button(dialog(page), "Duplicate passage").click()
  await expect(row(page, 4)).toBeFocused()
  await expect(selected(page)).toHaveCount(2)
  const saved = await get(page, p)
  const [source, , copy] = saved.scenes[0].blocks.slice(2)
  expect(source).toEqual(p.scenes[0].blocks[2])
  expect(copy.id).not.toBe(source.id)
  expect(copy.text).toBe(source.text)
  expect(copy.meta).toMatchObject({
    status: "draft",
    voice: "pending",
    translations: { de: { text: "Funkkontakt", status: "draft" } },
  })
  expect(copy.meta?.assignee).toBeFalsy()
  await page.keyboard.press("Delete")
  await button(dialog(page), "Cancel").click()
  await expect(row(page, 4)).toBeFocused()
  expect(await get(page, p)).toEqual(saved)
  await button(tools(page), "Delete passage").click()
  await button(dialog(page), "Delete passage").click()
  await expect(line(page, 4)).toBeFocused()
  expect((await get(page, p)).scenes).toEqual(p.scenes)
})

test("nudge keeps the caret and previews a changed direction before invalidating a recording", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const seed = example()
  const blocks = seed.scenes[0].blocks
  blocks[1].kind = "parenthetical"
  blocks[1].text = "(very softly)"
  blocks[2].meta = { voice: "recorded", status: "final" }
  const p = await enter(page, seed)
  await line(page, 4).fill("Who is this?")
  await line(page, 4).press("Home")
  await line(page, 4).press("ArrowRight")
  await line(page, 4).press("Alt+ArrowDown")
  await expect(line(page, 5)).toHaveValue("Who is this?")
  await expect(line(page, 5)).toBeFocused()
  expect(await line(page, 5).evaluate((e) => (e as HTMLTextAreaElement).selectionStart)).toBe(1)
  await line(page, 2).press("Alt+ArrowDown")
  await expect(dialog(page)).toContainText("New pickups")
  await expect(dialog(page)).toContainText(blocks[2].text)
  await button(dialog(page), "Cancel").click()
  expect((await get(page, p)).scenes[0].blocks[2].meta?.voice).toBe("recorded")
  await line(page, 2).press("Alt+ArrowDown")
  await button(dialog(page), "Move passage").click()
  await expect(line(page, 3)).toBeFocused()
  expect((await get(page, p)).scenes[0].blocks[3].meta?.voice).toBe("pickup")
})

test("select an entire virtual scene, then undo deletion from an empty scene", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const seed = example()
  seed.scenes[0].blocks = Array.from({ length: 501 }, (_, i) => ({
    id: "para-" + i,
    kind: "action",
    speaker: "",
    text: "Radio hour " + i,
  }))
  const p = await enter(page, seed)
  await line(page, 0).press("Alt+Shift+ArrowDown")
  await expect(row(page, 1)).toBeFocused()
  await page.keyboard.press("Shift+End")
  await expect(row(page, 500)).toBeFocused()
  await expect(row(page, 500)).toBeInViewport()
  await expect(tools(page)).toContainText("01–501")
  await page.keyboard.press("ArrowUp")
  await expect(tools(page)).toContainText("500")
  await page.keyboard.press("Control+a")
  await expect(tools(page)).toContainText("01–501")
  await page.keyboard.press("Delete")
  await button(dialog(page), "Delete passage").click()
  await expect(page.locator(".script-pane .slug")).toBeFocused()
  expect((await get(page, p)).scenes[0].blocks).toEqual([])
  await button(tools(page), "Undo").click()
  await expect(line(page, 0)).toHaveValue("Radio hour 0")
  await expect.poll(async () => (await get(page, p)).scenes[0].blocks.length).toBe(501)
})

test("a stale preview cannot overwrite a collaborator's edit", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await button(tools(page), "Select passage").click()
  await row(page, 2).click()
  await button(tools(page), "Duplicate passage").click()
  const submit = button(dialog(page), "Duplicate passage")
  await expect(submit).toBeEnabled()
  p.scenes[0].blocks[1].text = "A report from the coast."
  const saved = await call(page, "save", { project: p })
  await submit.click()
  await expect(dialog(page).getByRole("alert")).toContainText("newer revision")
  expect(await get(page, p)).toEqual(saved)
})

test("copy selected script text with a manual fallback, then download a clean transcript", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const seed = example()
  seed.scenes[0].blocks[2].meta = {
    direction: "Production only",
    translations: { fr: { text: "Essai", status: "draft" } },
  }
  const p = await enter(page, seed)
  const clipboard: string[] = []
  await page.exposeFunction("writePassage", (value: string) => clipboard.push(value))
  await page.evaluate(() => {
    document.addEventListener("copy", (e) => e.preventDefault())
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: Reflect.get(window, "writePassage") },
      configurable: true,
    })
  })
  await line(page, 2).focus()
  await line(page, 2).press("Control+a")
  await line(page, 2).press("Control+c")
  await expect(page.locator(".passage-tools")).toHaveCount(0)
  expect(clipboard).toEqual([])
  await line(page, 2).press("Alt+Shift+ArrowDown")
  await expect(row(page, 3)).toBeFocused()
  await page.keyboard.press("Control+c")
  const first = p.scenes[0].blocks[2].text,
    second = p.scenes[0].blocks[3].text
  await expect.poll(() => clipboard).toEqual(["@Eli Ward\n" + first + "\n\n!" + second + "\n"])
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }))
  await page.keyboard.press("Control+c")
  await expect(dialog(page)).toContainText("Clipboard unavailable")
  const area = dialog(page).locator("textarea")
  await expect(area).toHaveValue(clipboard[0])
  await dialog(page).locator(".select__trigger").click()
  await page.getByRole("option", { name: "Plain text" }).click()
  await expect(area).toHaveValue("Eli Ward: " + first + "\n" + second + "\n")
  const ready = page.waitForEvent("download")
  await button(dialog(page), "Save file").click()
  const file = await ready
  expect(file.suggestedFilename()).toMatch(/03–04\.txt$/)
  expect(await readFile(await file.path(), "utf8")).toEqual(await area.inputValue())
  await page.keyboard.press("Escape")
  await expect(row(page, 3)).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(line(page, 3)).toBeFocused()
  expect(await get(page, p)).toEqual(p)
})

test("move a selection repeatedly across a window boundary without losing the selection", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const seed = example()
  seed.scenes[0].blocks = Array.from({ length: 122 }, (_, i) => ({
    id: "para-" + i,
    kind: "action",
    speaker: "",
    text: "Radio hour " + i,
  }))
  const p = await enter(page, seed)
  await line(page, 9).press("Alt+Shift+ArrowDown")
  await expect(row(page, 10)).toBeFocused()
  for (const next of [11, 12, 13]) {
    await page.keyboard.press("Alt+ArrowDown")
    await expect(row(page, next)).toBeFocused()
    await expect(row(page, next)).toContainText("Radio hour 10")
    await expect(selected(page)).toHaveCount(2)
  }
  await button(tools(page), "Move up").click()
  await expect(row(page, 12)).toBeFocused()
  expect((await get(page, p)).scenes[0].blocks.slice(11, 13)).toEqual(p.scenes[0].blocks.slice(9, 11))
  await page.keyboard.press("Escape")
  await expect(line(page, 12)).toBeFocused()
})
