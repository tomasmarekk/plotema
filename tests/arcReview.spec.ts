import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1580, height: 950 },
})

const desk = (page: Page) => page.locator(".arc-review")
const detail = (page: Page) => page.locator(".arc-check-right")
const rows = (page: Page) => page.locator(".arc-check-row")
const current = (page: Page) => page.locator('.arc-check-row[aria-current="true"]')
const find = (page: Page) => desk(page).locator(".search-field__input")

async function request(page: Page, action: "save" | "get", payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function prepare(page: Page, p = example()) {
  const original = await request(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  await button(page, "Character arcs").click()
  await button(page, "Review all arcs").click()
  await expect(rows(page).first()).toBeVisible()
  return { original, read: () => request(page, "get", { id: original.id }) }
}
test("choose the arrival behind a conflict and edit its exact visit with the right character pinned", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await prepare(page)
  const panel = detail(page)
  await expect(current(page)).toContainText("Unexpected arrival")
  await expect(panel).toContainText("Her own handwriting")
  await expect(panel).toContainText("Check the logbook")
  await button(panel, "On arrival · +4").click()
  await expect(panel).toContainText("Answer the call")
  await expect(panel).not.toContainText("Check the logbook")
  await button(panel, "Edit path in script").click()
  await expect(page.locator(".flow-index")).toHaveText("3 / 3")
  await expect(page.locator(".script-pane .scene-title")).toHaveText([
    "The Night Watch",
    "A Familiar Voice",
    "Footsteps Below",
  ])
  const profile = page.locator(".cast-context")
  await expect(button(profile, "Follow speaker · Mara Vale")).toBeVisible()
  await expect(profile).toContainText("+4 → +2")
  await expect(profile).toContainText("Believes him")
  expect(await read()).toEqual(original)
})

test("a source jump on a narrow screen retains the destination and opens the character panel", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await prepare(page)
  await page.setViewportSize({ width: 390, height: 790 })
  const panel = detail(page)
  await button(panel, "Edit path in script · Visit 2 · The Logbook").click()
  await expect(page.locator(".flow-index")).toHaveText("2 / 3")
  await expect(page.locator(".script-pane .scene-title")).toHaveText([
    "The Night Watch",
    "The Logbook",
    "Footsteps Below",
  ])
  await expect(page.locator(".cast-context")).toBeInViewport()
  await expect(page.locator(".cast-context")).toContainText("+1 → -4")
})

test("replay takes the failing alternative without changing the script", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { original, read } = await prepare(page)
  await button(detail(page), "Replay path").click()
  const player = page.locator(".player")
  await expect(button(player, "Show Ida the page")).toBeVisible()
  await expect(button(player, "Ask Eli about the light")).toHaveCount(0)
  expect(await read()).toEqual(original)
})

test("search, export and recheck a single arc before opening it on the selected path", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await prepare(page)
  await button(desk(page), "Status").click()
  await page.getByRole("menuitem", { name: "Varies by path · 3" }).click()
  await expect(rows(page)).toHaveCount(3)
  await find(page).fill("footsteps")
  await expect(rows(page)).toHaveCount(1)
  await expect(detail(page)).toContainText("Duty to the living")
  const transfer = page.waitForEvent("download")
  await button(desk(page), "Export filtered results (CSV)").click()
  const file = await transfer
  const text = await readFile(await file.path(), "utf8")
  expect(text.trim().split(/\r?\n/)).toHaveLength(2)
  expect(text).toContain('"duty","Duty to the living"')
  expect(text).not.toContain("Trust in the caller")
  expect(text).not.toContain(
    original.characterArcs![1].points.find((p) => p.sceneId === "stairs")!.motivation,
  )
  await button(detail(page), "Check this arc only").click()
  await expect(button(desk(page), "All arcs")).toBeVisible()
  await expect(rows(page)).toHaveCount(original.characterArcs![1].points.length)
  await button(detail(page), "On arrival · +5").click()
  await button(detail(page), "Follow a path").click()
  await expect(page.locator(".ca-info h3")).toHaveText("Duty to the living")
  await expect(page.locator(".ca-column[aria-current=true]")).toHaveAccessibleName(/Footsteps Below/)
  await expect(page.locator(".ca-column")).toHaveCount(3)
  expect(await read()).toEqual(original)
})

test("editing a check reclassifies its point in place and undo restores the same selected conflict", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { read } = await prepare(page)
  const panel = detail(page)
  await button(panel, "Edit turning point").click()
  const editor = page.getByRole("dialog", { name: "Edit turning point" })
  const check = editor.getByRole("checkbox", { name: "Check the level on arrival" })
  await expect(check).toBeChecked()
  await check.press("Space")
  await button(editor, "Save").click()
  await expect(current(page)).toContainText("Varies by path")
  await expect(panel.locator("h2")).toHaveText("Ida has heard him too")
  await expect
    .poll(async () => (await read()).characterArcs![0].points.find((p) => p.id === "key")?.expected)
    .toBeUndefined()
  await page.keyboard.press("Control+z")
  await expect(current(page)).toContainText("Unexpected arrival")
  await expect(panel.locator("h2")).toHaveText("Ida has heard him too")
  await expect
    .poll(async () => (await read()).characterArcs![0].points.find((p) => p.id === "key")?.expected)
    .toBe(4)
})

test("paging the review with the keyboard keeps empty and unreachable points separate", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  const arcs = p.characterArcs!
  const copy = arcs[0]
  for (let n = 1; n <= 5; n++) arcs.push({ ...copy, id: "more" + n, title: "Different " + n })
  p.scenes[0].choices[1].condition = "locked"
  const { original, read } = await prepare(page, p)
  await current(page).press("PageDown")
  await expect(current(page)).toBeFocused()
  await expect(desk(page).locator(".play-pages").first()).toContainText("25–48")
  await current(page).press("End")
  await expect(current(page)).toBeFocused()
  await expect(desk(page).locator(".play-pages").first()).toContainText("49–62")
  await current(page).press("Home")
  await expect(current(page)).toBeFocused()
  await expect(desk(page).locator(".play-pages").first()).toContainText("1–24")
  await find(page).fill("Her own handwriting")
  await expect(rows(page)).toHaveCount(6)
  await expect(current(page)).toContainText("Unreachable")
  await expect(detail(page)).toContainText("No playable path found")
  await expect(button(detail(page), "Edit path in script")).toHaveCount(0)
  await find(page).fill("One last call")
  await expect(current(page)).toContainText("Unplaced")
  await expect(detail(page)).not.toContainText("No playable path found")
  await expect(button(detail(page), "Edit turning point")).toBeEnabled()
  expect(await read()).toEqual(original)
})

test("the opening scene and its return keep different arrival values in both the review and the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.scenes[1].choices[0].target = "watch"
  p.scenes[1].choices[0].label = "Call again"
  const first = p.characterArcs![0].points[0]
  first.expected = -2
  await prepare(page, p)
  await find(page).fill("recognition")
  const panel = detail(page)
  await expect(button(panel, "On arrival · +4")).toHaveAttribute("aria-pressed", "true")
  await expect(panel.locator(".arc-check-step")).toHaveCount(3)
  await button(panel, "On arrival · -2").click()
  await expect(panel.locator(".arc-check-step")).toHaveCount(1)
  await button(panel, "On arrival · +4").click()
  await button(panel, "Edit path in script").click()
  await expect(page.locator(".flow-index")).toHaveText("3 / 3")
  await expect(page.locator(".cast-context")).toContainText("+4 → +1")
})
