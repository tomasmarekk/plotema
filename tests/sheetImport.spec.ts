import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import type { Project, Summary } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 910 },
})
const desk = (p: Page) => p.locator(".si-desk")
const modal = (p: Page) => p.getByRole("dialog").last()
async function api<T>(p: Page, action: string, payload: object = {}): Promise<T> {
  const origin = new URL(p.url()).origin
  const response = await p.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
async function paste(page: Page, text?: string) {
  await button(page, "Import").click()
  await button(modal(page), "Paste table").click()
  if (text === undefined) await button(modal(page), "Try an example").click()
  else await modal(page).getByRole("textbox").fill(text)
  await button(modal(page), "Map columns").click()
  await expect(desk(page)).toBeVisible()
}
async function save(page: Page) {
  await button(desk(page), "Create").click()
  await expect(page.locator(".workbench-bar")).toBeVisible()
  const projects = await api<Summary[]>(page, "list")
  expect(projects).toHaveLength(1)
  return api<Project>(page, "get", { id: projects[0].id })
}
async function fix(page: Page, text: string) {
  await modal(page).getByRole("textbox").fill(text)
  await button(modal(page), "Save").click()
}

test("pasted dialogue becomes a playable story with reusable speakers, a custom field and draft translations", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await paste(page)
  const form = desk(page)
  const filter = form.getByLabel("Filter", { exact: true })
  expect(await filter.evaluate((e) => e.clientWidth)).toBeGreaterThan(100)
  await filter.fill("board the ferry")
  await expect(form.locator("tbody tr")).toHaveCount(1)
  await filter.fill("")
  await button(form, "Assign to · L · Studio").click()
  await modal(page)
    .getByRole("button", { name: /Excluded/ })
    .click()
  await page.getByRole("option", { name: "Production field" }).click()
  await button(modal(page), "Save").click()
  await button(form, "Check script").click()
  const preview = form.locator(".si-result")
  await expect(preview).toContainText("Studio · Stage A")
  await expect(preview).toContainText("Il reste combien de temps")
  await preview.getByRole("button", { name: /Board the ferry/ }).click()
  await expect(preview).toContainText("Wait for me!")
  await expect(await api(page, "list")).toEqual([])
  const project = await save(page)
  expect(project.revision).toBe(1)
  expect(project.scenes.map((s) => s.id)).toEqual(["pier", "deck", "quay"])
  expect(project.characters.map((c) => c.name)).toEqual(["Ada", "Oren"])
  expect(project.locations?.map((l) => l.name)).toEqual(["Pier", "Ferry"])
  const first = project.scenes[0].blocks[0]
  expect(first.meta?.translations?.fr.status).toBe("draft")
  expect(first.meta?.values?.[project.lineFields![0].id]).toBe("Stage A")
  await page.reload()
  await button(page, project.title).click()
  await expect(page.locator("#b-VO_001")).toHaveValue("How much time is left?")
  await button(page, "Play").click()
  const player = page.locator(".player")
  await button(player, "Stay behind").click()
  await expect(player).toContainText("See you tomorrow.")
})

test("fix a late duplicate in a semicolon file, preserve embedded newlines and keep corrections when cancelling reset", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  const body = [
    "line_id;Scene;Speaker;Text;Private",
    '001;Night;Jo;"Are you\nstill here?";Omit this',
    ...Array.from({ length: 50 }, (_, i) => i + 2 + ";Night;Jo;Yes;No"),
    "001;Morning;Ren;Hello;No",
  ].join("\r\n")
  await modal(page)
    .locator("input[type=file]")
    .setInputFiles({ name: "Door.csv", mimeType: "text/csv", buffer: Buffer.from(body) })
  await button(modal(page), "Continue").click()
  await button(modal(page), "Map columns").click()
  const form = desk(page)
  await button(form, "Next page of matches").click()
  await expect(button(form, "A26 · line_id")).toBeVisible()
  await button(form, "Check script").click()
  const issue = form.locator(".si-problem")
  await expect(issue).toContainText("A53")
  await expect(issue).toContainText("Row 2")
  await issue.click()
  await fix(page, "last")
  await button(form, "Back").click()
  await button(modal(page), "Cancel").click()
  await form.getByLabel("Filter", { exact: true }).fill("last")
  await expect(button(form, "A53 · line_id")).toHaveText("last")
  await form.getByRole("checkbox", { name: "Link scenes for playback" }).press("Space")
  await button(form, "Check script").click()
  await expect(form).toContainText("Excluded · Private")
  const p = await save(page)
  expect(p.scenes[0].choices[0].target).toBe(p.scenes[1].id)
  expect(p.scenes[1].blocks[0].id).toBe("last")
  expect(p.scenes[0].blocks[0].text).toBe("Are you\nstill here?")
  expect(JSON.stringify(p)).not.toContain("Omit this")
})

test("manual mapping on a headerless table keeps the first row and supports a narrow preview", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await paste(page, "Jo\tGood morning\nRen\tHello")
  const form = desk(page)
  await form.getByRole("button", { name: /Header row/ }).click()
  await fix(page, "0")
  await expect(button(form, "Check script")).toBeDisabled()
  for (const [letter, role] of [
    ["B", "Text"],
    ["A", "Speaker"],
  ]) {
    await button(form, "Column " + letter + " · " + letter).click()
    await modal(page)
      .getByRole("button", { name: /Excluded/ })
      .click()
    await page.getByRole("option", { name: role, exact: true }).click()
    await button(modal(page), "Save").click()
  }
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(form.locator(".si-options")).toHaveCount(0)
  await button(form, "Settings").click()
  await expect(form.locator(".si-options")).toBeVisible()
  await button(form, "Close").click()
  await button(form, "Check script").click()
  await expect(form.locator(".si-result")).toContainText("Good morning")
  expect(await form.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  const p = await save(page)
  expect(p.scenes[0].blocks.map((b) => b.text)).toEqual(["Good morning", "Hello"])
})

test("changing a column clears an invalid target assignment and never saves on close", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await paste(page, "Line ID\tScene\tSpeaker\tText\tTarget\n001\tGate\tLee\tHello\tUnknown")
  const form = desk(page)
  await button(form, "Check script").click()
  await expect(form.locator(".si-problem")).toContainText(["C2", "E2"])
  await button(form, "Column E · Target").click()
  await modal(page)
    .getByRole("button", { name: /Destination scene/ })
    .click()
  await page.getByRole("option", { name: "Excluded", exact: true }).click()
  await button(modal(page), "Save").click()
  await button(form, "Check script").click()
  await expect(form.locator(".si-result")).toContainText("Hello")
  await button(form, "Back").click()
  await button(form, "Back").click()
  await button(modal(page), "Discard").click()
  await expect(desk(page)).toHaveCount(0)
  expect(await api(page, "list")).toEqual([])
})

test("a bad text file has a recovery path without creating a project", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  await button(modal(page), "Paste table").click()
  const pasteForm = modal(page)
  const area = pasteForm.getByRole("textbox")
  await area.fill('Speaker,Text\nJo,"Unclosed')
  await button(pasteForm, "Map columns").click()
  await expect(pasteForm.getByRole("alert")).toContainText("quotation marks")
  await area.fill("Speaker,Text\nJo,Repaired")
  await button(pasteForm, "Map columns").click()
  await expect(button(desk(page), "B2 · Text")).toHaveText("Repaired")
  expect(await api(page, "list")).toEqual([])
})
test("a large paste replaces the selection once and keeps the last row searchable", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  await button(modal(page), "Paste table").click()
  const field = modal(page).getByRole("textbox")
  await field.fill("Speaker\tText\nReplace\nBo\tLast line")
  const data = Array.from({ length: 10000 }, (_, i) => "Jo\tLine " + i).join("\r\n")
  const handled = await field.evaluate((el: HTMLTextAreaElement, data) => {
    const start = el.value.indexOf("Replace")
    el.focus()
    el.setSelectionRange(start, start + 7)
    const event = new Event("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "clipboardData", {
      value: { getData: (type: string) => (type === "text/plain" ? data : "") },
    })
    return !el.dispatchEvent(event)
  }, data)
  expect(handled).toBe(true)
  const result = "Speaker\tText\n" + data.replaceAll("\r\n", "\n") + "\nBo\tLast line"
  expect(await field.inputValue()).toBe(result)
  await field.press("Control+z")
  await expect(field).toHaveValue("Speaker\tText\nReplace\nBo\tLast line")
  expect(
    await field.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd)),
  ).toBe("Replace")
  await field.press("Control+Shift+z")
  expect(await field.inputValue()).toBe(result)
  await button(modal(page), "Map columns").click()
  await page.setViewportSize({ width: 320, height: 780 })
  const form = desk(page)
  await form.locator(".si-search svg").click()
  await page.keyboard.type("Line 9999")
  await expect(button(form, "B10001 · Text")).toHaveText("Line 9999")
  await form.getByLabel("Filter", { exact: true }).fill("Last line")
  await expect(button(form, "B10002 · Text")).toHaveText("Last line")
  expect(await api(page, "list")).toEqual([])
})

test("the filter keeps a usable input beside the magnifier and pagination across window sizes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await paste(page)
  const form = desk(page)
  const search = form.locator(".si-search")
  const input = search.getByRole("textbox")
  for (const width of [1470, 1024, 812, 799, 390, 340, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(form.locator(".si-options")).toHaveCount(width >= 800 ? 1 : 0)
    await expect
      .poll(() =>
        form.evaluate((node) => {
          const rect = (selector: string) => node.querySelector(selector)!.getBoundingClientRect()
          const icon = rect(".si-search svg"),
            area = rect(".si-search"),
            text = rect(".si-search input")
          const toolbar = rect(".si-tools"),
            pages = rect(".si-tools .pagination"),
            summary = rect(".si-tools .pagination__summary"),
            arrows = rect(".si-tools .pagination__content")
          return (
            text.width >= 106 &&
            icon.width >= 13 &&
            icon.right <= text.left &&
            text.right <= area.right + 0.5 &&
            area.left >= toolbar.left &&
            pages.right <= toolbar.right + 0.5 &&
            summary.right <= arrows.left &&
            Math.abs(summary.top + summary.height / 2 - (arrows.top + arrows.height / 2)) <= 1 &&
            pages.left >= area.right &&
            pages.top < area.bottom
          )
        }),
      )
      .toBe(true)
  }
  await search.locator("svg").click()
  await expect(input).toBeFocused()
  await page.keyboard.type("tomorrow")
  await expect(form.locator("tbody tr")).toHaveCount(1)
  await expect(button(form, "G8 · Text")).toHaveText("See you tomorrow.")
})

test("find follows the matching column, edits the full value and keeps the sheet open on Escape", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await paste(page)
  const form = desk(page)
  const input = form.getByLabel("Filter", { exact: true })
  const target = form.locator(".si-cell[data-si-current]")
  const status = form.locator(".si-steps-match").getByRole("status")
  await form.getByLabel("Project name").focus()
  await page.keyboard.press("Control+f")
  await expect(input).toBeFocused()
  await input.fill("minute")
  await expect(target).toHaveAccessibleName("G3 · Text")
  await expect(status).toContainText("1 / 2")
  await expect(form.locator("tbody tr")).toHaveCount(1)
  await input.press("Enter")
  await expect(target).toHaveAccessibleName("K3 · Translation:fr")
  await expect(status).toContainText("2 / 2")
  await expect(input).toBeFocused()
  await page.setViewportSize({ width: 320, height: 650 })
  const visible = () =>
    expect
      .poll(() =>
        target.evaluate((item) => {
          const box = item.closest(".table__scroll-container")!
          const cell = item.getBoundingClientRect()
          const header = box.querySelector("thead")!.getBoundingClientRect()
          const gutter = box.querySelector("th")!.getBoundingClientRect()
          const area = box.getBoundingClientRect()
          return (
            cell.left >= gutter.right - 1 &&
            cell.right <= area.left + box.clientWidth + 1 &&
            cell.top >= header.bottom - 1 &&
            cell.bottom <= area.top + box.clientHeight + 1
          )
        }),
      )
      .toBe(true)
  await visible()
  await input.press("Shift+Enter")
  await expect(target).toHaveAccessibleName("G3 · Text")
  await visible()
  await expect(target.locator("mark")).toHaveText("minute")
  await expect
    .poll(() =>
      input.evaluate((field) => {
        const wrapper = field.closest(".si-search")!
        const icon = wrapper.querySelector("label svg")!.getBoundingClientRect()
        const box = wrapper.getBoundingClientRect()
        const text = field.getBoundingClientRect()
        const clear = wrapper.querySelector("button")!.getBoundingClientRect()
        const arrows = wrapper.nextElementSibling!.getBoundingClientRect()
        return (
          icon.left >= box.left + 6 &&
          icon.right <= text.left &&
          text.width >= 88 &&
          text.right <= clear.left + 1 &&
          clear.right <= box.right + 1 &&
          box.right <= arrows.left &&
          arrows.right <= innerWidth &&
          arrows.top < box.bottom
        )
      }),
    )
    .toBe(true)
  await input.press("Control+Enter")
  await expect(modal(page).getByRole("textbox")).toHaveValue("One minute.")
  await fix(page, "Not yet.")
  await expect(status).toContainText("1 / 1")
  await expect(target).toHaveAccessibleName("K3 · Translation:fr")
  await button(form, "Edit · K3 · Translation:fr").click()
  await expect(modal(page).getByRole("textbox")).toHaveValue("Une minute.")
  await button(modal(page), "Cancel").click()
  await input.fill("no such sentence")
  await expect(form.locator(".si-matches")).toContainText("No matches")
  await input.press("Escape")
  await expect(input).toHaveValue("")
  await expect(input).toBeFocused()
  await expect(button(form, "G3 · Text")).toHaveText("Not yet.")
  await button(form, "Settings").click()
  await form.getByLabel("Project name").press("Control+f")
  await expect(form.locator(".si-options")).toHaveCount(0)
  await expect(input).toBeFocused()
  await input.fill("8")
  await expect(form.locator("code[data-si-current]")).toHaveText("8")
  await expect(form.locator(".si-matches")).toContainText("Row 8")
  await button(form, "Clear filters").click()
  await expect(input).toHaveValue("")
  await expect(input).toBeFocused()
  await expect(form.locator("tbody tr")).toHaveCount(7)
  expect(await api(page, "list")).toEqual([])
})

test("find wraps across pages and returns to the original reading position after a long query", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const long = "The station clock had stopped a long time ago. ".repeat(8) + "Across the river"
  const rows = Array.from({ length: 60 }, (_, i) =>
    ["Night", "Jo", i === 59 ? long : "The river " + i, "Outside"].join("\t"),
  )
  await paste(page, ["Scene\tSpeaker\tText\tDirection", ...rows].join("\n"))
  const form = desk(page)
  await page.setViewportSize({ width: 390, height: 530 })
  const box = form.locator(".table__scroll-container")
  const input = form.getByLabel("Filter", { exact: true })
  await button(form, "Next page of matches").click()
  await expect(button(form, "C26 · Text")).toBeVisible()
  await box.evaluate((el) => el.scrollTo(110, 160))
  await expect.poll(() => box.evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([110, 160])
  await input.fill("river")
  const current = form.locator(".si-cell[data-si-current]")
  await expect(current).toHaveAccessibleName("C2 · Text")
  await button(form, "Previous match").click()
  await expect(current).toHaveAccessibleName("C61 · Text")
  await expect(current.locator("mark")).toBeInViewport()
  await expect(form.locator(".si-steps-match")).toContainText("60 / 60")
  await button(form, "Edit · C61 · Text").click()
  const editor = modal(page).getByRole("textbox")
  await expect(editor).toHaveValue(long)
  await expect(editor).toBeFocused()
  await expect
    .poll(() => editor.evaluate((e: HTMLTextAreaElement) => e.value.slice(e.selectionStart, e.selectionEnd)))
    .toBe("river")
  await button(modal(page), "Cancel").click()
  await button(form, "Next match").click()
  await expect(current).toHaveAccessibleName("C2 · Text")
  await button(form, "Next page of matches").click()
  await expect(current).toHaveAccessibleName("C26 · Text")
  await expect(form.locator(".si-steps-match")).toContainText("25 / 60")
  await input.fill("Across the river")
  await expect(current).toHaveAccessibleName("C61 · Text")
  await expect(current.locator("mark")).toHaveText("Across the river")
  await button(form, "Clear filters").click()
  await expect(input).toBeFocused()
  await expect(button(form, "C26 · Text")).toBeVisible()
  await expect.poll(() => box.evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([110, 160])
})
