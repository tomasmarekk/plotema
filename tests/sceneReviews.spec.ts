import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"

test.use({
  managed: true,
  viewport: { width: 1360, height: 850 },
  trace: "off",
  video: "off",
  screenshot: "off",
})
const desk = (page: Page) => page.locator(".sro-dialog")
const note = (page: Page) => desk(page).getByRole("textbox", { name: "Review note", exact: true })
async function api<T>(
  page: Page,
  action: string,
  payload: object,
  username = users.editor.username,
): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}
async function start(page: Page, count = 3) {
  const p = makeProject("The North Pier", "One passenger")
  p.scenes[0].blocks = [
    makeBlock("action", "There is a red suitcase by the door."),
    makeBlock("dialogue", "Leave the ticket here."),
  ]
  for (let i = 1; i < count; i++) p.scenes.push(makeScene("Room " + (i + 1)))
  const script = await api<Project>(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(page.locator(".scene-title")).toHaveText(p.scenes[0].title)
  return script
}
async function open(page: Page) {
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Scene reviews", exact: true }).click()
  await expect(desk(page).locator(".sro-entry").first()).toBeVisible()
}
async function submit(page: Page) {
  await desk(page).getByRole("textbox", { name: "Reviewer", exact: true }).fill("@kit")
  await note(page).fill("Watch the colour of the case.")
  await button(desk(page), "Submit for review").click()
  await expect(desk(page).locator(".sro-status")).toContainText("Awaiting review")
  await expect(desk(page).locator(".sro-trail")).toContainText("Watch the colour")
}
async function approve(page: Page) {
  await button(desk(page), "Approve as final").click()
  const confirm = page.getByRole("dialog", { name: "Approve as final", exact: true })
  await expect(confirm).toContainText("inherit")
  await button(confirm, "Approve as final").click()
}

test("two editors return, revise, compare and approve one submitted scene", async ({
  page,
  signIn,
  browser,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const p = await start(page)
  await button(page.locator(".properties"), "Scene reviews").click()
  await submit(page)
  await button(desk(page), "Close").click()
  const peer = await browser.newPage({ viewport: { width: 1300, height: 860 } })
  try {
    await signIn(peer, "admin")
    await button(peer, p.title).click()
    await open(peer)
    const other = desk(peer)
    await other.getByRole("checkbox", { name: "For my review" }).press("Space")
    await expect(other.locator(".sro-entry")).toHaveCount(1)
    await expect(button(other, "Request changes")).toBeDisabled()
    await note(peer).fill("Use green to match the next shot.")
    await button(other, "Request changes").click()
    await expect(other.locator(".sro-trail")).toContainText("Use green")
    await expect(other.locator(".sro-entry")).toHaveCount(0)
    await expect(button(other, "Submit for review")).toBeDisabled()
    await button(other.locator(".sro-work"), "Clear filters").click()
    await expect(button(other, "Submit for review")).toBeEnabled()
    await page.reload()
    await button(page, p.title).click()
    const block = page.locator("#b-" + p.scenes[0].blocks[0].id)
    await block.fill("There is a green suitcase by the door.")
    await open(page)
    const ui = desk(page)
    await expect(ui.locator(".sro-status")).toContainText("Changes requested")
    await expect(ui.locator(".sro-trail")).toContainText("Kit Allen")
    await button(ui, "Compare · Revision 2 · v1").click()
    await expect(ui.locator(".sro-script mark")).toHaveText(["red", "green"])
    await ui.getByRole("checkbox", { name: /Changes only/ }).press("Space")
    await expect(ui.locator(".sro-script article")).toHaveCount(1)
    await note(page).fill("Updated at the door.")
    await ui.getByRole("textbox", { name: "Reviewer", exact: true }).fill("@kit")
    await button(ui, "Submit for review").click()
    await expect(ui.locator(".sro-trail")).toContainText("Updated at the door.")
    await peer.reload()
    await button(peer, p.title).click()
    await open(peer)
    await expect(other.locator(".sro-trail")).toContainText("Updated at the door.")
    await approve(peer)
    await expect(other.locator(".sro-status")).toContainText("Approved")
    const after = await api<Project>(page, "get", { id: p.id })
    expect(after.revision).toBe(6)
    expect(after.scenes[0].status).toBe("final")
    expect(after.scenes[0].blocks[0].text).toContain("green")
    await button(other, "Close").click()
    await peer.keyboard.press("Control+z")
    await expect.poll(async () => (await api<Project>(page, "get", { id: p.id })).revision).toBe(7)
    await open(peer)
    await expect(other.locator(".sro-status")).toContainText("Review outdated")
    await expect(other.locator(".sro-trail article").first()).toContainText("Approved")
  } finally {
    await peer.close()
  }
})

test("an incoming rewrite cannot be approved from an old preview and the note survives loading it", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "editor")
  const p = await start(page)
  await open(page)
  await submit(page)
  const peer = await browser.newPage()
  try {
    await signIn(peer, "admin")
    const kit = users.admin.username
    const latest = await api<Project>(peer, "get", { id: p.id }, kit)
    latest.scenes[0].heading = "INT. TERMINAL"
    await api<Project>(peer, "save", { project: latest }, kit)
    await note(page).fill("Keep an eye on the colour.")
    await approve(page)
    const ui = desk(page)
    await expect(ui.getByRole("alert")).toContainText("script or review changed")
    await button(ui, "Load latest").click()
    const prompt = page.getByRole("dialog", { name: "Load latest", exact: true })
    await expect(prompt).toContainText("undo history")
    await button(prompt, "Load latest").click()
    await expect(ui.locator(".sro-status")).toContainText("Review outdated")
    await expect(ui.locator(".sro-script")).toContainText("INT. TERMINAL")
    await expect(note(page)).toHaveValue("Keep an eye on the colour.")
    await expect(button(ui, "Approve as final")).toHaveCount(0)
    await ui.locator(".sro-entry").nth(1).click()
    const discard = page.getByRole("dialog").last()
    await expect(discard).toContainText("Discard the unsent")
    await button(discard, "Cancel").click()
    await expect(note(page)).toHaveValue("Keep an eye on the colour.")
    await button(ui, "Close").click()
    await button(page.getByRole("dialog").last(), "Discard").click()
    await expect(ui).toHaveCount(0)
    expect((await api<Project>(page, "get", { id: p.id })).revision).toBe(3)
  } finally {
    await peer.close()
  }
})

test("review list keeps search and paging usable at 320 pixels and opens the selected scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await start(page, 56)
  await open(page)
  const ui = desk(page)
  await expect(ui.locator(".sro-entry")).toHaveCount(40)
  await page.setViewportSize({ width: 320, height: 696 })
  await button(ui, "Scene reviews · 41–56").click()
  await expect(ui.locator(".sro-entry")).toHaveCount(16)
  const field = ui.locator(".world-search")
  await field.locator("svg").first().click()
  await expect(field.getByRole("textbox")).toBeFocused()
  await page.keyboard.type("Room 53")
  await expect(ui.locator(".sro-entry")).toHaveCount(1)
  await ui.locator(".sro-entry").click()
  await submit(page)
  await expect(ui.locator(".sro-top")).toContainText("Room 53")
  await button(ui, "Back").click()
  await expect(field.getByRole("textbox")).toHaveValue("Room 53")
  await ui.locator(".sro-entry").click()
  await button(ui, "Open in script").click()
  await expect(page.locator(".scene-title")).toHaveText("Room 53")
  await expect(page.locator(".manuscript .slug")).toBeFocused()
})

const inbox = (page: Page) => page.locator(".ib-dialog")
const mode = (page: Page, name = "Reviews") => inbox(page).getByRole("radio", { name, exact: true })
const editorial = async (page: Page) => {
  await mode(page).click()
  await expect(mode(page)).toHaveAttribute("aria-checked", "true")
}
async function requestReview(
  page: Page,
  p: Project,
  idx: number,
  comment: string,
  reviewer = "@kit",
  version = 0,
) {
  return api<Project>(page, "sceneReviewApply", {
    id: p.id,
    revision: p.revision,
    sceneId: p.scenes[idx].id,
    version,
    action: "submit",
    note: comment,
    reviewer,
  })
}

test("review inbox opens the selected episode and returns to its filters after a decision", async ({
  page,
  browser,
  signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const template = makeProject("Crossings", "Platform")
  template.scenes.push(makeScene("The signal"))
  template.scenes[1].blocks = [makeBlock("action", "The fog clears.")]
  for (const id of ["morning", "evening"]) {
    const script = await api<Project>(page, "save", { project: { ...template, id } })
    await requestReview(page, script, 1, "Check the light at " + id + ".")
  }
  const peer = await browser.newPage({ viewport: { width: 1320, height: 840 } })
  try {
    await signIn(peer, "admin")
    await button(peer, "Writing inbox").click()
    const ui = inbox(peer)
    await expect(ui.locator(".ib-empty")).toBeVisible()
    await editorial(peer)
    const rows = ui.locator(".ib-entry")
    await expect(rows).toHaveCount(2)
    await ui.getByRole("combobox", { name: "People" }).click()
    await peer.getByRole("option", { name: /Me as reviewer/ }).click()
    const field = ui.locator(".world-search input")
    await field.fill("light")
    await ui.locator(".ib-filters button").filter({ hasText: "Awaiting review" }).click()
    await expect(rows).toHaveCount(2)
    await rows.filter({ hasText: "Crossings · morning" }).click()
    await expect(ui.locator(".ib-comment")).toContainText("Check the light at morning.")
    await mode(peer, "Assignments").click()
    await expect(ui.locator(".ib-empty")).toBeVisible()
    await editorial(peer)
    await expect(field).toHaveValue("light")
    await expect(ui.locator(".ib-comment")).toContainText("at morning.")
    await button(ui, "Open review").click()
    await expect(desk(peer).locator(".sro-top h3")).toHaveText("The signal")
    await expect(desk(peer).locator(".sro-script")).toContainText("The fog clears.")
    await note(peer).fill("Start with the lamp.")
    await button(desk(peer), "Back to inbox").click()
    const discard = peer.getByRole("dialog").last()
    await expect(discard).toContainText("Discard the unsent")
    await button(discard, "Cancel").click()
    await expect(note(peer)).toHaveValue("Start with the lamp.")
    await button(desk(peer), "Request changes").click()
    await expect(desk(peer).locator(".sro-status")).toContainText("Changes requested")
    await button(desk(peer), "Back to inbox").click()
    await expect(field).toHaveValue("light")
    await expect(ui.getByRole("combobox", { name: "People" })).toHaveValue("Me as reviewer")
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText("evening")
    await rows.first().click()
    await button(ui, "Open review").click()
    await expect(desk(peer).locator(".sro-trail")).toContainText("at evening.")
    await approve(peer)
    await expect(desk(peer).locator(".sro-status")).toContainText("Approved")
    await button(page, "Writing inbox").click()
    await editorial(page)
    const writer = inbox(page)
    await expect(writer.locator(".ib-entry")).toHaveCount(1)
    await expect(writer.locator(".ib-comment")).toContainText("Start with the lamp.")
    await expect(writer.locator(".ib-detail")).toContainText("Kit Allen")
    await expect(writer.locator(".ib-detail")).toContainText("Alex Martin")
    await writer.locator(".ib-filters button").filter({ hasText: "Approved" }).click()
    await expect(writer.locator(".ib-entry")).toContainText("The signal")
    await expect(writer.locator(".ib-status")).toContainText("Approved")
    await writer.locator(".ib-filters button").filter({ hasText: "Changes requested" }).click()
    await button(writer, "Open in script").click()
    await expect(page.locator(".scene-title")).toHaveText("The signal")
    await expect(page.locator(".manuscript .slug")).toBeFocused()
    expect((await api<Project>(page, "get", { id: "morning" })).scenes[1].status).toBe("draft")
    expect((await api<Project>(page, "get", { id: "evening" })).scenes[1].status).toBe("final")
  } finally {
    await peer.close()
  }
})

test("a stale inbox cannot open a different submission or a new assignment", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = makeProject("Studio", "Playhouse")
  const saved = await api<Project>(page, "save", { project: p })
  const sent = await requestReview(page, saved, 0, "Try the piano.")
  await button(page, "Writing inbox").click()
  await editorial(page)
  const ui = inbox(page)
  await expect(ui.locator(".ib-comment")).toContainText("Try the piano.")
  await api(page, "assignScenes", {
    id: p.id,
    revision: sent.revision,
    edit: { scenes: [{ id: p.scenes[0].id, version: 0 }], writer: "Liz" },
  })
  await button(ui, "Open review").click()
  await expect(ui.getByRole("alert")).toContainText("assignment changed")
  await expect(ui.locator(".ib-detail")).toContainText("Liz")
  sent.scenes[0].title = "The music room"
  const revised = await api<Project>(page, "save", { project: sent })
  await requestReview(page, revised, 0, "The second take.", "@kit", 1)
  await button(ui, "Open review").click()
  await expect(ui.locator(".ib-comment")).toContainText("The second take.")
  await expect(ui.getByRole("alert")).toContainText("changed")
  await expect(desk(page)).toHaveCount(0)
  await button(ui, "Open review").click()
  await expect(desk(page).locator(".sro-top h3")).toHaveText("The music room")
  await expect(desk(page).locator(".sro-trail article")).toHaveCount(2)
})

test.describe("editorial handoff without project memberships", () => {
  test.use({ managed: false })
  test("a narrow inbox filters by note and returns to the same scene across workspaces", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    await expect(page.locator(".scene-title")).toBeVisible()
    const p = makeProject("The tower", "Lift")
    p.scenes.push(makeScene("Street level"))
    const saved = await api<Project>(page, "save", { project: p })
    await requestReview(page, saved, 1, "Listen to the traffic.", "Dana")
    await page.getByRole("button", { name: /^Projects · .+/ }).click()
    await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
    await button(page, "Writing inbox").click()
    await page.setViewportSize({ width: 320, height: 710 })
    await editorial(page)
    const ui = inbox(page)
    await expect(ui.locator(".ib-entry")).toHaveCount(1)
    await button(ui, "Filter · Needs attention").click()
    await page.getByRole("menuitem", { name: "Awaiting review · 1", exact: true }).click()
    await expect(button(ui, "Filter · Awaiting review")).toBeVisible()
    await ui.locator(".world-search label svg").click()
    await expect(ui.locator(".world-search input")).toBeFocused()
    await page.keyboard.type("traffic")
    await ui.locator(".ib-entry").click()
    await expect(ui.locator(".ib-comment")).toContainText("Listen to the traffic.")
    await button(ui, "Open review").click()
    const pane = desk(page)
    await expect(pane.locator(".sro-top h3")).toHaveText("Street level")
    await expect(pane.locator(".sro-top")).toBeVisible()
    await button(pane, "Back to inbox").click()
    await expect(ui.locator(".world-search input")).toHaveValue("traffic")
    await ui.locator(".ib-entry").click()
    await button(ui, "Open review").click()
    await expect(pane.locator(".sro-top h3")).toHaveText("Street level")
    await button(pane, "Open in script").click()
    await expect(page.locator(".scene-title")).toHaveText("Street level")
    await expect(page.locator(".manuscript .slug")).toBeFocused()
  })
})

async function captureQueue(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

test("a submitted scene stays in the editorial inbox through growth, return, comparison and sign-off", async ({
  page,
  browser,
  signIn,
  browserName,
}) => {
  test.setTimeout(100000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await signIn(page, "editor")
  const script = await start(page)
  const { id } = script,
    sceneId = script.scenes[0].id
  await api(page, "assignScenes", {
    id,
    revision: 1,
    edit: { scenes: [{ id: sceneId, version: 0 }], writer: "@alex", brief: "Keep the ticket." },
  })
  await api(page, "reviewCreate", {
    id,
    requestId: crypto.randomUUID(),
    author: "Alex Martin",
    authorId: "alex",
    anchor: { kind: "scene", sceneId, targetId: sceneId, revision: 1 },
    body: "Track the prop.",
    priority: "normal",
  })
  const discussion = async () =>
    (await api<{ threads: unknown[] }>(page, "reviewList", { id, sceneId })).threads
  const threads = await discussion()
  expect(threads).toHaveLength(1)
  await open(page)
  await submit(page)
  await page.reload()
  const grown = await api<Project>(page, "get", { id })
  const lead = grown.scenes.shift()!
  let seed = 974
  for (let n = 0; n < 520; n++) {
    const extra = makeScene("Log " + n)
    extra.notes = Array.from({ length: 1450 }, () => {
      seed = (48271 * seed) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 潮"
    }).join("")
    grown.scenes.push(extra)
  }
  grown.scenes.push(lead)
  expect(Buffer.byteLength(JSON.stringify(grown))).toBeGreaterThan(8 * 1024 * 1024)
  await api(page, "expandScript", { id, revision: 2, project: grown })
  const peer = await browser.newPage({ viewport: { width: 1360, height: 850 } })
  try {
    peer.on("pageerror", (e) => errors.push(e.message))
    await signIn(peer, "admin")
    const reads: string[] = [],
      cursors: number[] = [],
      attempts: object[] = []
    for (const window of [page, peer])
      window.on("request", (r) => {
        if (!r.url().endsWith("/api/call")) return
        const { action, payload } = r.postDataJSON()
        reads.push(action)
        if (action === "sceneReviewQueue") cursors.push(payload.after)
      })
    await button(peer, "Writing inbox").click()
    await editorial(peer)
    const field = inbox(peer).locator(".world-search input")
    await field.fill("colour")
    await expect(inbox(peer).locator(".ib-entry")).toContainText("One passenger")
    await button(inbox(peer), "Open review").click()
    const ui = desk(peer)
    await expect(ui.locator(".sro-status")).toContainText("Awaiting review")
    await expect(ui.locator(".sro-script")).toContainText("red suitcase")
    await expect(ui.locator(".sro-entry[aria-pressed=true]")).toContainText("#523")
    await ui.getByRole("checkbox", { name: "For my review" }).press("Space")
    await expect(ui.locator(".sro-entry")).toHaveCount(1)
    await note(peer).fill("Use green for continuity.")
    await button(ui, "Back to inbox").click()
    await button(peer.getByRole("dialog").last(), "Cancel").click()
    await expect(note(peer)).toHaveValue("Use green for continuity.")
    await peer.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      if (action === "applyScriptReview") {
        attempts.push(payload)
        if (attempts.length === 1) {
          expect((await route.fetch()).ok()).toBe(true)
          return route.abort("failed")
        }
      }
      await route.continue()
    })
    await button(ui, "Request changes").click()
    await expect(ui.locator(".sro-status")).toContainText("Changes requested")
    expect(attempts).toHaveLength(2)
    expect(attempts[0]).toEqual(attempts[1])
    await expect(ui.locator(".sro-trail article")).toHaveCount(2)
    await button(ui, "Back to inbox").click()
    await expect(field).toHaveValue("colour")
    await expect(inbox(peer).locator(".ib-entry")).toHaveCount(0)
    lead.blocks[0].text = "There is a green suitcase by the door."
    lead.status = "draft"
    await api(page, "saveScenes", { id, revision: 4, scenes: [lead] })
    await button(page, "Refresh projects").click()
    await button(page, script.title).click()
    await button(page.locator(".pg-head"), "Scene reviews").click()
    const writer = desk(page)
    await writer.locator(".world-search input").fill("passenger")
    await writer.locator(".sro-entry").click()
    await expect(writer.locator(".sro-script")).toContainText("green suitcase")
    await button(writer, "Compare · Revision 2 · v1").click()
    await expect(writer.locator(".sro-script mark")).toHaveText(["red", "green"])
    await captureQueue(page, "compare-" + browserName)
    await submit(page)
    await button(writer, "Close").click()
    await field.fill("")
    await inbox(peer).locator(".ib-entry").click()
    await button(inbox(peer), "Open review").click()
    await expect(ui.locator(".sro-script")).toContainText("green suitcase")
    await approve(peer)
    await expect(ui.locator(".sro-status")).toContainText("Approved")
    await expect(ui.locator(".sro-trail article")).toHaveCount(4)
    expect(cursors).toContain(512)
    expect(reads).not.toContain("openProject")
    expect(reads).not.toContain("get")
    expect(await discussion()).toEqual(threads)
    const brief = await api<{ assignment: { writer: string; version: number } }>(page, "sceneBrief", {
      id,
      revision: 7,
      sceneId,
    })
    expect(brief.assignment).toMatchObject({ writer: "@alex", version: 1 })
    await page.reload()
    await api(page, "restoreScriptRevision", { id, revision: 7, fromRevision: 2 })
    const full = await api<Project>(page, "compactScript", { id, revision: 8 })
    expect(full.id).toBe(id)
    expect(await discussion()).toEqual(threads)
    await button(page, "Refresh projects").click()
    await button(page, script.title).click()
    await open(page)
    await expect(writer.locator(".sro-status")).toContainText("Review outdated")
    await button(writer, "Compare · Revision 7 · v4").click()
    await expect(writer.locator(".sro-script mark")).toHaveText(["green", "red"])
    expect(errors).toEqual([])
  } finally {
    await peer.close()
  }
})

test("paged sign-off refuses a concurrent rewrite, preserves the note and prevents discarding it on navigation", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const project = makeProject("The relay", "Harbor tower")
  project.scenes.push(makeScene("Quay"))
  const { id } = project
  await api(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Scene reviews").click()
  const ui = desk(page)
  await submit(page)
  project.scenes[0].heading = "EXT. QUAY"
  project.scenes[0].status = "review"
  await api(page, "saveScenes", { id, revision: 2, scenes: [project.scenes[0]] })
  await note(page).fill("Keep the weather note.")
  await approve(page)
  await expect(ui.getByRole("alert")).toContainText("script or review changed")
  await button(ui, "Load latest").click()
  const prompt = page.getByRole("dialog", { name: "Load latest", exact: true })
  await expect(prompt).toContainText("Your unsent note")
  await button(prompt, "Load latest").click()
  await expect(ui.locator(".sro-status")).toContainText("Review outdated")
  await expect(ui.locator(".sro-script")).toContainText("EXT. QUAY")
  await expect(note(page)).toHaveValue("Keep the weather note.")
  await expect(button(ui, "Approve as final")).toHaveCount(0)
  await ui.locator(".sro-entry").last().click()
  await button(page.getByRole("dialog").last(), "Cancel").click()
  await expect(note(page)).toHaveValue("Keep the weather note.")
  await page.setViewportSize({ width: 390, height: 844 })
  await ui.locator(".sro-entry").first().click()
  await expect(ui.locator(".sro-top")).toBeVisible()
  expect(await ui.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await captureQueue(page, "narrow-" + browserName)
  await button(ui, "Open in script").click()
  await button(page.getByRole("dialog").last(), "Discard").click()
  await expect(ui).toHaveCount(0)
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
})
