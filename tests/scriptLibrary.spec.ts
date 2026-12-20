import { readFile } from "node:fs/promises"
import { expect, type Locator, type Page } from "@playwright/test"
import { makeProject, type Project } from "../src/model"
import { blankEntry } from "../src/worldModel"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function call(page: Page, action: string, payload: object) {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function start(page: Page, project: Project, area: string) {
  page.on("pageerror", (e) => {
    throw e
  })
  const { id } = await call(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), area).click()
  return id
}

async function loseReceipt(page: Page, operation: string) {
  const writes: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === operation) {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  return writes
}
async function select(dialog: Locator, name: string) {
  const box = dialog.getByRole("checkbox", { name, exact: true })
  await expect(box).not.toBeChecked()
  await box.press("Space")
}
async function image(page: Page, id: string) {
  const base64 = (await readFile("src-tauri/icons/128x128.png")).toString("base64")
  const data = await call(page, "putAsset", { base64, mime: "image/png" })
  return { ...data, id, name: id + ".png", description: "" }
}
async function shot(page: Page, name: string) {
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
      animations: "disabled",
    })
}

test("copy into an empty paged cast, recover a lost receipt and undo without duplicating profiles", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const archive = makeProject("Crew archive", "Round one")
  const art = await image(page, "portrait")
  archive.assets = [art]
  archive.characters = [
    {
      id: "pilot",
      name: "Lin Sun",
      color: "#407acc",
      description: "Night pilot",
      profile: { actor: "Do not copy", voice: "Measured", portrait: art.id },
    },
  ]
  const source = await call(page, "save", { project: archive })
  const local = makeProject("Flight plan", "Takeoff")
  const writes = await loseReceipt(page, "castCopyApply")
  const id = await start(page, local, "Characters")
  const read = (revision: number) => call(page, "scriptCopyTarget", { id, revision, kind: "cast" })
  const profile = page.locator(".sk-catalog")
  await button(profile, "Copy cast").click()
  const dialog = page.getByRole("dialog", { name: "Copy cast", exact: true })
  await button(dialog, archive.title).click()
  await select(dialog, "Lin Sun · pilot")
  await select(dialog, "Portrait")
  await button(dialog, "Review changes").click()
  const save = button(dialog, "Save to project")
  await expect(save).toBeEnabled()
  expect((await read(1)).characters).toEqual([])
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(profile.locator(".sk-name strong")).toHaveText("Lin Sun")
  expect(writes).toEqual([writes[0], writes[0]])
  const saved = await read(2)
  expect(saved.characters).toHaveLength(1)
  expect(saved.characters[0].profile.actor).toBeFalsy()
  expect(saved.characters[0].profile).toMatchObject({ voice: "Measured", portrait: saved.assets[0].id })
  expect(saved.assets[0].hash).toBe(art.hash)
  await shot(page, "cast-" + browserName)
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(button(profile, "Copy cast")).toBeInViewport()
  await expect(button(profile.locator(".sk-top"), "Close")).toBeInViewport({ ratio: 0.95 })
  await shot(page, "narrow-" + browserName)
  await button(profile.locator(".script-copy-notice"), "Undo").click()
  await expect(profile.locator(".script-copy-notice")).toHaveCount(0)
  expect(await read(3)).toMatchObject({ assets: [], characters: [] })
  expect(await call(page, "get", { id: source.id })).toEqual(source)
})

test("compare a paged world, review existing pins and annotations, and restore the preceding draft", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const archive = makeProject("Flight archive", "Boarding")
  const art = await image(page, "map")
  archive.assets = [art]
  archive.locations = [{ id: "tower", name: "Control tower", description: "North end", mapId: art.id }]
  const item = blankEntry("item", "gear", "Flight recorder")
  item.links = [{ kind: "location", target: "tower", label: "Installed in" }]
  archive.world = {
    templates: [{ id: "gear", name: "Equipment", color: "#447bbb", fields: [] }],
    entries: [item],
  }
  await call(page, "createPagedScript", { project: archive })
  const local = makeProject("Airfield", "Arrival")
  local.locations = [{ id: "desk", name: "Operations", description: "South end" }]
  local.scenes[0].locationId = "desk"
  local.scenes[0].pin = { x: 0.6, y: 0.25 }
  local.mapMarks = [
    {
      id: "door",
      locationId: "desk",
      label: "Door",
      kind: "spot",
      points: [{ x: 0.4, y: 0.2 }],
      color: "#88cc44",
      notes: "",
    },
  ]
  local.world = {
    templates: [{ id: "kits", name: "Supplies", color: "#447bbb", fields: [] }],
    entries: [blankEntry("pass", "kits", "Access card")],
  }
  const writes = await loseReceipt(page, "worldCopyApply")
  const id = await start(page, local, "World")
  const world = page.locator(".script-world")
  const panel = world.locator(".world-panel")
  const edit = panel.getByLabel("Description", { exact: true })
  await edit.fill("Issued yesterday")
  await button(world, "World library").click()
  const dialog = page.getByRole("dialog", { name: "World library", exact: true })
  await button(dialog, archive.title).click()
  await select(dialog, "Include · Flight recorder")
  await button(dialog, "Locations").click()
  await select(dialog, "Include · Control tower")
  const detail = dialog.locator(".wlib-detail")
  await button(detail, "Match existing").click()
  await button(detail, "Operations").click()
  await select(detail, "Use source · Location map")
  await expect(detail).toContainText("Existing scene pins keep their coordinates")
  await expect(detail).toContainText("Map annotations · 1")
  await shot(page, "map-" + browserName)
  await button(dialog, "Entries").click()
  await button(dialog, "Flight recorder").click()
  await select(detail, "Link to · Control tower")
  await button(dialog, "Preview").click()
  const save = button(dialog, "Save to project")
  await expect(save).toBeEnabled()
  const read = async (revision: number) =>
    (await call(page, "scriptWorld", { id, revision, offset: 0 })).catalog
  const previous = await read(2)
  expect(previous.world.entries[0].description).toBe("Issued yesterday")
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(panel.locator("h2")).toHaveText("Flight recorder")
  expect(writes).toEqual([writes[0], writes[0]])
  const imported = await read(3)
  expect(imported.world.entries).toHaveLength(2)
  expect(imported.world.entries[1].links).toEqual([
    { kind: "location", target: "desk", label: "Installed in" },
  ])
  expect(imported.assets[0].hash).toBe(art.hash)
  await shot(page, "world-" + browserName)
  await button(world.locator(".script-copy-notice"), "Undo").click()
  await expect(world.locator(".script-copy-notice")).toHaveCount(0)
  expect((await read(4)).world).toEqual(previous.world)
  expect(await call(page, "scriptCopyTarget", { id, revision: 4, kind: "world" })).toMatchObject({
    locations: local.locations,
    mapUsage: { pins: { desk: 1 }, marks: { desk: 1 } },
  })
})

test("bring a paged cast and world entry into the same Full workspace", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const archive = makeProject("Relay archive", "Train yard")
  archive.characters = [{ id: "chef", name: "Nico Lee", description: "Owns a cafe", color: "#536dfa" }]
  archive.world = {
    templates: [{ id: "food", name: "Menu", color: "#447bbb", fields: [] }],
    entries: [blankEntry("dish", "food", "Soup of the day")],
  }
  await call(page, "createPagedScript", { project: archive })
  const local = makeProject("Late train", "Kitchen")
  const before = await call(page, "save", { project: local })
  await button(page, "Refresh projects").click()
  await button(page, local.title).click()
  await expect(page.locator(".workbench-bar")).toBeVisible()
  for (const [area, action, item, next] of [
    ["Characters", "Copy cast", "Nico Lee · chef", "Review changes"],
    ["World", "World library", "Include · Soup of the day", "Preview"],
  ]) {
    await page.keyboard.press("Control+g")
    await button(page.getByRole("dialog"), area).click()
    await button(page, action).click()
    const dialog = page.getByRole("dialog", { name: action, exact: true })
    await button(dialog, archive.title).click()
    await select(dialog, item)
    await button(dialog, next).click()
    await button(dialog, "Save to project").click()
    await expect(dialog).toHaveCount(0)
  }
  const saved = await call(page, "get", { id: before.id })
  expect(saved).toMatchObject({
    revision: before.revision + 2,
    characters: [{ name: "Nico Lee" }],
    world: { entries: [{ name: "Soup of the day" }] },
    scenes: before.scenes,
  })
})

test("reopen a saved match and protect another editor's work from a late undo", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const archive = makeProject("Dock inventory", "Office")
  const item = blankEntry("book", "kit", "Log book")
  item.description = "Original draft"
  archive.world = { templates: [{ id: "kit", name: "Props", color: "#447bbb", fields: [] }], entries: [item] }
  const source = await call(page, "save", { project: archive })
  const id = await start(page, makeProject("Port", "Dock"), "World")
  const world = page.locator(".script-world")
  const open = button(world, "World library")
  const dialog = page.getByRole("dialog", { name: "World library", exact: true })
  const commit = async () => {
    await button(dialog, "Preview").click()
    await button(dialog, "Save to project").click()
    await expect(dialog).toHaveCount(0)
  }
  await open.click()
  await button(dialog, archive.title).click()
  await select(dialog, "Include · Log book")
  await commit()
  source.world.entries[0].description = "Revised draft"
  await call(page, "save", { project: source })
  await open.click()
  await button(dialog, "Compare again · " + archive.title).click()
  await button(dialog, "Log book").click()
  await select(dialog.locator(".wlib-detail"), "Use source · Description")
  await commit()
  const { catalog } = await call(page, "scriptWorld", { id, revision: 3 })
  expect(catalog.world.entries).toHaveLength(1)
  expect(catalog.world.entries[0].description).toBe("Revised draft")
  const latest = { ...catalog.world.entries[0], aliases: "Harbor notes" }
  await call(page, "saveScriptWorld", {
    id,
    revision: 3,
    templates: [],
    entries: [latest],
    assets: [],
    removeEntries: [],
    removeTemplates: [],
  })
  const undo = button(world.locator(".script-copy-notice"), "Undo")
  await undo.click()
  await expect(button(world, "Load latest")).toBeVisible()
  await expect(undo).toBeDisabled()
  expect((await call(page, "scriptWorld", { id, revision: 4 })).catalog.world.entries).toEqual([latest])
})
