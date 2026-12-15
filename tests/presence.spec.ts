import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import type { Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
const desk = (p: Page) => p.locator(".cp-desk")
const modal = (p: Page) => p.getByRole("dialog").last()
const cell = (p: Page, person: number, step: number) =>
  desk(p).locator('.cp-cell[data-person="' + person + '"][data-step="' + step + '"]')
const item = (p: Page, name: string) => p.getByRole("menuitem", { name, exact: true })
async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function open(page: Page, saved: Project) {
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  await button(page, "Character presence").click()
  await expect(cell(page, 0, 0)).toBeVisible()
  return () => request(page, "get", { id: saved.id })
}
async function select(page: Page, control: string, option: string) {
  await button(desk(page), control).click()
  await item(page, option).click()
}
async function pick(page: Page, label: string, option: string) {
  await modal(page)
    .getByRole("button", { name: new RegExp(label + "$") })
    .click()
  await page.getByRole("option", { name: option, exact: true }).click()
}

test("trace explicit addresses, compare shared scenes and open a line from the grid", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = example()
  story.scenes[2].castIds = ["ida"]
  const saved = await request(page, "save", { project: story })
  const read = await open(page, saved)
  const d = desk(page)
  await expect(cell(page, 2, 2)).toHaveAttribute("data-credit", "cast")
  await cell(page, 0, 0).click()
  await expect(cell(page, 0, 0)).not.toHaveCSS("box-shadow", "none")
  await page.keyboard.press("ArrowRight")
  await expect(cell(page, 0, 1)).toBeFocused()
  await expect(cell(page, 0, 1)).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("End")
  await expect(cell(page, 0, saved.scenes.length - 1)).toBeFocused()
  await page.keyboard.press("Home")
  await expect(cell(page, 0, 0)).toBeFocused()
  await button(d, "Compare characters").click()
  await expect(modal(page).locator(".cp-pair-stat b")).toHaveText(["2", "2", "1", "2"])
  await button(modal(page), "Only scenes together").click()
  await expect(d.locator(".cp-column")).toHaveCount(2)
  await expect(cell(page, 0, 2)).toHaveCount(0)
  await select(page, "Cell values", "Listening")
  await expect(cell(page, 0, 0)).toHaveText("2")
  await button(d, "Clear filters").click()
  await expect(d.locator(".cp-column")).toHaveCount(saved.scenes.length)
  await button(d, "Next appearance").click()
  await expect(d.locator(".cp-scene")).toContainText("A Familiar Voice")
  await d.locator(".cp-lines button").first().click()
  await expect(page.locator(".scene-title")).toHaveText("A Familiar Voice")
  await expect(page.locator(".manuscript .paragraph textarea").first()).toBeFocused()
  expect(await read()).toEqual(saved)
})

test("change explicit cast on a range in one revision and undo without changing any line", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = example()
  story.scenes[2].omitted = true
  story.scenes[2].productionNumber = "3"
  const saved = await request(page, "save", { project: story })
  const read = await open(page, saved)
  const d = desk(page)
  await expect(cell(page, 2, 2)).toHaveCount(0)
  await cell(page, 2, 0).click()
  await button(d, "Edit scene cast").click()
  await pick(page, "Scenes to change", "Select a range")
  const to = modal(page).getByRole("combobox", { name: "To scene" })
  await to.fill("Footsteps Below")
  await page.getByRole("option", { name: /Footsteps Below/ }).click()
  await expect(modal(page)).toContainText("Distinct scenes · 3")
  await button(modal(page), "Add to scene cast").click()
  await expect(cell(page, 2, 0)).toHaveAttribute("data-credit", "cast")
  await expect(cell(page, 2, 1)).toHaveAttribute("data-credit", "cast")
  await expect(cell(page, 2, 3)).toHaveAttribute("data-credit", "voice")
  const after = await read()
  expect(after.revision).toBe(saved.revision + 1)
  expect(after.scenes.filter((s) => s.castIds?.includes("ida")).map((s) => s.id)).toEqual([
    "watch",
    "answer",
    "stairs",
  ])
  expect(after.scenes.map((s) => s.blocks)).toEqual(saved.scenes.map((s) => s.blocks))
  await page.keyboard.press("Control+z")
  await expect(cell(page, 2, 0)).toHaveAttribute("data-credit", "away")
  const undone = await read()
  expect(undone).toEqual({ ...saved, revision: after.revision + 1, updatedAt: undone.updatedAt })
  await button(d, "Filter scenes").click()
  await modal(page).getByText("Include omitted scenes").click()
  await button(modal(page), "Filter").click()
  await expect(cell(page, 2, 2)).toBeVisible()
})

test("review matching performer names, recast and export only filtered credits", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const story = example()
  story.characters[0].profile!.actor = "Private Actor"
  story.characters[1].profile!.actor = "private  ACTOR"
  const saved = await request(page, "save", { project: story })
  const read = await open(page, saved)
  const d = desk(page)
  await select(page, "Filter characters", "Shared voice actor")
  await expect(d.locator(".cp-name")).toHaveCount(2)
  await cell(page, 1, 0).click()
  await expect(d.locator(".cp-scene")).toContainText("Check the casting")
  await expect(d.locator(".cp-scene .cp-warn")).toContainText("Mara Vale")
  await d.getByLabel("Find a character").fill("Eli")
  await button(d, "Export").click()
  await pick(page, "Export", "Scene credits (CSV)")
  const file = page.waitForEvent("download")
  await button(modal(page), "Save file").click()
  const csv = await readFile(await (await file).path(), "utf8")
  expect(csv).toContain('"eli","Eli Ward","watch"')
  expect(csv).not.toMatch(/Mara Vale|PRIVATE|North Point, this is/i)
  await button(d, "Change voice actor").click()
  await modal(page).getByRole("textbox", { name: "Voice actor" }).fill("New performer")
  await button(modal(page), "Save").click()
  await expect(d).toContainText("No matches")
  await button(d, "Clear filters").click()
  await expect(d.locator(".cp-overlap")).toHaveCount(0)
  expect((await read()).characters[1].profile?.actor).toBe("New performer")
  await button(d, "Back").click()
  await button(page, "Cast breakdown").click()
  await button(page, "Character presence").click()
  await expect(d).toContainText("New performer")
})

test("keep repeated visits, launch a custom start and show only current visits after a rewrite", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = example(),
    s = story.scenes[1]
  s.choices.push({ id: "again", target: "answer", label: "One more time", effect: "", condition: "" })
  const saved = await request(page, "save", { project: story })
  await request(page, "storyTestSave", {
    id: saved.id,
    revision: saved.revision,
    name: "Loop",
    notes: "",
    route: { start: "answer", initial: [], initialValues: { trust: 4 }, path: ["again", s.choices[0].id] },
  })
  await open(page, saved)
  const d = desk(page)
  await select(page, "Scene order", "Loop")
  await expect(d.locator(".cp-counts")).toContainText("3 Visits")
  await expect(d.locator(".cp-counts")).toContainText("2 Distinct scenes")
  await expect(d.locator(".cp-counts")).toContainText("7 Lines")
  await cell(page, 1, 1).click()
  await button(d, "Replay to this step").click()
  await expect(page.locator(".player")).toContainText("A Familiar Voice")
  await expect(page.locator(".player")).toContainText("One more time")
  saved.scenes[1].choices.pop()
  const next = await request(page, "save", { project: saved })
  await page.reload()
  const read = await open(page, next)
  await select(page, "Scene order", "Loop")
  await expect(d.locator(".cp-divergence")).toContainText("Only visits reached")
  await expect(d.locator(".cp-column")).toHaveCount(1)
  await expect(d.locator(".cp-scene")).toContainText("A Familiar Voice")
  expect(await read()).toEqual(next)
})
test("arrow keys, page keys and the end key keep a distant cell visible across grid pages", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story: Project = {
    id: "ensemble",
    title: "Ensemble",
    revision: 0,
    updatedAt: 0,
    characters: Array.from({ length: 26 }, (_, i) => ({
      id: "role-" + i,
      name: "Role " + i,
      description: "",
      color: "#46acdb",
    })),
    scenes: Array.from({ length: 40 }, (_, i) => ({
      id: "scene-" + i,
      title: "Scene " + i,
      heading: "",
      synopsis: "",
      notes: "",
      status: "draft",
      blocks: [{ kind: "action", speaker: "", text: "A quiet moment", id: "line-" + i }],
      choices: [],
    })),
  }
  const saved = await request(page, "save", { project: story })
  const read = await open(page, saved)
  await page.setViewportSize({ width: 880, height: 650 })
  const d = desk(page)
  await cell(page, 0, 0).click()
  const check = async (key: string, y: number, x: number) => {
    await page.keyboard.press(key)
    const active = cell(page, y, x)
    await expect(active).toHaveAttribute("aria-pressed", "true")
    await expect(active).toBeFocused()
    await expect(active).toBeInViewport({ ratio: 0.98 })
    const clear = await active.evaluate((button) => {
      const rect = button.getBoundingClientRect()
      const pin = button.closest("table")!.querySelector("th")!.getBoundingClientRect()
      return rect.left >= pin.right - 1 && rect.top >= pin.bottom - 1
    })
    expect(clear).toBe(true)
  }
  await check("PageDown", 20, 0)
  await check("ArrowUp", 19, 0)
  await check("End", 19, 39)
  await check("ArrowDown", 20, 39)
  await check("PageUp", 0, 39)
  await check("Home", 0, 0)
  // Page controls and keyboard navigation can have different focus targets.
  // Check again after the grid finishes restoring focus following a page swap.
  await page.setViewportSize({ width: 390, height: 844 })
  await button(d, "Next group of characters").click()
  await cell(page, 20, 0).focus()
  await check("End", 20, 39)
  await check("Home", 20, 0)
  await check("PageUp", 0, 0)
  const settled = await cell(page, 0, 0).evaluate(async (el) => {
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame)
    return document.activeElement === el
  })
  expect(settled).toBe(true)
  await expect(d.locator(".cp-cell")).toHaveCount(440)
  expect(await read()).toEqual(saved)
})
test("refresh a changed test explicitly and jump to a speakerless line", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const story = example()
  story.scenes[1].blocks[0].speaker = ""
  const saved = await request(page, "save", { project: story })
  const ref = { id: saved.id, revision: saved.revision }
  const before = await request<{ testId: string; version: number }>(page, "storyTestSave", {
    ...ref,
    name: "Original",
    notes: "",
    route: { start: "answer", path: [], initial: [], initialValues: {} },
  })
  const read = await open(page, saved)
  const d = desk(page)
  await request(page, "storyTestUpdate", {
    ...ref,
    testId: before.testId,
    version: before.version,
    name: "Changed",
    notes: "",
    recapture: false,
  })
  await select(page, "Scene order", "Original")
  await expect(d.getByRole("alert")).toBeVisible()
  await expect(d.locator(".cp-cell")).toHaveCount(0)
  await button(d, "Refresh presence").click()
  await expect(d.locator(".cp-order")).toHaveText("Changed")
  await button(d, "Unassigned lines").click()
  const line = modal(page).locator(".cp-lines button")
  await expect(line).toHaveCount(1)
  await expect(line).toContainText(story.scenes[1].blocks[0].text)
  await line.click()
  await expect(page.locator(".manuscript .paragraph textarea").first()).toBeFocused()
  expect(await read()).toEqual(saved)
})
