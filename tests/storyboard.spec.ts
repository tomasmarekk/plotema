import { readFile } from "node:fs/promises"
import { expect, type Page, type Locator } from "@playwright/test"
import { example } from "../src/example"
import { type Project, makeProject } from "../src/model"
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
