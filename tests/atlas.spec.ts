import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})

async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}
const board = (page: Page) => page.locator(".location-board")
const modal = (page: Page) => page.getByRole("dialog")
const act = (page: Page, label: string) => button(board(page), label).click()
const floor = (page: Page, label: string) =>
  board(page).locator(".at-floors button").filter({ hasText: label }).click()
const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true })
async function setup(page: Page, extra = false) {
  const project = example()
  project.id = "east-bay"
  project.title = "The radio station"
  if (extra) {
    project.floors = [{ id: "studio", name: "Studio B", locationId: "north-point" }]
    project.scenes[1].floorId = "studio"
    project.mapMarks = [
      {
        id: "bell",
        label: "Ship signal",
        locationId: "north-point",
        floorId: "studio",
        kind: "spot",
        color: "#87abc3",
        points: [{ x: 0.56, y: 0.35 }],
        notes: "The engineer starts the transmitter",
        link: { kind: "scene", target: project.scenes[1].id },
      },
    ]
  }
  const original = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await tab(page, "Locations").click()
  await expect(board(page).locator(".location-pin").first()).toBeVisible()
  const read = () => call(page, "get", { id: original.id })
  async function saved(fn: (value: Project) => unknown) {
    await page.keyboard.press("Control+s")
    await expect.poll(async () => !!fn(await read())).toBe(true)
    return read()
  }
  return { original, read, saved }
}
async function hit(page: Page, x: number, y: number) {
  const rect = await board(page).locator(".location-plane").boundingBox()
  if (!rect) throw Error("Missing floor plan")
  await page.mouse.click(rect.x + x * rect.width, rect.y + y * rect.height)
}
async function name(page: Page, label: string) {
  await modal(page).getByRole("textbox", { name: /^Name/ }).fill(label)
  await button(modal(page), "Save").click()
  await expect(modal(page)).toHaveCount(0)
}
async function floorMenu(page: Page, action: string) {
  await act(page, "More actions · North Point")
  await page.getByRole("menuitem", { name: action, exact: true }).click()
}

test("draw a zone and a path, undo a vertex, reshape on the grid, and keep the story intact", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, saved } = await setup(page)
  await act(page, "New floor")
  await name(page, "East platform")
  await act(page, "Zone")
  await hit(page, 0.15, 0.25)
  await hit(page, 0.4, 0.25)
  await expect(button(board(page), "Finish")).toBeDisabled()
  await hit(page, 0.75, 0.9)
  await page.keyboard.press("Control+z")
  await expect(board(page).locator(".at-handle")).toHaveCount(2)
  await hit(page, 0.4, 0.6)
  await hit(page, 0.15, 0.6)
  await act(page, "Finish")
  await name(page, "Ticket booth")
  await act(page, "Path")
  await hit(page, 0.15, 0.8)
  await hit(page, 0.7, 0.75)
  await hit(page, 0.8, 0.25)
  await act(page, "Finish")
  await modal(page).getByRole("textbox", { name: "Notes" }).fill("Leave the way clear.")
  await name(page, "Platform walk")
  const p = await saved((p) => p.mapMarks?.length === 2)
  expect(p.scenes).toEqual(original.scenes)
  expect(p.mapMarks?.[0].kind).toBe("zone")
  expect(p.mapMarks?.[0].points).toHaveLength(4)
  const corners = [
    [0.15, 0.25],
    [0.4, 0.25],
    [0.4, 0.6],
    [0.15, 0.6],
  ]
  for (const [i, point] of p.mapMarks![0].points.entries()) {
    expect(point.x).toBeCloseTo(corners[i][0], 2)
    expect(point.y).toBeCloseTo(corners[i][1], 2)
  }
  const path = p.mapMarks![1]
  expect(path.floorId).toBe(p.floors![0].id)
  expect(path.points[1].x).toBeCloseTo(0.7, 2)
  await act(page, "Edit points")
  const vertex = board(page).locator("[data-vertex='1']")
  const r = (await vertex.boundingBox())!
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2)
  await page.mouse.down()
  await page.mouse.move(r.x - 63, r.y - 35, { steps: 8 })
  await page.mouse.up()
  await act(page, "Finish")
  const next = await saved((p) => p.mapMarks![1].points[1].x < 0.68)
  expect(next.mapMarks![1].points[0]).toEqual(path.points[0])
  expect(next.mapMarks![1].points[2]).toEqual(path.points[2])
  const zone = board(page).locator("polygon[data-shape]")
  await zone.click({ position: { x: 14, y: 10 } })
  await expect(board(page).locator(".at-selected strong")).toHaveText("Ticket booth")
  await page.keyboard.press("Control+z")
  await saved((p) => p.mapMarks![1].points[1].x === path.points[1].x)
  await floorMenu(page, "Rename floor")
  await name(page, "South platform")
  await saved((p) => p.floors![0].name === "South platform")
})
test("move a scene only after confirmation and recover the original floor with undo", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read, saved } = await setup(page, true)
  await floor(page, "Studio B")
  const begin = async () => {
    await act(page, "Attach")
    await modal(page)
      .getByRole("button", { name: /The Night Watch/ })
      .click()
    await expect(board(page).locator(".at-plot")).toBeVisible()
  }
  await begin()
  await page.keyboard.press("Escape")
  await expect(board(page).locator(".at-plot")).toHaveCount(0)
  await begin()
  await hit(page, 0.3, 0.2)
  await button(modal(page), "Cancel").click()
  expect(await read()).toEqual(original)
  await begin()
  await hit(page, 0.39, 0.61)
  await button(modal(page), "Move").click()
  const p = await saved((p) => p.scenes[0].floorId === "studio")
  expect(p.scenes[0].pin!.x).toBeCloseTo(0.39, 2)
  expect(p.scenes[0].choices).toEqual(original.scenes[0].choices)
  await floorMenu(page, "Delete floor")
  await button(modal(page), "Delete").click()
  const removed = await saved((q) => !q.floors?.length)
  expect(removed.mapMarks![0].floorId).toBeUndefined()
  expect(removed.mapMarks![0].points).toEqual(p.mapMarks![0].points)
  expect(removed.scenes[0].pin).toBeUndefined()
  expect(removed.scenes[1].pin).toBeUndefined()
  expect(removed.scenes[2]).toEqual(original.scenes[2])
  await page.keyboard.press("Control+z")
  const q = await saved((row) => row.floors?.length === 1)
  expect(q.mapMarks).toEqual(p.mapMarks)
  expect(q.scenes).toEqual(p.scenes)
})
test("coordinates, typed links and text search navigate back to the exact floor and item", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved } = await setup(page, true)
  await floor(page, "Studio B")
  await act(page, "Spot")
  await act(page, "Coordinates (%)")
  await modal(page).getByRole("textbox", { name: "X %" }).fill("25")
  await modal(page).getByRole("textbox", { name: "Y %" }).fill("76")
  await button(modal(page), "Save").click()
  const field = modal(page).getByRole("combobox", { name: "Link to" })
  await field.click()
  await field.pressSequentially("Mara Vale")
  await page
    .getByRole("option", { name: /Mara Vale/ })
    .first()
    .click()
  await modal(page).getByRole("textbox", { name: "Notes" }).fill("Where she leaves the suitcase")
  await name(page, "Stage entrance")
  const p = await saved((p) => p.mapMarks?.length === 2)
  expect(p.mapMarks![1]).toMatchObject({
    link: { kind: "character", target: "mara" },
    points: [{ x: 0.25, y: 0.76 }],
    floorId: "studio",
  })
  await board(page).locator(".at-open").click()
  await expect(tab(page, "Characters")).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Control+k")
  const query = page.locator(".fs-dialog").getByLabel("Search script")
  await query.fill("suitcase")
  await expect(page.locator(".fs-hit")).toHaveCount(1)
  await query.press("Enter")
  await expect(tab(page, "Locations")).toHaveAttribute("aria-selected", "true")
  await expect(board(page).locator(".at-selected strong")).toHaveText("Stage entrance")
  await expect(board(page).locator(".at-floor-menu")).toContainText("Studio B")
  const selected = board(page).locator(".at-mark[aria-pressed=true]")
  await expect(selected).toBeInViewport({ ratio: 0.99 })
  await page.setViewportSize({ width: 810, height: 690 })
  await expect(selected).toBeInViewport({ ratio: 0.99 })
  await act(page, "Fit to view")
  await page.setViewportSize({ width: 1480, height: 940 })
  await expect(board(page).locator(".at-camera")).toContainText("100%")
  await act(page, "Delete · Stage entrance")
  await button(modal(page), "Delete").click()
  const removed = await saved((row) => row.mapMarks?.length === 1)
  expect(removed.characters).toEqual(p.characters)
})
test("snapping and moving a whole route preserve shape under zoom and pan", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { saved } = await setup(page, true)
  await floor(page, "Studio B")
  await act(page, "Snap to grid")
  await act(page, "Zoom in")
  const stage = board(page).locator(".location-stage")
  await stage.focus()
  await stage.press("ArrowRight")
  await act(page, "Path")
  await hit(page, 0.312, 0.333)
  await hit(page, 0.624, 0.556)
  await act(page, "Finish")
  await name(page, "A measured path")
  const before = await saved((p) => p.mapMarks?.length === 2)
  const line = before.mapMarks![1]
  expect(line.points).toEqual([
    { x: 10 / 32, y: 6 / 18 },
    { x: 20 / 32, y: 10 / 18 },
  ])
  await act(page, "Edit points")
  await act(page, "Move all points together")
  const vertex = board(page).locator("[data-vertex='0']")
  const start = (await vertex.boundingBox())!
  const map = (await board(page).locator(".location-plane").boundingBox())!
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(map.x + (map.width * 12) / 32, map.y + (map.height * 8) / 18, { steps: 8 })
  await page.mouse.up()
  await act(page, "Finish")
  const after = await saved((q) => q.mapMarks![1].points[0].x === 12 / 32)
  expect(after.mapMarks![1].points[1].x).toBe(22 / 32)
  expect(after.mapMarks![1].points[1].y).toBeCloseTo(12 / 18, 6)
  expect(after.scenes).toEqual(before.scenes)
  await expect(stage.locator(".at-mark[tabindex='0'], .location-pin[tabindex='0']")).toHaveCount(1)
  await stage.press("Tab")
  await expect(stage.locator(".at-mark[aria-pressed=true]")).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(button(board(page), "Map layers")).toBeFocused()
})

test("camera, layer toggles and floor transitions change only the view", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { read, original } = await setup(page, true)
  const pin = board(page).locator(".location-pin").first()
  await expect(pin).toHaveAccessibleName("01 · The Night Watch")
  await act(page, "Map layers")
  await page.getByRole("menuitem", { name: "Hide · Labels", exact: true }).click()
  await expect(pin).toHaveText("01")
  await expect(pin).toHaveAccessibleName("01 · The Night Watch")
  await act(page, "Zoom in")
  await expect(board(page).locator(".at-camera")).toContainText("133%")
  await act(page, "Fit to view")
  await act(page, "Map layers")
  await page.getByRole("menuitem", { name: "Hide · Scenes", exact: true }).click()
  await expect(board(page).locator(".location-pin")).toHaveCount(0)
  await act(page, "Expand map")
  await expect(board(page).locator(".location-index")).toBeHidden()
  await act(page, "Restore panels")
  await board(page)
    .getByRole("button", { name: /^Story connections / })
    .click()
  await act(page, "Floor transitions")
  const cross = board(page).locator(".at-edge").filter({ hasText: "Studio B" }).first()
  await cross.getByRole("button").filter({ hasText: "Studio B" }).first().click()
  await expect(board(page).locator(".at-floor-menu")).toContainText("Studio B")
  await expect(board(page).locator(".at-mark")).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 780 })
  for (const selector of [".location-index", ".at-floors", ".at-heading", ".location-stage"]) {
    await expect(board(page).locator(selector)).toBeInViewport({ ratio: 0.97 })
  }
  expect(await read()).toEqual(original)
})
