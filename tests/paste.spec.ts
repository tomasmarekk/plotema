import { expect, type Page, type Locator } from "@playwright/test"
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
const main = (page: Page) => page.locator(".manuscript .paragraph textarea").nth(2)
const editor = (page: Page) => page.getByRole("dialog", { name: "Insert script", exact: true })
const field = (page: Page) => editor(page).getByRole("textbox", { name: "Source text", exact: true })
const match = (page: Page) => page.getByRole("dialog", { name: "Match speakers" })
const get = (page: Page, p: Project) => call(page, "get", { id: p.id })
async function enter(page: Page, project = example()) {
  const saved = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(main(page)).toHaveValue(saved.scenes[0].blocks[2].text)
  await main(page).press("Control+Alt+v")
  await expect(field(page)).toBeFocused()
  return saved
}
async function check(page: Page, text: string) {
  await field(page).fill(text)
  await field(page).press("Control+Enter")
  await expect(editor(page).locator(".ps-preview")).toBeVisible()
}
async function select(page: Page, root: Locator, option: string, index = 0) {
  await root.locator(".select__trigger").nth(index).click()
  await page.getByRole("option", { name: option, exact: true }).click()
}
async function insert(page: Page, p: Project) {
  await button(editor(page), "Insert").click()
  await expect(editor(page)).toHaveCount(0)
  const saved = await get(page, p)
  expect(saved.revision).toBe(p.revision + 1)
  return saved
}

test("a long insertion remains reversible and a rejected paste preserves the draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const input = field(page)
  await input.fill("Keep me.")
  const paste = (text: string) =>
    input.evaluate((el: HTMLTextAreaElement, data) => {
      el.select()
      return !el.dispatchEvent(
        new InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true }),
      )
    }, text)
  const body = "Keeper: Can you hear me?\n".repeat(300)
  expect(await paste(body)).toBe(true)
  await expect(input).toHaveValue(body)
  await input.press("Control+z")
  await expect(input).toHaveValue("Keep me.")
  expect(await paste("🌙".repeat(262145))).toBe(true)
  await expect(editor(page).getByRole("alert")).toBeVisible()
  await expect(input).toHaveValue("Keep me.")
  expect(await get(page, p)).toEqual(p)
})

test("plain text matches aliases and applies corrected paragraphs without replacing the selected line", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const ps = editor(page)
  const text =
    "Keeper: Sound the bell.\nMeridian：I heard it.\nThe glass rattles.\nVisitor: A storm is coming."
  await check(page, text)
  await expect(ps.locator(".ps-binder")).toHaveCount(3)
  await expect(ps.locator(".ps-binder").first()).toContainText("Mara Vale")
  await expect(ps.locator(".ps-binder").nth(1)).toContainText("Eli Ward")
  const row = ps.locator(".ps-para").nth(2)
  const correction = page.getByRole("dialog", { name: /^Correct paragraph/ })
  await row.click()
  await correction.getByRole("textbox", { name: "Text", exact: true }).fill("Discarded change")
  await button(correction, "Save").click()
  await expect(row).toContainText("Discarded change")
  await row.click()
  await button(correction, "Revert correction").click()
  await expect(row).toContainText("The glass rattles.")
  await row.click()
  await select(page, correction, "Dialogue")
  await select(page, correction, "Choose an existing character", 1)
  await correction.getByRole("textbox", { name: "Search names, aliases or IDs" }).fill("Ida")
  await correction.locator(".ps-person").first().click()
  await button(correction, "Save").click()
  await expect(row).toContainText("Ida Finch")
  await button(ps, "Change source").click()
  await expect(field(page)).toHaveValue(text)
  await button(ps, "Review insertion").click()
  await expect(row).toContainText("Ida Finch")
  expect(await get(page, p)).toEqual(p)
  const saved = await insert(page, p)
  const original = p.scenes[0],
    updated = saved.scenes[0]
  expect(updated.blocks.slice(0, 3)).toEqual(original.blocks.slice(0, 3))
  expect(updated.blocks.slice(7)).toEqual(original.blocks.slice(3))
  expect(updated.choices).toEqual(original.choices)
  expect(saved.characters).toHaveLength(p.characters.length + 1)
  expect(saved.characters.at(-1)?.name).toBe("Visitor")
  expect(updated.blocks.slice(3, 7).map((b) => b.speaker)).toEqual([
    "mara",
    "eli",
    "ida",
    saved.characters.at(-1)?.id,
  ])
  await expect(page.locator(".manuscript textarea").filter({ visible: true }).nth(4)).toHaveValue(
    "Sound the bell.",
  )
  await button(page, "Undo").click()
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get(page, p)).scenes).toEqual(p.scenes)
  expect((await get(page, p)).characters).toEqual(p.characters)
})

test("Fountain scenes preserve outline, detached branches, original numbers and speaker directions", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  project.scenes[0].productionNumber = "25B"
  const p = await enter(page, project)
  await check(
    page,
    "INT. TOWER - DAY #25B#\n\nELI WARD (V.O.)\nCall me.\n\nEXT. DUNES - DAY #25C#\n\nWind rises.",
  )
  const ps = editor(page)
  await expect(button(ps, "Insert")).toBeDisabled()
  await expect(ps.locator(".ps-issues")).toContainText("Scene number already in use.")
  await expect(ps.locator(".ps-para").first()).toContainText("Eli Ward")
  await ps.getByText("Ignore incoming scene numbers", { exact: true }).click()
  await expect(button(ps, "Insert")).toBeEnabled()
  await expect(ps.locator(".ps-issues")).toContainText("Incoming production numbers will be skipped")
  const saved = await insert(page, p)
  expect(saved.scenes[0]).toEqual(p.scenes[0])
  expect(saved.scenes.slice(3)).toEqual(p.scenes.slice(1))
  const [one, two] = saved.scenes.slice(1, 3)
  expect(one.productionNumber).toBeUndefined()
  expect(two.productionNumber).toBeUndefined()
  expect(one.choices.map((c) => c.target)).toEqual([two.id])
  expect(two.choices).toEqual([])
  expect(one.blocks.map((b) => [b.kind, b.speaker, b.text])).toEqual([
    ["parenthetical", "eli", "(V.O.)"],
    ["dialogue", "eli", "Call me."],
  ])
  expect(saved.characters).toEqual(p.characters)
  expect(JSON.stringify(saved.outline)).toContain(one.id)
  await expect(page.locator(".manuscript .slug")).toHaveValue("INT. TOWER - DAY")
})

test("ambiguous aliases require a deliberate match and an insertion before a line rechecks approvals", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  project.characters[1].profile = { ...project.characters[1].profile, aliases: "Keeper" }
  const p = await enter(page, project)
  const ps = editor(page)
  await check(page, "Keeper: I can see you.\n(quietly)")
  await expect(button(ps, "Insert")).toBeDisabled()
  await expect(ps.locator(".ps-issues")).toContainText("Several characters match")
  await ps.locator(".ps-binder").first().click()
  await match(page).locator(".ps-person").filter({ hasText: "Eli Ward" }).click()
  await button(match(page), "Save").click()
  await expect(ps.locator(".ps-binder")).toContainText("Eli Ward")
  await select(page, ps.locator(".ps-placement"), "Before this paragraph")
  await expect(ps.locator(".ps-issues")).toContainText("following dialogue needs a new review")
  const saved = await insert(page, p)
  const lines = saved.scenes[0].blocks
  expect(lines[2]).toMatchObject({ kind: "dialogue", speaker: "eli", text: "I can see you." })
  expect(lines[4]).toMatchObject({
    id: p.scenes[0].blocks[2].id,
    meta: { status: "review", voice: "pickup" },
  })
})

test("a stale preview keeps the input and another editor’s changes intact", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const ps = editor(page)
  await check(page, "Mara Vale: Open the window.")
  const other = await call(page, "save", { project: { ...p, title: "Another revision" } })
  await button(ps, "Insert").click()
  await expect(ps.getByRole("alert")).toBeVisible()
  await button(ps, "Change source").click()
  await expect(field(page)).toHaveValue("Mara Vale: Open the window.")
  await button(ps, "Close").click()
  const confirm = page.getByRole("dialog", { name: "Discard this script insertion?" })
  await button(confirm, "Cancel").click()
  await expect(field(page)).toHaveValue("Mara Vale: Open the window.")
  await button(ps, "Cancel").click()
  await button(confirm, "Confirm").click()
  await expect(ps).toHaveCount(0)
  expect(await get(page, p)).toEqual(other)
})

test("a narrow editor accepts FDX files, reports invalid UTF-8 and does not change the active title page", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await page.setViewportSize({ width: 390, height: 735 })
  const ps = editor(page),
    file = ps.locator("input[type=file]")
  await field(page).fill("My local draft.")
  await file.setInputFiles({ name: "broken.txt", mimeType: "text/plain", buffer: Buffer.from([255, 254, 0]) })
  await expect(ps.getByRole("alert")).toContainText("UTF-8")
  await expect(field(page)).toHaveValue("My local draft.")
  const xml =
    '<FinalDraft DocumentType="Script"><Content><Paragraph Type="Character"><Text>ELI WARD</Text></Paragraph><Paragraph Type="Dialogue"><Text>Watch the tide.</Text></Paragraph></Content></FinalDraft>'
  await file.setInputFiles({ name: "Radio.fdx", mimeType: "application/xml", buffer: Buffer.from(xml) })
  await expect(field(page)).toHaveValue(xml)
  await button(ps, "Check script").click()
  await expect(ps.locator(".ps-para")).toContainText("Watch the tide.")
  await expect(button(ps, "Insert")).toBeInViewport()
  const saved = await insert(page, p)
  expect(saved.scenes[0].blocks[3]).toMatchObject({ text: "Watch the tide.", speaker: "eli" })
  expect(saved.titlePage).toEqual(p.titlePage)
})

test("inline voice cues keep the placement and stage direction distinct through preview and insertion", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await editor(page).getByText("Keep voice cues beside speaker names", { exact: true }).click()
  await check(page, "@Eli Ward (V.O.)\n(quietly)\nWait.\nListen.")
  const rows = editor(page).locator(".ps-para")
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText("Eli Ward (V.O.)")
  const saved = await insert(page, p)
  expect(saved.characters).toEqual(p.characters)
  expect(saved.scenes[0].blocks.slice(3, 6).map((b) => [b.kind, b.speaker, b.cueExtension, b.text])).toEqual([
    ["parenthetical", "eli", undefined, "(quietly)"],
    ["dialogue", "eli", "(V.O.)", "Wait."],
    ["dialogue", "eli", "(V.O.)", "Listen."],
  ])
})
