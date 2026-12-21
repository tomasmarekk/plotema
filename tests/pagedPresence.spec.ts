import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import { makeScene, type Project } from "../src/model"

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

async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

async function open(page: Page, title: string) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await button(page.locator(".pg-head"), "Characters").click()
  await button(page, "Character presence").click()
  await expect(cell(page, 0, 0)).toBeVisible()
  return desk(page)
}

async function credits(page: Page) {
  await button(desk(page), "Export").click()
  await pick(page, "Export", "Scene credits (CSV)")
  const file = page.waitForEvent("download")
  await button(modal(page), "Save file").click()
  return readFile(await (await file).path(), "utf8")
}

test("compare and update scene credits after growth without rewriting dialogue", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(110000)
  await signIn(page, "editor")
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const p = example()
  p.characters[0].profile!.actor = "Private Actor"
  p.characters[1].profile!.actor = "private  ACTOR"
  p.scenes[2].omitted = true
  p.scenes[2].productionNumber = "3"
  const saved = await request(page, "save", { project: p })
  const { id } = saved
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  await button(page, "Character presence").click()
  await expect(cell(page, 0, 0)).toBeVisible()
  const original = await credits(page)
  expect(original).toContain('"eli","Eli Ward","watch"')
  expect(original).not.toMatch(/Private Actor|North Point, this is/i)
  await page.reload()
  const notes = []
  let seed = 943
  for (let i = saved.scenes.length; i < 519; i++) {
    const scene = makeScene("Late station " + i)
    scene.blocks[0].text = "Passing place " + i
    const after = scene.notes
    scene.notes = Array.from({ length: 1550 }, () => {
      seed = (seed * 48271) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 港"
    }).join("")
    notes.push({ id: scene.id, before: scene.notes, after })
    saved.scenes.push(scene)
    saved.outline!.push({ type: "scene", id: scene.id })
  }
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeGreaterThan(8 * 1024 * 1024)
  await request(page, "expandScript", { id, revision: 1, project: saved })
  await page.reload()
  const offsets: number[] = [],
    writes: object[] = [],
    actions: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "scriptPresenceCatalog") offsets.push(payload.offset)
    if (action === "saveScriptPresence") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const d = await open(page, p.title)
  expect(offsets).toEqual([0, 256, 512])
  const changed = await credits(page)
  expect(changed.replace(/^"2",/gm, '"1",')).toBe(original)
  await cell(page, 0, 0).click()
  await button(d, "Compare characters").click()
  await expect(modal(page).locator(".cp-pair-stat b")).toHaveText(["2", "2", "1", "2"])
  await button(modal(page), "Only scenes together").click()
  await expect(d.locator(".cp-column")).toHaveCount(2)
  await button(d, "Clear filters").click()
  await cell(page, 2, 0).click()
  await button(d, "Edit scene cast").click()
  await pick(page, "Scenes to change", "Select a range")
  await modal(page).getByRole("combobox", { name: "To scene" }).fill("Late station 518")
  await page.getByRole("option", { name: /Late station 518/ }).click()
  await expect(modal(page)).toContainText("Distinct scenes · 518")
  await button(modal(page), "Add to scene cast").click()
  await expect(cell(page, 2, 0)).toHaveAttribute("data-credit", "cast")
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(JSON.stringify(writes[0])).not.toContain("Passing place")
  await expect(d).toContainText("Revision 3")
  await cell(page, 2, 0).click()
  await cell(page, 2, 0).press("Control+z")
  await expect(cell(page, 2, 0)).toHaveAttribute("data-credit", "away")
  await button(d, "Redo").click()
  await expect(cell(page, 2, 0)).toHaveAttribute("data-credit", "cast")
  await cell(page, 2, 0).click()
  await page.keyboard.press("End")
  await expect(cell(page, 2, 518)).toBeFocused()
  await expect(cell(page, 2, 518)).toHaveAttribute("data-credit", "cast")
  await expect(d.locator(".cp-head")).not.toContainText("Revision")
  await expect(d.locator(".cp-counts")).toContainText("Revision 5")
  await shot(page, "matrix-" + browserName)
  await page.keyboard.press("Home")
  await select(page, "Filter characters", "Shared voice actor")
  await expect(d.locator(".cp-name")).toHaveCount(2)
  await cell(page, 1, 0).click()
  await expect(d.locator(".cp-scene .cp-warn")).toContainText("Mara Vale")
  await button(d, "Change voice actor").click()
  await modal(page).getByRole("textbox", { name: "Voice actor" }).fill("New performer")
  await button(modal(page), "Save").click()
  await expect(d).toContainText("Revision 6")
  await button(d, "Clear filters").click()
  await expect(d.locator(".cp-overlap")).toHaveCount(0)
  await button(d, "Back").click()
  await button(page.locator(".sk-top"), "Close").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 6")
  expect(actions).not.toContain("get")
  await request(page, "saveScriptCards", { id, revision: 6, notes })
  const full = await request(page, "compactScript", { id, revision: 7 })
  expect(full.id).toBe(id)
  expect(full.scenes[2].castIds ?? []).not.toContain("ida")
  expect(full.scenes[518].castIds).toContain("ida")
  expect(full.characters[1].profile?.actor).toBe("New performer")
  expect(full.scenes.map((s) => s.blocks)).toEqual(saved.scenes.map((s) => s.blocks))
  expect(errors).toEqual([])
})

test("replay repeated visits and open the exact unassigned cue in a paged scene", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const story = example(),
    scene = story.scenes[1]
  scene.blocks[0].speaker = ""
  scene.choices.push({ id: "again", target: "answer", label: "One more time", effect: "", condition: "" })
  const { id } = await request(page, "save", { project: story })
  await request(page, "storyTestSave", {
    id,
    revision: 1,
    name: "Loop",
    notes: "",
    route: {
      start: "answer",
      initial: [],
      initialValues: { trust: 4 },
      path: ["again", scene.choices[0].id],
    },
  })
  await request(page, "expandScript", { id, revision: 1 })
  const d = await open(page, story.title)
  await select(page, "Scene order", "Loop")
  await expect(d.locator(".cp-counts")).toContainText("3 Visits")
  await expect(d.locator(".cp-counts")).toContainText("2 Distinct scenes")
  await expect(d.locator(".cp-counts")).toContainText("7 Lines")
  await cell(page, 1, 1).click()
  await button(d, "Replay to this step").click()
  const playback = page.locator(".script-playback")
  await expect(playback).toContainText("A Familiar Voice")
  await expect(playback).toContainText("One more time")
  await button(playback, "Back").click()
  await expect(cell(page, 1, 1)).toHaveAttribute("aria-pressed", "true")
  await page.setViewportSize({ width: 980, height: 740 })
  await shot(page, "loop-" + browserName)
  await button(d, "Unassigned lines").click()
  const line = modal(page).locator(".cp-lines button")
  await expect(line).toHaveCount(1)
  await expect(line).toContainText(scene.blocks[0].text)
  await line.click()
  await expect(page.locator('[data-current-line="true"]')).toContainText(scene.blocks[0].text)
})

test("reject a competing recast and retain the entered name for recovery", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = example()
  const { id } = await request(page, "save", { project: p })
  await request(page, "expandScript", { id, revision: 1 })
  const d = await open(page, p.title)
  await cell(page, 0, 0).click()
  await button(d, "Change voice actor").click()
  const field = modal(page).getByRole("textbox", { name: "Voice actor" })
  await field.fill("Local casting draft")
  await request(page, "applyScriptCast", {
    id,
    revision: 2,
    cells: [{ id: p.characters[0].id, column: "actor", value: "Concurrent casting" }],
  })
  await button(modal(page), "Save").click()
  await expect(modal(page).getByRole("alert")).toBeVisible()
  await expect(field).toHaveValue("Local casting draft")
  await button(modal(page), "Cancel").click()
  await button(d, "Back").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  const full = await request(page, "compactScript", { id, revision: 3 })
  expect(full.characters[0].profile?.actor).toBe("Concurrent casting")
})
