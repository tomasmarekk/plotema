import { expect, type Locator, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import type { Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1600, height: 960 },
})
const script = (page: Page) => page.locator(".script-pane")
const paragraph = (page: Page, i: number) => script(page).locator(".screenplay .paragraph").nth(i)
const line = (page: Page, i: number) => paragraph(page, i).locator("textarea")
const popup = (page: Page) => page.locator(".wc-overlay")
async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function prepare(page: Page) {
  const story = example()
  story.writingTerms = [{ id: "bay", kind: "place", text: "LIGHTHOUSE COVE", shortcut: "lc" }]
  const blocks = story.scenes[0].blocks
  blocks[0].text = "🎭 waits for , alone."
  blocks[0].emphasis = [{ start: 15, end: 20, italic: true }]
  blocks[2].text = "Call Ma, please."
  blocks[2].meta = {
    status: "final",
    voice: "recorded",
    listener: "mara",
    translations: { fr: { text: "Appelez Ma.", status: "final" } },
  }
  const saved = await call(page, "save", { project: story })
  await button(page, "Refresh projects").click()
  await button(page, story.title).click()
  await expect(line(page, 0)).toHaveValue(blocks[0].text)
  async function save() {
    await page.keyboard.press("Control+s")
    await expect(page.locator(".save-state")).toHaveText("Saved")
    return (await call(page, "get", { id: saved.id })).scenes[0]
  }
  return { scene: saved.scenes[0], save }
}
async function select(input: Locator, start: number, end = start) {
  await input.focus()
  await input.evaluate(
    (el: HTMLTextAreaElement, [start, end]) => el.setSelectionRange(start, end, "backward"),
    [start, end],
  )
}

async function caret(input: Locator, offset: number) {
  await expect(input).toBeFocused()
  await expect
    .poll(() => input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]))
    .toEqual([offset, offset])
}

test("continuing to type through automatic suggestions preserves every letter in the saved dialogue", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { save } = await prepare(page)
  const input = line(page, 4)
  await input.selectText()
  await page.keyboard.type("Ma")
  const option = popup(page).getByRole("option").filter({ hasText: "Mara Vale" })
  await expect(option.first()).toBeVisible()
  await input.press("r")
  await expect(input).toHaveValue("Mar")
  await expect(option.first()).toBeVisible()
  await input.press("a")
  await expect(input).toHaveValue("Mara")
  await input.pressSequentially(", are you still there?", { delay: 150 })
  const expected = "Mara, are you still there?"
  await expect(input).toHaveValue(expected)
  await caret(input, expected.length)
  expect((await save()).blocks[4].text).toBe(expected)
})

test("complete a marked name before punctuation and undo only the insertion", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { scene, save } = await prepare(page)
  const input = line(page, 0)
  const prefix = "🎭 waits for "
  await select(input, prefix.length)
  await input.press("Control+b")
  await page.keyboard.type("Mar")
  const list = popup(page)
  await expect(list.getByRole("option").first()).toContainText("Mara Vale")
  await expect(input).toHaveAttribute("aria-autocomplete", "list")
  await expect(input).not.toHaveAttribute("aria-activedescendant", /.+/)
  await input.press("ArrowDown")
  const id = await list.getByRole("option").first().getAttribute("id")
  expect(id).toBeTruthy()
  await expect(input).toHaveAttribute("aria-activedescendant", id!)
  await input.press("Enter")
  await expect(list).toHaveCount(0)
  await expect(input).not.toHaveAttribute("aria-controls", /.+/)
  const result = prefix + "Mara Vale, alone."
  await expect(input).toHaveValue(result)
  await caret(input, result.indexOf(","))
  await input.press("Control+z")
  await expect(input).toHaveValue(prefix + "Mar, alone.")
  await input.press("Control+Shift+z")
  await expect(input).toHaveValue(result)
  const saved = await save()
  expect(saved.blocks[0]).toEqual({
    ...scene.blocks[0],
    text: result,
    emphasis: [
      { start: prefix.length, end: result.indexOf(","), bold: true },
      { start: result.indexOf("alone"), end: result.indexOf("."), italic: true },
    ],
  })
})

test("complete a location and time in place without relinking scene records", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { scene, save } = await prepare(page)
  const input = script(page).locator("textarea.slug")
  await input.focus()
  await input.press("Control+a")
  await input.pressSequentially("INT. lc")
  const first = popup(page).getByRole("option").first()
  await expect(first).toContainText("LIGHTHOUSE COVE")
  await first.click()
  const lead = "INT. LIGHTHOUSE COVE"
  await expect(input).toHaveValue(lead)
  await caret(input, lead.length)
  await page.keyboard.insertText(" — NI #12A#")
  await select(input, lead.length + 5)
  await input.press("Control+Space")
  await expect(first).toContainText("NIGHT")
  await input.press("Tab")
  const heading = lead + " — NIGHT #12A#"
  await expect(input).toHaveValue(heading)
  await caret(input, heading.indexOf(" #"))
  expect(await save()).toEqual({ ...scene, heading })
})

test("explicit dialogue completion preserves speaker identity and flags recorded and translated text", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { scene, save } = await prepare(page)
  const input = line(page, 2)
  await select(input, 7)
  await input.press("Control+Space")
  await expect(popup(page).getByRole("option").first()).toContainText("Mara Vale")
  await input.press("Enter")
  await expect(input).toHaveValue("Call Mara Vale, please.")
  await caret(input, 14)
  const saved = await save()
  expect(saved.blocks[2]).toEqual({
    ...scene.blocks[2],
    text: "Call Mara Vale, please.",
    meta: {
      ...scene.blocks[2].meta,
      status: "review",
      voice: "pickup",
      translations: { fr: { text: "Appelez Ma.", status: "review" } },
    },
  })
  await input.press("Control+z")
  expect((await save()).blocks[2]).toEqual(scene.blocks[2])
})

test("scrolling the caret out of view dismisses the active suggestion", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await prepare(page)
  await page.setViewportSize({ width: 1210, height: 550 })
  const heading = script(page).locator("textarea.slug")
  await heading.focus()
  await heading.press("Control+a")
  await heading.pressSequentially("EX")
  await heading.press("Control+Space")
  await expect(popup(page)).toBeVisible()
  await expect(heading).toHaveAttribute("aria-activedescendant", /.+/)
  await script(page)
    .locator(".page-scroll")
    .evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
  await expect(popup(page)).toHaveCount(0)
  await expect(heading).not.toHaveAttribute("aria-activedescendant", /.+/)
  await heading.press("Enter")
  await expect(line(page, 0)).toBeFocused()
  await expect(heading).toHaveValue("EX")
})

test("passive prompts leave Enter and Tab to the screenplay and dismiss on Escape, navigation or composition", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { scene } = await prepare(page)
  const input = line(page, 0)
  const list = popup(page)
  await input.focus()
  await input.press("Control+a")
  await input.pressSequentially("Mar")
  await expect(list).toBeVisible()
  await input.press("Escape")
  await expect(list).toHaveCount(0)
  await caret(input, 3)
  await input.press("Control+Space")
  await expect(list).toBeVisible()
  await input.press("ArrowLeft")
  await expect(list).toHaveCount(0)
  await caret(input, 2)
  await input.press("ArrowRight")
  await input.press("Control+Space")
  await expect(list).toBeVisible()
  await input.dispatchEvent("compositionstart")
  await expect(list).toHaveCount(0)
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 })
  await input.dispatchEvent("compositionend")
  await input.press("a")
  await expect(list).toBeVisible()
  await input.press("Enter")
  await expect(script(page).locator(".screenplay .paragraph")).toHaveCount(scene.blocks.length + 1)
  await expect(input).toHaveValue("Mara")
  const second = line(page, 1)
  await expect(second).toBeFocused()
  await second.pressSequentially("Mar")
  await expect(list).toBeVisible()
  await second.press("Tab")
  await expect(paragraph(page, 1)).toHaveClass(/dialogue/)
  await expect(second).toHaveValue("Mar")
  await expect(list).toHaveCount(0)
})

test("Mac shortcuts leave Hide, Spotlight and Minimize All to the OS and route writing commands", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }))
  await signIn(page, "editor")
  await prepare(page)
  const input = line(page, 2)
  await select(input, 7)
  const passed = await input.evaluate((el) =>
    [
      { key: "h" },
      { key: " " },
      { key: "m", altKey: true },
      { key: "µ", code: "KeyM", altKey: true },
      { key: "f", ctrlKey: true },
      { key: "F", shiftKey: true, isComposing: true },
      { key: "," },
    ].map((key) =>
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          metaKey: true,
          ...key,
        }),
      ),
    ),
  )
  expect(passed.every(Boolean)).toBe(true)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(popup(page)).toHaveCount(0)
  await input.press("Meta+Shift+Space")
  await expect(popup(page).getByRole("option").first()).toContainText("Mara Vale")
  await input.press("Enter")
  await expect(input).toHaveValue("Call Mara Vale, please.")
  await input.press("Meta+Shift+f")
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByLabel("Replace", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await select(input, 5, 14)
  await input.press("Meta+Shift+m")
  await expect(dialog.locator(".note-excerpt p")).toContainText("Mara Vale")
})
