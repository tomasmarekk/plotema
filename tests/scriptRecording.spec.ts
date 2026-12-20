import { expect, type Page } from "@playwright/test"
import { wave } from "./wave"
import { asRead, blankDraft, type DraftSummary, type Session } from "../src/recordingModel"
import { readFile } from "node:fs/promises"
import { makeBlock, makeProject, makeScene, uid } from "../src/model"
import { button, test, users } from "./accountServer"

function script() {
  const project = makeProject("Night Watch", "North pier")
  project.id = "watch"
  project.characters = [
    { id: "lia", name: "Lia", color: "#72aca9", description: "" },
    { id: "ben", name: "Ben", color: "#9363e1", description: "" },
  ]
  const scenes = Array.from({ length: 84 }, (_, i) => {
    const scene = makeScene(i ? "Watch " + (i + 1) : "North pier")
    scene.id = "scene" + i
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
async function open(page: Page) {
  await page.getByRole("button", { name: /^Night Watch Paged script/ }).click()
  await expect(reader(page).locator(".read-chapter")).toContainText("Is anyone there?")
  await button(reader(page), "Recording").click()
  await expect(studio(page).locator(".pg-rec-summary")).toContainText("1–84 / 84")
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
  await expect(button(desk, "Prepare recording")).toContainText("24")
  await pick(page, "Recording status", "Pickup")
  await expect(range).toContainText("1–1 / 1")
  await expect(range).toContainText("Scene 4")
  await pick(page, "Recording status", "All")
  await pick(page, "Script", "Current scene")
  await expect(range).toContainText("Scene 1")
  await button(desk, "Choose speaker").click()
  await page.getByRole("option", { name: "Ben", exact: true }).click()
  await expect(range).toContainText("1–1 / 1")
  await button(desk, "Prepare recording").click()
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
  await btn("Prepare recording").click()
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
  await expect(page.getByRole("menuitem", { name: "Update dialogue status" })).toHaveCount(0)
  await preview.press("Escape")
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
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  const btn = (name: string) => button(desk, name)
  await desk.getByRole("searchbox", { name: "Search text" }).fill("waiting 83")
  await expect(desk.locator(".pg-rec-summary")).toContainText("Scene 84")
  await btn("Prepare recording").click()
  await desk.getByLabel("Public title").fill("Beacon")
  await desk.getByLabel("Public role").fill("Operator")
  await btn("Preview sides").click()
  await desk.getByText("I have checked the content for this recipient.").click()
  const issued = page.waitForResponse(
    (r) => r.url().endsWith("/api/call") && r.request().postDataJSON()?.action === "recordingIssue",
  )
  await btn("Issue session").click()
  const { packet } = await (await issued).json()
  expect(packet.reads[0].scene).toBe(84)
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
  async function source(revision: number) {
    const { origin } = new URL(page.url())
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: {
        username: users.editor.username,
        action: "scriptScene",
        payload: { id: "watch", revision, sceneId: "scene83", position: 83 },
      },
    })
    expect(response.status()).toBe(200)
    return (await response.json()).scene.blocks[1]
  }
  const before = await source(1)
  expect(before.timing).toBeUndefined()
  await btn("Audio delivery").click()
  await page.getByRole("menuitem", { name: "Link to script" }).click()
  await button(page, "Link to script · 1").click()
  await expect(desk.locator(".wa-notice")).toContainText("Revision 2")
  const linked = await source(2)
  expect(linked.timing.audioId).toBeTruthy()
  expect(linked.meta).toEqual(before.meta)
  await btn("More actions").click()
  await page.getByRole("menuitem", { name: "Update dialogue status" }).click()
  const review = page.getByRole("dialog", { name: "Update dialogue status" })
  await expect(review.getByRole("checkbox", { name: "Still waiting 83" })).toBeChecked()
  await button(review, "Apply changes").click()
  await expect(review).toHaveCount(0)
  expect(await source(3)).toEqual({ ...linked, meta: { ...before.meta, voice: "recorded" } })
  await button(desk.locator(".rec-header"), "Close").click()
  await expect(reader(page).locator("header").first()).toContainText("Revision 3")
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
  await button(desk, "Prepare recording").click()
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
  await button(desk, "Prepare recording").click()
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
