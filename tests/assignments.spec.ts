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
    await button(ui, "A borrowed radio").click()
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
  await button(ui, "The last passenger").click()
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
  await button(ui, "The last passenger").click()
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
