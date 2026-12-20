import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off", viewport: { width: 1480, height: 940 } })

async function call(page: Page, action: string, payload: object) {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}

async function start(page: Page, project: Project, grow = false) {
  page.on("pageerror", (e) => { throw e })
  const { id } = await call(page, grow ? "save" : "createPagedScript", { project })
  if (grow) {
    for (let i = 1; i <= 570; i++) {
      const scene = makeScene("Landing " + i)
      scene.notes = ("Production notes for " + i + " / Night landing ").repeat(420)
      scene.blocks[0].text = "The last boat, take " + i
      if (i === 570) scene.productionNumber = "52C"
      project.scenes.push(scene)
      project.outline!.push({ type: "scene", id: scene.id })
    }
    expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
    await call(page, "expandScript", { id, revision: 1, project: { ...project, revision: 1 } })
  }
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const reader = page.locator(".pg-head")
  const open = button(reader, "Locations")
  await open.click()
  const shell = page.locator(".script-world")
  const board = shell.locator(".location-board")
  const bar = shell.locator("header").first()
  const dialog = page.getByRole("dialog").last()
  const act = (label: string) => button(board, label).click()
  const name = async (label: string) => {
    await dialog.getByRole("textbox", { name: /^Name/ }).fill(label)
    await button(dialog, "Save").click()
    await expect(board.locator(".location-plane")).toBeVisible()
  }
  const hit = async (x: number, y: number) => {
    const rect = await board.locator(".location-plane").boundingBox()
    if (!rect) throw Error("Missing floor plan")
    await page.mouse.click(rect.x + x * rect.width, rect.y + y * rect.height)
  }
  await expect(board.locator(".location-pin").first()).toBeVisible()
  return { id, reader, open, shell, board, bar, dialog, act, name, hit }
}

test("draw and export a floor with a late scene beyond Full limits and return on the same timeline", async ({
  page, signIn, browserName,
}) => {
  await signIn(page, "editor")
  const project = example()
  const offsets: number[] = []
  const actions: string[] = []
  const writes: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "scriptWorld" && payload.atlas) offsets.push(payload.offset)
    if (action === "saveScriptWorld") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { id, board, bar, dialog, act, name, hit } = await start(page, project, true)
  expect(offsets).toEqual([0, 256, 512])
  await act("New floor")
  await name("Cargo deck")
  await act("Zone")
  await hit(0.13, 0.21)
  await hit(0.39, 0.25)
  await hit(0.5, 0.68)
  await page.keyboard.press("Control+z")
  await expect(board.locator(".at-handle")).toHaveCount(2)
  await hit(0.35, 0.6)
  await hit(0.13, 0.5)
  await act("Finish")
  await dialog.getByRole("textbox", { name: "Notes" }).fill("Confidential instructions")
  await name("Loading bay")
  await board.getByRole("button", { name: /^Scenes/ }).click()
  const place = async () => {
    await act("Attach")
    await dialog.getByRole("textbox").fill("Landing 570")
    await dialog.getByRole("button", { name: /Landing 570/ }).click()
    await expect(board.locator(".at-plot")).toBeVisible()
  }
  await place()
  await page.keyboard.press("Escape")
  await expect(board.locator(".at-plot")).toHaveCount(0)
  await place()
  await hit(0.68, 0.45)
  await expect(board.locator(".location-pin")).toHaveCount(1)
  await button(bar, "Undo").click()
  await expect(board.locator(".location-pin")).toHaveCount(0)
  await button(bar, "Redo").click()
  await expect(board.locator(".location-pin")).toHaveCount(1)
  const pin = board.locator(".location-pin")
  await expect(pin).toContainText("#52C")
  const margin = await pin.evaluate((el) => {
    const text = document.createRange()
    text.selectNodeContents(el.firstChild!)
    const box = text.getBoundingClientRect()
    const badge = el.getBoundingClientRect()
    return Math.min(box.left - badge.left, badge.right - box.right)
  })
  expect(margin).toBeGreaterThanOrEqual(4)
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/locations-" + browserName + ".png",
      animations: "disabled",
    })
  }
  await act("Location plans")
  const plans = page.locator(".lp-desk")
  await expect(button(plans, "Save SVG")).toBeEnabled()
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).toMatchObject({
    revision: 2,
    atlas: {
      floors: [{ name: "Cargo deck" }],
      marks: [{ label: "Loading bay" }],
      placements: [{ id: project.scenes.at(-1)!.id }],
    },
  })
  expect(JSON.stringify(writes[0])).not.toContain("Production notes")
  expect(JSON.stringify(writes[0])).not.toContain("Landing 570")
  const file = page.waitForEvent("download")
  await button(plans, "Save SVG").press("Enter")
  const svg = await readFile(await (await file).path(), "utf8")
  for (const word of ["Landing 570", "52C", "Cargo deck", "Loading bay"]) expect(svg).toContain(word)
  expect(svg).not.toContain("Confidential instructions")
  expect(svg).not.toContain("The Night Watch")
  await expect(button(plans, "Save SVG")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(plans).toHaveCount(0)
  await act("Open · Landing 570")
  await expect(page.locator(".pg-scroll")).toContainText("The last boat, take 570")
  expect(actions.filter((s) => ["get", "openProject", "save", "copyScript", "compactScript"].includes(s))).toEqual([])
  const notes = project.scenes.slice(-340).map((scene) => ({ id: scene.id, before: scene.notes, after: "" }))
  await call(page, "saveScriptCards", { id, revision: 3, notes })
  const full = await call(page, "compactScript", { id, revision: 4 })
  expect(full.id).toBe(id)
  expect(full.revision).toBe(5)
  expect(full.scenes.at(-1).floorId).toBe(full.floors[0].id)
  expect(full.scenes.at(-1).pin.x).toBeCloseTo(0.68, 2)
  expect(full.scenes.at(-1).blocks).toEqual(project.scenes.at(-1)!.blocks)
  expect(full.mapMarks[0].points).toHaveLength(4)
})

test("location backlinks switch to World and back, preserving edits, uploaded plans and floor removals", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  project.floors = [{ id: "studio", name: "Studio B", locationId: "north-point" }]
  project.scenes[1].floorId = "studio"
  project.mapMarks = [{
    id: "box", locationId: "north-point", floorId: "studio", kind: "spot", label: "Sound desk",
    notes: "Audio", points: [{ x: 0.53, y: 0.24 }], color: "#77aabb",
  }]
  const { id, board, bar, dialog, act, shell } = await start(page, project)
  const detail = board.locator(".location-properties")
  await detail.getByLabel("Description").fill("Wait for the flood tide")
  await act("Add files")
  await dialog.locator("input[type=file]").setInputFiles({
    name: "Studio.png", mimeType: "image/png", buffer: await readFile("src-tauri/icons/128x128.png"),
  })
  await button(dialog, "Add · 1").click()
  await act("Open · Lantern lens")
  await button(dialog, "Cancel").click()
  await expect(detail.getByLabel("Description")).toHaveValue("Wait for the flood tide")
  await act("Open · Lantern lens")
  await button(dialog, "Save").click()
  const panel = shell.locator(".world-panel")
  await expect(panel.locator("h2")).toHaveText("Lantern lens")
  await panel.getByRole("tab", { name: "Links" }).click()
  await button(panel, "Open · North Point").click()
  await expect(detail.getByLabel("Description")).toHaveValue("Wait for the flood tide")
  await expect(detail).toContainText("Studio.png")
  await board.locator(".at-floors button").filter({ hasText: "Studio B" }).click()
  await act("More actions · North Point")
  await page.getByRole("menuitem", { name: "Delete floor", exact: true }).click()
  await button(dialog, "Delete").click()
  await button(bar, "Save").press("Control+s")
  await expect(bar).toContainText("Revision 3")
  const full = await call(page, "compactScript", { id, revision: 3 })
  expect(full.locations[0].mapId).toBe(full.assets[0].id)
  expect(full.floors).toHaveLength(0)
  expect(full.scenes[1].pin).toBeUndefined()
  expect(full.scenes[1].floorId).toBeUndefined()
  expect(full.scenes[0]).toEqual(project.scenes[0])
  expect(full.mapMarks[0].floorId).toBeUndefined()
  expect(full.mapMarks[0].points).toEqual(project.mapMarks[0].points)
})

test("location plan refresh uses the new paged revision and a conflicting draft remains recoverable", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  const actions: string[] = []
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call")) actions.push(req.postDataJSON().action)
  })
  const { id, board, bar, shell, dialog, act } = await start(page, p)
  await act("Location plans")
  const plans = page.locator(".lp-desk")
  await expect(button(plans, "Save SVG")).toBeEnabled()
  const other = (revision: number, title: string) =>
    call(page, "saveScriptCards", { id, revision, edits: [{ id: p.scenes[0].id, title }] })
  await other(1, "The light changes")
  await button(plans, "Save SVG").click()
  await expect(plans.getByRole("alert")).toContainText("The project changed.")
  await expect(button(plans, "Save SVG")).toBeDisabled()
  await button(plans, "Refresh script").click()
  await expect(plans).toContainText("Revision 2")
  await expect(button(plans, "Save SVG")).toBeEnabled()
  const file = page.waitForEvent("download")
  await button(plans, "Save SVG").click()
  expect(await readFile(await (await file).path(), "utf8")).toContain("The light changes")
  expect(actions).not.toContain("get")
  await expect(button(plans, "Save SVG")).toBeFocused()
  // The dialog also receives focus when the browser drops the initiating control.
  await plans.focus()
  await expect(plans).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(plans).toHaveCount(0)
  const description = board.locator(".location-properties").getByLabel("Description")
  await description.fill("Hold for daylight")
  await other(2, "Fog")
  await button(bar, "Save").click()
  await button(shell, "Copy changes").click()
  const copy = JSON.parse(await dialog.locator("textarea").inputValue())
  expect(copy.revision).toBe(2)
  expect(copy.atlas.locations[0].description).toBe("Hold for daylight")
  expect(copy).not.toHaveProperty("scenes")
  await button(dialog, "Close").click()
  await expect(description).toHaveValue("Hold for daylight")
  await expect(button(shell, "Load latest")).toBeVisible()
})

test("create, rename and remove a location with a typed backlink, keeping the linked entry", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const { id, board, bar, dialog, act } = await start(page, project)
  await act("New location")
  await dialog.getByLabel("Title").fill("Wardrobe")
  await button(dialog, "Create").click()
  await act("Rename")
  await dialog.getByLabel("Title").fill("Costume trailer")
  await button(dialog, "Save").click()
  await act("Link entry")
  await dialog.getByLabel("Search by name or ID").fill("Bus fare")
  await dialog.getByRole("button", { name: /Bus fare/ }).click()
  await dialog.getByLabel("Relationship").fill("Continuity photographs")
  await button(dialog, "Attach").click()
  await expect(board.locator(".world-refs")).toContainText("Continuity photographs")
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 2")
  const { catalog } = await call(page, "scriptWorld", { id, revision: 2, atlas: true })
  const created = catalog.atlas.locations.find((row: { name: string }) => row.name === "Costume trailer")
  const entry = catalog.world.entries.find((row: { id: string }) => row.id === "bus-fare")
  expect(entry.links.at(-1)).toEqual({ kind: "location", target: created.id, label: "Continuity photographs" })
  await act("More actions · Costume trailer")
  await page.getByRole("menuitem", { name: "Delete · Costume trailer", exact: true }).click()
  await button(dialog, "Delete").click()
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 3")
  const full = await call(page, "compactScript", { id, revision: 3 })
  expect(full.locations).toEqual(project.locations)
  expect(full.world).toEqual(project.world)
  expect(full.scenes).toEqual(project.scenes)
})

test("a shared image opens each exact floor, base map or entry and returns to the filtered usage", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const file = await call(page, "putAsset", {
    mime: "image/png", base64: (await readFile("src-tauri/icons/128x128.png")).toString("base64"),
  })
  project.assets = [{ ...file, id: "plan", name: "Shared chart.png", description: "" }]
  project.locations = [
    { ...project.locations![0], mapId: "plan", assetIds: ["plan"] },
    { id: "quay", name: "Ferry quay", description: "" },
  ]
  project.floors = [
    { id: "gallery", locationId: "north-point", name: "Lantern gallery", assetId: "plan" },
    { id: "drum", locationId: "north-point", name: "Service deck", assetId: "plan" },
    { id: "berth", locationId: "quay", name: "West berth", assetId: "plan" },
  ]
  project.scenes[0].floorId = "gallery"
  const item = project.world!.entries.find((e) => e.id === "bus-fare")!
  item.assetIds = ["plan"]
  item.cover = "plan"
  const { reader, bar, board, shell } = await start(page, project)
  const heading = board.locator(".at-heading")
  await expect(heading).toContainText("Lantern gallery")
  await button(bar, "Close").click()
  await button(reader, "Assets").click()
  const assets = page.locator(".pg-media-dialog")
  const filter = assets.locator(".media-index input").first()
  await filter.fill("Shared chart")
  await assets.locator(".ar-file").filter({ hasText: "Shared chart" }).click()
  const uses = assets.locator(".media-info .ar-open")
  await expect(uses).toHaveCount(5)
  const find = assets.locator(".media-info input").first()
  await find.fill("Service deck")
  await expect(uses).toHaveCount(1)
  await uses.click()
  await expect(heading).toContainText("Service deck")
  await board.locator(".location-properties").getByLabel("Description").fill("Waiting on the deck")
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 2")
  const back = button(bar, "Back · Assets")
  await back.click()
  await expect(assets.locator(".pg-media-bar")).toContainText("Revision 2")
  await expect(filter).toHaveValue("Shared chart")
  await expect(find).toHaveValue("Service deck")
  await expect(uses).toHaveCount(1)
  await find.clear()
  await uses.filter({ hasText: "West berth" }).click()
  await expect(heading).toContainText("Ferry quay")
  await expect(heading).toContainText("West berth")
  await back.click()
  await uses.filter({ hasText: "Base map" }).click()
  await expect(heading).toContainText("Main floor")
  await expect(board.locator(".location-properties").getByLabel("Description")).toHaveValue("Waiting on the deck")
  await back.click()
  await uses.filter({ hasText: "Bus fare" }).click()
  await expect(shell.locator(".world-panel h2")).toHaveText("Bus fare")
  await back.click()
  await expect(uses).toHaveCount(5)
})
