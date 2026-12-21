import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import type { Schedule } from "../src/assignments"

test.use({
  managed: true,
  viewport: { width: 1360, height: 850 },
  trace: "off",
  video: "off",
  screenshot: "off",
})
const desk = (page: Page) => page.getByRole("dialog", { name: "Scene assignments", exact: true })
async function request<T>(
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
function manuscript() {
  const p = makeProject("North Pier", "The last passenger")
  const scenes = [
    "A borrowed radio",
    "Harbour lights",
    "Low water",
    "From the roof",
    "The empty case",
    "A second signal",
    "Ferry at dawn",
  ]
  p.scenes.push(...scenes.map(makeScene))
  p.scenes.forEach((s, i) => {
    s.blocks = [
      makeBlock("action", "The bell rings twice."),
      makeBlock("dialogue", "Is that everyone?"),
      makeBlock("dialogue", "Just the two of us."),
    ]
    if (i === 2) s.status = "final"
    if (i === 4) s.status = "review"
  })
  return p
}
async function open(page: Page) {
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Scene assignments", exact: true }).click()
  await expect(desk(page).locator(".ax-rows")).toBeVisible()
}
async function load(page: Page, p = manuscript()) {
  const script = await request<Project>(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, script.title).click()
  await expect(page.locator(".script-pane")).toBeVisible()
  const ref = { id: p.id, revision: 1 }
  return { script, ref, read: () => request<Schedule>(page, "sceneAssignments", ref) }
}

test("assign scenes across filters and write only the selected scenes without revising the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script, read } = await load(page)
  await open(page)
  const ui = desk(page)
  const filter = ui.getByRole("textbox", { name: "Scene, writer or brief" })
  await ui.getByRole("checkbox", { name: "Selection · The last passenger" }).press("Space")
  await filter.fill("Low water")
  await ui.getByRole("checkbox", { name: "Select all matches" }).press("Space")
  await expect(ui.locator(".ax-totals")).toContainText("Outside the filter · 1")
  await button(ui, "Edit assignments").click()
  await button(ui, "Assign to me").click()
  await ui.getByRole("textbox", { name: "Writing brief" }).fill("Keep the bell audible.")
  await ui.getByRole("button", { name: "Normal Priority", exact: true }).click()
  await page.getByRole("option", { name: "High priority", exact: true }).click()
  await button(ui, "Calendar Deadline").click()
  await page.getByRole("gridcell").filter({ hasText: /^11$/ }).click()
  await expect(button(ui, "Clear · Deadline")).toBeVisible()
  await button(ui, "Save changes").click()
  await expect(ui.getByRole("status")).toContainText("Assignments saved")
  const schedule = await read()
  expect(Object.keys(schedule.entries).sort()).toEqual([script.scenes[0].id, script.scenes[3].id].sort())
  const first = schedule.entries[script.scenes[0].id]
  expect(first).toMatchObject({
    writer: "@alex",
    author: "Alex Martin",
    version: 1,
    brief: "Keep the bell audible.",
    urgent: true,
  })
  expect(first.deadline).toMatch(/-11$/)
  await button(ui, "Assigned to me").click()
  await expect(filter).toHaveValue("Low water")
  await expect(ui.locator(".ax-task")).toHaveCount(1)
  await filter.clear()
  await expect(ui.locator(".ax-task")).toHaveCount(2)
  const ready = page.waitForEvent("download")
  await button(ui, "Export schedule as CSV").click()
  const csv = await readFile(await (await ready).path(), "utf8")
  expect(csv.trim().split("\r\n")).toHaveLength(3)
  expect(csv).toContain("Low water")
  expect(csv).not.toContain("Keep the bell")
  expect(csv).not.toContain("Alex Martin")
  await button(ui, "Write these scenes").click()
  await expect(page.locator(".flow-bar .flow-index")).toHaveText("1 / 2")
  await expect(page.locator("#b-" + script.scenes[1].blocks[0].id)).toHaveCount(0)
  await expect(page.locator(".manuscript .slug")).toBeFocused()
  await page.keyboard.press("Alt+PageDown")
  await expect(page.locator(".flow-bar .flow-index")).toHaveText("2 / 2")
  expect(await request<Project>(page, "get", { id: script.id })).toEqual(script)
  await page.reload()
  await button(page, script.title).click()
  await open(page)
  await button(desk(page), "High priority").click()
  await expect(desk(page).locator(".ax-task")).toHaveCount(2)
})

test("a shared writing set survives growth, a blocked save and reservation handoff on the original project", async ({
  page, browser, signIn,
}) => {
  test.setTimeout(90000)
  await signIn(page, "admin")
  const owner = <T>(action: string, payload: object) =>
    request<T>(page, action, payload, users.admin.username)
  const project = await owner<Project>("save", { project: manuscript() })
  const { id } = project
  const sceneId = project.scenes[0].id
  const other = project.scenes[3].id
  const peer = await browser.newPage({ viewport: { width: 1360, height: 850 } })
  try {
    await signIn(peer, "editor")
    const grant = (access: string, version: number) => owner("updateProjectAccess", {
      id, version, owner: users.admin.username, members: [{ username: users.editor.username, access }],
    })
    await grant("editor", 1)
    await owner("assignScenes", {
      id, revision: 1, edit: {
        scenes: [{ id: other, version: 0 }, { id: sceneId, version: 0 }],
        writer: "@alex", brief: "Hold the shot.", deadline: "2034-03-26",
      },
    })
    await assign(page, project, 0, { brief: "Wait for the second bell." }, 1, users.admin.username)
    await owner("reviewCreate", {
      id, requestId: crypto.randomUUID(), author: "Kit Allen", authorId: "kit",
      anchor: { kind: "scene", sceneId, targetId: sceneId, revision: 1 },
      body: "Leave time for the response.", priority: "normal",
    })
    const history = (revision: number) => request<{ entries: { brief: string; version: number }[] }>(
      peer, "assignmentHistory", { id, revision, sceneId, version: 2, before: 2 },
    )
    const review = async () => (await request<{ threads: unknown[] }>(peer, "reviewList", { id, sceneId })).threads
    const before = await review()
    expect(before).toHaveLength(1)
    const previous = await history(1)
    expect(previous.entries[0]).toMatchObject({ version: 1, brief: "Hold the shot." })
    await button(peer, "Refresh projects").click()
    await button(peer, project.title).click()
    await open(peer)
    await button(desk(peer), "Assigned to me").click()
    await expect(desk(peer).locator(".ax-task")).toHaveCount(2)
    await button(desk(peer), "Write these scenes").click()
    await expect(peer.locator(".flow-bar .flow-index")).toHaveText("1 / 2")
    await peer.keyboard.press("Alt+PageDown")
    await expect(peer.locator(".flow-bar .flow-index")).toHaveText("2 / 2")
    await peer.reload()
    let seed = 193
    for (let i = 1; i <= 520; i++) {
      const scene = makeScene("Jetty " + i)
      scene.notes = Array.from({ length: 1500 }, () => {
        seed = (48271 * seed) % 2147483647
        return seed.toString(16).padStart(8, "0") + " 潮"
      }).join("")
      scene.blocks[0].text = "High water at " + i + " — 灯台 " + seed.toString(36)
      project.scenes.push(scene)
    }
    expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
    await owner("expandScript", { id, revision: 1, project })
    await grant("reviewer", 2)
    await button(peer, "Writing inbox").click()
    const ui = inbox(peer)
    await expect(ui.locator(".ib-entry")).toHaveCount(0)
    await grant("editor", 3)
    await button(ui, "Refresh").click()
    await expect(ui.locator(".ib-entry")).toHaveCount(2)
    await ui.locator(".ib-entry").filter({ hasText: "The last passenger" }).click()
    await expect(ui).toContainText("Wait for the second bell.")
    await button(ui, "Open in script").click()
    await expect(peer.locator(".read-chapter")).toContainText("The bell rings twice.")
    await button(peer, "Scene assignments").click()
    const schedule = desk(peer)
    await schedule.getByRole("searchbox").fill("@alex")
    await expect(schedule.locator(".ax-task")).toHaveCount(2)
    const file = peer.waitForEvent("download")
    await button(schedule, "Export schedule as CSV").click()
    const csv = await readFile(await (await file).path(), "utf8")
    expect(csv.trim().split(/\r?\n/)).toHaveLength(3)
    expect(csv).toContain("The last passenger")
    expect(csv).toContain("Low water")
    expect(csv).not.toContain("Wait for the second bell.")
    await button(schedule, "Write these scenes").click()
    const panel = peer.getByRole("dialog", { name: "Edit scene", exact: true })
    const bar = panel.locator(".sw-schedule")
    await expect(bar).toContainText("1 / 2")
    await expect(panel.locator(".sb-brief")).toContainText("Wait for the second bell.")
    const line = panel.getByLabel("Action 1", { exact: true })
    await line.fill("The bell falls silent. 雨が降る。")
    const hold = await owner<{ current: { token: number } }>("updateSceneReservation", {
      id, sceneId, edit: { kind: "reserve", revision: 2 },
    })
    const advance = async () => {
      await button(bar, "Next scene").click()
      await button(peer.getByRole("dialog", { name: "Unsaved changes" }), "Save changes").click()
    }
    await advance()
    await expect(panel.getByRole("alert")).toContainText("Another writer has reserved")
    await expect(line).toHaveValue("The bell falls silent. 雨が降る。")
    await expect(bar).toContainText("1 / 2")
    await owner("updateSceneReservation", { id, sceneId, edit: { kind: "release", token: hold.current.token } })
    await advance()
    await expect(bar).toContainText("2 / 2")
    await expect(panel.locator(".sw-head")).toContainText("Low water")
    await button(panel, "Back · Scene assignments").click()
    await expect(schedule).toContainText("North Pier · #3")
    await expect(schedule.locator(".ax-task")).toHaveCount(2)
    expect(await review()).toEqual(before)
    expect(await history(3)).toEqual(previous)
    const read = (sceneId: string, position: number) =>
      request<{ scene: Project["scenes"][number] }>(peer, "scriptScene", { id, revision: 3, sceneId, position })
    expect((await read(sceneId, 0)).scene.blocks[0].text).toBe("The bell falls silent. 雨が降る。")
    const last = project.scenes.length - 1
    expect((await read(project.scenes[last].id, last)).scene).toEqual(project.scenes[last])
    expect(await request(peer, "sceneBrief", { id, revision: 3, sceneId, knownVersion: 2 })).toEqual({ unchanged: true })
    expect(await request(peer, "sceneBrief", { id, revision: 3, sceneId: other, knownVersion: 1 })).toEqual({ unchanged: true })
  } finally {
    await peer.close()
  }
})

test("a concurrent edit requires a fresh review and preserves each colleague's untouched fields", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "editor")
  const { script, ref, read } = await load(page)
  const peer = await browser.newPage()
  try {
    await signIn(peer, "admin")
    await open(page)
    const ui = desk(page)
    const a = script.scenes[0].id,
      b = script.scenes[1].id
    await ui.getByRole("checkbox", { name: "Selection · The last passenger" }).press("Space")
    await ui.getByRole("checkbox", { name: "Selection · A borrowed radio" }).press("Space")
    await button(ui, "Edit assignments").click()
    await button(ui, "Assign to me").click()
    const save = (fields: object) =>
      request(
        peer,
        "assignScenes",
        { ...ref, edit: { scenes: [{ id: b, version: 0 }], ...fields } },
        users.admin.username,
      )
    await save({ writer: "Kit Allen", brief: "Wait for the tide.", urgent: true })
    await button(ui, "Save changes").click()
    await expect(ui.getByRole("alert")).toContainText("Another editor")
    const updated = ui.locator("article[data-changed=true]")
    await expect(updated).toContainText("Kit Allen")
    await expect(updated).toContainText("Wait for the tide.")
    await expect(ui.getByRole("textbox", { name: "Writer", exact: true })).toHaveValue("@alex")
    expect((await read()).entries[a]).toBeUndefined()
    await button(ui, "Save changes").click()
    await expect(ui.locator(".ax-saved")).toBeVisible()
    const after = await read()
    expect(after.entries[a]).toMatchObject({ version: 1, writer: "@alex", urgent: false, brief: "" })
    expect(after.entries[b]).toMatchObject({
      version: 2,
      writer: "@alex",
      urgent: true,
      brief: "Wait for the tide.",
    })
    await ui.getByRole("button", { name: /A borrowed radio .*@alex/ }).click()
    await button(ui, "Unassigned").click()
    await button(ui, "Cancel").click()
    await button(ui, "Keep editing").click()
    await expect(ui.getByRole("textbox", { name: "Writer", exact: true })).toHaveValue("")
    await button(ui, "Cancel").click()
    await button(ui, "Discard").click()
    await expect(ui.locator(".ax-task")).toHaveCount(8)
    expect(await read()).toEqual(after)
  } finally {
    await peer.close()
  }
})

test("a newer script blocks an assignment against the wrong scene without dropping the draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script } = await load(page)
  await open(page)
  const ui = desk(page)
  const task = ui.getByRole("button", { name: /1 The last passenger Unassigned/ })
  await expect(task).toHaveAccessibleDescription(/Words \d+ · Dialogue lines 2/)
  await task.click()
  const input = ui.getByRole("textbox", { name: "Writing brief" })
  await input.fill("Let the caller finish.")
  await request(page, "save", { project: { ...script, title: "New route" } })
  await button(ui, "Save changes").click()
  await expect(ui.getByRole("alert")).toContainText("Load the latest revision")
  await expect(input).toHaveValue("Let the caller finish.")
  await expect(button(ui, "Save changes")).toBeDisabled()
  expect((await request<Schedule>(page, "sceneAssignments", { id: script.id, revision: 2 })).entries).toEqual(
    {},
  )
})

test("narrow layouts keep the filter, search, scene access and schedule actions separate", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script } = await load(page)
  await open(page)
  const ui = desk(page)
  for (const width of [1300, 902, 900, 700, 550, 390, 320]) {
    await page.setViewportSize({ width, height: 705 })
    await expect
      .poll(() =>
        ui.evaluate((node) => {
          const rect = (s: string) => node.querySelector(s)!.getBoundingClientRect()
          const tools = node.querySelectorAll(".ax-footer button")
          const a = tools[0].getBoundingClientRect(),
            b = tools[1].getBoundingClientRect()
          const icon = rect(".world-search svg"),
            field = rect(".world-search input")
          return (
            a.width > 80 &&
            b.width > 80 &&
            (a.right <= b.left || a.bottom <= b.top) &&
            b.right <= node.getBoundingClientRect().right &&
            icon.right < field.left &&
            field.width >= 108 &&
            node.scrollWidth <= node.clientWidth + 1
          )
        }),
      )
      .toBe(true)
  }
  await button(ui, "Filter").click()
  await button(ui, "Unassigned").click()
  await expect(ui.locator(".ax-task")).toHaveCount(7)
  await ui.locator(".world-search svg").click()
  await page.keyboard.type("dawn")
  await expect(ui.locator(".ax-task")).toHaveCount(1)
  await button(ui, "Open in script · Ferry at dawn").click()
  await expect(page.locator("#b-" + script.scenes[7].blocks[0].id)).toBeVisible()
})

test("a card selection starts a single edit and leaves the board and the script intact", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { read, script } = await load(page)
  await page.getByRole("tab", { name: "Scene cards", exact: true }).click()
  const board = page.locator(".cb-desk")
  await board.getByRole("checkbox", { name: /Select scene .*The last passenger/ }).press("Space")
  await board.getByRole("checkbox", { name: /Select scene .*Low water/ }).press("Space")
  await button(board, "Scene assignments").click()
  const ui = desk(page)
  await expect(ui.locator(".ax-preview article")).toHaveCount(2)
  await button(ui, "Assign to me").click()
  await button(ui, "Save changes").click()
  await expect(ui.locator(".ax-saved")).toHaveText("Assignments saved · 2")
  await button(ui, "Close").click()
  await expect(board.getByRole("checkbox", { checked: true })).toHaveCount(2)
  expect(Object.keys((await read()).entries).sort()).toEqual(
    [script.scenes[0].id, script.scenes[3].id].sort(),
  )
  expect(await request(page, "get", { id: script.id })).toEqual(script)
})

test("the scene inspector follows a new brief without moving the caret and reflects a cleared assignment", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script, ref } = await load(page)
  const peer = await browser.newPage()
  try {
    await signIn(peer, "admin")
    const scene = script.scenes[0]
    const panel = page.locator(".properties")
    const current = panel.getByRole("group", { name: "Writing brief" })
    await expect(button(panel, "Assign scene")).toBeVisible()
    const edit = (version: number, fields: object) =>
      request(
        peer,
        "assignScenes",
        { ...ref, edit: { scenes: [{ id: scene.id, version }], ...fields } },
        users.admin.username,
      )
    await edit(0, { writer: "@alex", brief: "Keep the final pause.", urgent: true, deadline: "2020-01-01" })
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await expect(current).toContainText("Keep the final pause.")
    await expect(current).toContainText("Overdue")
    const line = page.locator(".manuscript .paragraph textarea").first()
    await line.focus()
    await line.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(4, 9))
    await edit(1, { writer: "Kit Allen", brief: "Hold on the water.\n".repeat(22) })
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    await expect(current).toContainText("Kit Allen")
    await expect(current.locator("p")).toContainText("Hold on the water.")
    await expect(line).toBeFocused()
    expect(await line.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([
      4, 9,
    ])
    await button(current, "Show details").click()
    await expect(current.locator("p")).toHaveAttribute("data-open", "true")
    await button(current, "Hide details").click()
    await edit(2, { writer: "", brief: "", urgent: false, deadline: "" })
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    await expect(button(panel, "Assignment cleared")).toBeVisible()
    await expect(current).toHaveCount(0)
    await button(panel, "Assignment cleared").click()
    await expect(button(desk(page), "Assignment history")).toBeVisible()
    await button(desk(page), "Cancel").click()
    await button(desk(page), "Close").click()
    expect(await request<Project>(page, "get", { id: ref.id })).toEqual(script)
  } finally {
    await peer.close()
  }
})

test("reuse only selected historical fields, keeping the current deadline and unsaved writer", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script, ref, read } = await load(page)
  const id = script.scenes[0].id
  for (let n = 0; n < 15; n++)
    await request(page, "assignScenes", {
      ...ref,
      edit: {
        scenes: [{ id, version: n }],
        writer: "Kit Allen",
        brief: "Version " + (n + 1),
        deadline: n ? "2029-08-23" : "2027-05-07",
        urgent: n === 0,
      },
    })
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await button(page.locator(".properties"), "Edit assignment").click()
  const ui = desk(page)
  const history = page.getByRole("dialog", { name: "Assignment history", exact: true })
  const writer = ui.getByRole("textbox", { name: "Writer", exact: true })
  const brief = ui.getByRole("textbox", { name: "Writing brief" })
  await writer.fill("June Hart")
  await button(ui, "Assignment history").click()
  await expect(history.locator(".ah-item")).toHaveCount(12)
  await expect(history.locator(".ah-compare")).toContainText("June Hart")
  await button(history, "Older").click()
  await expect(history.locator(".ah-item")).toHaveCount(2)
  await history.locator(".ah-item").last().click()
  await expect(history.locator(".ah-compare")).toContainText("Version 1")
  await history.getByRole("checkbox", { name: "Writing brief", exact: true }).press("Space")
  await button(history, "Use selected fields · 1").click()
  await expect(brief).toHaveValue("Version 1")
  await expect(writer).toHaveValue("June Hart")
  expect((await read()).entries[id].version).toBe(15)
  await button(ui, "Save changes").click()
  await expect(ui.locator(".ax-saved")).toBeVisible()
  await button(ui, "Close").click()
  const row = (await read()).entries[id]
  expect(row).toEqual({
    writer: "June Hart",
    brief: "Version 1",
    deadline: "2029-08-23",
    urgent: false,
    author: "Alex Martin",
    version: 16,
  })
  await expect(page.locator(".sb-brief")).toContainText("June Hart")
  await expect(page.locator(".sb-brief p")).toHaveText("Version 1")
  expect(await request<Project>(page, "get", { id: ref.id })).toEqual(script)
})

test("a changed assignment cannot mix history versions or replace a pending handoff", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { ref, script, read } = await load(page)
  const id = script.scenes[0].id
  const edit = (version: number, brief: string) =>
    request(page, "assignScenes", { ...ref, edit: { scenes: [{ id, version }], brief } })
  await edit(0, "Keep the rain.")
  await edit(1, "Leave the platform empty.")
  await open(page)
  const ui = desk(page)
  await ui.getByRole("button", { name: /The last passenger Leave the platform empty\./ }).click()
  const field = ui.getByRole("textbox", { name: "Writer", exact: true })
  await field.fill("Jay")
  await edit(2, "Let the train arrive early.")
  await button(ui, "Assignment history").click()
  const history = page.getByRole("dialog", { name: "Assignment history", exact: true })
  await expect(history.getByRole("alert")).toContainText("The script or assignment changed")
  await expect(history.locator(".ah-field")).toHaveCount(0)
  await button(history, "Cancel").click()
  await expect(field).toHaveValue("Jay")
  await button(ui, "Save changes").click()
  await expect(ui.getByRole("alert")).toContainText("Another editor")
  expect((await read()).entries[id]).toMatchObject({
    version: 3,
    writer: "",
    brief: "Let the train arrive early.",
  })
  await button(ui, "Assignment history").click()
  await expect(history.locator(".ah-item")).toHaveCount(2)
  await expect(history.locator(".ah-compare")).toContainText("Let the train arrive early.")
  await history.getByRole("checkbox", { name: "Writing brief", exact: true }).press("Space")
  await history.locator(".ah-item").first().click()
  await expect(button(history, "Use selected fields · 1")).toBeEnabled()
  await history.locator(".ah-item").last().click()
  await expect(button(history, "Use selected fields · 0")).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(history).toHaveCount(0)
  await expect(field).toHaveValue("Jay")
  await button(ui, "Save changes").click()
  await expect(ui.locator(".ax-saved")).toBeVisible()
  expect((await read()).entries[id]).toMatchObject({
    version: 4,
    writer: "Jay",
    brief: "Let the train arrive early.",
  })
})

test("calendar drill-down keeps hidden selections separate from writing and CSV results", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script, ref, read } = await load(page)
  const due = async (indices: number[], deadline: string) =>
    request(page, "assignScenes", {
      ...ref,
      edit: {
        scenes: indices.map((i) => ({ id: script.scenes[i].id, version: 0 })),
        deadline,
        writer: "Kit Allen",
      },
    })
  await due([0, 1], "2032-05-09")
  await due([2, 4], "2032-05-11")
  await due([6], "2032-08-14")
  const before = await read()
  await open(page)
  const ui = desk(page)
  await ui.getByRole("radio", { name: "Calendar" }).click()
  const may = ui.locator('[data-date="2032-05-09"]')
  await expect(may.locator("b")).toHaveText("2")
  await expect(ui.locator(".ax-task")).toHaveCount(4)
  await may.click()
  await expect(ui.locator(".ax-task")).toHaveCount(2)
  await ui.getByRole("checkbox", { name: "Select all matches" }).press("Space")
  await button(ui, "Next deadline").click()
  await expect(ui.locator(".ax-totals")).toContainText("Outside the filter · 2")
  await expect(button(ui, "Final 3 Harbour lights Kit Allen May 11, 2032")).toBeVisible()
  await button(ui, "Next deadline").click()
  await expect(ui.locator(".ax-task")).toHaveCount(1)
  await expect(button(ui, "Draft 7 A second signal Kit Allen Aug 14, 2032")).toBeVisible()
  await button(ui, "Previous deadline").click()
  await button(ui, "Entire month").click()
  await expect(ui.locator(".ax-task")).toHaveCount(4)
  await button(ui, "No deadline").click()
  await expect(ui.locator(".ax-task")).toHaveCount(3)
  await ui.getByRole("checkbox", { name: "Selection · Ferry at dawn" }).press("Space")
  const ready = page.waitForEvent("download")
  await button(ui, "Export schedule as CSV").click()
  const csv = await readFile(await (await ready).path(), "utf8")
  expect(csv.trim().split("\r\n")).toHaveLength(4)
  expect(csv).toContain("The last passenger")
  expect(csv).toContain("Ferry at dawn")
  expect(csv).not.toContain("Harbour lights")
  await ui.getByRole("radio", { name: "List" }).click()
  await expect(ui.locator(".ax-task")).toHaveCount(8)
  await expect(ui.locator(".ax-totals")).toContainText("Selected · 3")
  await button(ui, "Write these scenes").click()
  await expect(page.locator(".flow-bar .flow-index")).toHaveText("1 / 3")
  expect(await read()).toEqual(before)
})

test("plan from the calendar reserves hidden work, excludes final scenes and reviews the new dates before saving", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script, ref, read } = await load(page)
  const ids = script.scenes.map((s) => s.id)
  const assign = (i: number[], fields: object) =>
    request(page, "assignScenes", {
      ...ref,
      edit: { scenes: i.map((n) => ({ id: ids[n], version: 0 })), ...fields },
    })
  await assign([0, 1, 2], { writer: "Alex", brief: "Keep the lights on.", urgent: true })
  await assign([3], { writer: "alex", deadline: "2028-02-25" })
  await assign([4], { writer: "Kit Allen" })
  const before = await read()
  await open(page)
  const ui = desk(page)
  await ui.getByRole("radio", { name: "Calendar" }).click()
  await button(ui, "No deadline").click()
  for (const n of [0, 1, 2, 4]) {
    await ui
      .getByRole("checkbox", { name: "Selection · " + script.scenes[n].title, exact: true })
      .press("Space")
  }
  await ui.locator('[data-date="2028-02-25"]').click()
  await button(ui, "Plan deadlines").click()
  const plan = page.getByRole("dialog", { name: "Plan deadlines" })
  const due = (index: number) => plan.locator('[data-scene="' + ids[index] + '"] time')
  await expect(plan.locator(".adl-proposal")).toHaveCount(3)
  await expect(plan).toContainText("Final scenes excluded · 1")
  await expect(due(4)).toHaveAttribute("datetime", "2028-02-25")
  await expect(due(0)).toHaveAttribute("datetime", "2028-02-28")
  await expect(due(1)).toHaveAttribute("datetime", "2028-02-29")
  await button(plan, "Monday").click()
  await expect(due(0)).toHaveAttribute("datetime", "2028-02-29")
  await expect(due(1)).toHaveAttribute("datetime", "2028-03-01")
  await plan.locator(".number-field__input").press("ArrowUp")
  await expect(due(0)).toHaveAttribute("datetime", "2028-02-25")
  await expect(due(1)).toHaveAttribute("datetime", "2028-02-29")
  expect(await read()).toEqual(before)
  await button(plan, "Save changes").click()
  await expect(ui.locator(".ax-saved")).toContainText("Assignments saved · 3")
  await expect(ui.locator('[data-date="2028-02-25"] b')).toHaveText("3")
  const after = await read()
  expect(after.entries[ids[0]]).toMatchObject({
    writer: "Alex",
    brief: "Keep the lights on.",
    urgent: true,
    deadline: "2028-02-25",
    version: 2,
  })
  expect(after.entries[ids[1]].deadline).toBe("2028-02-29")
  expect(after.entries[ids[2]]).toEqual(before.entries[ids[2]])
  expect(after.entries[ids[3]]).toEqual(before.entries[ids[3]])
  expect(await request<Project>(page, "get", { id: script.id })).toEqual(script)
})

test("a new reservation forces an explicit refresh and a second review of the calendar plan", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script, ref, read } = await load(page)
  const [first, other, , dated] = script.scenes.map((s) => s.id)
  const set = (id: string) =>
    request(page, "assignScenes", {
      ...ref,
      edit: { scenes: [{ id, version: 0 }], deadline: "2028-02-25", writer: id === dated ? "Jay" : "" },
    })
  await set(dated)
  await open(page)
  const ui = desk(page)
  await ui.getByRole("checkbox", { name: "Selection · The last passenger" }).press("Space")
  await ui.getByRole("radio", { name: "Calendar" }).click()
  await ui.locator('[data-date="2028-02-25"]').click()
  await button(ui, "Plan deadlines").click()
  const plan = page.getByRole("dialog", { name: "Plan deadlines" })
  const due = plan.locator("time")
  await expect(due).toHaveAttribute("datetime", "2028-02-25")
  await set(other)
  await button(plan, "Save changes").click()
  await expect(plan.getByRole("alert")).toContainText("Another editor")
  await expect(button(plan, "Save changes")).toBeDisabled()
  expect((await read()).entries[first]).toBeUndefined()
  await button(plan, "Refresh").click()
  await expect(due).toHaveAttribute("datetime", "2028-02-28")
  expect((await read()).entries[first]).toBeUndefined()
  await button(plan, "Save changes").click()
  await expect(ui.locator(".ax-saved")).toBeVisible()
  expect((await read()).entries[first].deadline).toBe("2028-02-28")
})

test("exact weekend dates and clearing a deadline use the normal change preview on a narrow screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script, ref, read } = await load(page)
  const [a, b] = script.scenes.map((s) => s.id)
  await request(page, "assignScenes", {
    ...ref,
    edit: { scenes: [{ id: a, version: 0 }], writer: "Kit", deadline: "2028-02-25", brief: "One last look." },
  })
  await open(page)
  const ui = desk(page)
  await page.setViewportSize({ width: 360, height: 720 })
  await ui.getByRole("checkbox", { name: "Selection · The last passenger" }).press("Space")
  await ui.getByRole("checkbox", { name: "Selection · A borrowed radio" }).press("Space")
  await ui.getByRole("radio", { name: "Calendar" }).click()
  await ui.locator('[data-date="2028-02-26"]').click()
  await expect(ui.locator(".ax-task")).toHaveCount(0)
  await button(ui, "Set deadline").click()
  await expect(ui.locator("article")).toHaveCount(2)
  await expect(ui.locator("article").first()).toContainText("Feb 26, 2028")
  expect((await read()).entries[b]).toBeUndefined()
  await button(ui, "Save changes").click()
  await expect(ui.locator(".ax-task")).toHaveCount(2)
  const now = await read()
  expect(now.entries[a]).toMatchObject({
    writer: "Kit",
    brief: "One last look.",
    deadline: "2028-02-26",
    version: 2,
  })
  expect(now.entries[b]).toMatchObject({ deadline: "2028-02-26", version: 1 })
  await ui.getByRole("checkbox", { name: "Select all matches" }).press("Space")
  await button(ui, "No deadline").click()
  await button(ui, "Clear deadline").click()
  await button(ui, "Save changes").click()
  await expect(ui.locator(".ax-task")).toHaveCount(8)
  const end = await read()
  expect(end.entries[a]).toMatchObject({ writer: "Kit", brief: "One last look.", deadline: "", version: 3 })
  expect(end.entries[b]).toMatchObject({ deadline: "", version: 2 })
})

test("an undated calendar keeps changes in preview when the start date or project is no longer valid", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { script, read } = await load(page)
  await open(page)
  const ui = desk(page)
  await ui.getByRole("radio", { name: "Calendar" }).click()
  await expect(button(ui, "No deadline")).toHaveAttribute("aria-pressed", "true")
  await button(ui, "Plan deadlines").click()
  const plan = page.getByRole("dialog", { name: "Plan deadlines" })
  await expect(plan.locator(".adl-proposal")).toHaveCount(7)
  await button(plan, "Clear · Start date").click()
  await expect(button(plan, "Save changes")).toBeDisabled()
  await expect(plan.locator(".adl-proposal")).toHaveCount(0)
  await button(plan, "Cancel").click()
  expect((await read()).entries).toEqual({})
  await button(ui, "Plan deadlines").click()
  await expect(plan.locator(".adl-proposal")).toHaveCount(7)
  await request(page, "save", { project: { ...script, title: "Night Crossing" } })
  await button(plan, "Save changes").click()
  await button(plan, "Refresh").click()
  await expect(plan.getByRole("alert")).toContainText("Load the latest revision")
  await expect(button(plan, "Save changes")).toBeDisabled()
  expect((await request<Schedule>(page, "sceneAssignments", { id: script.id, revision: 2 })).entries).toEqual(
    {},
  )
})

const inbox = (page: Page) => page.getByRole("dialog", { name: "Writing inbox", exact: true })
async function inboxFromScript(page: Page) {
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Writing inbox", exact: true }).click()
  await expect(inbox(page)).toBeVisible()
}
function assign(
  page: Page,
  p: Project,
  index: number,
  fields: object,
  version = 0,
  actor = users.editor.username,
) {
  return request(
    page,
    "assignScenes",
    { id: p.id, revision: 1, edit: { scenes: [{ id: p.scenes[index].id, version }], ...fields } },
    actor,
  )
}

test("writing inbox follows a shared assignment across identical projects without inheriting ownership", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "editor")
  const original = manuscript()
  const p = await request<Project>(page, "save", { project: original })
  await assign(page, p, 0, { writer: "@alex", brief: "Hold the last shot." })
  await assign(page, p, 2, { writer: "@alex", brief: "Already final." })
  await assign(page, p, 3, { writer: "Mara", brief: "Keep the old ticket." })
  const peer = await browser.newPage()
  const kit = users.admin.username
  try {
    await signIn(peer, "admin")
    const q = await request<Project>(
      peer,
      "save",
      {
        project: {
          ...original,
          id: "second",
          scenes: original.scenes.map((s, i) => (i === 3 ? { ...s, title: "Water under the bridge" } : s)),
        },
      },
      kit,
    )
    await assign(peer, q, 3, { writer: "@alex", brief: "Wait for the tide.", urgent: true }, 0, kit)
    const grant = (access: string, version: number) =>
      request(
        peer,
        "updateProjectAccess",
        { id: q.id, version, owner: kit, members: [{ username: "alex", access }] },
        kit,
      )
    await grant("reviewer", 1)
    await button(page, "Writing inbox").click()
    const dialog = inbox(page),
      entries = dialog.locator(".ib-entry")
    await expect(entries).toHaveCount(1)
    await expect(entries.first()).toContainText("The last passenger")
    await grant("editor", 2)
    await button(dialog, "Refresh").click()
    await expect(entries).toHaveCount(2)
    await expect(entries.first()).toContainText("North Pier · second")
    await entries.first().focus()
    await page.keyboard.press("ArrowDown")
    await expect(entries.nth(1)).toBeFocused()
    await expect(dialog.locator(".ib-scroll")).toContainText("Hold the last shot.")
    await button(dialog, "Open in script").click()
    await expect(page.locator(".scene-title")).toHaveText(p.scenes[0].title)
    await expect(button(page, "Project access")).toBeVisible()
    await expect(page.locator(".manuscript .slug")).toBeFocused()
    const text = page.locator("#b-" + p.scenes[0].blocks[0].id)
    await text.fill("The pier is empty.")
    await inboxFromScript(page)
    await expect(entries).toHaveCount(2)
    expect((await request<Project>(page, "get", { id: p.id })).scenes[0].blocks[0].text).toBe(
      "The pier is empty.",
    )
    await dialog
      .getByRole("button", { name: /High priority/ })
      .first()
      .click()
    await expect(entries).toHaveCount(1)
    await expect(dialog.locator(".ib-detail")).toContainText("Wait for the tide.")
    await assign(peer, q, 3, { brief: "Start at low tide." }, 1, kit)
    await button(dialog, "Open in script").click()
    await expect(dialog.getByRole("alert")).toContainText("assignment changed")
    await expect(dialog.locator(".ib-detail")).toContainText("Start at low tide.")
    await button(dialog, "Open in script").click()
    await expect(page.locator(".scene-title")).toHaveText("Water under the bridge")
    await expect(page.locator(".manuscript .slug")).toBeFocused()
    await expect(button(page, "Project access")).toHaveCount(0)
    await expect(page.locator(".properties")).toContainText("Start at low tide.")
  } finally {
    await peer.close()
  }
})

test("writing inbox filters across pages and keeps the magnifier outside the text at narrow widths", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("North Pier", "Room 1")
  for (let n = 2; n <= 44; n++) project.scenes.push(makeScene("Room " + n))
  const p = await request<Project>(page, "save", { project })
  await request(page, "assignScenes", {
    id: p.id,
    revision: 1,
    edit: { scenes: p.scenes.map((s) => ({ id: s.id, version: 0 })), writer: "Mara" },
  })
  await assign(page, p, 43, { writer: "", brief: "Open the green case." }, 1)
  await button(page, "Writing inbox").click()
  const dialog = inbox(page),
    entries = dialog.locator(".ib-entry")
  await button(dialog, "Clear filters").click()
  await expect(entries).toHaveCount(40)
  await button(dialog, "41–44").click()
  await expect(entries).toHaveCount(4)
  await expect(entries.last()).toContainText("Room 44")
  await dialog.getByRole("combobox", { name: "Writer" }).click()
  await page.getByRole("option", { name: "Unassigned", exact: true }).click()
  await expect(entries).toHaveCount(1)
  await expect(dialog.locator(".ib-pages")).toHaveCount(0)
  const field = dialog.locator(".world-search")
  for (const width of [1360, 916, 701, 390, 320]) {
    await page.setViewportSize({ width, height: 710 })
    await expect
      .poll(() =>
        field.evaluate((el) => {
          const icon = el.querySelector("svg")!.getBoundingClientRect()
          const input = el.querySelector("input")!.getBoundingClientRect()
          return (
            icon.width >= 13 &&
            icon.right < input.left &&
            input.width > 115 &&
            input.right <= el.getBoundingClientRect().right
          )
        }),
      )
      .toBe(true)
  }
  await field.locator("label svg").click()
  await expect(field.getByRole("textbox")).toBeFocused()
  await page.keyboard.type("green case")
  await entries.first().click()
  await expect(dialog.locator(".ib-scroll")).toContainText("Open the green case.")
  await button(dialog, "Back").click()
  await expect(entries.first()).toBeFocused()
  await expect(field.getByRole("textbox")).toHaveValue("green case")
  await entries.first().click()
  await button(dialog, "Open in script").click()
  await expect(page.locator(".scene-title")).toHaveText("Room 44")
})

test.describe("workspace without project memberships", () => {
  test.use({ managed: false })
  test("writing inbox opens the requested scene from Projects and keeps undo inside the current script", async ({
    signIn,
    page,
  }) => {
    await signIn(page, "editor")
    await expect(page.locator(".scene-title")).toBeVisible()
    const p = await request<Project>(page, "save", { project: manuscript() })
    await assign(page, p, 3, { writer: "@alex" })
    await assign(page, p, 5, { writer: "@alex", brief: "Rescue the ferry." })
    await page.getByRole("button", { name: /^Projects · .+/ }).click()
    await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
    await button(page, "Writing inbox").click()
    const dialog = inbox(page)
    await dialog.locator(".ib-entry").last().click()
    await button(dialog, "Open in script").click()
    await expect(page.locator(".scene-title")).toHaveText(p.scenes[5].title)
    const text = page.locator("#b-" + p.scenes[5].blocks[0].id)
    await text.fill("A last call.")
    await inboxFromScript(page)
    await expect(dialog.locator(".ib-entry")).toHaveCount(2)
    await button(dialog, "Open in script").click()
    await expect(page.locator(".scene-title")).toHaveText(p.scenes[3].title)
    await expect(page.locator(".manuscript .slug")).toBeFocused()
    await page.keyboard.press("Control+z")
    await expect
      .poll(async () => (await request<Project>(page, "get", { id: p.id })).scenes[5].blocks[0].text)
      .toBe(p.scenes[5].blocks[0].text)
  })
})

test("scene reservations in the inspector require consent and survive switching scenes", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { script, ref } = await load(page)
  const detail = page.locator(".properties")
  const ui = page.getByRole("dialog", { name: "Scene reservation", exact: true })
  const sceneId = script.scenes[0].id
  const read = () => request<{ current: null | { holder: string }; revision: number }>(
    page, "sceneReservation", { id: ref.id, sceneId },
  )
  await button(detail, "Reserve scene").click()
  await expect(ui).toContainText("visible to project editors")
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(button(ui, "Reserve for 30 min")).toBeVisible()
  await page.setViewportSize({ width: 1360, height: 850 })
  await button(ui, "Cancel").click()
  expect((await read()).current).toBeNull()
  await button(detail, "Reserve scene").click()
  await button(ui, "Reserve for 30 min").click()
  await expect(detail.locator(".sr-hold")).toContainText("Reserved by you")
  expect(await read()).toMatchObject({ revision: 1, current: { holder: "alex" } })
  await page.getByText("A borrowed radio", { exact: true }).first().click()
  await expect(page.locator(".scene-title")).toHaveText("A borrowed radio")
  await expect(button(detail, "Reserve scene")).toBeVisible()
  await page.getByText("The last passenger", { exact: true }).first().click()
  await expect(detail.locator(".sr-hold")).toContainText("Reserved by you")
  await button(detail, "Scene reservation").click()
  await button(ui, "Release scene").click()
  await expect(button(detail, "Reserve scene")).toBeVisible()
  expect((await read()).current).toBeNull()
})

test("a scene reservation stops autosave without losing the draft or opening a merge", async ({
  page, browser, signIn,
}) => {
  await signIn(page, "editor")
  const { script } = await load(page)
  const owner = await browser.newPage()
  try {
    await signIn(owner, "admin")
    const scene = script.scenes[0]
    const target = { id: script.id, sceneId: scene.id }
    const { current } = await request<{ current: { token: number } }>(
      owner, "updateSceneReservation", { ...target, edit: { kind: "reserve", revision: 1 } }, users.admin.username,
    )
    const line = page.locator("#b-" + scene.blocks[0].id)
    const edit = "Two more bells from the far side of the pier."
    await line.fill(edit)
    const alert = page.locator(".problem[role=alert]")
    await expect(alert).toContainText("Another writer has reserved")
    await expect(button(alert, "Review changes")).toHaveCount(0)
    await expect(button(alert, "Save a copy")).toBeEnabled()
    await expect(button(alert, "JSON")).toBeEnabled()
    await expect(line).toHaveValue(edit)
    const saved = () => request<Project>(page, "get", { id: script.id })
    expect((await saved()).revision).toBe(1)
    await request(owner, "updateSceneReservation", {
      ...target, edit: { kind: "release", token: current.token },
    }, users.admin.username)
    await button(alert, "Try again").click()
    await expect(alert).toHaveCount(0)
    await expect.poll(async () => (await saved()).scenes[0].blocks[0].text).toBe(edit)
  } finally {
    await owner.close()
  }
})

test("nested schedules and story workloads keep multilingual writer order as the script grows", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const p = makeProject("Night Express", "Departure")
  for (let i = 1; i < 96; i++) p.scenes.push(makeScene("Cue " + i))
  const leaves = p.scenes.map(({ id }) => ({ type: "scene" as const, id }))
  p.outline = [
    {
      type: "group",
      id: "act",
      kind: "act",
      title: "Departure",
      summary: "",
      children: [
        {
          type: "group",
          id: "port",
          kind: "sequence",
          title: "Night crossing",
          summary: "",
          children: leaves.slice(0, 85),
        },
        ...leaves.slice(85),
      ],
    },
  ]
  p.storylines = [
    {
      id: "route",
      title: "Signal route",
      summary: "",
      status: "draft",
      color: "#117788",
      beats: [0, 95].map((i) => ({
        id: "b" + i,
        sceneId: p.scenes[i].id,
        title: "Turn " + i,
        description: "",
        status: "draft",
      })),
    },
  ]
  p.scenes.forEach((s, i) => {
    if (i % 2 === 0) s.storylineIds = ["route"]
    s.blocks = [makeBlock("action", "Listen for signal " + i)]
  })
  p.scenes[84].omitted = true
  p.scenes[84].productionNumber = "85"
  const { script, ref } = await load(page, p)
  const names = ["📝 Desk", "Ωmega", "李", "Åsa", "Zoe\u0308", "Alpha", "Zoë"]
  for (const [j, writer] of names.entries()) {
    await request(page, "assignScenes", {
      ...ref,
      edit: {
        writer,
        deadline: "2034-03-26",
        scenes: script.scenes
          .filter((s, i) => !s.omitted && i % names.length === j)
          .map(({ id }) => ({ id, version: 0 })),
      },
    })
  }
  const ui = desk(page)
  const part = ui.getByRole("combobox", { name: "Part of script" })
  const choose = async (label: string, count: number) => {
    await part.click()
    await part.press("ControlOrMeta+a")
    await page.keyboard.insertText(label)
    const option = page.getByRole("option", { name: new RegExp("^" + label) })
    await expect(option).toContainText("Scenes · " + count)
    if (label === "Night crossing") await expect(option).toContainText("Departure")
    await option.click()
    await expect(part).toHaveValue(label)
  }
  const csv = async (revision: number, count: number) => {
    const file = page.waitForEvent("download")
    await button(ui, "Export schedule as CSV").click()
    const rows = (await readFile(await (await file).path(), "utf8")).trim().split("\r\n").slice(1)
    expect(rows).toHaveLength(count)
    return rows.map((row) => {
      // The fixture uses no embedded commas or quotes.
      const fields = row.split(",").map((field) => field.replace(/^"|"$/g, ""))
      expect(fields[3]).toBe(String(revision))
      fields.splice(3, 1)
      return fields
    })
  }
  const compare = async (paged: boolean) => {
    const revision = paged ? 2 : 1
    await choose("Night crossing", 84)
    await button(ui, "Sort").click()
    await page.getByRole("menuitem", { name: "Writer", exact: true }).click()
    await expect(ui.locator(".ax-task").first()).toContainText("Alpha")
    const group = await csv(revision, 84)
    expect(group[0][0]).toBe(script.scenes[5].id)
    expect(group.at(-1)?.[0]).toBe(script.scenes[77].id)
    if (paged) {
      await button(ui, "Next page of matches").click()
      await expect(ui.locator(".sk-page")).toContainText("41–80 / 84")
    } else {
      await button(ui, "Scenes · 41–80").click()
      await expect(ui.locator(".play-pages")).toContainText("41–80 / 84")
    }
    await expect(ui.locator(".ax-task").first()).toContainText(group[40][2])
    await choose("Signal route", 48)
    if (paged) {
      await expect(ui.locator(".sk-page")).toContainText("1–40 / 48")
      await button(ui, "Open scenes by writer").click()
    }
    const team = ui.locator(".ax-team .ax-pair")
    await expect(team).toHaveCount(6)
    const totals = await team.allTextContents()
    const story = await csv(revision, 48)
    expect(story.map(([id]) => id)).toContain(script.scenes[95].id)
    expect(new Set(story.map(([id]) => id)).size).toBe(48)
    await ui.getByRole("radio", { name: "Calendar" }).click()
    await expect(ui.locator('[data-date="2034-03-26"] b')).toHaveText("48")
    const search = paged
      ? ui.getByRole("searchbox")
      : ui.getByRole("textbox", { name: "Scene, writer or brief" })
    await search.fill("Cue 95")
    await expect(team).toHaveCount(1)
    await expect(team.first()).toContainText(names[95 % names.length])
    await expect(ui.locator('[data-date="2034-03-26"] b')).toHaveText("1")
    if (paged && process.env.PLOTEMA_PAGE_SHOTS) {
      await page.mouse.move(1, 1)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/desk-" + browserName + ".png",
        animations: "disabled",
      })
    }
    await search.fill("")
    await expect(team).toHaveCount(6)
    return { group, story, totals }
  }
  await open(page)
  const full = await compare(false)
  await button(ui, "Close").click()
  await page.reload()
  const extra = Array.from({ length: 430 }, (_, i) => makeScene("Appendix " + i))
  script.scenes.push(...extra)
  script.outline!.push(...extra.map(({ id }) => ({ type: "scene" as const, id })))
  await request(page, "expandScript", { ...ref, project: script })
  await button(page, "Refresh projects").click()
  await button(page, script.title).click()
  const reads: object[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    if (action === "sceneAssignments" && payload.view?.board?.scopes) reads.push(payload)
  })
  await button(page, "Scene assignments").click()
  await expect(ui.locator(".sk-page")).toContainText("1–40 / 525")
  expect(reads).toHaveLength(0)
  expect(await compare(true)).toEqual(full)
  expect(reads).toHaveLength(1)
  await button(ui, "Open scenes by writer").click()
  await ui.getByRole("radio", { name: "List" }).click()
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(part).toHaveValue("Signal route")
  await expect(ui.locator(".sk-page")).toContainText("1–40 / 48")
  expect(await ui.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/narrow-" + browserName + ".png",
      animations: "disabled",
    })
  await button(ui, "Write these scenes").click()
  const bar = page.locator(".sw-schedule")
  await expect(bar).toContainText("Signal route")
  await expect(bar).toContainText("1 / 48")
})

test("select all matches pins the filtered schedule and keeps checks outside that scope", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = manuscript()
  const outside = p.scenes[0]
  for (let i = 1; i <= 82; i++) {
    const s = makeScene("Landing " + i)
    s.section = "Crossing"
    p.scenes.push(s)
  }
  const last = p.scenes.at(-1)!
  const ref = { id: p.id, revision: 2 }
  await request(page, "save", { project: p })
  await request(page, "expandScript", { id: p.id, revision: 1 })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await button(page, "Scene assignments").click()
  const ui = desk(page)
  await ui.getByRole("checkbox", { name: "Selection · The last passenger" }).press("Space")
  const part = ui.getByRole("combobox", { name: "Part of script" })
  await part.click()
  await part.press("ControlOrMeta+a")
  await page.keyboard.insertText("Crossing")
  await expect(page.getByRole("option", { name: /^Crossing/ })).toBeVisible()
  await part.press("ArrowDown")
  await part.press("Enter")
  await expect(ui.locator(".sk-page")).toContainText("1–40 / 82")
  await request(page, "assignScenes", {
    ...ref,
    edit: { scenes: [{ id: last.id, version: 0 }], writer: "Nia", brief: "Hold the shot." },
  })
  const all = button(ui, "Select all matches")
  await all.click()
  await expect(ui.getByRole("alert")).toContainText("The schedule changed")
  await expect(ui.locator(".sa-selection")).toContainText("Selected · 1 ")
  await button(ui, "Refresh").click()
  await all.click()
  await expect(ui.locator(".sa-selection")).toContainText("Selected · 83 ")
  await expect(ui.locator(".sa-selection")).toContainText("Outside this page 43")
  await button(ui, "Edit assignments").click()
  await button(ui, "Normal Priority").click()
  await page.getByRole("option", { name: "High priority", exact: true }).click()
  await button(ui, "Save changes").click()
  await expect(ui.locator(".ax-saved")).toContainText("83")
  const check = (sceneId: string) =>
    request<{ assignment: Record<string, unknown> | null }>(page, "sceneBrief", { ...ref, sceneId })
  expect((await check(last.id)).assignment).toMatchObject({
    urgent: true,
    writer: "Nia",
    brief: "Hold the shot.",
    version: 2,
  })
  expect((await check(outside.id)).assignment).toMatchObject({ urgent: true, version: 1 })
  expect((await check(p.scenes[1].id)).assignment).toBeNull()
})
