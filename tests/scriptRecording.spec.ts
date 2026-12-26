import { expect, type Page } from "@playwright/test"
import { probeWave, wave } from "./wave"
import { asRead, blankDraft, type Draft, type DraftSummary, type Session } from "../src/recordingModel"
import { readFile } from "node:fs/promises"
import { makeBlock, makeProject, makeScene, uid, type Project, type Scene, type Shot } from "../src/model"
import { growCastProject } from "./castGrowth"
import { button, test, users } from "./accountServer"

function script(withSlates = false) {
  const project = makeProject("Night Watch", "North pier")
  project.id = "watch"
  project.characters = [
    { id: "lia", name: "Lia", color: "#72aca9", description: "" },
    { id: "ben", name: "Ben", color: "#9363e1", description: "" },
  ]
  const scenes = Array.from({ length: 84 }, (_, i) => {
    const scene = makeScene(i ? "Watch " + (i + 1) : "North pier")
    scene.id = "scene" + i
    if (withSlates && i >= 82) {
      scene.heading = "EXT. CAFÉ - NIGHT"
      scene.omitted = i === 82
      scene.productionNumber = i === 83 ? "84A" : "83"
    }
    scene.blocks = [
      { ...makeBlock("action", "The tide is rising."), id: "tide" + i },
      {
        ...makeBlock("dialogue", i ? "Still waiting " + i : "Is anyone there?", "lia"),
        id: "line" + i,
        meta: {
          voice: i === 3 ? ("pickup" as const) : ("pending" as const),
          translations: {
            it: {
              text: i === 0 ? "Mi sentite?" : i === 83 ? "Rientriamo." : "In attesa.",
              status: i === 0 || i === 83 ? ("final" as const) : ("review" as const),
            },
          },
        },
      },
      { ...makeBlock("dialogue", "Stay on the line.", "ben"), id: "answer" + i },
    ]
    return scene
  })
  const head = { format: "plotema-script/1", sceneCount: scenes.length, project: { ...project, scenes: [] } }
  return [head, ...scenes].map((row) => JSON.stringify(row)).join("\n")
}
test.use({ pagedScript: script(), trace: "off", video: "off", screenshot: "off" })
const reader = (page: Page) => page.getByRole("dialog", { name: "Read script", exact: true })
const studio = (page: Page) => page.getByRole("dialog", { name: "Recording", exact: true })
async function open(page: Page, total = 84) {
  await page.getByRole("button", { name: /^Night Watch Paged script/ }).click()
  await expect(reader(page).locator(".read-chapter")).toContainText("Is anyone there?")
  await button(reader(page), "Recording").click()
  await expect(studio(page).locator(".pg-rec-summary")).toContainText("1–" + total + " / " + total)
}
async function pick(page: Page, label: string, option: string) {
  await studio(page)
    .locator(".pg-rec-options .select")
    .filter({ hasText: label })
    .locator(".select__trigger")
    .click()
  await page.getByRole("option", { name: option, exact: true }).click()
}

test("filter across scene pages, inspect a line and keep unsaved work until explicitly discarded", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  const range = desk.locator(".pg-rec-summary")
  await pick(page, "Lines per session", "25")
  await expect(range).toContainText("1–25 / 84")
  await button(desk, "Next page").click()
  await expect(range).toContainText("26–50 / 84")
  await expect(desk.locator(".pg-rec-lines")).toContainText("Still waiting 25")
  const line = page.getByRole("checkbox", { name: "Dialogue 26", exact: true })
  await desk.locator(".pg-rec-line").filter({ has: line }).locator(".checkbox__control").click()
  await expect(line).not.toBeChecked()
  await expect(button(desk, "Prepare recording · 24")).toContainText("24")
  await pick(page, "Recording status", "Pickup")
  await expect(range).toContainText("1–1 / 1")
  await expect(range).toContainText("Scene 4")
  await pick(page, "Recording status", "All")
  await pick(page, "Script", "Current scene")
  await expect(range).toContainText("Scene 1")
  await button(desk, "Choose speaker · Lia").click()
  await page.getByRole("option", { name: "Ben", exact: true }).click()
  await expect(range).toContainText("1–1 / 1")
  await button(desk, "Prepare recording · 1").click()
  await expect(desk.locator(".rec-read")).toContainText("Stay on the line.")
  await button(desk, "Open in script").click()
  const context = page.getByRole("dialog", { name: "Source scene", exact: true })
  await expect(context.locator("[data-current-line]")).toContainText("Stay on the line.")
  await expect(context).toContainText("The tide is rising.")
  await page.keyboard.press("Escape")
  await expect(context).toHaveCount(0)
  await button(desk, "Open in script").focus()
  await page.keyboard.press("Escape")
  await button(page, "Discard").click()
  await expect(desk).toHaveCount(0)
  await expect(reader(page)).toBeVisible()
})

test("issue final translations, log a take and prepare pickups after the translated script changes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  const btn = (name: string) => button(desk, name)
  await pick(page, "Language", "Translation")
  await expect(desk.locator(".pg-rec-summary")).toContainText("1–2 / 2")
  await expect(desk.locator(".pg-rec-summary")).toContainText("Excluded without final translation · 82")
  await expect(desk.locator(".pg-rec-lines")).toContainText("Rientriamo.")
  await expect(desk.locator(".pg-rec-lines")).not.toContainText("Still waiting")
  await btn("Prepare recording · 2").click()
  await expect(desk.locator(".rec-read")).toHaveCount(2)
  await desk.getByLabel("Internal session name").fill("Confidential estimate")
  await desk.getByLabel("Public title").fill("Blue hour")
  await desk.getByLabel("Public role").fill("The keeper")
  await btn("Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  await page.reload()
  await open(page)
  await btn("Confidential estimate").click()
  await btn("Preview sides").click()
  const paper = desk.locator(".rec-paper")
  await expect(paper).toContainText("Mi sentite?")
  await expect(paper).toContainText("Rientriamo.")
  await expect(paper).not.toContainText("In attesa.")
  await desk.getByText("I have checked the content for this recipient.").click()
  await btn("Issue session").click()
  await desk.getByLabel("Take notes", { exact: true }).fill("Check radio noise")
  await btn("Log take").click()
  await btn("Select take 1").click()
  await expect(btn("Unselect take 1")).toBeVisible()
  await btn("More actions").click()
  const preview = page.getByRole("menuitem", { name: "Preview sides" })
  await expect(preview).toBeVisible()
  await page.getByRole("menuitem", { name: "Update dialogue status" }).click()
  const review = page.getByRole("dialog", { name: "Update dialogue status" })
  await expect(review.getByRole("checkbox", { name: "Mi sentite?" })).toBeChecked()
  await expect(review).not.toContainText("Is anyone there?")
  await expect(review).not.toContainText("Rientriamo.")
  await button(review, "Cancel").click()
  await expect(preview).toHaveCount(0)
  async function sheet() {
    await btn("Export").click()
    const file = page.waitForEvent("download")
    await page.getByRole("menuitem", { name: "Recording CSV", exact: true }).click()
    return readFile(await (await file).path(), "utf8")
  }
  const csv = await sheet()
  expect(csv).toContain("Rientriamo.")
  expect(csv).not.toMatch(/Confidential estimate|North pier|Check radio noise|Lia|In attesa|Still waiting/)
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: {
      username: users.editor.username,
      action: "saveScriptTranslations",
      payload: {
        id: "watch",
        revision: 1,
        position: 83,
        sceneId: "scene83",
        locale: "it",
        changes: [
          { lineId: "line83", source: "Still waiting 83", text: "Torniamo a casa.", status: "final" },
        ],
      },
    },
  })
  expect(response.status()).toBe(200)
  await page.reload()
  await open(page)
  await btn("Blue hour · The keeper").click()
  await expect(btn("Prepare pickups")).toHaveText(/1/)
  expect(await sheet()).toBe(csv)
  await btn("Prepare pickups").click()
  await expect(desk.locator(".rec-read")).toHaveCount(1)
  await expect(desk.locator(".rec-read")).toContainText("Torniamo a casa.")
})

test("review access keeps the recording library private", async ({ page, signIn }) => {
  await signIn(page, "reviewer")
  await expect(reader(page).locator(".read-chapter")).toContainText("Is anyone there?")
  await expect(button(reader(page), "Recording")).toHaveCount(0)
})

test("export privately, then link audio and apply a voice decision to the same script", async ({
  page,
  browserName,
  signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const place = { sceneId: "scene83", position: 83 }
  const sceneAt = async (revision: number) =>
    (await studioCall<{ scene: Scene }>(page, "scriptScene", { ...place, revision })).scene
  const source = async (revision: number) => (await sceneAt(revision)).blocks[1]
  const before = await source(1)
  expect(before.timing).toBeUndefined()
  const sides = await studioCall<string>(page, "sidesText", {
    revision: 1,
    plan: {
      characterId: "lia", title: "Beacon", role: "Operator", recipient: "Room B",
      paper: "a4", includeHeadings: false, revealCast: false, highlight: true,
      excerpts: [{ sceneId: place.sceneId, firstId: before.id, lastId: before.id, direction: "" }],
    },
  })
  expect(sides).toContain(before.text)
  expect(sides).not.toMatch(/Stay on the line|The tide|Lia|Rientriamo/i)
  await open(page)
  const desk = studio(page)
  const btn = (name: string) => button(desk, name)
  await desk.getByRole("searchbox", { name: "Search text" }).fill("waiting 83")
  await expect(desk.locator(".pg-rec-summary")).toContainText("Scene 84")
  await btn("Prepare recording · 1").click()
  await desk.getByLabel("Public title").fill("Beacon")
  await desk.getByLabel("Public role").fill("Operator")
  await btn("Preview sides").click()
  await desk.getByText("I have checked the content for this recipient.").click()
  const issued = page.waitForResponse(
    (r) => r.url().endsWith("/api/call") && r.request().postDataJSON()?.action === "recordingIssue",
  )
  await btn("Issue session").click()
  const { packet, summary: { sessionId } }: Session = await (await issued).json()
  expect(packet.reads[0]).toMatchObject({ scene: 84, text: before.text })
  const filename = packet.reads[0].filename
  await btn("Import WAVs").click()
  const dialog = page.getByRole("dialog").filter({ has: page.locator(".wa-assign") })
  await page
    .locator('input[type="file"][accept*="wav"]')
    .last()
    .setInputFiles({ name: filename, mimeType: "audio/wav", buffer: Buffer.from(wave(), "base64") })
  await button(dialog, "Import takes · 1").click()
  await btn("Select take 1").click()
  await expect(btn("Unselect take 1")).toBeVisible()
  await btn("Audio delivery").click()
  await page.getByRole("menuitem", { name: "Export selected WAVs" }).click()
  const download = page.waitForEvent("download")
  await button(page, "Export selected WAVs · 1").click()
  const zip = await readFile(await (await download).path())
  expect(zip.subarray(0, 2).toString()).toBe("PK")
  expect(zip.includes(filename)).toBe(true)
  expect(zip.includes("Still waiting 83")).toBe(false)
  // Lose each first reply after the server has committed the edit.
  const requests = new Map<string, string[]>()
  let lostCut = false
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScriptTiming" && payload.attempt && !lostCut) {
      expect((await route.fetch()).ok()).toBe(true)
      lostCut = true
      return route.abort("failed")
    }
    if (!["recordingAudioLink", "recordingApply", "restoreScriptRevision"].includes(action)) return route.continue()
    expect(payload.requestId).toBeTruthy()
    const attempts = requests.get(payload.requestId) ?? []
    attempts.push(JSON.stringify([action, payload]))
    requests.set(payload.requestId, attempts)
    if (attempts.length > 1) return route.continue()
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort("failed")
  })
  await btn("Audio delivery").click()
  await page.getByRole("menuitem", { name: "Link to script" }).click()
  await button(page, "Link to script · 1").click()
  await expect(desk.locator(".wa-notice")).toContainText("Revision 2")
  const linked = await source(2)
  const audioId = linked.timing?.audioId
  expect(audioId).toBeTruthy()
  expect(linked.meta).toEqual(before.meta)
  await btn("More actions").click()
  await page.getByRole("menuitem", { name: "Update dialogue status" }).click()
  const review = page.getByRole("dialog", { name: "Update dialogue status" })
  await expect(review.getByRole("checkbox", { name: "Still waiting 83" })).toBeChecked()
  await button(review, "Apply changes").click()
  await expect(review).toHaveCount(0)
  const recorded = { ...linked, meta: { ...before.meta, voice: "recorded" } }
  expect(await source(3)).toEqual(recorded)
  const notice = desk.locator(".wa-notice")
  await expect(notice).toContainText("Script · Revision 3")
  await expect(desk.locator(".rec-header")).toContainText("Issued · Revision 1")
  await button(notice, "Undo").press("Control+z")
  await expect(notice).toContainText("Revision 4")
  expect(await source(4)).toEqual(linked)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-history.png", animations: "disabled" })
  await button(notice, "Undo").click()
  await expect(notice).toContainText("Revision 5")
  expect(await source(5)).toEqual(before)
  await button(notice, "Redo").press("Control+Shift+z")
  await expect(notice).toContainText("Revision 6")
  expect(await source(6)).toEqual(linked)
  await expect(btn("Unselect take 1")).toBeVisible()
  await button(desk.locator(".rec-header"), "Close").click()
  const bar = reader(page).locator(".pg-wording")
  await expect(bar).toContainText("Revision 6")
  await expect(button(reader(page), "Recording")).toBeFocused()
  await button(bar, "Redo").click()
  await expect(reader(page).locator("header").first()).toContainText("Revision 7")
  const expected = await sceneAt(7)
  expect(expected.blocks[1]).toEqual(recorded)
  await expect(reader(page).locator(".read-chapter")).toContainText("Is anyone there?")
  expect(requests.size).toBe(6)
  for (const attempts of requests.values()) expect(attempts).toEqual([attempts[0], attempts[0]])

  // The second cue deliberately uses a different region of the very same WAV.
  const shot = (id: string, lineId: string, durationMs: number): Shot => ({
    id, title: id, framing: "", movement: "", lens: "", setup: "", minutes: 0, castIds: [],
    notes: "Private camera notes", panels: [{ id: id + "-panel", lineId, action: "", durationMs }],
  })
  expected.blocks[0].timing = { durationMs: 1000 }
  expected.blocks[2].timing = { audioId, offsetMs: 250, durationMs: 1500 }
  expected.shots = [shot("Beacon", before.id, 3000), shot("Receiver", "answer83", 1500)]
  await studioCall(page, "saveScriptTiming", {
    ...place, revision: 7,
    changes: [expected.blocks[0], expected.blocks[2]].map(({ id, timing }) => ({ lineId: id, timing })),
    storyboard: { shots: expected.shots, order: expected.shots.map((s) => s.id) },
  })
  await page.reload()
  await page.getByRole("button", { name: /^Night Watch Paged script/ }).click()
  await reader(page).getByLabel("Find a scene, heading or number").fill("Watch 84")
  await reader(page).getByRole("option", { name: /Watch 84/ }).click()
  const chapter = reader(page).locator(".read-chapter")
  await expect(chapter).toContainText(before.text)
  const timing = page.getByRole("dialog", { name: "Scene timing", exact: true })
  await button(reader(page), "Scene timing").click()
  await button(timing, "Cue 2 · Lia").click()
  const offset = timing.getByRole("textbox", { name: "Start offset (ms)", exact: true })
  await offset.fill("1000")
  await offset.press("Tab")
  await button(timing, "Fit to audio 00:02.000").click()
  await button(timing, "Storyboard").click()
  await button(timing, "Edit shot and panel").click()
  const edit = page.locator(".se-editor")
  await edit.getByLabel("Panel action").fill("The beacon lights up.")
  await button(edit, "Match cue duration").click()
  await button(edit, "Save").click()
  await button(timing, "Save").click()
  await expect(timing).toHaveCount(0)
  expect(lostCut).toBe(true)
  expected.blocks[1].timing = { audioId, offsetMs: 1000, durationMs: 2000 }
  const panel = expected.shots[0].panels[0]
  panel.durationMs = 2000
  panel.action = "The beacon lights up."
  expect(await sceneAt(9)).toEqual(expected)

  const session = () => studioCall<Session>(page, "recordingGet", { sessionId })
  const cut = await session()
  const { readId } = packet.reads[0]
  expect(cut.changes[readId]).toEqual([])
  const subtitles = await studioCall<{ text: string }>(page, "scriptSubtitles", {
    revision: 9, scope: { kind: "path", sceneIds: [place.sceneId] }, output: { format: "srt", speakers: false },
  })
  expect(subtitles.text).toBe(
    "1\r\n00:00:01,000 --> 00:00:03,000\r\nStill waiting 83\r\n\r\n" +
    "2\r\n00:00:03,000 --> 00:00:04,500\r\nStay on the line.\r\n\r\n",
  )
  const board = await studioCall<{ content: string }>(page, "scriptStoryboard", {
    revision: 9, output: { format: "csv", bySetup: false, images: false, notes: false, omitted: false },
  })
  expect(board.content).toContain('"scene83","84"')
  expect(board.content).toContain('"Beacon-panel","1","1","0","2000","2000"')
  expect(board.content).toContain('"Receiver-panel","1","2","2000","3500","1500"')
  expect(board.content).toContain('"line83","2"')
  expect(board.content).toContain('"answer83","3"')
  expect(board.content).not.toMatch(/Private|Still waiting|Stay on the line/)

  await button(chapter, "Edit paragraph · 2").click()
  const paragraph = page.getByRole("dialog", { name: "Edit paragraph", exact: true })
  const rewrite = "The light is back."
  await paragraph.getByRole("textbox").fill(rewrite)
  await button(paragraph, "Save changes").click()
  await expect(chapter).toContainText(rewrite)
  expected.blocks[1].text = rewrite
  expected.blocks[1].meta!.voice = "pickup"
  expected.blocks[1].meta!.translations!.it.status = "review"
  expect(await sceneAt(10)).toEqual(expected)
  await button(reader(page), "Scene timing").click()
  async function downloadReport(title: string, format: string) {
    await button(timing, title).click()
    const form = page.getByRole("dialog", { name: title, exact: true })
    await form.getByRole("button", { name: /File format/ }).click()
    await page.getByRole("option", { name: format, exact: true }).click()
    const waiting = page.waitForEvent("download")
    await button(form, "Export").click()
    await expect(form).toHaveCount(0)
    return readFile(await (await waiting).path(), "utf8")
  }
  expect(await downloadReport("Export subtitles", "SubRip (.srt)")).toBe(subtitles.text.replace(before.text, rewrite))
  await button(timing, "Storyboard").click()
  expect(await downloadReport("Export storyboard", "Shot list (CSV)")).toBe(board.content)
  await button(timing, "Close").click()
  expect(await session()).toEqual({ ...cut, packet, currentRevision: 10, changes: { [readId]: ["text"] } })
  await button(reader(page), "Recording").click()
  await btn("Beacon · Operator").click()
  await expect(desk.locator(".rec-header")).toContainText("Issued · Revision 1")
  await expect(btn("Unselect take 1")).toBeVisible()
  await btn("Prepare pickups").click()
  await expect(desk.locator(".rec-read")).toHaveCount(1)
  await expect(desk.locator(".rec-read")).toContainText(rewrite)
})

test("return an applied recording to the checked dialogue row and undo it from the table", async ({
  page, signIn,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const book = await studioCall<Project>(page, "compactScript", { revision: 1 })
  book.outline = book.scenes.map(({ id }) => ({ type: "scene", id }))
  // The starting 84 scenes are shorter than the ones added by growCastProject.
  for (const [index, scene] of book.scenes.entries()) {
    scene.notes = Array.from({ length: 60 + index }, (_, n) =>
      `Channel ${index + 1} · ${n + 1} · Monitor ${scene.title} at ${(n * 53 + index) % 1200} ms · 港`,
    ).join("\n")
  }
  growCastProject(book)
  await studioCall(page, "expandScript", { revision: 2, project: book })
  await page.reload()
  await page.getByRole("button", { name: /^Night Watch Paged script/ }).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  const table = page.getByRole("dialog", { name: "Dialogue", exact: true })
  const line = table.locator('[data-line-id="line83"]')
  await table.getByRole("searchbox").fill("waiting 83")
  await line.getByRole("checkbox").press("Space")
  await button(table, "Prepare recording · 1").click()
  const desk = studio(page)
  const btn = (name: string) => button(desk, name)
  await desk.getByLabel("Public title").fill("Night watch")
  await desk.getByLabel("Public role").fill("The keeper")
  await btn("Preview sides").click()
  await desk.getByText("I have checked the content for this recipient.").click()
  await btn("Issue session").click()
  await btn("Log take").click()
  await btn("Select take 1").click()
  await expect(btn("Unselect take 1")).toBeVisible()
  await btn("More actions").click()
  await page.getByRole("menuitem", { name: "Update dialogue status" }).click()
  const review = page.getByRole("dialog", { name: "Update dialogue status" })
  await button(review, "Apply changes").click()
  await expect(desk.locator(".wa-notice")).toContainText("Revision 4")
  await button(desk.locator(".rec-header"), "Close").click()
  await expect(table.locator("header")).toContainText("Revision 4")
  await expect(line.getByRole("checkbox")).toBeChecked()
  await expect(line).toContainText("Recorded")
  await button(table, "Undo").click()
  await expect(table.locator("header")).toContainText("Revision 5")
  await expect(line).toContainText("Pending")
  await expect(line.getByRole("checkbox")).toBeChecked()
  await button(table, "Close").click()
  await button(reader(page).locator(".pg-wording"), "Redo").press("Control+y")
  await expect(reader(page).locator("header").first()).toContainText("Revision 6")
})

async function changeEditor(page: Page, toPaged: boolean) {
  const name = toPaged ? "Switch to paged script" : "Switch to full editor"
  if (toPaged) {
    await button(page, "File").click()
    await page.getByRole("menuitem", { name }).click()
  } else {
    await button(page.locator(".pg-head"), name).click()
  }
  await button(page.getByRole("dialog", { name }), name).click()
  if (!toPaged) {
    await expect(page.locator(".scene-title")).toHaveText("North pier")
    await page.locator(".workbench-bar").getByRole("tab", { name: "Recording", exact: true }).click()
  }
}

async function studioCall<T>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload: { id: "watch", ...payload } },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

test("play, replace and deliver a translated take without changing the source clip or cue timing", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(75000)
  await signIn(page, "editor")
  const line = async (revision: number) => (await studioCall<{ scene: Scene }>(page, "scriptScene", {
    revision, position: 0, sceneId: "scene0",
  })).scene.blocks[1]
  // Give each performance a distinct sample and a private WAV chunk.
  const issue = async (alias: string, locale: string, markers: number[]) => {
    const plan = blankDraft("lia", locale, ["line0"]).plan
    plan.alias = alias
    plan.role = "Keeper"
    const sessionId = uid()
    const readId = plan.reads[0].readId
    let session = await studioCall<Session>(page, "recordingIssue", { plan, revision: 1, sessionId })
    const files: Buffer[] = []
    for (const marker of markers) {
      const clean = Buffer.from(wave(), "base64")
      clean.writeInt16LE(marker, 128)
      const input = Buffer.concat([clean.subarray(0, 36), Buffer.from("JUNK\x08\0\0\0INTERNAL"), clean.subarray(36)])
      input.writeUInt32LE(input.length - 8, 4)
      files.push(clean)
      session = await studioCall<Session>(page, "recordingAudioAdd", {
        sessionId, readId, takeId: uid(), version: session.summary.version,
        base64: input.toString("base64"), note: "Private studio note", actual: "",
      })
    }
    return { alias, locale, files, filename: session.packet.reads[0].filename, text: session.packet.reads[0].text }
  }
  const source = await issue("Source", "", [1501])
  const italian = await issue("Italian", "IT", [2301, 3152])
  await open(page)
  const desk = studio(page)
  const btn = (name: string) => button(desk, name)
  const dialog = page.locator(".wa-dialog")
  const delivery = async (name: string) => {
    await btn("Audio delivery").click()
    await page.getByRole("menuitem", { name }).click()
  }
  const select = async (n: number) => {
    await btn("Select take " + n).click()
    await expect(btn("Unselect take " + n)).toBeVisible()
  }
  const link = async (recording: typeof source, revision: number, replace = false) => {
    await delivery("Link to script")
    await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    const fit = dialog.getByRole("checkbox", { name: "Match line durations to audio" })
    if (recording.locale) await expect(fit).toHaveCount(0)
    else await expect(fit).toBeChecked()
    const choice = dialog.getByRole("checkbox", { name: recording.filename })
    if (replace) {
      await expect(choice).not.toBeChecked()
      await expect(dialog).toContainText("Replaces existing audio · " + recording.filename)
      await choice.press("Space")
    } else await expect(choice).toBeChecked()
    const write = page.waitForRequest((req) =>
      req.url().endsWith("/api/call") && req.postDataJSON().action === "recordingAudioLink")
    await button(dialog, "Link to script · 1").click()
    expect((await write).postDataJSON().payload.fit).toBe(!recording.locale)
    await expect(dialog).toHaveCount(0)
    await expect(desk.locator(".wa-notice")).toContainText("Revision " + revision)
  }
  const review = async () => {
    await btn("More actions").click()
    await page.getByRole("menuitem", { name: "Update dialogue status" }).click()
    return page.getByRole("dialog", { name: "Update dialogue status" })
  }
  const apply = async (recording: typeof source, revision: number) => {
    const modal = await review()
    await expect(modal.getByRole("checkbox", { name: recording.text, exact: true })).toBeChecked()
    await button(modal, "Apply changes").click()
    await expect(modal).toHaveCount(0)
    await expect(desk.locator(".wa-notice")).toContainText("Revision " + revision)
  }
  const play = async (recording: typeof source, n: number) => {
    const asset = page.waitForResponse((response) =>
      response.url().endsWith("/api/call") && response.request().postDataJSON().action === "getAsset")
    await btn("Preview audio · " + recording.filename).click()
    const expected = recording.files[n - 1].toString("base64")
    expect(await (await asset).json()).toEqual({ mime: "audio/wav", base64: expected })
    if (browserName === "webkit" && await probeWave(page, expected) === 4) {
      await expect(desk.locator(".take-linked")).toContainText("Media unavailable")
      return
    }
    const player = desk.locator(".take-linked audio")
    await player.evaluate(async (audio: HTMLAudioElement) => {
      audio.muted = true
      await audio.play()
    })
    await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(0)
    await btn("Preview audio · " + recording.filename).click()
    await expect(player).toHaveCount(0)
  }
  const zip = async (recording: typeof source, n: number) => {
    await delivery("Export selected WAVs")
    const result = page.waitForEvent("download")
    await button(dialog, "Export selected WAVs · 1").click()
    const bytes = await readFile(await (await result).path())
    expect(bytes.includes(recording.filename)).toBe(true)
    expect(bytes.includes(recording.files[n - 1])).toBe(true)
    for (const other of [source, italian]) {
      if (other !== recording) expect(bytes.includes(other.filename)).toBe(false)
      for (const file of other.files)
        if (file !== recording.files[n - 1]) expect(bytes.includes(file)).toBe(false)
    }
    for (const hidden of ["INTERNAL", "Private studio note", source.text, italian.text])
      expect(bytes.includes(hidden)).toBe(false)
  }
  await btn("Source · Keeper").click()
  await select(1)
  await link(source, 2)
  await apply(source, 3)
  const original = await line(3)
  expect(original.meta?.voice).toBe("recorded")
  expect(original.timing).toMatchObject({ durationMs: 3000, audioId: expect.any(String) })
  await btn("Sessions").click()
  await btn("Italian · Keeper").click()
  await expect(desk.locator(".take-copy")).toHaveText(italian.text)
  await expect(desk.locator(".take-linked")).toHaveCount(0)
  await select(1)
  await link(italian, 4)
  await apply(italian, 5)
  const track = (await line(5)).meta!.voiceTracks!.it
  expect(track).toEqual({ voice: "recorded", audioId: expect.any(String) })
  expect(track.audioId).not.toBe(original.timing?.audioId)
  await play(italian, 1)
  await desk.getByLabel("Pickup reason").fill("Read more slowly")
  await btn("Request pickup").click()
  await expect(btn("Clear pickup")).toBeVisible()
  await apply(italian, 6)
  expect((await line(6)).meta!.voiceTracks!.it).toEqual({ ...track, voice: "pickup" })
  await btn("Clear pickup").click()
  await expect(btn("Request pickup")).toBeVisible()
  await select(2)
  const blocked = await review()
  await expect(blocked).toContainText("A different clip is linked")
  await expect(button(blocked, "Apply changes")).toBeDisabled()
  await button(blocked, "Cancel").click()
  await link(italian, 7, true)
  await apply(italian, 8)
  const updated = await line(8)
  const next = updated.meta!.voiceTracks!.it
  expect(next.voice).toBe("recorded")
  expect(next.audioId).toBeTruthy()
  expect(next.audioId).not.toBe(track.audioId)
  expect(updated).toEqual({ ...original, meta: { ...original.meta, voiceTracks: { it: next } } })
  await page.reload()
  await open(page)
  await btn("Italian · Keeper").click()
  await play(italian, 2)
  await zip(italian, 2)
  await btn("Sessions").click()
  await btn("Source · Keeper").click()
  await play(source, 1)
  await zip(source, 1)
})

test("read numbers cross pages and a move keeps the selected variant through both editors", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = page.locator(".recording-workspace")
  await button(desk, "Prepare recording · 84").click()
  await desk.getByLabel("Internal session name").fill("Long dispatch")
  const go = button(desk, "Go to read")
  const jump = page.getByRole("dialog", { name: "Go to read", exact: true })
  const input = page.getByRole("textbox", { name: /^Read number/ })
  const selected = desk.locator('.rec-read[aria-current="true"]')
  await go.click()
  await expect(input).toBeFocused()
  for (const invalid of ["0", "85", "1.5", "2e1", ""]) {
    await input.fill(invalid)
    await expect(button(jump, "Go to read")).toBeDisabled()
  }
  await input.press("Escape")
  await expect(jump).toHaveCount(0)
  await expect(selected).toHaveAccessibleName("Read 1")
  await expect(desk).toBeVisible()
  await go.click()
  await input.fill("030")
  await expect(jump).toContainText("Still waiting 29")
  await input.press("Enter")
  await expect(selected).toHaveAccessibleName("Read 30")
  await expect(selected).toBeFocused()
  for (const [key, number] of [["ArrowDown", 31], ["End", 84], ["PageUp", 54], ["Home", 1]] as const) {
    await page.keyboard.press(key)
    await expect(selected).toHaveAccessibleName("Read " + number)
    await expect(selected).toBeFocused()
    await expect(selected).toBeInViewport()
  }
  await button(desk, "Add variant").click()
  await desk.getByLabel("Variant", { exact: true }).fill("Quiet")
  await desk.getByLabel("Direction", { exact: true }).fill("With a long pause.")
  const move = page.getByRole("dialog", { name: "Move read", exact: true })
  await button(desk, "Move read").click()
  await expect(button(move, "Move read")).toBeDisabled()
  await input.fill("85")
  await expect(move).toContainText("Quiet")
  await expect(move).toContainText("Still waiting 83")
  await button(move, "Move read").click()
  await expect(selected).toHaveAccessibleName("Read 85")
  await expect(selected).toContainText("Quiet")
  await expect(selected).toBeInViewport()
  await expect(studioCall(page, "recordingDraftList", {})).resolves.toEqual([])
  await button(desk, "Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  const [summary] = await studioCall<DraftSummary[]>(page, "recordingDraftList", {})
  const get = () => studioCall<Draft>(page, "recordingDraftGet", { draftId: summary.draftId })
  const saved = await get()
  const reads = saved.plan.reads
  expect(reads.map((r) => r.lineId)).toEqual([...Array.from({ length: 84 }, (_, i) => "line" + i), "line0"])
  expect(reads[84]).toMatchObject({ variant: "Quiet", direction: "With a long pause." })
  expect(reads[84].readId).not.toBe(reads[0].readId)
  await button(desk.locator(".rec-header"), "Close").click()
  await changeEditor(page, false)
  await expect(selected).toHaveAccessibleName("Read 85")
  await go.click()
  await input.fill("１")
  await input.press("Enter")
  await expect(selected).toHaveAccessibleName("Read 1")
  await expect(desk.getByLabel("Direction", { exact: true })).toHaveValue("")
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  await button(desk, "Move read").click()
  await input.fill("31")
  await input.press("Escape")
  await expect(move).toHaveCount(0)
  await expect(selected).toHaveAccessibleName("Read 1")
  expect(await get()).toEqual(saved)
})

test("the compact recording order keeps both its pager and the destination in reach", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  await button(desk, "Prepare recording · 84").click()
  await expect(desk.locator(".rec-order")).toBeVisible()
  await page.setViewportSize({ width: 390, height: 710 })
  await desk.getByRole("tab", { name: "Recording order" }).click()
  const pager = desk.locator(".rec-pagination")
  await expect(pager).toBeInViewport({ ratio: 0.99 })
  await button(desk, "Go to read").click()
  const field = page.getByRole("textbox", { name: /^Read number/ })
  await field.fill("84")
  await field.press("Enter")
  const end = button(desk, "Read 84")
  await expect(end).toBeFocused()
  await expect(end).toBeInViewport({ ratio: 0.99 })
  await expect(pager).toBeInViewport({ ratio: 0.99 })
  await button(pager, "Previous page").click()
  await expect(button(desk, "Read 31")).toBeInViewport()
  await button(desk, "Read 60").scrollIntoViewIfNeeded()
  await button(desk, "Go to read").click()
  await field.press("Escape")
  await expect(button(desk, "Read 60")).toBeInViewport()
  await expect(button(desk, "Read 31")).toHaveAttribute("aria-current", "true")
})

test("read numbers use the issued order even when a search or a filter hides the target", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const plan = blankDraft("lia").plan
  plan.alias = "Long wave"
  plan.role = "Dispatcher"
  plan.reads = Array.from({ length: 154 }, (_, i) => ({
    ...asRead("line" + (i % 84)),
    variant: "Wave " + i,
  }))
  const ref = { sessionId: uid() }
  const issued = await studioCall<Session>(page, "recordingIssue", { ...ref, revision: 1, plan })
  await open(page)
  const desk = page.locator(".recording-workspace")
  await button(desk, "Long wave · Dispatcher").click()
  const query = desk.getByRole("textbox", { name: "Search reads" })
  const go = button(desk, "Go to read")
  const jump = page.getByRole("dialog", { name: "Go to read", exact: true })
  const input = jump.getByRole("textbox", { name: /^Read number/ })
  const selected = desk.locator('.take-option[aria-selected="true"]')
  const notes = desk.getByLabel("Take notes", { exact: true })
  await notes.fill("Keep the start.")
  await query.fill("Wave 1")
  await button(desk.locator(".take-queue"), "Filter").click()
  await page.getByRole("menuitem", { name: "No audio", exact: true }).click()
  await go.click()
  await input.fill("154")
  await expect(jump).toContainText("Wave 153")
  await button(jump, "Go to read").click()
  await expect(selected).toContainText("Wave 153")
  await expect(selected).toBeInViewport()
  await expect(query).toHaveValue("Wave 1")
  await expect(notes).toHaveValue("")
  await query.fill("no matches")
  await expect(selected).toHaveCount(0)
  await go.click()
  await input.fill("1")
  await expect(jump).toContainText("This read is hidden")
  await input.press("Escape")
  await expect(jump).toHaveCount(0)
  await expect(query).toHaveValue("no matches")
  await go.click()
  await input.fill("1")
  await button(jump, "Reveal read").click()
  await expect(query).toHaveValue("")
  await expect(desk.locator(".take-filter")).toContainText("No audio")
  await expect(selected).toContainText("Wave 0")
  await expect(notes).toHaveValue("Keep the start.")
  await button(desk.locator(".take-queue"), "Filter").click()
  await page.getByRole("menuitem", { name: "Unsaved changes", exact: true }).click()
  await query.fill("Wave")
  await go.click()
  await input.fill("154")
  await button(jump, "Reveal read").click()
  await expect(selected).toContainText("Wave 153")
  await expect(selected).toBeInViewport()
  await expect(query).toHaveValue("Wave")
  await expect(desk.locator(".take-filter")).toContainText("All")
  expect(await studioCall<Session>(page, "recordingGet", ref)).toEqual(issued)
})

test("the recording queue follows the same read and filter between editors", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const plan = blankDraft("lia").plan
  plan.alias = "Harbor radio"
  plan.role = "Dispatcher"
  plan.reads = Array.from({ length: 154 }, (_, i) => ({
    ...asRead("line" + (i % 84)),
    variant: "Radio " + i,
  }))
  const ref = { sessionId: uid() }
  const issued = await studioCall<Session>(page, "recordingIssue", { ...ref, revision: 1, plan })
  await open(page)
  const desk = page.locator(".recording-workspace")
  await button(desk, "Harbor radio · Dispatcher").click()
  const query = desk.getByRole("textbox", { name: "Search reads" })
  await query.fill("Radio ")
  await button(desk.locator(".take-queue"), "Filter").click()
  await page.getByRole("menuitem", { name: "No audio", exact: true }).click()
  await button(desk, "Read queue · 101–154").click()
  await desk.locator(".take-option").filter({ hasText: "Radio 139" }).click()
  const selection = desk.locator('.take-option[aria-selected="true"]')
  await expect(selection).toContainText("Radio 139")
  await desk.getByRole("tab", { name: /^Audio/ }).click()
  const verify = async () => {
    await expect(query).toHaveValue("Radio ")
    await expect(desk.locator(".take-filter")).toContainText("No audio")
    await expect(selection).toContainText("Radio 139")
    await expect(selection).toBeInViewport()
    await expect(desk.locator(".take-desk")).toHaveAttribute("data-audio", "true")
    await expect(desk.locator(".take-copy")).toContainText("Still waiting 55")
  }
  const exit = () => button(desk.locator(".rec-header"), "Close").click()
  let reads = 0
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call") && req.postDataJSON()?.action === "recordingGet") reads++
  })
  await exit()
  await changeEditor(page, false)
  await verify()
  await changeEditor(page, true)
  await expect(studio(page)).toBeVisible()
  await verify()
  await exit()
  await button(reader(page), "Recording").click()
  await verify()
  expect(reads).toBe(3)
  await desk.getByRole("tab", { name: "Take log" }).click()
  await desk.getByLabel("Take notes", { exact: true }).fill("Lift the final word.")
  await button(desk, "Log take").click()
  await expect(button(desk, "Select take 1")).toBeVisible()
  const saved = await studioCall<Session>(page, "recordingGet", ref)
  expect(saved.currentRevision).toBe(3)
  expect(saved.summary.version).toBe(issued.summary.version + 1)
  expect(Object.keys(saved.logs)).toEqual([plan.reads[139].readId])
  expect(saved.logs[plan.reads[139].readId].takes[0].note).toBe("Lift the final word.")
  await button(desk, "Sessions").click()
  await expect(button(desk, "Harbor radio · Dispatcher")).toBeVisible()
  await button(desk, "Harbor radio · Dispatcher").click()
  await expect(query).toHaveValue("")
  await expect(selection).toContainText("Radio 0")
  await button(desk, "Sessions").click()
  await exit()
  await button(reader(page), "Recording").click()
  await expect(button(desk, "Harbor radio · Dispatcher")).toBeVisible()
  await button(desk, "Harbor radio · Dispatcher").click()
  await expect(query).toHaveValue("")
  await expect(selection).toContainText("Radio 0")
})

test("a saved recording draft returns to the selected read across both switches", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = page.locator(".recording-workspace")
  await button(desk, "Prepare recording · 84").click()
  await desk.getByLabel("Internal session name").fill("Harbor pickup")
  await button(desk.locator(".rec-pagination"), "Next page").click()
  await button(desk, "Read 53").click()
  await desk.getByLabel("Direction", { exact: true }).fill("Break on the last word.")
  await button(desk, "Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  const verify = async () => {
    await expect(desk.locator(".rec-header h2")).toHaveText("Harbor pickup")
    await expect(button(desk, "Read 53")).toHaveAttribute("aria-current", "true")
    await expect(button(desk, "Read 53")).toBeInViewport()
    await expect(desk.getByLabel("Direction", { exact: true })).toHaveValue("Break on the last word.")
  }
  await button(desk.locator(".rec-header"), "Close").click()
  await changeEditor(page, false)
  await verify()
  await changeEditor(page, true)
  await verify()
  await page.reload()
  await open(page)
  await expect(button(desk, "Harbor pickup")).toBeVisible()
})

test("a removed recording draft cannot return as a stale editable copy", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await open(page)
  const desk = page.locator(".recording-workspace")
  await button(desk, "Prepare recording · 84").click()
  await desk.getByLabel("Internal session name").fill("Replaced session")
  await button(desk, "Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  await button(desk.locator(".rec-header"), "Close").click()
  const [draft] = await studioCall<DraftSummary[]>(page, "recordingDraftList", {})
  await studioCall(page, "recordingDraftDelete", { draftId: draft.draftId, version: draft.version })
  await changeEditor(page, false)
  await expect(desk.getByRole("alert")).toBeVisible()
  await expect(button(desk, "New session")).toBeEnabled()
  await expect(desk.locator(".rec-builder")).toHaveCount(0)
  await expect(desk).not.toContainText("Replaced session")
  await changeEditor(page, true)
  await expect(studio(page).locator(".pg-rec-summary")).toContainText("1–84 / 84")
  await expect(desk.getByRole("alert")).toHaveCount(0)
  expect(await studioCall(page, "recordingDraftList", {})).toEqual([])
})

test("a teammate recording the current read cannot redirect the returning writer to a different line", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const plan = blankDraft("lia", "", ["line2", "line4", "line5"]).plan
  plan.alias = "Lookout"
  plan.role = "Dispatcher"
  const ref = { sessionId: uid() }
  const issued = await studioCall<Session>(page, "recordingIssue", { ...ref, revision: 1, plan })
  await open(page)
  const desk = page.locator(".recording-workspace")
  await button(desk, "Lookout · Dispatcher").click()
  const query = desk.getByRole("textbox", { name: "Search reads" })
  await query.fill("Still waiting")
  await button(desk.locator(".take-queue"), "Filter").click()
  await page.getByRole("menuitem", { name: "Pending", exact: true }).click()
  await desk.locator(".take-option").filter({ hasText: "Still waiting 4" }).click()
  await button(desk.locator(".rec-header"), "Close").click()
  const updated = await studioCall<Session>(page, "recordingLog", {
    ...ref,
    version: issued.summary.version,
    readId: plan.reads[1].readId,
    action: "take",
    takeId: uid(),
    actual: "",
    note: "Keep the breath.",
  })
  await changeEditor(page, false)
  const selected = desk.locator('.take-option[aria-selected="true"]')
  await expect(selected).toContainText("Still waiting 4")
  await expect(desk.locator(".take-filter")).toHaveText("All")
  await expect(query).toHaveValue("Still waiting")
  await expect(desk.getByText("Keep the breath.", { exact: true })).toBeVisible()
  await query.fill("intentional empty search")
  await expect(desk.locator(".take-queue .take-none")).toHaveText("No matches")
  await changeEditor(page, true)
  await expect(query).toHaveValue("intentional empty search")
  await expect(desk.locator(".take-queue .take-none")).toHaveText("No matches")
  await query.clear()
  await expect(selected).toContainText("Still waiting 4")
  const fresh = await studioCall<Session>(page, "recordingGet", ref)
  expect(fresh.logs).toEqual(updated.logs)
  expect(fresh.summary.version).toBe(updated.summary.version)
})

test("a saved plan can grow beyond its source page without changing existing reads or saving implicitly", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  await pick(page, "Script", "Current scene")
  await expect(desk.locator(".pg-rec-summary")).toContainText("1–1 / 1")
  await button(desk, "Prepare recording · 1").click()
  await desk.getByLabel("Internal session name").fill("Harbor dispatch")
  await desk.getByLabel("Public title").fill("Night watch")
  await desk.getByLabel("Public role").fill("Dispatcher")
  const save = async () => {
    await button(desk, "Save draft").click()
    await expect(desk.locator(".rec-header")).toContainText("Saved")
  }
  await save()
  const [summary] = await studioCall<DraftSummary[]>(page, "recordingDraftList", {})
  const read = () => studioCall<Draft>(page, "recordingDraftGet", { draftId: summary.draftId })
  const before = await read()
  expect(before.plan.reads).toHaveLength(1)
  await page.reload()
  await open(page)
  await button(desk, "Harbor dispatch").click()
  await button(desk, "Read 1").click()
  await desk.getByLabel("Direction", { exact: true }).fill("Leave the microphone open.")
  const whole = button(desk, "Entire script")
  const more = page.getByRole("dialog", { name: "Script lines", exact: true })
  const preview = (value: string) => more.getByRole("checkbox", { name: value, exact: true })
  const choose = (value: string) =>
    more
      .locator(".rec-append-line")
      .filter({ has: page.getByRole("checkbox", { name: value, exact: true }) })
      .click()
  const requests: string[][] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    if (action === "recordingSource") requests.push(payload.lineIds)
  })
  await whole.click()
  await expect(preview("Scene 1 · Is anyone there?")).toBeDisabled()
  await expect(more).not.toContainText("Stay on the line.")
  await button(more, "Next page").click()
  await choose("Scene 27 · Still waiting 26")
  const search = more.getByRole("searchbox", { name: "Search text" })
  await search.fill("Still waiting 83")
  await choose("Scene 84 · Still waiting 83")
  await search.fill("Still waiting 26")
  await expect(preview("Scene 27 · Still waiting 26")).toBeChecked()
  await more.getByRole("tab", { name: "Selection · 2" }).click()
  await expect(more.locator(".rec-append-line")).toHaveCount(2)
  await expect(more.locator(".rec-append-line").first()).toContainText("Still waiting 26")
  await expect(more.locator(".rec-append-line").last()).toContainText("Still waiting 83")
  await button(more, "Add · 2").click()
  await expect(more).toHaveCount(0)
  expect(requests).toEqual([["line0", "line26", "line83"]])
  await expect(button(desk, "Read 2")).toHaveAttribute("aria-current", "true")
  await expect(desk.locator(".rec-read")).toHaveCount(3)
  await expect(desk.locator(".rec-read").last()).toContainText("Still waiting 83")
  expect(await read()).toEqual(before)
  await whole.click()
  await expect(preview("Scene 1 · Is anyone there?")).toBeDisabled()
  await choose("Scene 2 · Still waiting 1")
  await button(more, "Cancel").click()
  await expect(desk.locator(".rec-read")).toHaveCount(3)
  await save()
  const after = await read()
  expect(after.summary.version).toBe(before.summary.version + 1)
  expect(after.plan.reads.map((r) => r.lineId)).toEqual(["line0", "line26", "line83"])
  expect(after.plan.reads[0]).toEqual({ ...before.plan.reads[0], direction: "Leave the microphone open." })
  await button(desk, "Preview sides").click()
  await expect(desk.locator(".rec-paper")).toContainText("Still waiting 83")
})

test("extending a translated plan uses only approved lines and keeps the plan after a failed source read", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  await pick(page, "Script", "Current scene")
  await pick(page, "Language", "Translation")
  await expect(desk.locator(".pg-rec-summary")).toContainText("1–1 / 1")
  await button(desk, "Prepare recording · 1").click()
  await expect(desk.locator(".rec-read")).toHaveCount(1)
  await button(desk, "Entire script").click()
  const more = page.getByRole("dialog", { name: "Script lines", exact: true })
  await expect(more).toContainText("Excluded without final translation · 82")
  await expect(more).not.toContainText("Still waiting")
  await expect(more).not.toContainText("In attesa.")
  await expect(more.getByRole("checkbox", { name: "Mi sentite?" })).toBeDisabled()
  await more.getByRole("searchbox", { name: "Search original or translation" }).fill("Still waiting 83")
  await expect(more).toContainText("Rientriamo.")
  await expect(more).not.toContainText("Still waiting 83")
  await more.locator(".rec-append-line").filter({ hasText: "Rientriamo." }).click()
  let failed = false
  await page.route("**/api/call", (route) => {
    if (!failed && route.request().postDataJSON().action === "recordingSource") {
      failed = true
      return route.fulfill({ status: 409, json: { code: "conflict" } })
    }
    return route.continue()
  })
  await button(more, "Add · 1").click()
  await expect(more.getByRole("alert")).toBeVisible()
  expect(failed).toBe(true)
  await expect(more.getByRole("checkbox", { name: "Rientriamo." })).toBeChecked()
  await expect(desk.locator(".rec-read")).toHaveCount(1)
  await button(more, "Add · 1").click()
  await expect(more).toHaveCount(0)
  await expect(desk.locator(".rec-read")).toHaveCount(2)
  await expect(desk.locator(".rec-read").last()).toContainText("Rientriamo.")
})

test("select a page by keyboard, review identical dialogue by scene and keep only the chosen lines", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  await pick(page, "Script", "Current scene")
  await button(desk, "Choose speaker · Lia").click()
  await page.getByRole("option", { name: "Ben", exact: true }).click()
  await expect(desk.locator(".pg-rec-summary")).toContainText("1–1 / 1")
  await button(desk, "Prepare recording · 1").click()
  await button(desk, "Entire script").click()
  const more = page.getByRole("dialog", { name: "Script lines", exact: true })
  const box = (name: string) => more.getByRole("checkbox", { name, exact: true })
  await expect(box("Scene 1 · Stay on the line.")).toBeDisabled()
  await page.setViewportSize({ width: 320, height: 740 })
  const tabs = more.getByRole("tab")
  await expect(tabs.last()).toBeInViewport({ ratio: 0.98 })
  const search = more.getByRole("searchbox", { name: "Search text" })
  await expect.poll(() => search.evaluate((el) => el.clientWidth)).toBeGreaterThan(100)
  const prev = button(more, "Previous page")
  const next = button(more, "Next page")
  await expect
    .poll(async () => Math.abs((await prev.boundingBox())!.y - (await next.boundingBox())!.y))
    .toBeLessThan(2)
  await box("Select this page").press("Space")
  await expect(button(more, "Add · 24")).toBeEnabled()
  await search.fill("Stay on the line")
  await search.press("Enter")
  await expect(box("Scene 2 · Stay on the line.")).toBeChecked()
  await next.click()
  await box("Scene 34 · Stay on the line.").press("Space")
  await expect(button(more, "Add · 25")).toBeEnabled()
  await prev.click()
  await expect(box("Scene 2 · Stay on the line.")).toBeChecked()
  await expect(box("Select this page")).toBeChecked()
  await box("Select this page").press("Space")
  await expect(button(more, "Add · 1")).toBeEnabled()
  await tabs.last().click()
  await expect(more.locator(".rec-append-line")).toHaveCount(1)
  await expect(box("Scene 34 · Stay on the line.")).toBeChecked()
  await button(more, "Add · 1").click()
  await expect(more).toHaveCount(0)
  await expect(button(desk, "Read 2")).toBeInViewport()
  await expect(button(desk, "Read 2")).toContainText("Watch 34")
})

test("review a selection in the full editor and reopen the same ordered plan in paged script", async ({
  page,
  signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  await open(page)
  const desk = page.locator(".recording-workspace")
  await pick(page, "Script", "Current scene")
  await expect(desk.locator(".pg-rec-summary")).toContainText("1–1 / 1")
  await button(desk, "Prepare recording · 1").click()
  await desk.getByLabel("Internal session name").fill("Crossing watch")
  const save = async () => {
    await button(desk, "Save draft").click()
    await expect(desk.locator(".rec-header")).toContainText("Saved")
  }
  await save()
  await button(desk.locator(".rec-header"), "Close").click()
  await changeEditor(page, false)
  const [before] = await studioCall<DraftSummary[]>(page, "recordingDraftList", {})
  const requests: string[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action } = req.postDataJSON()
    if (action === "recordingQueue" || action === "recordingSource") requests.push(action)
  })
  const more = page.getByRole("dialog", { name: "Script lines", exact: true })
  const box = (name: string) => more.getByRole("checkbox", { name, exact: true })
  await button(desk, "Entire script").click()
  await expect(box("Scene 1 · Is anyone there?")).toBeDisabled()
  await button(more, "Next page").click()
  await box("Scene 27 · Still waiting 26").press("Space")
  await more.locator(".select__trigger").click()
  await page.getByRole("option", { name: "Pickup", exact: true }).click()
  await expect(more.locator(".rec-append-line")).toHaveCount(1)
  await box("Scene 4 · Still waiting 3").press("Space")
  await more.getByRole("tab", { name: "Selection · 2" }).click()
  await expect(more.locator(".rec-append-line")).toHaveText([/Still waiting 26/, /Still waiting 3/])
  await button(more, "Add · 2").click()
  await expect(button(desk, "Read 2")).toHaveAttribute("aria-current", "true")
  expect(requests).toEqual([])
  expect(await studioCall(page, "recordingDraftList", {})).toEqual([before])
  await save()
  await changeEditor(page, true)
  await expect(button(desk, "Read 2")).toHaveAttribute("aria-current", "true")
  await expect(button(desk, "Read 3")).toContainText("Still waiting 3")
  const saved = await studioCall<Draft>(page, "recordingDraftGet", { draftId: before.draftId })
  expect(saved.plan.reads.map((read) => read.lineId)).toEqual(["line0", "line26", "line3"])
  expect(saved.summary.version).toBe(before.version + 1)
  await button(desk, "Entire script").click()
  await expect(box("Scene 4 · Still waiting 3")).toBeDisabled()
  await button(more, "Next page").click()
  await expect(box("Scene 27 · Still waiting 26")).toBeDisabled()
  expect(requests).toContain("recordingQueue")
})

test.describe("scene filter for a recording plan", () => {
  test.use({ pagedScript: script(true) })

  for (const editor of ["full", "paged"]) {
    test("keep reads in selection order while finding distant scenes in " + editor, async ({ page, signIn }) => {
      test.setTimeout(75000)
      await signIn(page, "editor")
      await open(page, 83)
      const desk = page.locator(".recording-workspace")
      await pick(page, "Script", "Current scene")
      await expect(desk.locator(".pg-rec-summary")).toContainText("1–1 / 1")
      await button(desk, "Prepare recording · 1").click()
      if (editor === "full") {
        await desk.getByLabel("Internal session name").fill("Pier")
        await button(desk, "Save draft").click()
        await expect(desk.locator(".rec-header")).toContainText("Saved")
        await button(desk.locator(".rec-header"), "Close").click()
        await changeEditor(page, false)
      }
      const requests: string[] = []
      page.on("request", (req) => {
        if (!req.url().endsWith("/api/call")) return
        const { action, payload } = req.postDataJSON()
        if (action === "scriptPage") requests.push("page")
        if (action === "recordingQueue" && payload.selection.sceneId) requests.push(payload.selection.sceneId)
      })
      await button(desk, "Entire script").click()
      const more = page.getByRole("dialog", { name: "Script lines", exact: true })
      const trigger = more.getByRole("button", { name: /^Filter by scene · / })
      const lookup = page.getByRole("dialog", { name: "Filter by scene", exact: true })
      const input = lookup.getByRole("searchbox")
      const rows = more.locator(".rec-append-line")
      const text = more.getByRole("searchbox", { name: "Search text" })
      await text.fill("Still waiting")
      await button(more, "Next page").click()
      await expect(rows.first()).toContainText("Still waiting 26")
      await page.setViewportSize({ width: 390, height: 812 })
      const status = more.locator(".select__trigger")
      await expect.poll(async () => Math.abs((await trigger.boundingBox())!.y - (await status.boundingBox())!.y)).toBeLessThan(3)
      await trigger.press("Enter")
      await expect(input).toBeFocused()
      await input.fill("cafe\u0301")
      await expect(lookup.getByRole("option")).toHaveCount(2)
      await expect(lookup.getByRole("status")).toHaveText("Scenes · 2")
      await expect(lookup.getByRole("option", { name: /Watch 83/ })).toBeDisabled()
      await input.fill("84A")
      await expect(lookup.getByRole("option")).toHaveCount(1)
      await lookup.getByRole("option", { name: /Watch 84/ }).press("Enter")
      await expect(trigger).toBeFocused()
      await expect(rows).toHaveText([/Still waiting 83/])
      await more.getByRole("checkbox", { name: /Still waiting 83/ }).press("Space")
      await trigger.click()
      await expect(lookup.getByRole("option", { name: /Watch 84/ })).toHaveAttribute("aria-current", "true")
      await input.fill("Watch 27")
      await lookup.getByRole("option", { name: /Watch 27/ }).click()
      await expect(rows).toHaveText([/Still waiting 26/])
      await more.getByRole("checkbox", { name: /Still waiting 26/ }).press("Space")
      await trigger.click()
      await button(lookup, "All scenes").click()
      await expect(text).toHaveValue("Still waiting")
      await expect(rows).toHaveCount(25)
      await more.getByRole("tab", { name: "Selection · 2" }).click()
      await expect(rows).toHaveText([/Still waiting 83/, /Still waiting 26/])
      await button(more, "Add · 2").click()
      await expect(button(desk, "Read 2")).toContainText("Watch 84")
      await expect(button(desk, "Read 3")).toContainText("Watch 27")
      if (editor === "full") expect(requests).toEqual([])
      else expect(requests).toEqual(expect.arrayContaining(["page", "scene83", "scene26"]))
    })
  }
})

test("retry the same scene search after a connection loss without losing keyboard focus or chosen reads", async ({
  page,
  signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  await pick(page, "Script", "Current scene")
  await expect(desk.locator(".pg-rec-summary")).toContainText("1–1 / 1")
  await button(desk, "Prepare recording · 1").click()
  await button(desk, "Entire script").click()
  const more = page.getByRole("dialog", { name: "Script lines", exact: true })
  const trigger = more.getByRole("button", { name: /^Filter by scene/ })
  const lookup = page.getByRole("dialog", { name: "Filter by scene", exact: true })
  const input = lookup.getByRole("searchbox")
  const checked = more.getByRole("checkbox", { name: /Scene 3 · Still waiting 2$/ })
  await checked.press("Space")
  const failures = new Set(["", "Watch 84"])
  await page.route("**/api/call", (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptPage" && failures.delete(payload.query)) return route.abort("failed")
    return route.continue()
  })
  await trigger.click()
  await expect(lookup.getByRole("alert")).toBeVisible()
  await expect(input).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(lookup).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await expect(checked).toBeChecked()
  await trigger.click()
  await expect(lookup.getByRole("option")).toHaveCount(40)
  await input.fill("Watch 84")
  await expect(lookup.getByRole("alert")).toBeVisible()
  await expect(input).toHaveValue("Watch 84")
  await button(lookup, "Try again").press("Enter")
  await expect(input).toBeFocused()
  await expect(lookup.getByRole("option")).toHaveText([/Watch 84/])
  await lookup.getByRole("option").click()
  await more.getByRole("checkbox", { name: /Still waiting 83$/ }).press("Space")
  await more.getByRole("tab", { name: "Selection · 2" }).click()
  await expect(more.locator(".rec-append-line")).toHaveText([/Still waiting 2/, /Still waiting 83/])
  await button(more, "Add · 2").click()
  await expect(button(desk, "Read 2")).toContainText("Watch 3")
  await expect(button(desk, "Read 3")).toContainText("Watch 84")
})
