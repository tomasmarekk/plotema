import { expect, type Page } from "@playwright/test"
import { makeProject, uid, type Project } from "../src/model"
import { blankDraft, type Draft, type Session } from "../src/recordingModel"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

async function call<T>(page: Page, action: string, payload: object): Promise<T> {
  const origin = new URL(page.url()).origin
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, username: users.editor.username, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

// Create the same saved states seen when opening an old recording plan after
// a cast edit. The issuer, session, draft and working script are independent.
async function openDraft(page: Page, unassigned = false) {
  const source = makeProject("Night Service", "Control room")
  source.characters = [
    { id: "original", name: "Ann", color: "#b091de", description: "" },
    { id: "lead", name: "Ann North", color: "#99c9a5", description: "" },
    { id: "caller", name: "Caller", color: "#7fb4da", description: "" },
  ]
  source.scenes[0].blocks = [
    { id: "question", kind: "dialogue", speaker: "caller", text: "Can you still hear us?" },
    { id: "reply", kind: "dialogue", speaker: "original", text: "Loud and clear." },
    { id: "later", kind: "dialogue", speaker: "original", text: "Keep going." },
  ]
  const saved = await call<Project>(page, "save", { project: source })
  const { id, revision } = saved
  const { plan, summary, speaker } = blankDraft("original", "", ["reply", "reply", "later"])
  plan.alias = "Night shift"
  plan.role = "Receiver"
  plan.brief = "Stay close to the microphone."
  plan.picture = "First cut"
  plan.reads[1] = {
    ...plan.reads[1],
    cueId: "question",
    direction: "Hold the pause.",
    variant: "Second",
    listener: "Control",
    sync: "timed",
    inTime: "00:00:02:06",
    outTime: "00:00:03:00",
  }
  const draftId = summary.draftId
  const draft = await call<Draft>(page, "recordingDraftSave", {
    id,
    revision,
    draftId,
    speaker,
    version: 0,
    name: "Morning pickups",
    plan,
  })
  const sessionId = uid()
  await call<Session>(page, "recordingIssue", { id, revision, sessionId, plan })
  saved.characters = saved.characters.filter((person) => person.id !== speaker)
  saved.scenes[0].blocks[1].speaker = "lead"
  saved.scenes[0].blocks[2].speaker = unassigned ? "" : "lead"
  const latest = await call<Project>(page, "save", { project: saved })
  const read = () => call<Draft>(page, "recordingDraftGet", { id, draftId })
  const issue = () => call<Session>(page, "recordingGet", { id, sessionId })
  const snapshot = await issue()
  await button(page, "Refresh projects").click()
  await button(page, latest.title).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Recording", exact: true }).click()
  const desk = page.locator(".recording-workspace")
  const choose = (name: string) => button(desk, name)
  await choose(draft.summary.name).click()
  const panel = desk.getByRole("region", { name: "Original speaker missing" })
  await expect(panel).toBeVisible()
  return { latest, draft, snapshot, read, issue, desk, choose, panel }
}

test("reassigning a missing speaker keeps every read, only saves on request and does not change issued sides", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { latest, draft, snapshot, read, issue, desk, choose, panel } = await openDraft(page)
  await expect(panel.locator("dd")).toHaveText(["3 / 3", "3 / 3"])
  await expect(choose("Save draft as")).toBeDisabled()
  await expect(choose("Preview sides")).toBeDisabled()
  const replacement = panel.getByRole("combobox", { name: "Replacement speaker" })
  await expect(replacement).toHaveValue("Ann North")
  await replacement.fill("Caller")
  await page.getByRole("option", { name: /Caller/ }).click()
  await expect(choose("Reassign speaker")).toBeDisabled()
  await expect(panel.locator("dd")).toHaveText(["0 / 3", "0 / 3"])
  await replacement.fill("Ann North")
  await page.getByRole("option", { name: /Ann North/ }).click()
  await choose("Reassign speaker").click()
  await expect(panel).toHaveCount(0)
  await expect(choose("Preview sides")).toBeEnabled()
  await expect(choose("Save draft")).toBeEnabled()
  expect(await read()).toEqual(draft)
  await choose("Sessions").click()
  await button(page.getByRole("dialog"), "Discard").click()
  await choose(draft.summary.name).click()
  await expect(panel).toBeVisible()
  await choose("Reassign speaker").click()
  await choose("Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  const rebound = await read()
  expect(rebound.plan).toEqual(draft.plan)
  expect(rebound.speaker).toBe("lead")
  expect(rebound.summary).toMatchObject({
    draftId: draft.summary.draftId,
    version: draft.summary.version + 1,
    revision: latest.revision,
  })
  expect(await issue()).toEqual(snapshot)
  expect(await call<Project>(page, "get", { id: latest.id })).toEqual(latest)
  await choose("Sessions").click()
  await choose(draft.summary.name).click()
  await expect(choose("Preview sides")).toBeEnabled()
  await choose("Preview sides").click()
  await expect(desk.locator(".rec-paper")).toContainText("Hold the pause.")
  await expect(desk.locator(".rec-paper")).toContainText("Can you still hear us?")
})

test("an unassigned line blocks recovery until explicitly removed, leaving other variants intact", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { draft, read, desk, choose, panel } = await openDraft(page, true)
  await expect(panel.locator("dd")).toHaveText(["2 / 3", "2 / 3"])
  await expect(panel).toContainText("Assign the lines to one speaker")
  await expect(choose("Reassign speaker")).toBeDisabled()
  await expect(desk.locator(".rec-read")).toHaveCount(3)
  await choose("Read details · Read 3").click()
  await expect(choose("Read 3")).toHaveAttribute("aria-current", "true")
  await choose("Remove read").click()
  await expect(panel.locator("dd")).toHaveText(["2 / 2", "2 / 2"])
  await expect(choose("Save draft")).toBeDisabled()
  expect(await read()).toEqual(draft)
  await choose("Reassign speaker").click()
  await choose("Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  expect((await read()).plan).toEqual({ ...draft.plan, reads: draft.plan.reads.slice(0, 2) })
})
