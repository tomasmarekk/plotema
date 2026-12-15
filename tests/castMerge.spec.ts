import { expect, type Page } from "@playwright/test"
import { makeProject, uid, type Project } from "../src/model"
import { blankDraft, type Draft, type Session } from "../src/recordingModel"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 910 },
})

async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const origin = new URL(page.url()).origin
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, username: users.editor.username, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function setup(page: Page) {
  const project = makeProject("The relay", "Switchboard")
  project.characters = [
    {
      id: "lead",
      name: "Nia Reed",
      description: "A technician.",
      color: "#5b8ee4",
      profile: { role: "Lead", aliases: "Operator" },
    },
    {
      id: "radio",
      name: "Operator",
      description: "Only the voice.",
      color: "#62c7be",
      profile: { role: "On the radio", actor: "June Young" },
    },
    {
      id: "off",
      name: "Nia Reed (O.S.)",
      description: "",
      color: "#bc8eed",
      profile: { occupation: "Engineer" },
    },
    { id: "crew", name: "Guard", description: "", color: "#e57c85" },
  ]
  project.scenes[0].blocks = [
    { id: "a", text: "Operator walks in.", kind: "action", speaker: "" },
    {
      id: "b",
      text: "Stand by.",
      kind: "dialogue",
      speaker: "radio",
      meta: {
        listener: "lead",
        voice: "recorded",
        status: "final",
        translations: { fr: { text: "Attendez.", status: "final" } },
      },
    },
    { id: "c", text: "Can you hear me?", kind: "dialogue", speaker: "off", meta: { listener: "crew" } },
    { id: "d", text: "Go ahead.", kind: "dialogue", speaker: "crew", meta: { listener: "off" } },
  ]
  project.scenes[0].castIds = ["off", "crew", "lead"]
  project.relationships = [
    {
      id: "both",
      from: "lead",
      to: "radio",
      label: "Double",
      description: "Unconfirmed",
      turns: [{ id: "turn", label: "Discovery", description: "A familiar voice" }],
    },
  ]
  const before = await call(page, "save", { project })
  const { id, revision } = before
  const { plan, summary, speaker } = blankDraft("radio", "", ["b"])
  plan.alias = "The relay"
  plan.role = "Control"
  plan.reads[0].direction = "Almost inaudible."
  const draftRef = { id, draftId: summary.draftId }
  const draft = await call<Draft>(page, "recordingDraftSave", {
    ...draftRef,
    revision,
    version: 0,
    name: "Morning",
    plan,
    speaker,
  })
  const sessionRef = { id, sessionId: uid() }
  const issued = await call<Session>(page, "recordingIssue", { ...sessionRef, revision, plan })
  const session = () => call<Session>(page, "recordingGet", sessionRef)
  const getDraft = () => call<Draft>(page, "recordingDraftGet", draftRef)
  const read = () => call(page, "get", { id })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Characters").click()
  const box = page.locator(".cm-dialog"),
    start = () => page.locator(".cm-open").click()
  const select = (name: string) =>
    box.locator(".cm-option").filter({ hasText: name }).locator(".checkbox__content").click()
  const next = box.locator(".cm-next")
  return { before, box, start, next, select, read, session, issued, getDraft, draft }
}

test("resolve two imported roles, inspect losses, merge and undo all related changes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, box, start, next, select, read, session, issued, getDraft, draft } = await setup(page)
  await start()
  await expect(next).toBeDisabled()
  await expect(box.locator(".cm-option").first()).toContainText("Shared name or alias")
  await select("June Young")
  await select("off")
  await button(box, "Keep instead · Operator").click()
  await expect(box.locator(".cm-primary > .cm-identity")).toContainText("Operator")
  await button(box, "Keep instead · Nia Reed").click()
  await next.click()
  await expect(box.locator(".cm-field")).toHaveCount(2)
  await expect(next).toBeDisabled()
  await box.getByRole("radiogroup", { name: "Description" }).getByText("A technician.").click()
  await expect(next).toBeDisabled()
  await box.getByRole("radiogroup", { name: "Story role" }).getByText("On the radio", { exact: true }).click()
  await next.click()
  await expect(box.locator(".cm-profile")).toContainText("On the radio")
  await expect(box.locator(".cm-loss")).toHaveCount(3)
  await expect(box.locator(".cm-stats")).toContainText("New pickups")
  await expect(next).toBeDisabled()
  await box.getByRole("tab", { name: "Affected lines · 3" }).click()
  await expect(box.locator(".cm-lines article")).toHaveCount(3)
  await box.locator(".cm-lines input").fill("stand")
  await expect(box.locator(".cm-lines article")).toHaveCount(1)
  await box.getByRole("tab", { name: "Affected records" }).click()
  await box.locator(".cm-ack").click()
  await button(box, "Back").click()
  await expect(next).toBeEnabled()
  await next.click()
  await expect(next).toBeDisabled()
  expect(await read()).toEqual(before)
  await box.locator(".cm-ack").click()
  await next.click()
  await expect(box).toHaveCount(0)
  const saved = await read()
  expect(saved.revision).toBe(before.revision + 1)
  expect(saved.characters.map((c) => c.id)).toEqual(["lead", "crew"])
  expect(saved.characters[0]).toMatchObject({
    name: "Nia Reed",
    description: "A technician.",
    profile: { role: "On the radio", actor: "June Young", occupation: "Engineer" },
  })
  const [a, b, c, d] = saved.scenes[0].blocks
  expect(a).toEqual(before.scenes[0].blocks[0])
  expect(b).toMatchObject({
    id: "b",
    speaker: "lead",
    meta: {
      voice: "pickup",
      status: "review",
      translations: { fr: { text: "Attendez.", status: "review" } },
    },
  })
  expect(b.meta?.listener).toBeFalsy()
  expect(c.speaker).toBe("lead")
  expect(d.meta?.listener).toBe("lead")
  expect(saved.scenes[0].castIds).toEqual(["crew", "lead"])
  expect((await session()).packet).toEqual(issued.packet)
  expect((await session()).changes[issued.packet.reads[0].readId]).toContain("speaker")
  expect(await getDraft()).toEqual(draft)
  await button(page.locator(".cm-done"), "Undo").click()
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(saved.revision + 1)
  const restored = await read()
  expect(restored).toEqual({ ...before, revision: restored.revision, updatedAt: restored.updatedAt })
  expect((await session()).changes).toEqual(issued.changes)
  await page.keyboard.press("Control+Shift+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(restored.revision + 1)
  const redone = await read()
  expect(redone).toEqual({ ...saved, revision: redone.revision, updatedAt: redone.updatedAt })
  await page.reload()
  await button(page, before.title).click()
  await page.locator(".scene-title").waitFor()
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Recording").click()
  const desk = page.locator(".recording-workspace")
  await button(desk, "Morning").click()
  await expect(desk.getByRole("combobox", { name: "Replacement speaker" })).toHaveValue("Nia Reed")
  await button(desk, "Reassign speaker").click()
  await button(desk, "Save draft").click()
  await expect.poll(async () => (await getDraft()).speaker).toBe("lead")
  expect((await getDraft()).plan).toEqual(draft.plan)
  expect((await session()).packet).toEqual(issued.packet)
})

test("find duplicate groups from the breakdown on a small screen and cancel a clean merge", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { box, start, next, select, read, before } = await setup(page)
  await button(page, "Cast breakdown").click()
  await page.setViewportSize({ width: 390, height: 744 })
  await start()
  await expect(box.locator(".cm-start")).toHaveCount(3)
  await box.locator(".cm-start").filter({ hasText: "lead" }).first().click()
  await box.getByRole("textbox", { name: "Search names, aliases, actors or IDs" }).fill("off")
  await select("off")
  await next.click()
  await expect(box.locator(".cm-profile")).toContainText("Engineer")
  await expect(next).toBeEnabled()
  await button(box, "Cancel").click()
  await expect(box).toHaveCount(0)
  expect(await read()).toEqual(before)
})

test("the merge undo shortcut disappears as soon as the user starts a new edit", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { start, next, select } = await setup(page)
  await start()
  await select("off")
  await next.click()
  await expect(page.locator(".cm-review")).toBeVisible()
  await next.click()
  await expect(page.locator(".cm-done")).toBeVisible()
  await page.locator("input.cast-name").fill("Nia")
  await expect(page.locator(".cm-done")).toHaveCount(0)
})

test("a stale cast preview cannot replace another editor's changes", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { box, start, next, select, read, before } = await setup(page)
  await start()
  await select("off")
  await next.click()
  await expect(box.locator(".cm-review")).toBeVisible()
  const newer = await call(page, "save", { project: { ...before, title: "A colleague revised the title" } })
  await next.click()
  await expect(box.getByRole("alert")).toContainText("The project changed")
  await expect(next).toBeDisabled()
  expect(await read()).toEqual(newer)
})
