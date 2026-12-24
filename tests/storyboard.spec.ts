import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { expect, type Page, type Locator } from "@playwright/test"
import { example } from "../src/example"
import { type Project, makeProject, makeScene } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})
async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}
async function open(page: Page, project: Project) {
  const p = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(page.locator(".scene-title")).toHaveText(p.scenes[0].title)
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Storyboard").click()
  const board = page.locator(".sb")
  await expect(board).toBeVisible()
  const read = () => request(page, "get", { id: p.id })
  const shots = async () => (await read()).scenes[0].shots ?? []
  return { board, read, shots }
}
async function seek(page: Page, ms: number) {
  const position = await page.locator(".tc-position time").innerText()
  await button(page, "Go to time · " + position).click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("textbox").fill((ms / 1000).toFixed(3))
  await button(modal, "Go to time").click()
  await expect(page.locator(".sb-scale")).toHaveAttribute("aria-valuenow", String(ms))
}
async function download(page: Page, modal: Locator) {
  const file = page.waitForEvent("download")
  await button(modal, "Export").click()
  const result = await readFile(await (await file).path(), "utf8")
  // The download can complete before the dialog releases keyboard shortcuts.
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  return result
}
async function subtitles(page: Page) {
  await button(page, "Export subtitles").click()
  return download(page, page.getByRole("dialog"))
}
test("split a reaction, cut away, reorder and undo without changing the subtitle track", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = example()
  const { board, read, shots } = await open(page, story)
  const before = await subtitles(page)
  await seek(page, 7399)
  await expect(board.locator(".sb-stage-title")).toContainText("Carrier wave")
  await seek(page, 7400)
  await expect(board.locator(".sb-stage-title")).toContainText("Recognition")
  await seek(page, 8015)
  await button(board, "Split at playhead").click()
  await expect(board.locator(".sb-stage-title")).toContainText("03.02")
  await button(board, "Shot actions").click()
  await page.getByRole("menuitem", { name: "Start a new shot here" }).click()
  await expect(board.locator(".sb-stage-title")).toContainText("04.01")
  await button(board.locator(".sb-buttons"), "Move shot earlier").click()
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await shots())[2].panels[0].durationMs).toBe(4242)
  const changed = await read()
  expect(changed.scenes[0].blocks).toEqual(story.scenes[0].blocks)
  expect(changed.scenes[0].shots![2].castIds).toEqual(["mara"])
  expect(await subtitles(page)).toBe(before)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await shots())[2].panels[0].durationMs).toBe(615)
})
test("draft overlapping cues and resize the picture by keyboard and drag without changing dialogue", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = example(),
    scene = story.scenes[0]
  delete scene.shots
  for (const block of scene.blocks) block.timing = { durationMs: 2000 }
  scene.blocks[1].timing!.gapMs = -500
  const { board, read, shots } = await open(page, story)
  await button(board, "Draft from cues").click()
  await button(page.getByRole("dialog"), "Append shots · 7").click()
  const slider = board.getByRole("slider")
  await slider.press("Shift+ArrowLeft")
  await expect(board.locator(".sb-hold")).toBeAttached()
  await slider.press("End")
  await expect(board.locator(".sb-stage-title")).toContainText("Holding last panel")
  await button(board, "Match end of script").click()
  await expect(board.locator(".sb-hold")).toHaveCount(0)
  await slider.press("Home")
  const handle = board.locator('[data-trim="0"]')
  const rect = (await handle.boundingBox())!
  const width = (await slider.boundingBox())!.width
  const x = rect.x + 4,
    y = rect.y + 10
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + width / 10, y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await shots())[0]?.panels[0].durationMs).toBeGreaterThan(2700)
  const result = await read()
  expect(result.scenes[0].blocks).toEqual(scene.blocks)
  expect(result.scenes[0].shots![6].panels[0].durationMs).toBe(2100)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await shots())[0].panels[0].durationMs).toBe(1400)
})
test("a silent scene plays past its last cue, and selecting a later panel keeps the right frame after reload", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = makeProject("No dialogue", "In orbit"),
    s = p.scenes[0]
  s.blocks = []
  s.shots = [
    {
      ...example().scenes[0].shots![0],
      panels: [
        { id: "a", durationMs: 300, action: "Dark" },
        { id: "b", durationMs: 480, action: "Earthrise" },
      ],
    },
  ]
  const { board } = await open(page, p)
  await expect(board.locator(".sb-slate")).toContainText("Dark")
  await button(board, "Play").click()
  await expect(board.locator(".sb-scale")).toHaveAttribute("aria-valuenow", "780")
  await expect(board.locator(".sb-slate")).toContainText("Earthrise")
  await button(board, "Previous panel").click()
  await expect(board.locator(".sb-slate")).toContainText("Dark")
  await page.reload()
  await button(page, p.title).click()
  await expect(page.locator(".scene-title")).toHaveText("In orbit")
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Storyboard").click()
  await button(board, "Next panel").click()
  await expect(board.locator(".sb-slate")).toContainText("Earthrise")
})
test("group production setups without changing cut order or sharing images and notes by default", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example(),
    s = p.scenes[0]
  const base64 = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1])
  const blob = await request<{ mime: string; bytes: number; hash: string }>(page, "putAsset", {
    base64,
    mime: "image/png",
  })
  p.assets = [{ ...blob, id: "plate", name: "Reference.png", description: "" }]
  s.shots![0].panels[0].imageId = "plate"
  const { board, read } = await open(page, p)
  await page.getByRole("tab", { name: "Shot list", exact: true }).click()
  await board.getByText("Group by setup", { exact: true }).click()
  const list = board.locator(".table__row")
  await expect(list.nth(1)).toContainText("Keep the light on")
  await expect(list.nth(1)).toContainText("00:15.747")
  const modal = page.getByRole("dialog")
  await button(board, "Export storyboard").click()
  const safe = await download(page, modal)
  expect(safe).not.toContain("data:image/")
  expect(safe).not.toContain("Time the sweep")
  expect(safe).not.toContain("Fog swallows")
  await button(board, "Export storyboard").click()
  await modal.getByText("Embed panel images").click()
  await modal.getByText("Include private shot notes").click()
  const internal = await download(page, modal)
  expect(internal).toContain("data:image/png;base64," + base64)
  expect(internal).toContain("Time the sweep")
  expect((await read()).scenes[0].shots).toEqual(s.shots)
})

test("opening a long shot list follows the selection without covering the transport", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = example(),
    s = story.scenes[0]
  const shot = s.shots![0]
  s.shots = Array.from({ length: 90 }, (_, i) => ({
    ...shot,
    id: "shot-" + i,
    title: "Shot " + (i + 1),
    panels: [{ id: "panel-" + i, durationMs: 1000, action: "Track across the pier." }],
  }))
  const { board } = await open(page, story)
  await seek(page, 88000)
  await page.getByRole("tab", { name: "Shot list", exact: true }).click()
  const row = board.locator(".table__row[data-current=true]")
  await expect(row).toContainText("Shot 89")
  const visible = async () =>
    row.evaluate((node) => {
      const box = node.closest(".table__scroll-container")!
      const rect = box.getBoundingClientRect()
      const actual = node.getBoundingClientRect()
      const header = box.querySelector("thead")!.getBoundingClientRect()
      const top = rect.top + box.clientTop
      return actual.top >= top + header.height - 1 && actual.bottom <= top + box.clientHeight + 1
    })
  await expect.poll(visible).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(visible).toBe(true)
  await seek(page, 73500)
  await expect(row).toContainText("Shot 74")
  await expect.poll(visible).toBe(true)
  await seek(page, 71000)
  await expect(row).toContainText("Shot 72")
  await expect.poll(visible).toBe(true)
})

test("long camera labels fit beside their values in the German inspector", async ({ page, signIn }) => {
  await page.setViewportSize({ width: 1024, height: 760 })
  await signIn(page, "editor")
  const story = example()
  story.scenes[0].shots![0].movement = "Steady"
  const p = await request(page, "save", { project: story })
  await page.evaluate(() =>
    localStorage.setItem("preferences", JSON.stringify({ language: "de", theme: "light" })),
  )
  await page.reload()
  await button(page, p.title).click()
  await page.locator('.workbench-bar [data-view="storyboard"]').click()
  const field = page.locator(".sb-fields dt").filter({ hasText: "Kamerabewegung" })
  await expect(field).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const metrics = await field.evaluate((label) => {
    const range = document.createRange()
    range.selectNodeContents(label)
    const value = label.nextElementSibling!.getBoundingClientRect()
    const lines = Array.from(range.getClientRects())
    return { lines: lines.length, separate: lines.every((r) => r.right < value.left) }
  })
  expect(metrics).toEqual({ lines: 1, separate: true })
})

async function openPaged(page: Page, project: Project) {
  const { id } = await request(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page, project.scenes[0].blocks.length ? "Scene timing" : "Storyboard").click()
  const modal = page.locator(".pg-timing")
  if (project.scenes[0].blocks.length) await button(modal, "Storyboard").click()
  const board = modal.locator(".sb")
  await expect(board).toBeVisible()
  const read = async (revision: number, position = 0) =>
    (await request<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
      id, revision, position, sceneId: project.scenes[position].id,
    })).scene
  return { modal, board, read, id }
}

test("paged storyboard edits an existing shot and a linked cue in one revision after a lost reply", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const story = example()
  const { modal, board, read } = await openPaged(page, story)
  const before = await read(1)
  await expect(board.locator(".sb-stage-title")).toContainText("Across the shoals")
  await button(board, "Edit shot and panel").click()
  const editor = page.locator(".se-editor")
  await editor.getByRole("textbox", { name: "Panel action" }).fill("The searchlight pauses.")
  await button(editor, "Save").click()
  await expect(board).toContainText("The searchlight pauses.")
  await button(modal, "Undo").click()
  await expect(board).not.toContainText("The searchlight pauses.")
  await expect(button(modal, "Save")).toBeDisabled()
  await button(modal, "Redo").click()
  await expect(board).toContainText("The searchlight pauses.")
  await button(board, "Open in Timing").click()
  const duration = modal.getByRole("textbox", { name: "Duration (ms)", exact: true })
  await duration.fill("3421")
  await duration.press("Tab")
  await button(modal, "Storyboard").click()
  await expect(board).toContainText("The searchlight pauses.")
  const writes: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "saveScriptTiming") return route.continue()
    writes.push(payload)
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.abort()
  })
  await button(modal, "Save").click()
  await expect(modal).toHaveCount(0)
  const expected = structuredClone(before)
  expected.shots![0].panels[0].action = "The searchlight pauses."
  expected.blocks[0].timing = { ...before.blocks[0].timing, durationMs: 3421 }
  expect(writes).toEqual([{
    id: story.id, sceneId: before.id, position: 0, revision: 1, reconcile: true,
    attempt: { editor: expect.stringMatching(/^[0-9a-f-]{36}$/), number: 1 },
    changes: [{ lineId: before.blocks[0].id, timing: expected.blocks[0].timing }],
    storyboard: { shots: [expected.shots![0]] }, receiptOnly: true,
  }])
  expect(await read(2)).toEqual(expected)
  const history = page.locator(".pg-wording")
  await expect(history).toContainText("Storyboard")
  await button(history, "Undo").click()
  await expect(button(history, "Redo")).toBeEnabled()
  expect(await read(3)).toEqual(before)
  await button(history, "Redo").click()
  await expect(button(history, "Undo")).toBeEnabled()
  expect(await read(4)).toEqual(expected)
  expect(writes).toHaveLength(1)
  await button(page, "Scene timing").click()
  await button(modal, "Storyboard").click()
  await expect(board).toContainText("The searchlight pauses.")
})

test("paged storyboard recovers a panel image and dialogue timing together through undo, redo and reopening", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const story = example()
  const { modal, board, read, id } = await openPaged(page, story)
  const before = await read(1)
  const images = async (revision: number) =>
    (await request<{ rows: { id: string }[] }>(page, "scriptAssets", { id, revision, filter: "image" })).rows
  await button(board, "Next panel").click()
  await button(board, "Next panel").click()
  await expect(board.locator(".sb-stage-title")).toContainText("Carrier wave")
  await button(board, "Edit shot and panel").click()
  const editor = page.locator(".se-editor")
  const action = "The needle flickers in time with Eli’s voice."
  await editor.getByRole("textbox", { name: "Panel action" }).fill(action)
  const data = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1])
  await editor.locator('input[type="file"]').setInputFiles({
    name: "Meter.png", mimeType: "image/png", buffer: Buffer.from(data, "base64"),
  })
  await expect(editor.locator(".se-frame img")).toBeVisible()
  await button(editor, "Save").click()
  await expect(board.locator(".sb-stage img")).toHaveAttribute("alt", "Meter.png")
  await button(board, "Open in Timing").click()
  await expect(button(modal, "Cue 3 · Eli Ward")).toHaveAttribute("aria-current", "true")
  const duration = modal.getByRole("textbox", { name: "Duration (ms)", exact: true })
  await duration.fill("4150")
  await duration.press("Tab")
  expect(await images(1)).toEqual([])
  const writes: object[] = []
  const checks: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "checkScriptSceneSave") checks.push(payload.attempt)
    if (action !== "saveScriptTiming") return route.continue()
    writes.push(payload.attempt)
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort()
  })
  await button(modal, "Save").click()
  await expect(modal).toHaveCount(0)
  const files = await images(2)
  expect(files).toEqual([expect.objectContaining({ name: "Meter.png", usage: 1 })])
  const expected = structuredClone(before)
  const panel = expected.shots![1].panels[1]
  panel.action = action
  panel.imageId = files[0].id
  expected.blocks[2].timing = { ...before.blocks[2].timing, durationMs: 4150 }
  expect(await read(2)).toEqual(expected)

  const history = page.locator(".pg-wording")
  await button(history, "Undo").click()
  await expect(button(history, "Redo")).toBeEnabled()
  expect(await images(3)).toEqual([])
  expect(await read(3)).toEqual(before)
  await button(history, "Redo").click()
  await expect(button(history, "Undo")).toBeEnabled()
  expect(await images(4)).toEqual(files)
  expect(await read(4)).toEqual(expected)
  expect(writes).toEqual([{ editor: expect.any(String), number: 1 }])
  expect(checks).toEqual(writes)

  await page.reload()
  await button(page, story.title).click()
  await button(page, "Scene timing").click()
  await button(modal, "Cue 3 · Eli Ward").click()
  await expect(duration).toHaveValue("4150")
  await button(modal, "Storyboard").click()
  await expect(board.locator(".sb-entry[aria-pressed=true]")).toContainText(action)
  await expect(board.locator(".sb-stage img")).toHaveJSProperty("naturalWidth", 300)
})

test("paged storyboard finds cast and images beyond the first page without opening a second project", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const story = example()
  const data = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1])
  const file = await request<{ mime: string; bytes: number; hash: string }>(page, "putAsset", {
    mime: "image/png", base64: data,
  })
  story.assets = Array.from({ length: 41 }, (_, i) => ({
    ...file, id: "art-" + i, name: "Plate " + i + ".png", description: "",
  }))
  for (let i = 0; i < 85; i++) story.characters.push({
    id: "person-" + i, name: "Guard " + i, description: "Never send this biography", color: "#505050",
  })
  const actions: string[] = []
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call")) actions.push(req.postDataJSON().action)
  })
  const { modal, board, read } = await openPaged(page, story)
  const original = await read(1)
  await button(board, "Edit shot and panel").click()
  const editor = page.locator(".se-editor")
  await button(editor, "In frame").click()
  const cast = page.getByRole("dialog", { name: "In frame", exact: true })
  await cast.getByRole("searchbox").fill("Guard 84")
  await cast.getByRole("option", { name: /Guard 84/ }).click()
  await expect(button(editor, "Detach · Guard 84")).toBeVisible()
  await button(editor, "Panel image").click()
  const images = page.getByRole("dialog", { name: "Panel image", exact: true })
  await button(images, "Next page of matches").click()
  await images.getByRole("button", { name: /Plate 40.png/ }).click()
  await expect(editor.locator(".se-frame img")).toHaveAttribute("alt", "Plate 40.png")
  await button(editor, "Save").click()
  await expect(board.locator(".sb-stage img")).toHaveAttribute("alt", "Plate 40.png")
  await button(modal, "Save").click()
  await expect(modal).toHaveCount(0)
  original.shots![0].castIds = ["person-84"]
  original.shots![0].panels[0].imageId = "art-40"
  expect(await read(2)).toEqual(original)
  await button(page, "Scene timing").click()
  await button(modal, "Storyboard").click()
  await expect(board.locator(".sb-stage img")).toHaveAttribute("alt", "Plate 40.png")
  await expect(board.locator(".sb-inspector")).toContainText("Guard 84")
  expect(actions.filter((a) => ["get", "save", "compactScript", "copyScript"].includes(a))).toEqual([])
})

test("paged storyboard uploads art to a silent shot, navigates and exports the real scene number", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const story = makeProject("Orbit", "Prologue")
  const s = story.scenes[0]
  s.blocks = []
  story.scenes.push({ ...s, id: "second", title: "Moonrise", productionNumber: "2A" })
  const { modal, board, read, id } = await openPaged(page, story)
  await button(modal, "Next scene").click()
  await expect(modal.locator(".pg-timing-title")).toContainText("Moonrise")
  const data = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1])
  await button(board, "New shot").click()
  const editor = page.locator(".se-editor")
  await editor.getByRole("textbox", { name: "Panel action" }).fill("Earth hangs in the sky.")
  await editor.locator('input[type="file"]').setInputFiles({
    name: "Orbit.png", mimeType: "image/png", buffer: Buffer.from(data, "base64"),
  })
  await expect(editor.locator(".se-frame img")).toBeVisible()
  await button(editor, "Save").click()
  await expect(board.locator(".sb-stage img")).toHaveAttribute("alt", "Orbit.png")
  await button(modal, "Previous scene").click()
  await button(page, "Keep editing").click()
  await button(modal, "Undo").click()
  await expect(button(modal, "Save")).toBeDisabled()
  const files = (revision: number) => request<{ matches: number }>(page, "scriptAssets", { id, revision, filter: "image" })
  expect((await files(1)).matches).toBe(0)
  await button(modal, "Redo").click()
  await button(modal, "Previous scene").click()
  await button(page, "Save and continue").click()
  await expect(modal.locator(".pg-timing-title")).toContainText("Prologue")
  expect((await files(2)).matches).toBe(1)
  const saved = await read(2, 1)
  expect(saved.blocks).toEqual([])
  expect(saved.shots![0].panels[0].imageId).toBeTruthy()
  expect((await read(2)).shots).toBeUndefined()
  await button(modal, "Next scene").click()
  await button(board, "Export storyboard").click()
  const report = page.getByRole("dialog", { name: "Export storyboard", exact: true })
  await report.getByText("Embed panel images").click()
  const file = page.waitForEvent("download")
  await button(report, "Export").click()
  const html = await readFile(await (await file).path(), "utf8")
  expect(html).toContain("data:image/png;base64," + data)
  expect(html).toContain("2 · #2A")
  expect(html).toContain("Earth hangs in the sky.")
  await expect(report).toHaveCount(0)
  await button(modal, "Close").click()
  const history = page.locator(".pg-wording")
  await expect(history).toContainText("Storyboard")
  await button(history, "Undo").click()
  await expect(button(history, "Redo")).toBeEnabled()
  expect((await files(3)).matches).toBe(0)
  expect((await read(3, 1)).shots).toBeUndefined()
  await button(history, "Redo").click()
  await expect(button(history, "Undo")).toBeEnabled()
  expect((await files(4)).matches).toBe(1)
  expect(await read(4, 1)).toEqual(saved)
})

const reportDialog = (page: Page) => page.getByRole("dialog", { name: "Export storyboard", exact: true })
async function allBoards(page: Page, board: Locator) {
  await button(board, "Export storyboard").click()
  const form = reportDialog(page)
  await form.getByRole("button", { name: /Report range/ }).click()
  await page.getByRole("option", { name: "All scenes with shots", exact: true }).click()
  return form
}
async function downloadBoard(page: Page, form: Locator) {
  const waiting = page.waitForEvent("download")
  await button(form, "Export").click()
  const file = await waiting
  await expect(form).toHaveCount(0)
  return readFile(await file.path(), "utf8")
}

test("paged report keeps the draft, remote artwork and real scene numbers without publishing", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const story = example()
  delete story.outline
  const data = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1])
  const file = await request<{ mime: string; bytes: number; hash: string }>(page, "putAsset", {
    mime: "image/png", base64: data,
  })
  story.assets = [{ ...file, id: "art", name: "Reference.png", description: "Private reference" }]
  const first = story.scenes[0]
  for (const s of story.scenes.slice(1)) delete s.shots
  while (story.scenes.length < 41) story.scenes.push(makeScene("Cutaway " + story.scenes.length))
  const remote = makeScene("Back to shore")
  remote.shots = [structuredClone(first.shots![0])]
  remote.shots[0].notes = "Second unit can wrap"
  remote.shots[0].panels[0] = {
    id: first.shots![0].panels[0].id, durationMs: 915, action: "Set down the lantern", imageId: "art",
  }
  const omitted = makeScene("Unused scene")
  omitted.shots = structuredClone(remote.shots)
  omitted.shots[0].panels[0].action = "Unused angle"
  omitted.omitted = true
  omitted.productionNumber = "43A"
  story.scenes.push(remote, omitted)
  const { modal, board, read, id } = await openPaged(page, story)
  const before = await read(1)
  await button(board, "Edit shot and panel").click()
  const editor = page.locator(".se-editor")
  await editor.getByRole("textbox", { name: "Panel action" }).fill("Camera follows the ferry")
  await button(editor, "Save").click()
  await expect(board).toContainText("Camera follows the ferry")
  const actions: string[] = []
  const payloads: { id: string; revision: number; draft: { storyboard: { shots: unknown[] } } }[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    actions.push(action)
    if (action === "scriptStoryboard") payloads.push(payload)
  })
  const form = await allBoards(page, board)
  await expect(form).toContainText("Scenes · 2")
  await expect(form).toContainText("Panels · 8")
  await form.getByText("Embed panel images").click()
  const html = await downloadBoard(page, form)
  expect(html).toContain("Camera follows the ferry")
  expect(html).toContain("Scene 42")
  expect(html).toContain("Set down the lantern")
  expect(html).toContain("data:image/png;base64," + data)
  expect(html).not.toMatch(/Second unit can wrap|Private reference|Unused angle|Fog swallows|Time the sweep/)
  await allBoards(page, board)
  await form.getByText("Include omitted scenes").click()
  await expect(form).toContainText("Scenes · 3")
  await form.getByRole("button", { name: /File format/ }).click()
  await page.getByRole("option", { name: "Shot list (CSV)", exact: true }).click()
  await form.getByText("Include private shot notes").click()
  await form.getByText("Group by setup").click()
  const csv = await downloadBoard(page, form)
  expect(csv).toContain("Camera follows the ferry")
  expect(csv).toContain("Unused angle")
  expect(csv).toContain("Second unit can wrap")
  expect(csv).toContain("43A")
  expect(csv).not.toMatch(/data:image|Private reference|Fog swallows/)
  expect(actions.filter((a) => a !== "getAsset" && a !== "scriptStoryboard")).toEqual([])
  expect(actions.filter((a) => a === "getAsset")).toHaveLength(1)
  expect(payloads).toHaveLength(4)
  for (const body of payloads) {
    expect(body).toMatchObject({ id, revision: 1, draft: { position: 0, sceneId: first.id } })
    expect(body.draft.storyboard.shots).toHaveLength(1)
    expect(JSON.stringify(body)).not.toMatch(/"blocks"|"project"|"characters"|Set down the lantern/)
  }
  await expect(button(modal, "Save")).toBeEnabled()
  await expect(board).toContainText("Camera follows the ferry")
  await button(modal, "Undo").click()
  await expect(button(modal, "Save")).toBeDisabled()
  expect(await read(1)).toEqual(before)
})

test("export a board from a different scene when the active scene has no shots", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const story = example()
  story.scenes[1].shots = story.scenes[0].shots
  delete story.scenes[0].shots
  const { modal, board } = await openPaged(page, story)
  await button(board, "Export storyboard").click()
  const form = reportDialog(page)
  await expect(form).toContainText("Scenes · 1")
  const html = await downloadBoard(page, form)
  expect(html).toContain("Scene 02")
  expect(html).not.toContain("Scene 01")
  await expect(button(modal, "Save")).toBeDisabled()
})

test("a new revision interrupts a multi-part board report before the download", async ({
  page, signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const story = example()
  const first = story.scenes[0]
  const wide = makeScene("Storm")
  wide.shots = [{
    ...first.shots![0],
    panels: Array.from({ length: 270 }, (_, i) => ({
      id: "frame" + i, durationMs: 500, action: i + "&".repeat(2000),
    })),
  }]
  delete story.outline
  story.scenes.push(wide, makeScene("Credits"))
  const { board, id } = await openPaged(page, story)
  const form = await allBoards(page, board)
  await expect(button(form, "Export")).toBeEnabled()
  const files: string[] = []
  page.on("download", (file) => files.push(file.suggestedFilename()))
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptStoryboard" && payload.cursor) {
      expect(payload.cursor.position).toBe(story.scenes.length - 1)
      await request(page, "saveScriptTiming", {
        id, revision: 1, position: 0, sceneId: first.id,
        changes: [{ lineId: first.blocks[0].id, timing: { durationMs: 1100 } }],
      })
    }
    await route.continue()
  })
  const stale = page.waitForResponse((response) =>
    response.url().endsWith("/api/call") && response.request().postDataJSON().action === "scriptStoryboard" &&
    !!response.request().postDataJSON().payload.cursor,
  )
  await button(form, "Export").click()
  expect((await stale).status()).toBe(409)
  await expect(form.getByRole("alert")).toBeVisible()
  expect(files).toEqual([])
  await button(form, "Cancel").click()
  await expect(board).toBeVisible()
})

test("the same shot list, discussion, assignment and access survive both editor switches", async ({
  page, signIn,
}) => {
  test.setTimeout(75000)
  await signIn(page, "editor")
  const story = example()
  const source = story.scenes[0]
  story.scenes[1].shots = structuredClone(source.shots!)
  story.scenes[1].shots[0].panels[0].action = "Lantern in the second scene"
  const { board, read } = await open(page, story)
  const saved = await read()
  const ref = { id: saved.id }
  const access = await request<{ owner: string; version: number }>(page, "projectAccess", ref)
  await request(page, "updateProjectAccess", {
    ...ref, owner: access.owner, version: access.version,
    members: [
      { username: users.reviewer.username, access: "reviewer" },
      { username: users.successor.username, access: "editor" },
    ],
  })
  await request(page, "reviewCreate", {
    ...ref, author: users.editor.displayName, body: "Which lens will we use?", requestId: randomUUID(),
    priority: "normal", anchor: {
      position: 0, sceneId: source.id, revision: 1, targetId: source.blocks[0].id, kind: "block",
    },
  })
  await request(page, "assignScenes", {
    ...ref, revision: 1, edit: {
      scenes: [{ id: source.id, version: 0 }], writer: "Noa", deadline: "2028-02-25", brief: "Capture both shots.",
    },
  })
  async function production(revision: number) {
    const roles = await request<{ members: unknown[] }>(page, "projectAccess", ref)
    const { threads } = await request<{ threads: unknown[] }>(page, "reviewList", ref)
    const { assignment } = await request<{ assignment: { brief: string } }>(page, "sceneBrief", {
      ...ref, revision, sceneId: source.id,
    })
    expect(await request<unknown[]>(page, "history", ref)).toHaveLength(revision)
    expect(assignment.brief).toBe("Capture both shots.")
    expect(roles.members).toHaveLength(2)
    expect(threads).toHaveLength(1)
    return { roles, threads, assignment }
  }
  async function shotList() {
    const form = await allBoards(page, board)
    await form.getByRole("button", { name: /File format/ }).click()
    await page.getByRole("option", { name: "Shot list (CSV)", exact: true }).click()
    await expect(form).toContainText("Scenes · 2")
    const csv = await downloadBoard(page, form)
    expect(csv).toContain("Lantern in the second scene")
    expect(csv).not.toMatch(/Capture both shots|Which lens/)
    return csv
  }
  const before = await production(1)
  const original = await shotList()
  const expand = "Switch to paged script"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  const reader = page.locator(".script-browser")
  await expect(reader.locator(".pg-head")).toContainText("Revision 2")
  await button(reader, "Scene timing").click()
  const modal = page.locator(".pg-timing")
  await button(modal, "Storyboard").click()
  expect(await shotList()).toEqual(original)
  expect(await production(2)).toEqual(before)
  await page.keyboard.press("Escape")
  await expect(modal).toHaveCount(0)
  const compact = "Switch to full editor"
  await button(reader, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await expect(reader).toHaveCount(0)
  await expect(page.locator(".scene-title")).toHaveText(source.title)
  const after = await read()
  expect(after.id).toBe(saved.id)
  expect(after.revision).toBe(3)
  expect(after.scenes).toEqual(saved.scenes)
  expect(await production(3)).toEqual(before)
  expect(await request<unknown[]>(page, "list", {})).toHaveLength(1)
})
