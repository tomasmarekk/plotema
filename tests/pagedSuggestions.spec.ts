import { expect, type Page } from "@playwright/test"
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
    await button(peer, project.title).click()
    await button(peer, "Comments").click()
    const line = peer.locator('[data-review-text="' + scene.blocks[0].id + '"]')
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
