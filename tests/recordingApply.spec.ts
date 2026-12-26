import { expect, type Page } from "@playwright/test"
import { makeProject, uid, type Project } from "../src/model"
import { asRead, type Session } from "../src/recordingModel"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

const tab = (page: Page, name: string) =>
  page.locator(".workbench-bar").getByRole("tab", { name, exact: true })
const desk = (page: Page) => page.locator(".recording-workspace")
const updateMenu = (page: Page) => page.getByRole("menuitem", { name: "Update dialogue status", exact: true })

async function call<T>(page: Page, action: string, payload: object): Promise<T> {
  const origin = new URL(page.url()).origin
  const result = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(result.status(), action).toBe(200)
  return result.json()
}

const lines = {
  ready: "The last train left at six.",
  pickup: "Which platform?",
  later: "Leave the key on the desk.",
  incomplete: "Someone is still waiting.",
  revised: "Try the signal box.",
  unchanged: "We have another hour.",
}

async function screenplay(page: Page) {
  const project = makeProject("Night Service", "The station")
  project.characters = [{ id: "agent", name: "Agent", description: "", color: "#7fb4da" }]
  project.scenes[0].blocks = Object.entries(lines).map(([id, text]) => ({
    id,
    text,
    speaker: "agent",
    kind: "dialogue",
    meta: {
      voice: id === "unchanged" ? "recorded" : "pending",
      status: "final",
      direction: "Under your breath.",
      translations:
        id === "ready" ? { es: { status: "final", text: "El último tren salió a las seis." } } : undefined,
    },
  }))
  return call<Project>(page, "save", { project })
}

// Use real session and take records so applying decisions exercises the same
// project and session version checks as a studio with several open tabs.
async function issue(
  page: Page,
  project: Project,
  decisions: [keyof typeof lines, "chosen" | "pickup" | "pending"][],
  locale = "",
) {
  const { id, revision } = project
  const sessionId = uid()
  const reads = decisions.map(([lineId], i) => ({
    ...asRead(lineId),
    variant: decisions[i - 1]?.[0] === lineId ? "Alternate" : "",
  }))
  const plan = {
    alias: locale ? "Spanish" : "Original",
    role: "Agent",
    brief: "",
    locale,
    picture: "",
    fps: 24,
    reads,
  }
  let session = await call<Session>(page, "recordingIssue", { id, revision, sessionId, plan })
  for (const [i, [, decision]] of decisions.entries()) {
    const log = async (change: object) => {
      session = await call<Session>(page, "recordingLog", {
        id,
        sessionId,
        version: session.summary.version,
        readId: reads[i].readId,
        ...change,
      })
    }
    if (decision === "pickup") await log({ action: "pickup", reason: "A passing truck" })
    if (decision === "chosen") {
      const takeId = uid()
      await log({ action: "take", takeId, actual: "Different recorded wording.", note: "" })
      await log({ action: "choose", takeId })
    }
  }
  return session
}

async function open(page: Page, alias: string) {
  await button(page, "Refresh projects").click()
  await button(page, "Night Service").click()
  await tab(page, "Recording").click()
  await button(desk(page), alias + " · Agent").click()
}

async function review(page: Page) {
  await button(desk(page), "More actions").click()
  await updateMenu(page).click()
  return page.getByRole("dialog", { name: "Update dialogue status" })
}

test("apply selected recording outcomes as a single undoable status edit", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const original = await screenplay(page)
  const issued = await issue(page, original, [
    ["ready", "chosen"],
    ["ready", "chosen"],
    ["pickup", "pickup"],
    ["pickup", "pending"],
    ["later", "chosen"],
    ["incomplete", "chosen"],
    ["incomplete", "pending"],
    ["revised", "pickup"],
    ["unchanged", "chosen"],
  ])
  original.scenes[0].blocks.find((line) => line.id === "revised")!.text = "Try the ticket office."
  const before = await call<Project>(page, "save", { project: original })
  const read = () => call<Project>(page, "get", { id: before.id })
  await open(page, "Original")
  const dialog = await review(page)
  await expect(dialog.getByRole("checkbox")).toHaveCount(4) // Select all and three eligible lines.
  for (const name of [lines.ready, lines.pickup, lines.later])
    await expect(dialog.getByRole("checkbox", { name, exact: true })).toBeChecked()
  const all = dialog.getByRole("checkbox", { name: "Select all results", exact: true })
  await all.press("Space")
  await expect(button(dialog, "Apply changes")).toBeDisabled()
  await all.press("Space")
  const held = dialog.getByRole("checkbox", { name: lines.later, exact: true })
  await held.press("Space")
  await expect(held).not.toBeChecked()
  if (process.env.PLOTEMA_RECORDING_SHOTS)
    await page.screenshot({ path: "target/recording-apply.png", animations: "disabled" })
  const requests: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "recordingApply") return route.continue()
    requests.push(payload.requestId)
    if (requests.length > 1) return route.continue()
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort("failed")
  })
  await button(dialog, "Apply changes").click()
  await expect(dialog).toHaveCount(0)
  expect(requests[0]).toBeTruthy()
  expect(requests).toEqual([requests[0], requests[0]])

  const expected = structuredClone(before.scenes)
  expected[0].blocks[0].meta!.voice = "recorded"
  expected[0].blocks[1].meta!.voice = "pickup"
  const saved = await read()
  expect(saved.revision).toBe(before.revision + 1)
  expect(saved.scenes).toEqual(expected)

  await tab(page, "Dialogue").click()
  const grid = page.locator(".production-grid:not(.pg-compact)")
  await expect(grid.locator(".pg-col-voice .pg-state")).toHaveText([
    "Recorded",
    "Pickup",
    "Pending",
    "Pending",
    "Pending",
    "Recorded",
  ])
  await expect(grid.locator(".pg-text").first()).toHaveText(lines.ready)
  await tab(page, "Script").click()
  await page.keyboard.press("Control+z")
  await expect.poll(async () => (await read()).revision).toBe(saved.revision + 1)
  expect((await read()).scenes).toEqual(before.scenes)
  const current = await call<Session>(page, "recordingGet", {
    id: before.id,
    sessionId: issued.summary.sessionId,
  })
  expect(current.logs).toEqual(issued.logs)
  expect(current.packet).toEqual(issued.packet)
})

test("undo and redo an explicit pickup for a translated recording", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await screenplay(page)
  p.scenes[0].blocks[0].meta!.voiceTracks = { es: { voice: "recorded" } }
  const original = await call<Project>(page, "save", { project: p })
  await issue(page, original, [["ready", "pickup"]], "es")
  await open(page, "Spanish")
  const dialog = await review(page)
  await button(dialog, "Apply changes").click()
  await expect(dialog).toHaveCount(0)
  const read = () => call<Project>(page, "get", { id: original.id })
  const check = async (step: number, voice: string) => {
    await expect.poll(async () => (await read()).revision).toBe(original.revision + step)
    const line = (await read()).scenes[0].blocks[0]
    expect(line.meta).toEqual({ ...original.scenes[0].blocks[0].meta, voiceTracks: { es: { voice } } })
  }
  await check(1, "pickup")
  await tab(page, "Script").click()
  await page.keyboard.press("Control+z")
  await check(2, "recorded")
  await page.keyboard.press("Control+Shift+z")
  await check(3, "pickup")
})

test("translated status review leaves the source alone and stale take decisions cannot edit dialogue", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await screenplay(page)
  await issue(page, original, [["ready", "chosen"]], "es")
  await issue(page, original, [["ready", "chosen"]])
  await open(page, "Spanish")
  await button(desk(page), "More actions").click()
  await expect(page.getByRole("menuitem", { name: "Take log CSV" })).toBeVisible()
  await updateMenu(page).click()
  const translation = page.getByRole("dialog", { name: "Update dialogue status" })
  await expect(translation).toContainText("Language · es")
  await expect(translation.getByRole("checkbox", { name: "El último tren salió a las seis." })).toBeChecked()
  await expect(translation).not.toContainText(lines.ready)
  await button(translation, "Cancel").click()
  expect(await call<Project>(page, "get", { id: original.id })).toEqual(original)
  await button(desk(page), "Sessions").click()
  await button(desk(page), "Original · Agent").click()
  const dialog = await review(page)
  await expect(dialog.getByRole("checkbox", { name: lines.ready, exact: true })).toBeChecked()
  const other = await page.context().newPage()
  try {
    await other.goto(page.url())
    await open(other, "Original")
    await desk(other).getByLabel("Pickup reason").fill("A clipped syllable")
    await button(desk(other), "Request pickup").click()
    await expect(button(desk(other), "Clear pickup")).toBeVisible()
    await page.bringToFront()
    const submission = page.waitForResponse(
      (r) => r.url().endsWith("/api/call") && r.request().postDataJSON().action === "recordingApply",
    )
    await button(dialog, "Apply changes").click()
    expect((await submission).status()).toBe(409)
    await expect(dialog.getByRole("alert")).toContainText(
      "The script or session changed elsewhere. No statuses were applied.",
    )
    await expect(button(dialog, "Apply changes")).toBeDisabled()
    expect(await call<Project>(page, "get", { id: original.id })).toEqual(original)
    await button(dialog, "Cancel").click()
    const renewed = await review(page)
    await expect(renewed.getByText("Pickup", { exact: true })).toBeVisible()
  } finally {
    await other.close()
  }
})
