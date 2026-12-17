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

const desk = (page: Page) => page.locator(".ca-desk")
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true })
const stairs = (page: Page) => desk(page).locator('.ca-column[aria-label*="Footsteps Below"]')

async function selectStairs(page: Page) {
  const current = desk(page).locator('.ca-column[aria-current="true"]')
  await current.press("Home")
  await expect(current).toHaveAccessibleName(/The Night Watch/)
  for (const title of [/A Familiar Voice/, /The Logbook/, /Footsteps Below/]) {
    await current.press("ArrowRight")
    await expect(current).toHaveAccessibleName(title)
  }
}

async function open(page: Page, project: Project) {
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  await button(page, "Character arcs").click()
  await expect(desk(page)).toBeVisible()
}

async function request<T = Project>(
  page: Page,
  action: "save" | "get" | "storyTestSave",
  payload: object,
): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function prepare(page: Page) {
  const original = await request(page, "save", { project: example() })
  await button(page, "Refresh projects").click()
  await open(page, original)
  return { original, read: () => request(page, "get", { id: original.id }) }
}

test("create a character arc and place a turning point with an expected arrival", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await prepare(page)
  await button(desk(page), "New character arc").click()
  const create = dialog(page, "New character arc")
  await expect(button(create, "Create")).toBeDisabled()
  await create.getByLabel("Arc name").fill("Readiness to leave")
  await create.getByLabel("Low end").fill("Rooted")
  await create.getByLabel("High end").fill("Free")
  await create.getByRole("slider").press("Home")
  await button(create, "Create").click()
  await expect(create).toBeHidden()
  await selectStairs(page)
  await button(desk(page), "Add turning point").click()
  const point = dialog(page, "Add turning point")
  await point.getByLabel("Title", { exact: true }).fill("A place on the ferry")
  await point.getByLabel("Motivation").fill("She needs to see the shore for herself.")
  await point.getByLabel("Decision or action").fill("She pockets the key.")
  await point.getByLabel("Consequence").fill("The stairs are clear.")
  await point.getByRole("slider").press("End")
  await point.getByRole("checkbox", { name: "Check the level on arrival" }).press("Space")
  await expect(point.getByRole("slider")).toHaveCount(2)
  await button(point, "Create").click()
  await expect(point).toBeHidden()
  await expect(stairs(page)).toHaveAccessibleName(/A place on the ferry · -5 → \+5/)
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await read()).characterArcs?.find((a) => a.title === "Readiness to leave"))
    .toMatchObject({
      characterId: "mara",
      low: "Rooted",
      high: "Free",
      initial: -5,
      points: [
        {
          sceneId: "stairs",
          title: "A place on the ferry",
          value: 5,
          expected: -5,
          motivation: "She needs to see the shore for herself.",
          action: "She pockets the key.",
          outcome: "The stairs are clear.",
        },
      ],
    })
  const saved = await read()
  expect(saved.characterArcs?.slice(0, -1)).toEqual(original.characterArcs)
  expect(saved.scenes).toEqual(original.scenes)
})

test("unlink one turning point without losing its notes, undo once and reopen the saved scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await prepare(page)
  const key = original.characterArcs!.find((a) => a.id === "faith")!.points.find((p) => p.id === "key")!
  await stairs(page).click()
  await button(desk(page), "Edit turning point").click()
  const point = dialog(page, "Edit turning point")
  await expect(point.getByLabel("Title", { exact: true })).toHaveValue(key.title)
  await button(point, "Clear · Scene").click()
  await button(point, "Save").click()
  await expect(point).toBeHidden()
  await expect(stairs(page)).toHaveAccessibleName(/Carried forward/)
  await page.keyboard.press("Control+s")
  const current = async () =>
    (await read()).characterArcs?.find((a) => a.id === "faith")?.points.find((p) => p.id === key.id)
  const detached = { ...key }
  delete detached.sceneId
  await expect.poll(current).toEqual(detached)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).characterArcs).toEqual(original.characterArcs)
  await page.reload()
  await open(page, original)
  await expect(stairs(page)).toHaveAccessibleName(/Ida has heard him too/)
  await stairs(page).click()
  await button(desk(page), "Edit turning point").click()
  await expect(point.getByLabel("Consequence")).toHaveValue(key.outcome)
  await expect(point.getByRole("combobox", { name: "Scene" })).toHaveValue(/Footsteps Below/)
})

test("compare playable arrivals and replay the branch behind the negative score", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await prepare(page)
  await stairs(page).click()
  await button(desk(page), "Compare paths").click()
  const rows = dialog(page, "Possible arrivals").locator(".ca-arrival")
  await expect(rows).toHaveCount(2)
  const trust = rows.filter({ hasText: "+4" })
  const doubt = rows.filter({ hasText: "-4" })
  await expect(trust).toContainText("The bus fare")
  await expect(trust).not.toContainText("Unexpected arrival")
  await expect(doubt).toContainText("Her own handwriting")
  await expect(doubt).toContainText("Unexpected arrival")
  await expect(button(trust, "Replay path")).toBeEnabled()
  await button(doubt, "View path · 3").click()
  await expect(doubt).toContainText("Check the logbook")
  await button(doubt, "Replay path").click()
  const player = page.locator(".player")
  await expect(player.locator(".manuscript")).toContainText("Every year.")
  await expect(button(player, "Show Ida the page")).toBeVisible()
  await expect(button(player, "Ask Eli about the light")).toHaveCount(0)
  await button(player, "Back").click()
  await expect(player.locator(".manuscript")).toContainText("DO NOT GUIDE THEM IN.")
  expect(await read()).toEqual(original)
})

test("export the renamed arc with safe spreadsheet cells and its unplaced turning point", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await prepare(page)
  await button(desk(page), "Edit character arc").click()
  const edit = dialog(page, "Edit character arc")
  const title = '=Trust, "again"'
  await edit.getByLabel("Arc name").fill(title)
  await button(edit, "Save").click()
  await expect(edit).toBeHidden()
  await button(desk(page), "Export arc data").click()
  const download = page.waitForEvent("download")
  await button(dialog(page, "Export arc data"), "Export").click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/\.csv$/i)
  const csv = await readFile(await file.path(), "utf8")
  expect(csv).toContain(`"faith","'=Trust, ""again""","mara","Mara Vale"`)
  expect(csv).toContain('"key","Ida has heard him too",-4,4,2,"Unexpected arrival"')
  expect(csv).toContain('"echo","One last call"')
  expect(csv).not.toContain("Duty to the living")
  expect(csv).not.toContain(original.scenes[0].notes)
  await expect
    .poll(async () => (await read()).characterArcs?.find((a) => a.id === "faith")?.title)
    .toBe(title)
  await page.reload()
  await open(page, original)
  await button(desk(page), "Edit character arc").click()
  await expect(edit.getByLabel("Arc name")).toHaveValue(title)
})

test("follow a saved story test, separate off-route points and stop at a newly blocked choice", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = await request(page, "save", { project: example() })
  const [watch, answer] = story.scenes
  const name = "Trust the voice"
  await request<unknown>(page, "storyTestSave", {
    id: story.id,
    revision: story.revision,
    name,
    notes: "",
    route: { start: "", initial: [], initialValues: {}, path: [watch.choices[0].id, answer.choices[0].id] },
  })
  const follow = async () => {
    await open(page, story)
    await button(desk(page), "Scene sequence").click()
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  await button(page, "Refresh projects").click()
  await follow()
  const rows = desk(page).locator(".ca-row")
  await expect(rows).toHaveCount(3)
  await expect(rows).toContainText(["The Night Watch", "A Familiar Voice", "Footsteps Below"])
  await stairs(page).click()
  await expect(desk(page).locator(".ca-levels strong")).toHaveText(["+4", "+2"])
  await expect(desk(page).locator(".ca-expect")).not.toContainText("Unexpected arrival")
  await desk(page)
    .getByRole("button", { name: /^Outside this sequence/ })
    .click()
  await expect(rows).toHaveCount(6)
  await expect(rows.filter({ hasText: "Her own handwriting" })).toContainText("The Logbook")
  await expect(rows.filter({ hasText: "One last call" })).toContainText("Unplaced")
  await expect(rows.filter({ hasText: "The bus fare" })).toHaveCount(0)

  answer.choices[0].condition = "signalRestored"
  const revised = await request(page, "save", { project: story })
  await page.reload()
  await follow()
  await expect(desk(page).locator(".ca-message")).toContainText(
    "Only visits reached in the current script are shown.",
  )
  await expect(rows).toHaveCount(2)
  await expect(rows).toContainText(["The Night Watch", "A Familiar Voice"])
  await expect(stairs(page)).toHaveCount(0)
  expect(await request(page, "get", { id: story.id })).toEqual(revised)
})

test("open the selected speaker’s second arc at the current script scene and return to it", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await request(page, "save", { project: example() })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  const scene = original.scenes.find((s) => s.id === "stairs")!
  const line = scene.blocks.find((b) => b.speaker === "mara")!
  await page.locator(".scene-link").filter({ hasText: scene.title }).click()
  await page.locator(".script-pane #b-" + line.id).click()
  await page.getByRole("tab", { name: "Character", exact: true }).click()
  const inspector = page.locator(".cast-context")
  await expect(inspector).toContainText("Mara Vale")
  await expect(button(inspector, "Character arcs · Trust in the caller")).toContainText("+2")
  const duty = button(inspector, "Character arcs · Duty to the living")
  await expect(duty).toContainText("+1")
  await duty.click()
  const d = desk(page)
  await expect(d.locator(".ca-info h3")).toHaveText("Duty to the living")
  await expect(stairs(page)).toHaveAttribute("aria-current", "true")
  await expect(d.locator(".ca-detail h3")).toHaveText(scene.title)
  await expect(d.locator(".ca-detail")).toContainText("Who needs saving?")
  await expect(d.locator(".ca-levels strong")).toHaveText(["+5", "+1"])
  await button(d, "Open in script").click()
  await expect(page.locator(".scene-title")).toHaveText(scene.title)
  expect(await request(page, "get", { id: original.id })).toEqual(original)
})

test("a point removal preview distinguishes the two visits to a later scene across saved paths", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = await request(page, "save", { project: example() })
  const [watch, answer, log] = story.scenes
  for (const [choice, next, name] of [
    [watch.choices[0], answer, "Trust the voice"],
    [watch.choices[1], log, "Read the logbook"],
  ] as const) {
    await request<unknown>(page, "storyTestSave", {
      id: story.id,
      revision: story.revision,
      name,
      notes: "",
      route: { start: "", initial: [], initialValues: {}, path: [choice.id, next.choices[0].id] },
      turns: [{ arcId: "faith", pointId: "key", step: 2, useExpected: false }],
    })
  }
  await button(page, "Refresh projects").click()
  await open(page, story)
  await desk(page).locator('.ca-column[aria-label*="A Familiar Voice"]').click()
  await button(desk(page), "Edit turning point").click()
  const form = dialog(page, "Edit turning point")
  await button(form, "Delete turning point").click()
  const remove = dialog(page, "Delete turning point")
  await button(remove, "Story test impact · New failures · 1").click()
  const report = dialog(page, "Story test impact")
  await expect(report.locator(".ai-check")).toHaveCount(1)
  await expect(report.locator(".ai-check")).toContainText("Trust the voice")
  await expect(report.locator(".ai-levels strong")).toHaveText(["+4 → +2", "+4 → +2", "+1 → +2"])
  await report.getByRole("tab", { name: "All · 2" }).click()
  await expect(report.locator('[data-effect="ixPass"]')).toContainText("Read the logbook")
  await button(report, "Back").click()
  await button(remove, "Cancel").click()
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue("The bus fare")
  expect((await request(page, "get", { id: story.id })).revision).toBe(story.revision)
})
