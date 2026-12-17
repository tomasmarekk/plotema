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
const styled = (page: Page, i: number) => paragraph(page, i).locator(".emphasis-text span")
async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function prepare(page: Page, styled = false) {
  const story = example()
  const b = story.scenes[0].blocks
  b[0].text = "Fog at the window. Fog in the hall."
  b[2].text = "🚢 The last ship."
  b[2].meta = {
    status: "final",
    voice: "recorded",
    translations: { fr: { text: "Le dernier navire.", status: "final" } },
  }
  if (styled) b[0].emphasis = [{ start: 4, end: 10, bold: true, italic: true }]
  const saved = await call(page, "save", { project: story })
  await button(page, "Refresh projects").click()
  await button(page, story.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  return saved
}
async function select(input: Locator, start: number, end = start) {
  await input.focus()
  await input.evaluate(
    (el: HTMLTextAreaElement, [start, end]) => el.setSelectionRange(start, end, "backward"),
    [start, end],
  )
}
async function save(page: Page, id: string) {
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  return (await call(page, "get", { id })).scenes[0].blocks
}

test("style a word with keys and buttons without changing voice or translation approvals", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = await prepare(page)
  const input = line(page, 2)
  await select(input, 7, 11)
  await page.keyboard.press("Control+b")
  await expect(styled(page, 2)).toHaveText(["last"])
  await expect(button(script(page), "Bold")).toHaveAttribute("aria-pressed", "true")
  await button(script(page), "Italic").click()
  await expect(input).toBeFocused()
  await page.keyboard.press("Control+u")
  expect(
    await input.evaluate((e: HTMLTextAreaElement) => [
      e.selectionStart,
      e.selectionEnd,
      e.selectionDirection,
    ]),
  ).toEqual([7, 11, "backward"])
  const marks = [{ start: 7, end: 11, bold: true, italic: true, underline: true }]
  const original = story.scenes[0].blocks[2]
  expect((await save(page, story.id))[2]).toEqual({ ...original, emphasis: marks })
  await button(script(page), "Clear formatting").click()
  await expect(styled(page, 2)).toHaveCount(0)
  await page.keyboard.press("Control+z")
  await expect(styled(page, 2)).toHaveText(["last"])
  await page.keyboard.press("Control+y")
  await expect(styled(page, 2)).toHaveCount(0)
  await page.keyboard.press("Control+z")
  expect((await save(page, story.id))[2]).toEqual({ ...original, emphasis: marks })
  await page.reload()
  await button(page, story.title).click()
  await expect(styled(page, 2)).toHaveText(["last"])
  await expect(line(page, 2)).toHaveValue(original.text)
})

test("follow native selection changes without moving focus out of the paragraph", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await prepare(page, true)
  const input = line(page, 0)
  const check = async (marked: boolean) => {
    await expect(button(script(page), "Bold")).toHaveAttribute("aria-pressed", String(marked))
    await expect(button(script(page), "Italic")).toHaveAttribute("aria-pressed", String(marked))
    await expect(button(script(page), "Underline")).toHaveAttribute("aria-pressed", "false")
    await expect(input).toBeFocused()
  }
  await select(input, 0)
  await check(false)
  await select(input, 4, 10)
  await check(true)
  await select(input, 1, 7)
  await check(false)
  await select(input, 7)
  await check(true)
  await page.keyboard.press("Control+b")
  await page.keyboard.type(" new")
  await expect(styled(page, 0)).toHaveText(["at ", " new", "the"])
})

for (const font of ["Courier Prime", "Plotema Script Sans"]) {
  test(`keep the last word aligned with the caret after a long italic phrase in ${font}`, async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    await prepare(page, true)
    if (font === "Plotema Script Sans") {
      await button(page, "Settings").first().click()
      const settings = page.getByRole("dialog", { name: "Settings" })
      await settings
        .getByRole("button", { name: /Script font|Monospace/ })
        .first()
        .click()
      await page.getByRole("option", { name: "Sans serif", exact: true }).click()
      await button(settings, "Close").click()
      await expect(settings).toHaveCount(0)
    }
    const input = line(page, 0)
    const suffix = () =>
      paragraph(page, 0)
        .locator(".emphasis-text")
        .evaluate(async (el) => {
          await document.fonts.ready
          const node = el.lastChild!
          const start = node.textContent!.indexOf("hall.")
          const range = document.createRange()
          range.setStart(node, start)
          range.setEnd(node, start + 5)
          const rect = range.getBoundingClientRect()
          const box = el.getBoundingClientRect()
          return { x: rect.x - box.x, y: rect.y - box.y }
        })
    const before = await suffix()
    await select(input, 0, 25)
    await page.keyboard.press("Control+i")
    // WebKitGTK can widen synthetic italics enough to move the caret by several glyphs.
    expect(
      await styled(page, 0)
        .first()
        .evaluate(async (el, family) => {
          const font = getComputedStyle(el)
          const faces = await document.fonts.load(`italic 400 ${font.fontSize} "${family}"`, "Fog")
          return font.fontFamily.includes(family) && faces.some((face) => face.style === "italic")
        }, font),
    ).toBe(true)
    const after = await suffix()
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1)
  })
}

test("preserve emphasis across insertion, deletion, a split and typing at a caret", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = await prepare(page, true)
  const input = line(page, 0)
  await select(input, 0)
  await page.keyboard.type("Slow ")
  await expect(styled(page, 0)).toHaveText(["at the"])
  await select(input, 10, 12)
  await page.keyboard.press("Enter")
  await expect(styled(page, 0)).toHaveText(["a"])
  await expect(styled(page, 1)).toHaveText(["the"])
  await expect(line(page, 1)).toBeFocused()
  await line(page, 1).press("End")
  await page.keyboard.press("Control+i")
  await page.keyboard.type(" Echo.")
  await page.keyboard.press("Control+i")
  await page.keyboard.type(" Plain.")
  const blocks = await save(page, story.id)
  expect(blocks[0].emphasis).toEqual([{ start: 9, end: 10, bold: true, italic: true }])
  expect(blocks[1].text).toBe("the window. Fog in the hall. Echo. Plain.")
  const at = blocks[1].text.indexOf(" Echo.")
  expect(blocks[1].emphasis).toEqual([
    { start: 0, end: 3, bold: true, italic: true },
    { start: at, end: at + 6, italic: true },
  ])
})

test("edit the same selection from a compact formatting menu and cancel it safely", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await prepare(page)
  await page.setViewportSize({ width: 390, height: 840 })
  const input = line(page, 0)
  await select(input, 0, 3)
  await button(script(page), "Text formatting").click()
  const menu = page.getByRole("dialog", { name: "Text formatting" })
  await button(menu, "Underline").click()
  await expect(menu).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(styled(page, 0)).toHaveText(["Fog"])
  await button(script(page), "Text formatting").click()
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
  await expect(styled(page, 0)).toHaveText(["Fog"])
  const tools = script(page).locator(".edit-tools")
  for (const width of [533, 507, 409, 390, 376, 353, 320]) {
    await page.setViewportSize({ width, height: 680 })
    await expect(button(tools, "Text formatting")).toBeInViewport()
    await expect.poll(() => tools.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  }
  await tools.locator(".script-overflow").click()
  await expect(page.getByRole("menuitem", { name: "Read", exact: true })).toBeVisible()
})

test("transfer styled text within a script and restore formatting alone from history", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = await prepare(page, true)
  await select(line(page, 0), 0, 10)
  const data = await line(page, 0).evaluate((el) => {
    // Read the event's DataTransfer. Firefox constructs a separate object.
    const event = new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    })
    el.dispatchEvent(event)
    const clipboardData = event.clipboardData!
    return Object.fromEntries(clipboardData.types.map((t) => [t, clipboardData.getData(t)]))
  })
  expect(data["text/plain"]).toBe("Fog at the")
  await select(line(page, 1), 0)
  await line(page, 1).evaluate((el, data) => {
    const event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    })
    for (const [type, value] of Object.entries(data)) event.clipboardData!.setData(type, value)
    el.dispatchEvent(event)
  }, data)
  await expect(styled(page, 1)).toHaveText(["at the"])
  await select(line(page, 2), 7, 11)
  await page.keyboard.press("Control+i")
  const updated = await save(page, story.id)
  expect(updated[1].emphasis).toEqual(story.scenes[0].blocks[0].emphasis)
  await button(page, "More actions 3").click()
  await page.getByRole("menuitem", { name: "Line history", exact: true }).click()
  const history = page.getByRole("dialog", { name: "Line history", exact: true })
  await history
    .locator(".rev-row")
    .filter({ has: page.getByText("#1", { exact: true }) })
    .click()
  await expect(history.locator(".rev-texts .merge-text span")).toHaveText(["last"])
  await expect(history.locator(".rev-approvals")).toHaveCount(0)
  await button(history, "Restore wording").click()
  await expect(history).toHaveCount(0)
  await expect(styled(page, 2)).toHaveCount(0)
  const restored = await call(page, "get", { id: story.id })
  expect(restored.scenes[0].blocks[2]).toEqual(story.scenes[0].blocks[2])
})

test("carry emphasis through a reading copy, page preview and selectable SVG text", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await prepare(page, true)
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Page preview", exact: true }).click()
  const modal = page.getByRole("dialog").last()
  await button(modal, "Next page").click()
  const word = modal.locator(".proof-paper tspan").filter({ hasText: "at the" })
  await expect(word).toHaveCount(1)
  await expect(word).toHaveCSS("font-weight", "700")
  await expect(word).toHaveCSS("font-style", "italic")
  await expect(modal.locator('.proof-paper text[data-kind="action"]').first()).toHaveText(
    "Fog at the window. Fog in the hall.",
  )
})

test("the manuscript follows line wraps, shrinking text and a width change without clipping the caret", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await prepare(page, true)
  const input = line(page, 0)
  const measure = () =>
    input.evaluate((e: HTMLTextAreaElement) => ({
      height: e.clientHeight,
      clipped: e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1,
      native: CSS.supports("field-sizing", "content"),
      inlineHeight: e.style.height,
    }))
  await page.evaluate(() => document.fonts.ready)
  const first = await measure()
  expect(first.height).toBeGreaterThan(10)
  const original = await input.inputValue()
  await input.press("Control+End")
  const more = " A horn sounds across the water.".repeat(18)
  await page.keyboard.insertText(more)
  await expect(input).toHaveValue(original + more)
  await expect.poll(async () => (await measure()).height).toBeGreaterThan(first.height * 4)
  const wide = await measure()
  expect(wide.clipped).toBe(false)
  if (wide.native) expect(wide.inlineHeight).toBe("")
  await page.setViewportSize({ width: 900, height: 760 })
  await expect.poll(async () => (await measure()).height).toBeGreaterThan(wide.height)
  await expect.poll(async () => (await measure()).clipped).toBe(false)
  await expect(input).toBeFocused()
  expect(await input.evaluate((e: HTMLTextAreaElement) => e.selectionEnd)).toBe(original.length + more.length)
  await input.fill("Fog.")
  await expect.poll(async () => (await measure()).height).toBeLessThanOrEqual(first.height + 1)
  await input.fill("")
  await expect.poll(async () => (await measure()).height).toBeGreaterThan(10)
  await expect.poll(async () => (await measure()).clipped).toBe(false)
})
