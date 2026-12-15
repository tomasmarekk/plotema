import { expect, type Page } from "@playwright/test"
import { randomUUID } from "node:crypto"
import { example } from "../src/example"
import type { Project } from "../src/model"
import type { ReviewList } from "../src/reviewModel"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

const source = "Fog swallows the windows."
const proposal = "veils"
const ref = (p: Project) => ({ id: p.id })
const line = (page: Page) => page.locator(".manuscript textarea[id^='b-']").first()

async function call<T>(page: Page, actor: keyof typeof users, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users[actor].username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function prepare(editor: Page, actor: "successor" | "reviewer") {
  const project = example()
  project.scenes[0].blocks[0].text = source
  const saved = await call<Project>(editor, "editor", "save", { project })
  const access = await call<{ owner: string; version: number }>(editor, "editor", "projectAccess", ref(saved))
  await call(editor, "editor", "updateProjectAccess", {
    ...ref(saved),
    owner: access.owner,
    version: access.version,
    members: [{ username: users[actor].username, access: users[actor].role }],
  })
  await button(editor, "Refresh projects").click()
  await button(editor, saved.title).click()
  await expect(line(editor)).toHaveValue(source)
  return saved
}

async function openSuggestion(editor: Page, peer: Page, actor: "successor" | "reviewer", project: Project) {
  const scene = project.scenes[0]
  const start = source.indexOf("swallows")
  const { threadId } = await call<{ threadId: number }>(peer, actor, "reviewCreate", {
    ...ref(project),
    requestId: randomUUID(),
    anchor: {
      revision: project.revision,
      sceneId: scene.id,
      kind: "block",
      targetId: scene.blocks[0].id,
      start,
      end: start + "swallows".length,
    },
    body: "Keep some light visible.",
    priority: "normal",
    suggestion: proposal,
  })
  await editor.bringToFront()
  await button(editor, "Comments").click()
  const panel = editor.locator(".review-panel")
  await button(panel, "Refresh comments").click()
  const card = panel.locator(".note-card").filter({ hasText: users[actor].displayName })
  await card.click()
  await expect(panel.locator(".sg-diff").filter({ hasText: proposal }).first()).toBeVisible()
  await button(panel, "Review edit").click()
  const dialog = editor.getByRole("dialog")
  const accept = button(dialog, "Accept edit")
  await expect(accept).toBeEnabled()
  return { panel, dialog, accept, threadId }
}

async function thread(editor: Page, project: Project) {
  const list = await call<ReviewList>(editor, "editor", "reviewList", ref(project))
  expect(list.threads).toHaveLength(1)
  return list.threads![0]
}

test("a remote rewrite blocks an open suggestion, then reload and decline keep the revised script", async ({
  page: editor,
  signIn,
  browser,
}) => {
  await signIn(editor, "editor")
  const project = await prepare(editor, "successor")
  const peer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    const { panel, dialog, accept } = await openSuggestion(editor, peer, "successor", project)
    // Keep the selected words at exactly the same offsets in a different sentence.
    const remote = await call<Project>(peer, "successor", "get", ref(project))
    const changed = "Fog swallows the last light on the pier."
    remote.scenes[0].blocks[0].text = changed
    const saved = await call<Project>(peer, "successor", "save", { project: remote })
    expect(saved.revision).toBe(project.revision + 1)

    // The modal stays open through the real review polling cycle.
    await expect(accept).toBeDisabled({ timeout: 12_000 })
    await expect(dialog).toContainText(/This suggestion no longer matches|The source changed/)
    await button(dialog, "Cancel").click()
    await expect(line(editor)).toHaveValue(source)
    await button(panel, "Load latest script").click()
    await expect(dialog).toContainText("Loading a newer revision clears your local undo history.")
    await button(dialog, "Load latest script").click()
    await expect(line(editor)).toHaveValue(changed)
    await expect(button(panel, "Review edit")).toBeDisabled()
    await expect(panel).toContainText(changed)
    await button(panel, "Decline").click()
    await expect(dialog).toContainText("This closes the discussion and keeps the script unchanged.")
    await button(dialog, "Decline").click()
    await expect(dialog).toHaveCount(0)
    const decided = await thread(editor, project)
    expect(decided).toMatchObject({
      resolved: true,
      anchor: { text: source, revision: project.revision },
      suggestion: { text: proposal, status: "declined" },
    })
    expect(decided.events.at(-1)).toMatchObject({ action: "decline", authorId: users.editor.username })
    expect(await call(editor, "editor", "get", ref(project))).toEqual(saved)
  } finally {
    await peer.close()
  }
})

test("a newer reviewer reply requires a fresh decision even when the script revision is unchanged", async ({
  page: editor,
  signIn,
  browser,
}) => {
  await signIn(editor, "editor")
  const project = await prepare(editor, "reviewer")
  const reviewer = await browser.newPage()
  try {
    await signIn(reviewer, "reviewer")
    const { panel, dialog, accept, threadId } = await openSuggestion(editor, reviewer, "reviewer", project)
    const body = "The lamp still needs to shine through the fog."
    await call(reviewer, "reviewer", "reviewReply", {
      ...ref(project),
      threadId,
      requestId: randomUUID(),
      body,
    })
    await expect(accept).toBeDisabled({ timeout: 12_000 })
    await expect(dialog).toContainText(/This suggestion no longer matches|The source changed/)
    await button(dialog, "Cancel").click()
    await expect(panel).toContainText(body)
    expect(await call(editor, "editor", "get", ref(project))).toEqual(project)
    expect(await thread(editor, project)).toMatchObject({
      version: 2,
      resolved: false,
      suggestion: { status: "pending" },
    })

    await button(panel, "Review edit").click()
    await expect(accept).toBeEnabled()
    await accept.click()
    await expect(dialog).toHaveCount(0)
    await expect(line(editor)).toHaveValue("Fog veils the windows.")
    const current = await call<Project>(editor, "editor", "get", ref(project))
    expect(current.revision).toBe(project.revision + 1)
    expect(current.scenes[0].blocks[0].text).toBe("Fog veils the windows.")
    const decided = await thread(editor, project)
    expect(decided).toMatchObject({
      version: 3,
      resolved: true,
      suggestion: { text: proposal, status: "accepted", revision: current.revision },
    })
    expect(decided.events.map((event) => [event.action, event.authorId])).toEqual([
      ["create", users.reviewer.username],
      ["reply", users.reviewer.username],
      ["accept", users.editor.username],
    ])
    expect(decided.events[1].body).toBe(body)
  } finally {
    await reviewer.close()
  }
})
