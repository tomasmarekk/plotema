import { expect, type Page, type Locator } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"
import type { Project } from "../src/model"
import { example } from "../src/example"
import { growCastProject } from "./castGrowth"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 910 },
})

async function call<T = Project>(
  page: Page, action: string, payload: object, actor: "editor" | "admin" = "editor",
): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users[actor].username, action, payload },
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

async function revokeAndDownload(page: Page, admin: Page, id: string) {
  const { version } = await call<{ version: number }>(admin, "projectAccess", { id }, "admin")
  await call(admin, "updateProjectAccess", { id, version, owner: users.admin.username, members: [] }, "admin")
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await expect(editor(page)).toHaveCount(0)
  const recover = button(page, "Download draft")
  await expect(recover).toBeVisible()
  const file = page.waitForEvent("download")
  await recover.click()
  return JSON.parse(await readFile(await (await file).path(), "utf8"))
}

for (const preview of [false, true]) {
  test("recover a Full paste on access loss · script " + (preview ? "correction" : "input"), async ({
    page, browser, signIn,
  }) => {
    const admin = await browser.newPage()
    try {
      await signIn(admin, "admin")
      await page.bringToFront()
      await signIn(page, "editor")
      const saved = await enter(page)
      const { id, revision } = saved
      const text = "The last light turns blue."
      const corrected = "The light goes dark. 🌒"
      if (preview) {
        await check(page, text)
        const row = editor(page).locator(".ps-para").first()
        await row.click()
        const correction = page.getByRole("dialog", { name: /^Correct paragraph/ })
        await correction.getByRole("textbox", { name: "Text", exact: true }).fill(corrected)
        await button(correction, "Save").click()
        await expect(row).toContainText(corrected)
      } else await field(page).fill(text)
      expect(await revokeAndDownload(page, admin, id)).toEqual({
        id, revision, sceneId: saved.scenes[0].id, blockId: saved.scenes[0].blocks[2].id,
        source: { text, format: "auto" }, keepCueExtensions: false,
        ...(preview ? { adjustments: {
          edits: [{ scene: 0, block: 0, kind: "action", text: corrected }], cast: [], position: "after", mode: "blocks",
        } } : {}),
      })
      expect(await call(admin, "get", { id }, "admin")).toEqual(saved)
    } finally {
      await admin.close()
    }
  })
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

async function grow(page: Page) {
  const film = example()
  film.scenes[0].productionNumber = "25B"
  const saved = await call(page, "save", { project: film })
  const { id } = saved
  const notes = growCastProject(saved)
  await call(page, "expandScript", { id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, film.title).click()
  await button(page, "Edit scene").click()
  const writer = page.locator(".scene-writer")
  const line = writer.locator("#scene-write-" + saved.scenes[0].blocks[2].id)
  await expect(line).toBeVisible()
  return { saved, id, notes, writer, line }
}

const focusedText = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLTextAreaElement)?.value)

for (const mode of ["correction", "speaker", "cancelled"] as const) {
  test("interrupted insert preserves pending preview edits · " + mode, async ({ page, signIn, browser }) => {
    const admin = await browser.newPage()
    try {
      await signIn(admin, "admin")
      await page.bringToFront()
      await signIn(page, "editor")
      const paged = mode === "speaker"
      const { saved, line } = paged ? await grow(page) : { saved: await enter(page), line: undefined }
      if (line) await line.press("Control+Alt+v")
      const id = saved.id
      const revision = saved.revision + (paged ? 1 : 0)
      const sceneId = saved.scenes[0].id
      const read = () => paged
        ? call(admin, "scriptScene", { id, revision, sceneId, position: 0 }, "admin")
        : call(admin, "get", { id }, "admin")
      const before = await read()
      const text = "The last light turns blue.\nKeeper: Sound the bell."
      const accepted = "The last light turns red."
      const pending = "  Zoë’s café by the sea 🌊  "
      await check(page, text)
      const row = editor(page).locator(".ps-para").first()
      const correction = page.getByRole("dialog", { name: /^Correct paragraph/ })
      const input = correction.getByRole("textbox", { name: "Text", exact: true })
      await row.click()
      await input.fill(accepted)
      await button(correction, "Save").click()
      await expect(row).toContainText(accepted)
      if (mode === "speaker") {
        await editor(page).locator(".ps-binder").first().click()
        await select(page, match(page), "Create character")
        await match(page).getByRole("textbox", { name: /^Name/ }).fill(pending)
      } else {
        await row.click()
        await input.fill(pending)
        if (mode === "cancelled") {
          await input.press("Escape")
          await expect(correction).toHaveCount(0)
        }
      }
      const draft = await revokeAndDownload(page, admin, id)
      expect(draft.source).toEqual({ text, format: "auto" })
      expect(draft.adjustments.edits).toEqual([{ scene: 0, block: 0, kind: "action", text: accepted }])
      if (mode === "cancelled") expect(draft).not.toHaveProperty("pending")
      else if (paged) expect(draft.pending).toEqual({
        speaker: { cue: draft.adjustments.cast[0].cue, mode: "new", name: pending },
      })
      else expect(draft.pending).toEqual({
        correction: { scene: 0, block: 0, kind: "action", text: pending },
      })
      expect(JSON.stringify(draft)).not.toContain(saved.scenes[0].blocks[2].text)
      expect(await read()).toEqual(before)
      const list = await call<{ id: string; revision: number }[]>(admin, "list", {}, "admin")
      expect(list.find((item) => item.id === id)?.revision).toBe(revision)
    } finally {
      await admin.close()
    }
  })
}

test("paged insert saves current writing, corrects the fragment and retries a lost response only once", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { saved, id, notes, writer, line } = await grow(page)
  const actions: string[] = []
  const commits: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "applyScriptInsert") {
      commits.push(payload)
      if (commits.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  await line.fill("Is the north gate clear?")
  await line.press("Control+Alt+v")
  await button(page, "Save changes").click()
  await expect(field(page)).toBeFocused()
  await check(page, "Keeper: Sound the bell.\nThe glass rattles.\nVisitor: A storm is coming.")
  const form = editor(page)
  await expect(form.locator(".ps-binder").first()).toContainText("Mara Vale")
  await form.locator(".ps-para").nth(1).click()
  const correction = page.getByRole("dialog", { name: /^Correct paragraph/ })
  await select(page, correction, "Dialogue")
  await select(page, correction, "Choose an existing character", 1)
  await correction.getByRole("textbox", { name: "Search names, aliases or IDs" }).fill("Ida")
  await correction.locator(".ps-person").first().click()
  await button(correction, "Save").click()
  await expect(form.locator(".ps-para").nth(1)).toContainText("Ida Finch")
  const shots = process.env.PLOTEMA_PAGE_SHOTS
  if (shots) await page.screenshot({ path: shots + "/" + browserName + "-insert.png", animations: "disabled" })
  await button(form, "Insert").click()
  await expect(form).toHaveCount(0)
  await expect.poll(() => focusedText(page)).toBe("Sound the bell.")
  await expect(line).toHaveValue("Is the north gate clear?")
  expect(commits).toHaveLength(2)
  expect(commits[1]).toEqual(commits[0])
  expect(commits[0]).toMatchObject({ id, revision: 3, sceneId: saved.scenes[0].id, position: "after" })
  expect(commits[0]).not.toHaveProperty("project")
  await button(writer, "Read script").click()
  const revision = page.locator(".pg-wording")
  await expect(revision).toContainText("Insert script")
  await button(revision, "Undo").click()
  await expect(button(revision, "Redo")).toBeEnabled()
  await expect(page.locator(".pg-scroll")).not.toContainText("Sound the bell.")
  await button(revision, "Redo").click()
  await expect(page.locator(".pg-scroll")).toContainText("Sound the bell.")
  for (const action of ["get", "save", "pasteApply", "pastePreview", "compactScript", "copyScript"])
    expect(actions).not.toContain(action)
  await call(page, "saveScriptCards", { id, revision: 6, notes })
  const result = await call(page, "compactScript", { id, revision: 7 })
  expect(result.id).toBe(id)
  expect(result.characters).toHaveLength(saved.characters.length + 1)
  const blocks = result.scenes[0].blocks
  expect(blocks[2]).toMatchObject({ id: saved.scenes[0].blocks[2].id, text: "Is the north gate clear?" })
  expect(blocks.slice(3, 6).map((b) => b.speaker)).toEqual(["mara", "ida", result.characters.at(-1)?.id])
  expect(blocks.slice(6)).toEqual(saved.scenes[0].blocks.slice(3))
  expect(result.scenes[518].blocks).toEqual(saved.scenes[518].blocks)
})

test("paged insert reviews incoming scene numbers, opens the first new paragraph and preserves a stale draft", async ({
  page, signIn,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { id, notes, writer, saved } = await grow(page)
  await button(writer, "Add paragraph").click()
  await page.getByRole("menuitem", { name: "Insert script", exact: true }).click()
  await check(page, "INT. TOWER - DAY #25B#\n\nCall home.\n\nEXT. DUNES - DAY #25C#\n\nWind rises.")
  const form = editor(page)
  await expect(button(form, "Insert")).toBeDisabled()
  await expect(form.locator(".ps-issues")).toContainText("Scene number already in use.")
  await form.getByText("Ignore incoming scene numbers", { exact: true }).click()
  await button(form, "Insert").click()
  await expect.poll(() => focusedText(page)).toBe("Call home.")
  await page.keyboard.press("Control+Alt+v")
  const draft = "Keep this local sentence."
  await check(page, draft)
  await call(page, "saveScriptCards", { id, revision: 3, notes })
  await button(form, "Insert").click()
  await expect(form.getByRole("alert")).toBeVisible()
  await button(form, "Change source").click()
  await expect(field(page)).toHaveValue(draft)
  await button(form, "Close").click()
  const cancel = page.getByRole("dialog", { name: "Discard this script insertion?" })
  await button(cancel, "Cancel").click()
  await expect(field(page)).toHaveValue(draft)
  await button(form, "Cancel").click()
  await button(cancel, "Confirm").click()
  await expect(form).toHaveCount(0)
  const result = await call(page, "compactScript", { id, revision: 4 })
  expect(result.scenes).toHaveLength(521)
  expect(result.scenes[0]).toEqual(saved.scenes[0])
  expect(result.scenes[1].blocks.map((b) => b.text)).toEqual(["Call home."])
  expect(result.scenes[2].blocks[0].text).toBe("Wind rises.")
  expect(result.scenes[3]).toEqual(saved.scenes[1])
})
