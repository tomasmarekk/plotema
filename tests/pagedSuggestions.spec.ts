import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
import type { ReviewList } from "../src/reviewModel"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })
const panel = (page: Page) => page.locator(".review-panel")
const dialog = (page: Page) => page.getByRole("dialog").last()

async function api<T>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.editor.username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function setup(page: Page) {
  const project = makeProject("The storm lantern", "Inside the tower")
  const [scene] = project.scenes
  const exit = makeScene("Footpath")
  project.scenes.push(exit)
  project.characters = [{ id: "keeper", name: "Rin", color: "#3198de", description: "" }]
  const line = makeBlock("dialogue", "Wait 🌒 for the red light.", "keeper")
  line.meta = {
    voice: "recorded",
    status: "final",
    translations: { fr: { text: "Attends.", status: "final" } },
  }
  scene.blocks = [line]
  scene.choices = [makeChoice(exit.id, "Leave the lantern")]
  const saved = await api<Project>(page, "save", { project })
  const { id } = saved
  await api(page, "updateProjectAccess", {
    id,
    version: 1,
    owner: users.editor.username,
    members: [{ username: users.reviewer.username, access: "reviewer" }],
  })
  await api(page, "assignScenes", {
    id,
    revision: 1,
    edit: { scenes: [{ id: scene.id, version: 0 }], writer: "@alex", brief: "Keep the tides in sync." },
  })
  const at = line.text.indexOf("red")
  await api(page, "reviewCreate", {
    id,
    requestId: crypto.randomUUID(),
    priority: "normal",
    suggestion: "white",
    body: "Match the lens.",
    anchor: { revision: 1, sceneId: scene.id, targetId: line.id, kind: "block", start: at, end: at + 3 },
  })
  return saved
}

async function open(page: Page, project: Project) {
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page, "Comments").click()
  await expect(panel(page).locator(".note-card").first()).toBeVisible()
}

async function preview(page: Page) {
  await button(panel(page), "Review suggestions").click()
  const desk = dialog(page)
  await desk.getByRole("button", { name: /^Select non-overlapping edits/ }).click()
  await button(desk, "Preview selection").click()
  await expect(desk.locator(".sgb-report").first()).toBeVisible()
  return desk
}

async function suggestOpening(peer: Page, project: Project) {
  await button(peer, project.title).click()
  await button(peer, "Comments").click()
  const line = peer.locator('[data-review-text="' + project.scenes[0].blocks[0].id + '"]')
  await expect(line).toContainText("Wait")
  await peer.locator(".reviewer-page").focus()
  await line.evaluate((el) => {
    const first = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!
    const range = document.createRange()
    range.setStart(first, 0)
    range.setEnd(first, 4)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
  })
  await peer.keyboard.press("Control+Alt+m")
  await button(dialog(peer), "Suggest an edit").click()
  const text = dialog(peer).getByLabel("Proposed wording", { exact: true })
  await expect(text).toHaveValue("Wait")
  await text.fill("Watch")
  await button(dialog(peer), "Send suggestion").click()
  await expect(panel(peer).locator(".sg-pending")).toBeVisible()
  await expect(button(panel(peer), "Review edit")).toHaveCount(0)
  await expect(button(panel(peer), "Decline")).toHaveCount(0)
}

test("a reviewer proposes a quote after growth and an editor accepts both revisions of the same line together", async ({
  page,
  browser,
  signIn,
  browserName,
}) => {
  test.setTimeout(95000)
  await signIn(page, "editor")
  const project = await setup(page)
  const { id } = project
  const scene = project.scenes[0]
  let seed = 942
  for (let i = 0; i < 465; i++) {
    const extra = makeScene("Log " + i)
    extra.notes = Array.from({ length: 1650 }, () => {
      seed = (seed * 48271) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 潮"
    }).join("")
    project.scenes.push(extra)
  }
  expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
  await api(page, "expandScript", { id, revision: 1, project })
  const peer = await browser.newPage({ viewport: { width: 1360, height: 850 } })
  const reads: string[] = [],
    attempts: object[] = [],
    errors: string[] = []
  try {
    await signIn(peer, "reviewer")
    for (const window of [page, peer]) {
      window.on("pageerror", (e) => errors.push(e.message))
      window.on("request", (r) => {
        if (r.url().endsWith("/api/call")) reads.push(r.postDataJSON().action)
      })
    }
    await suggestOpening(peer, project)
    await page.bringToFront()
    await open(page, project)
    await expect(panel(page).locator(".note-card")).toHaveCount(2)
    const desk = await preview(page)
    await expect(desk.locator(".sgb-report")).toHaveCount(1)
    const expected = "Watch 🌒 for the white light."
    await expect(desk.locator(".sgb-report .sg-diff p").last()).toHaveText(expected)
    await expect(desk.locator(".rev-approvals")).toContainText("Recorded → Pickup")
    await expect(desk.locator(".rev-approvals")).toContainText("fr → In review")
    await expect(desk).toContainText("Restoring an earlier revision")
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/batch-" + browserName + ".png",
        animations: "disabled",
      })
    await page.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      if (action === "reviewUpdate" && payload.action === "acceptBatch") {
        attempts.push(payload)
        if (attempts.length === 1) {
          const applied = await route.fetch()
          expect(applied.ok()).toBe(true)
          const data = await applied.json()
          expect(data.paged.revision).toBe(3)
          expect(data.project).toBeUndefined()
          return route.abort("failed")
        }
      }
      await route.continue()
    })
    await button(desk, "Accept selection").click()
    await expect(page.locator(".reviewer-version")).toContainText("Revision 3")
    await expect(page.locator(".reviewer-page")).toContainText(expected)
    expect(attempts).toHaveLength(2)
    expect(attempts[1]).toEqual(attempts[0])
    await button(page, "Read script").click()
    await expect(page.locator(".read-chapter")).toContainText(expected)
    const discussion = async () =>
      (await api<ReviewList>(page, "reviewList", { id, sceneId: scene.id })).threads!
    const threads = await discussion()
    expect(threads).toHaveLength(2)
    for (const thread of threads) {
      expect(thread.suggestion).toMatchObject({ status: "accepted", revision: 3 })
      expect(thread.events).toHaveLength(2)
      expect(thread.events.at(-1)?.authorId).toBe(users.editor.username)
    }
    expect(threads.some((t) => t.events[0].authorId === users.reviewer.username)).toBe(true)
    const brief = await api<{ assignment: { writer: string; version: number } }>(page, "sceneBrief", {
      id,
      revision: 3,
      sceneId: scene.id,
    })
    expect(brief.assignment).toMatchObject({ writer: "@alex", version: 1 })
    expect(reads).not.toContain("get")
    expect(reads).not.toContain("openProject")
    await api(page, "restoreScriptRevision", { id, revision: 3, fromRevision: 1 })
    const full = await api<Project>(page, "compactScript", { id, revision: 4 })
    expect(full.id).toBe(id)
    expect(full.scenes[0]).toEqual(scene)
    expect(await discussion()).toEqual(threads)
    expect(errors).toEqual([])
  } finally {
    await peer.close()
  }
})

test("an assigned editor recovers after an outage and revocation without replacing an accepted review", async ({
  page, browser, signIn,
}) => {
  await signIn(page, "editor")
  const project = await setup(page)
  const { id, scenes: [opening, exit] } = project
  await api(page, "expandScript", { id, revision: 1 })
  async function share(allow: boolean) {
    const { version } = await api<{ version: number }>(page, "projectAccess", { id })
    const members = [{ username: users.reviewer.username, access: "reviewer" }]
    if (allow) members.push({ username: users.successor.username, access: "editor" })
    await api(page, "updateProjectAccess", { id, version, owner: users.editor.username, members })
  }
  await share(true)
  const brief = "Describe the shore."
  await api(page, "assignScenes", {
    id, revision: 2, edit: { scenes: [{ id: exit.id, version: 0 }], writer: "@noa", brief },
  })
  const writer = await browser.newPage()
  const reviewer = await browser.newPage()
  try {
    await signIn(reviewer, "reviewer")
    await suggestOpening(reviewer, project)
    await signIn(writer, "successor")
    await button(writer, "Writing inbox").click()
    await expect(writer.locator(".ib-entry")).toContainText(exit.title)
    await button(writer, "Open in script").click()
    await button(writer, "Edit scene").click()
    const scene = writer.getByRole("dialog", { name: "Edit scene", exact: true })
    await expect(scene.locator(".sb-brief")).toContainText(brief)
    const line = scene.getByLabel("Action 1", { exact: true })
    const mine = "A wave crosses the path."
    await line.fill(mine)
    let offline = true
    await writer.route("**/api/call", (route) =>
      offline && route.request().postDataJSON().action === "saveScriptScene" ? route.abort() : route.continue())
    await button(scene, "Save").click()
    await expect(scene.getByRole("alert")).toContainText("This save didn’t reach the project")
    await expect(line).toHaveValue(mine)

    await open(page, project)
    const desk = await preview(page)
    await button(desk, "Accept selection").click()
    const accepted = "Watch 🌒 for the white light."
    await expect(page.locator(".reviewer-page")).toContainText(accepted)
    await share(false)
    offline = false
    const denied = writer.waitForResponse((response) =>
      response.url().endsWith("/api/call") && response.request().postDataJSON().action === "saveScriptScene")
    await button(scene, "Save").click()
    expect((await denied).status()).toBe(403)
    await expect(scene).toHaveCount(0)
    const file = writer.waitForEvent("download")
    await button(writer, "Download draft").click()
    const local = await readFile(await (await file).path(), "utf8")
    expect(JSON.parse(local)).toMatchObject({
      id, sceneId: exit.id, revision: 2, changes: [{ id: exit.blocks[0].id, line: 1, text: mine }],
    })
    expect(local).not.toMatch(/shore|lantern|light|Attends/)
    const ref = { id, position: 1, sceneId: exit.id }
    expect(await api(page, "scriptScene", { ...ref, revision: 3 })).toMatchObject({ scene: exit })

    await share(true)
    await button(writer, "Edit scene").click()
    await expect(line).toHaveValue(mine)
    await button(scene, "Save").click()
    const merge = writer.getByRole("dialog", { name: "Merge changes", exact: true })
    await expect(merge).toContainText("Revision 3")
    await button(merge, "Keep editing").click()
    await expect(line).toHaveValue(mine)
    await button(scene, "Save").click()
    await expect(scene.getByText("Revision 4", { exact: true })).toBeVisible()
    await button(scene, "Read script").click()
    await expect(writer.locator(".read-chapter")).toContainText(mine)
    expect(await api(page, "sceneBrief", { id, sceneId: exit.id, revision: 4 })).toMatchObject({
      assignment: { writer: "@noa", brief, version: 1 },
    })
    expect(await api(page, "scriptScene", { ...ref, revision: 4 })).toMatchObject({
      scene: { blocks: [{ ...exit.blocks[0], text: mine }] },
    })
    expect(await api(page, "scriptScene", { id, position: 0, sceneId: opening.id, revision: 4 })).toMatchObject({
      scene: { blocks: [{ id: opening.blocks[0].id, text: accepted, meta: { voice: "pickup" } }] },
    })
    const { threads } = await api<ReviewList>(page, "reviewList", { id, sceneId: opening.id })
    const suggestion = threads!.find((t) => t.events[0].authorId === users.reviewer.username)
    expect(suggestion?.suggestion).toMatchObject({ status: "accepted", revision: 3 })
    expect(suggestion?.events.at(-1)?.authorId).toBe(users.editor.username)
  } finally {
    await Promise.all([reviewer.close(), writer.close()])
  }
})

test("an intervening reply invalidates a paged preview before a single suggestion can be accepted", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await setup(page)
  const { id } = project
  await api(page, "expandScript", { id, revision: 1 })
  await open(page, project)
  const desk = await preview(page)
  await api(page, "reviewReply", { id, threadId: 1, requestId: crypto.randomUUID(), body: "One moment." })
  const apply = button(desk, "Accept selection")
  if (await apply.isEnabled()) await apply.click()
  await expect(desk.locator(".sgb-notice")).toContainText("no longer matches")
  await expect(apply).toBeDisabled()
  await button(desk, "Back").click()
  await button(desk, "Close").click()
  await panel(page).locator(".note-card").click()
  await expect(panel(page)).toContainText("One moment.")
  await button(panel(page), "Review edit").click()
  await expect(dialog(page)).toContainText("Restoring an earlier revision")
  await button(dialog(page), "Accept edit").click()
  await expect(panel(page).locator(".sg-accepted")).toContainText("Revision 3")
  await expect(page.locator(".reviewer-page")).toContainText("white light")
  await button(page, "Read script").click()
  await expect(page.locator(".read-chapter")).toContainText("white light")
})

async function openDirectory(page: Page, project: Project) {
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Comments", exact: true }).click()
  const directory = page.locator(".pg-directory")
  await expect(directory.locator(".pg-threads")).toBeVisible()
  return directory
}

test("review proposals across comment pages and scenes after a concurrent edit without losing the assignment", async ({
  page,
  browser,
  signIn,
  browserName,
}) => {
  test.setTimeout(110000)
  await signIn(page, "editor")
  const project = await setup(page)
  const { id } = project
  const access = await api(page, "projectAccess", { id })
  const first = project.scenes[0]
  const notes = []
  let seed = 976
  for (let i = 2; i < 526; i++) {
    const scene = makeScene("Log " + i)
    if (i < 482) {
      scene.notes = Array.from({ length: 1550 }, () => {
        seed = (seed * 48271) % 2147483647
        return seed.toString(16).padStart(8, "0") + " 潮"
      }).join("")
      notes.push({ id: scene.id, before: scene.notes, after: "" })
    }
    project.scenes.push(scene)
  }
  const last = project.scenes.at(-1)!
  last.blocks = [makeBlock("action", "A distant horn sounds."), makeBlock("action", "Do not change this.")]
  expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
  await api(page, "expandScript", { id, revision: 1, project })
  const propose = (
    sceneId: string,
    position: number,
    kind: string,
    targetId: string,
    suggestion: string,
    body: string,
  ) =>
    api(page, "reviewCreate", {
      id,
      requestId: crypto.randomUUID(),
      priority: "normal",
      suggestion,
      body,
      anchor: { revision: 2, sceneId, position, kind, targetId },
    })
  for (let i = 0; i < 41; i++) {
    await propose(first.id, 0, "choice", first.choices[0].id, "Decision " + i, "Another alternative")
  }
  await propose(last.id, 525, "block", last.blocks[0].id, "Two horns answer.", "Match the lens.")
  const peer = await browser.newPage({ viewport: { width: 1380, height: 840 } })
  const errors: string[] = [],
    reads: string[] = [],
    writes: object[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  try {
    await signIn(peer, "reviewer")
    const readOnly = await openDirectory(peer, project)
    await expect(readOnly.getByRole("option")).toHaveCount(40)
    await expect(button(readOnly, "Review suggestions")).toHaveCount(0)
    await page.bringToFront()
    await page.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      reads.push(action)
      if (action === "reviewUpdate" && payload.action === "acceptBatch" && payload.revision === 3) {
        writes.push(payload)
        if (writes.length === 1) {
          expect((await route.fetch()).ok()).toBe(true)
          return route.abort("failed")
        }
      }
      await route.continue()
    })
    const directory = await openDirectory(page, project)
    await expect(directory.getByRole("option")).toHaveCount(40)
    const review = button(directory, "Review suggestions")
    await expect(review).toContainText("43")
    await review.click()
    const desk = page.locator(".sgb-desk")
    const choose = desk.getByRole("button", { name: /^Select non-overlapping edits/ })
    await expect(choose).toContainText("2")
    await choose.click()
    await button(desk, "Preview selection").click()
    await expect(desk.locator(".sgb-report")).toHaveCount(2)
    await expect(desk.locator(".sgb-report h3").first()).toContainText(first.title)
    await expect(desk.locator(".sgb-report h3").last()).toContainText(last.title)
    await expect(desk.locator(".rev-approvals")).toContainText("Recorded → Pickup")
    await expect(desk.locator(".rev-approvals")).toContainText("fr → In review")
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/project-review-" + browserName + ".png",
        animations: "disabled",
      })
    const apply = button(desk, "Accept selection")
    const concurrent = "A change by the other editor."
    last.blocks[1].text = concurrent
    await api(page, "saveScriptScene", {
      id,
      sceneId: last.id,
      position: 525,
      revision: 2,
      title: last.title,
      heading: last.heading,
      synopsis: last.synopsis,
      notes: last.notes,
      removed: [],
      blocks: last.blocks,
    })
    if (await apply.isEnabled()) await apply.click()
    await expect(desk.locator(".sgb-notice")).toContainText("no longer matches")
    await expect(apply).toBeDisabled()
    const threads = async () => (await api<ReviewList>(page, "reviewList", { id })).threads!
    const before = await threads()
    expect(before).toHaveLength(43)
    expect(before.every((t) => t.suggestion?.status === "pending")).toBe(true)
    await button(desk, "Back").click()
    await button(desk, "Close").click()
    const query = directory.getByRole("searchbox")
    await query.fill("match the lens")
    await expect(review).toContainText("· 2")
    await review.click()
    await expect(desk.locator(".sgb-nav")).toHaveCount(2)
    await choose.click()
    await button(desk, "Preview selection").click()
    await expect(desk.locator(".sgb-report")).toHaveCount(2)
    await apply.click()
    await expect(desk).toHaveCount(0)
    await expect(page.locator(".read-chapter")).toContainText("white light")
    await expect(query).toHaveValue("match the lens")
    await expect(review).toHaveCount(0)
    expect(writes).toHaveLength(2)
    expect(writes[1]).toEqual(writes[0])
    expect(writes[0]).toMatchObject({
      items: [
        { threadId: 1, version: 1 },
        { threadId: 43, version: 1 },
      ],
    })
    const after = await threads()
    expect(after.filter((t) => t.id !== 1 && t.id !== 43)).toEqual(
      before.filter((t) => t.id !== 1 && t.id !== 43),
    )
    for (const key of [1, 43]) {
      const thread = after.find((t) => t.id === key)!
      expect(thread.suggestion).toMatchObject({ status: "accepted", revision: 4 })
      expect(thread.events[0]).toEqual(before.find((t) => t.id === key)!.events[0])
      expect(thread.events.at(-1)).toMatchObject({ authorId: users.editor.username, action: "accept" })
    }
    const assignment = await api<{ assignment: { writer: string; version: number } }>(page, "sceneBrief", {
      id,
      sceneId: first.id,
      revision: 4,
    })
    expect(assignment.assignment).toMatchObject({ writer: "@alex", version: 1 })
    expect(reads).not.toContain("openProject")
    expect(reads).not.toContain("get")
    await api(page, "saveScriptCards", { id, revision: 4, notes })
    const full = await api<Project>(page, "compactScript", { id, revision: 5 })
    expect(full.id).toBe(id)
    for (const scene of project.scenes.slice(2, 482)) scene.notes = ""
    first.blocks[0].text = "Wait 🌒 for the white light."
    first.blocks[0].meta!.status = "review"
    first.blocks[0].meta!.voice = "pickup"
    first.blocks[0].meta!.translations!.fr.status = "review"
    last.blocks[0].text = "Two horns answer."
    expect(full.scenes).toEqual(project.scenes)
    expect(await threads()).toEqual(after)
    expect(await api(page, "projectAccess", { id })).toEqual(access)
    expect(errors).toEqual([])
  } finally {
    await peer.close()
  }
})
