import { expect, type Page } from "@playwright/test"
import { makeProject, makeScene, uid, type Project, type Scene } from "../src/model"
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

async function setup(page: Page, mode?: "large" | "paged") {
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
  if (mode) {
    if (mode === "large") {
      for (let i = 0; i < 520; i++) {
        const s = makeScene("Transmission " + i)
        s.notes = ("Confidential directions " + i + " – sunrise 🌒 ").repeat(433)
        s.blocks[0].text = "One distant lamp " + i
        if (i === 519) {
          s.blocks = Array.from({ length: 70 }, (_, j) => ({
            id: "relay-" + j,
            text: "Étoile " + j,
            kind: "dialogue",
            speaker: "radio",
            meta: { listener: "lead", translations: { fr: { text: "Signal " + j, status: "final" } } },
          }))
        }
        project.scenes.push(s)
        project.characters.push({ id: "extra-" + i, name: "Caller " + i, color: "#456789", description: "" })
      }
      expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
    }
    await call(page, "expandScript", { id, revision, project: { ...project, revision } })
  }
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  if (mode) await button(page.locator(".pg-head"), "Characters").click()
  else {
    await page.keyboard.press("Control+g")
    await button(page.getByRole("dialog"), "Characters").click()
  }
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

test("paged consolidation previews late lines, survives lost replies and restores the original roles", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(90_000)
  await signIn(page, "editor")
  const writes: object[] = []
  const offsets: number[] = []
  let fail = true
  page.on("pageerror", (e) => {
    throw e
  })
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptCastTable") offsets.push(payload.offset)
    if (action === "scriptMergeLines" && fail) {
      fail = false
      return route.abort("failed")
    }
    if (action === "applyScriptMerge") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { before, box, next, select, session, issued, getDraft, draft } = await setup(page, "large")
  const id = before.id
  const scene = async (revision: number) =>
    (
      await call<{ scene: Scene }>(page, "scriptScene", {
        id,
        revision,
        position: 0,
        sceneId: before.scenes[0].id,
      })
    ).scene
  const desk = page.locator(".sk-catalog")
  await button(desk, "Merge characters").press("Enter")
  await expect(box.locator(".cm-primary > .cm-identity")).toContainText("Operator")
  expect(offsets).toEqual([0, 512])
  await select("lead")
  await button(box, "Keep instead · Nia Reed").click()
  await next.click()
  await box.getByRole("radiogroup", { name: "Description" }).getByText("A technician.").click()
  await box.getByRole("radiogroup", { name: "Story role" }).getByText("On the radio", { exact: true }).click()
  await next.click()
  await expect(box.locator(".cm-profile")).toContainText("June Young")
  await expect(box.locator(".cm-stats")).toContainText("Translations back in review71")
  await expect(box.locator(".cm-losses")).toContainText("A familiar voice")
  await expect(next).toBeDisabled()
  await button(box, "Listener removed · 71").click()
  await expect(box.locator(".cm-lines input")).toBeFocused()
  await button(box, "Try again").click()
  const rows = box.locator(".cm-lines article")
  await expect(rows.first()).toContainText("Operator → Nia Reed")
  await expect(rows.first().locator("dd")).toHaveText(["Operator → Nia Reed", "Nia Reed"])
  const forward = button(box, "Next page of matches")
  await expect(rows).toHaveCount(12)
  await forward.click()
  await expect(rows.first()).toContainText("Étoile 11")
  await button(box, "Previous page of matches").click()
  await expect(rows.first()).toContainText("Stand by.")
  for (let i = 1; i <= 5; i++) {
    await forward.click()
    await expect(rows.first()).toContainText("Étoile " + (i * 12 - 1))
  }
  await expect(rows.last()).toContainText("Étoile 69")
  await expect(forward).toBeDisabled()
  await box.locator(".cm-lines input").fill("etoile 69")
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText("Transmission 519")
  await expect(rows).toContainText("relay-69")
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/merge-" + browserName + ".png",
      animations: "disabled",
    })
  }
  await button(box, "Removed connections · 73").press("Enter")
  await expect(box.locator(".cm-losses h3")).toBeFocused()
  await box.getByRole("checkbox", { name: /I reviewed/ }).press("Space")
  await next.press("Enter")
  await expect(box).toHaveCount(0)
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).toMatchObject({
    id,
    revision: 2,
    keepId: "lead",
    removeIds: ["radio"],
    acknowledge: true,
  })
  expect(JSON.stringify(writes[0])).not.toContain("June Young")
  await expect(desk.locator(".sk-identity")).toContainText("Nia Reed")
  await expect(desk.locator(".sk-identity")).toContainText("Revision 3")
  const line = (await scene(3)).blocks[1]
  expect(line).toMatchObject({
    id: "b",
    speaker: "lead",
    meta: {
      voice: "pickup",
      status: "review",
      translations: { fr: { text: "Attendez.", status: "review" } },
    },
  })
  expect(line.meta?.listener).toBeFalsy()
  expect((await session()).packet).toEqual(issued.packet)
  expect((await session()).changes[issued.packet.reads[0].readId]).toContain("speaker")
  expect(await getDraft()).toEqual(draft)
  const notice = desk.locator(".script-copy-notice")
  await expect(notice).toContainText("Characters merged")
  await button(notice, "Undo").click()
  await expect(desk.locator(".sk-identity")).toContainText("Revision 4")
  await expect(desk.locator(".sk-identity")).toContainText("Operator")
  expect(await scene(4)).toEqual(before.scenes[0])
  expect((await session()).changes).toEqual(issued.changes)
  await button(desk.locator(".sk-top"), "Close").click()
  await expect(page.locator(".pg-scroll")).toContainText("Stand by.")
})

test("paged consolidation cancels without writing and cannot overwrite a concurrent cast edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, box, next, select } = await setup(page, "paged")
  const desk = page.locator(".sk-catalog")
  const merge = button(desk, "Merge characters")
  const description = desk.getByRole("textbox", { name: "Description" })
  await description.fill("Call sign")
  await merge.click()
  await button(page.getByRole("dialog").last(), "Cancel").click()
  await expect(description).toHaveValue("Call sign")
  await description.fill("Only the voice.")
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 744 })
    await expect(merge).toBeInViewport({ ratio: 0.99 })
    await expect(button(desk.locator(".sk-top"), "Close")).toBeInViewport({ ratio: 0.99 })
  }
  await merge.click()
  await select("off")
  await next.click()
  await expect(box.locator(".cm-profile")).toContainText("Engineer")
  await expect(next).toBeEnabled()
  await button(box, "Cancel").click()
  await expect(box).toHaveCount(0)
  await expect(desk.locator(".sk-identity")).toContainText("Revision 2")
  await merge.click()
  await select("off")
  await next.click()
  await expect(next).toBeEnabled()
  const id = before.id
  await call(page, "applyScriptCast", {
    id,
    revision: 2,
    cells: [{ id: "radio", column: "actor", value: "New actor" }],
  })
  await next.click()
  await expect(box.getByRole("alert")).toContainText("The project changed")
  await expect(next).toBeDisabled()
  await button(box, "Cancel").click()
  await expect(desk).toHaveCount(0)
  const after = await call(page, "compactScript", { id, revision: 3 })
  expect(after.characters.map((c) => c.id)).toEqual(before.characters.map((c) => c.id))
  expect(after.characters[1].profile?.actor).toBe("New actor")
  expect(after.scenes).toEqual(before.scenes)
})
