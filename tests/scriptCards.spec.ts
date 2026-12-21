import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { makeScene } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1540, height: 1010 },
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
async function start(page: Page, extra = 0, structure = false) {
  page.on("pageerror", (error) => {
    throw error
  })
  const project = example()
  project.scenes[0].notes = "Private production detail"
  project.storylines![0].beats.push({
    id: "bridge",
    title: "A false light",
    description: "A cliff appears.",
    status: "draft",
  })
  for (let n = 1; n <= extra; n++) {
    const scene = makeScene("Sequence " + n)
    scene.blocks[0].text = "Take " + n + " シーン".repeat(n % 31)
    project.scenes.push(scene)
    project.outline!.push({ type: "scene", id: scene.id })
  }
  const { id } = await call(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const open = button(page.locator(".pg-head"), structure ? "Structure" : "Scene cards")
  await open.click()
  const desk = page.locator(structure ? ".structure-view" : ".cb-desk")
  await expect(desk.locator(structure ? ".scene-entry" : ".cb-card").first()).toBeVisible()
  const bar = page.locator(".script-cards-body > header")
  const read = (revision: number, offset = 0) =>
    call(page, "scriptCards", { id, revision, offset, structure })
  return { id, project, open, desk, bar, read, modal: page.getByRole("dialog").last() }
}
async function shot(page: Page, name: string) {
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
      animations: "disabled",
    })
  }
}

test("try a saved order in the paged wall, retry its receipt and restore both orders", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const writes: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScriptCards") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { desk, bar, read, modal } = await start(page)
  await shot(page, "wall-" + browserName)
  await button(desk, "Try another order").click()
  const trial = page.locator(".cb-trial")
  for (const name of [/Select scene .*The Reef/, /Select scene .*The Logbook/])
    await trial.getByRole("checkbox", { name }).press("Space")
  await trial.getByRole("button", { name: /Move selection/ }).click()
  await button(modal, "Move here").click()
  await expect(trial.locator(".cb-title").first()).toHaveText("The Logbook")
  await page.keyboard.press("Control+z")
  await expect(trial.locator(".cb-title").first()).toHaveText("The Night Watch")
  await page.keyboard.press("Control+Shift+z")
  await button(trial, "Save order").click()
  await modal.getByLabel("Name", { exact: true }).fill("Overture")
  await button(modal, "Save").click()
  await expect(trial.locator(".cb-heading")).toContainText("Overture")
  await button(trial, "Close").click()
  expect((await read(1)).rows[0].scene.id).toBe("watch")
  await button(desk, "Saved orders").click()
  await button(modal, "Try this order · Overture").click()
  await trial.getByRole("button", { name: /Review order/ }).click()
  await expect(page.locator(".cb-delta")).toContainText("Start · The Night Watch")
  await shot(page, "trial-" + browserName)
  await button(modal, "Apply to script").click()
  await expect(trial).toHaveCount(0)
  expect(writes).toEqual([writes[0], writes[0]])
  await expect(desk.locator(".cb-title").first()).toHaveText("The Logbook")
  const saved = await read(2)
  expect(saved.rows[0].scene.id).toBe("log")
  expect(saved.catalog.startSceneId).toBe("watch")
  await button(bar, "Undo").click()
  await expect(desk.locator(".cb-title").first()).toHaveText("The Night Watch")
  expect((await read(3)).rows[0].scene.id).toBe("watch")
  await button(bar, "Redo").click()
  await expect(desk.locator(".cb-title").first()).toHaveText("The Logbook")
  expect((await read(4)).rows[0].scene.id).toBe("log")
})

test("develop a loose beat and open the new scene from its saved card", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { desk, bar, modal, read } = await start(page)
  await button(desk, "Add a scene").click()
  await modal.getByRole("combobox", { name: "Start from a story beat" }).fill("A false light")
  await page.getByRole("option").filter({ hasText: "A false light" }).first().click()
  await expect(modal.getByLabel("Synopsis")).toHaveValue("A cliff appears.")
  await modal.getByLabel("Heading").fill("EXT. SEA - NIGHT")
  await button(modal, "Create scene").click()
  await expect(desk.locator("h2")).toHaveText("A false light")
  const synopsis = desk.getByLabel("Synopsis", { exact: true })
  await synopsis.fill("The beam lands on a distant cliff.")
  await button(bar, "Undo").click()
  await expect(synopsis).toHaveValue("A cliff appears.")
  await button(bar, "Redo").click()
  await button(desk, "Open in script").click()
  await expect(desk).toHaveCount(0)
  const result = await read(2)
  expect(result.rows[1].scene.synopsis).toBe("The beam lands on a distant cliff.")
  expect(result.catalog.storylines[0].beats.at(-1).sceneId).toBe(result.rows[1].scene.id)
  await expect(page.locator(".read-chapter")).toContainText("A false light")
})

test("edit, export and assign a selection across card pages without changing hidden neighbors", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, project, read, modal, id } = await start(page, 516)
  await desk.getByRole("checkbox", { name: /Select scene .*The Night Watch/ }).press("Space")
  await desk.getByRole("textbox", { name: /Filter by title/ }).fill("Sequence 516")
  await expect(desk.locator(".cb-card")).toHaveCount(1)
  await desk.getByRole("checkbox", { name: /Select scene .*Sequence 516/ }).press("Space")
  await button(desk, "Show selection only").click()
  await button(desk, "Edit selected scenes").click()
  await button(modal, "No change Status").click()
  await page.getByRole("option", { name: "Final", exact: true }).click()
  await button(modal, "Save").click()
  await button(desk, "Export scene cards").click()
  const download = page.waitForEvent("download")
  await button(modal, "Export · 2").click()
  const doc = await readFile(await (await download).path(), "utf8")
  expect(doc).toContain("The Night Watch")
  expect(doc).toContain("Sequence 516")
  expect(doc).not.toContain("Private production detail")
  expect(doc).not.toContain("Sequence 515")
  const tail = await read(2, 512)
  expect(tail.rows.at(-1).scene.status).toBe("final")
  expect(tail.rows.at(-2).scene.status).toBe("draft")
  await button(desk, "Scene assignments").click()
  const tasks = page.locator(".sa-paged")
  await expect(tasks.locator(".ax-preview article")).toHaveCount(2)
  await button(tasks, "Assign to me").click()
  await button(tasks, "Save changes").click()
  await expect(tasks).toHaveCount(0)
  const ids = [project.scenes[0].id, project.scenes.at(-1)!.id]
  const rows = (await call(page, "sceneAssignments", { id, revision: 2, view: { ids, today: "2026-10-28" } }))
    .rows
  expect(rows.map((row: { version: number }) => row.version)).toEqual([1, 1])
  await expect(desk.getByRole("checkbox", { name: /Select scene .*The Night Watch/ })).toBeChecked()
  await expect(desk.getByRole("checkbox", { name: /Select scene .*Sequence 516/ })).toBeChecked()
  await expect(desk.getByRole("checkbox", { name: "Select matching scenes" })).toBeChecked()
})

test("keep a paged card draft recoverable after a competing revision", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const { bar, desk, id, read, modal } = await start(page)
  await desk.getByLabel("Synopsis", { exact: true }).fill("Draft from production")
  await call(page, "saveScriptCards", { id, revision: 1, edits: [{ id: "watch", synopsis: "Other writer" }] })
  await button(bar, "Save").click()
  await button(page, "Copy changes").click()
  const backup = JSON.parse(await modal.locator("textarea").inputValue())
  expect(backup.edits).toEqual([{ id: "watch", synopsis: "Draft from production" }])
  await button(modal, "Close").click()
  await button(page, "Load latest").click()
  await button(modal, "Discard draft").click()
  await expect(desk).toHaveCount(0)
  expect((await read(2)).rows[0].scene.synopsis).toBe("Other writer")
  await button(page.locator(".pg-head"), "Scene cards").click()
  await expect(desk.getByLabel("Synopsis", { exact: true })).toHaveValue("Other writer")
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(button(bar, "Close")).toBeInViewport()
  await shot(page, "narrow-" + browserName)
})

test("assign more than one schedule page from filtered scene cards", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { desk, project, id } = await start(page, 43)
  await desk.getByRole("textbox", { name: /Filter by title/ }).fill("Sequence")
  await desk.getByRole("checkbox", { name: "Select matching scenes" }).press("Space")
  await button(desk, "Scene assignments").click()
  const tasks = page.locator(".sa-paged")
  await button(tasks, "Assign to me").click()
  const request = page.waitForRequest(
    (r) => r.url().endsWith("/api/call") && r.postDataJSON().action === "assignScenes",
  )
  await button(tasks, "Save changes").click()
  const edit = (await request).postDataJSON().payload.edit
  expect(edit.scenes.map(({ id }: { id: string }) => id)).toEqual(project.scenes.slice(-43).map((s) => s.id))
  await expect(tasks).toHaveCount(0)
  const ids = [project.scenes[0].id, project.scenes.at(-1)!.id]
  const { rows } = await call(page, "sceneAssignments", {
    id,
    revision: 1,
    view: { ids, today: "2026-10-28" },
  })
  expect(rows.map((row: { version: number }) => row.version)).toEqual([0, 1])
})

test("paged structure keeps nested groups, playback entry, reader position and bookmarks across revisions", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const { desk, bar, open, modal, read, project } = await start(page, 0, true)
  const info = desk.locator(".structure-info")
  const sheet = desk.locator(".structure-sheet")
  const option = (name: string) => page.getByRole("menuitem", { name, exact: true })
  const watch = sheet.locator('[data-key="scene/watch"]')
  const count = project.scenes[0].blocks.reduce((n, b) => n + (b.text.match(/\S+/gu)?.length ?? 0), 0)
  await expect(watch.locator(".outline-words")).toHaveText(String(count))
  await button(sheet, "More actions · The Night Watch").click()
  await option("Bookmark").click()
  await button(sheet, "The Crossing").press("Alt+ArrowUp")
  await expect(sheet.locator(".outline-item").first()).toHaveAttribute("data-key", "group/crossing")
  await button(sheet, "The Call").click()
  await button(desk, "New group").click()
  await modal.getByLabel("Title").fill("Intercept")
  await modal.getByText("Group existing items", { exact: true }).click()
  await button(modal, "Create").click()
  await expect(info.locator("h2")).toHaveText("Intercept")
  await button(info, "Edit group").click()
  await modal.getByLabel("Title").fill("First contact")
  await modal.getByLabel("Synopsis").fill("A long-distance call.")
  await button(modal, "Save").click()
  await expect(info).toContainText("A long-distance call.")
  await shot(page, "structure-" + browserName)
  await button(bar, "Save").click()
  await expect(bar).toContainText("2")
  const first = await read(2)
  expect(first.catalog.outline[1].children[0].title).toBe("First contact")
  expect(first.rows[3].scene).toMatchObject({ id: "watch", section: "First contact" })
  expect(first.catalog.startSceneId).toBe("watch")
  await button(bar, "Close").click()
  await expect(page.locator(".pg-scroll .read-chapter")).toHaveAccessibleName("The Night Watch")
  await open.click()
  await expect(watch.locator(".lucide-pin")).toBeVisible()
  await button(sheet, "More actions · First contact").click()
  await option("Ungroup").click()
  await button(modal, "Ungroup").click()
  await expect(button(sheet, "First contact")).toHaveCount(0)
  await button(bar, "Save").click()
  await expect(bar).toContainText("3")
  expect((await read(3)).rows[3].scene.section).toBe("The Call")
  await button(bar, "Undo").click()
  await expect(button(sheet, "First contact")).toBeVisible()
  expect((await read(4)).rows[3].scene.section).toBe("First contact")
})

test("paged structure inserts a continuation and reads, assigns and maps just its parent group", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const { desk, bar, modal, read } = await start(page, 0, true)
  const info = desk.locator(".structure-info")
  const sheet = desk.locator(".structure-sheet")
  await button(sheet, "Aftermath").click()
  await button(desk, "New scene").click()
  await modal.getByLabel("Title").fill("An epilogue")
  await modal.getByText("Link from the last scene · First Light").click()
  await button(modal, "Create").click()
  await expect(info.locator("h2")).toHaveText("An epilogue")
  await button(info, "Set as start").click()
  await button(sheet, "Aftermath").click()
  await button(info, "Read").click()
  await expect(modal.locator(".read-chapter")).toHaveAccessibleName("Black Water")
  await button(modal, "Next scene").click()
  await expect(modal.locator(".read-chapter")).toContainText("two coins, still warm")
  await shot(page, "chapter-" + browserName)
  await button(modal, "Next scene").click()
  await expect(modal.locator(".read-chapter")).toHaveAccessibleName("An epilogue")
  await expect(button(modal, "Next scene")).toBeDisabled()
  await button(modal, "Close").click()
  await expect(bar).toContainText("2")
  const next = await read(2)
  const last = next.rows.at(-1).scene
  expect(last.section).toBe("Aftermath")
  expect(next.catalog.startSceneId).toBe(last.id)
  expect(next.rows.at(-2).scene.choices[0].target).toBe(last.id)
  await button(info, "Scene assignments").click()
  const tasks = page.locator(".sa-paged")
  await button(tasks, "Assign to me").click()
  const request = page.waitForRequest(
    (r) => r.url().endsWith("/api/call") && r.postDataJSON().action === "assignScenes",
  )
  await button(tasks, "Save changes").click()
  const edit = (await request).postDataJSON().payload.edit
  expect(edit.scenes.map(({ id }: { id: string }) => id)).toEqual(["dark", "dawn", last.id])
  await expect(tasks).toHaveCount(0)
  await button(info, "Story map").click()
  const graph = page.locator(".script-map .story-graph")
  await expect(graph.locator(".graph-node")).toHaveCount(3)
  await expect(graph).toContainText("An epilogue")
})

test("paged structure saves a live cell and pastes through filters and page boundaries without losing notes", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const { desk, bar, modal, read } = await start(page, 281, true)
  await button(desk, "Scene table").click()
  await button(desk, "01 · Notes").click()
  const cell = desk.getByLabel("Edit cell", { exact: true })
  await expect(cell).toHaveValue("Private production detail")
  await cell.fill("Keep the wind")
  await expect(button(bar, "Save")).toBeEnabled()
  expect(await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true })
    return !window.dispatchEvent(event)
  })).toBe(true)
  await button(bar, "Save").click()
  await expect(bar).toContainText("2")
  expect((await read(2)).rows[0].scene.notes).toBe("Keep the wind")
  const filter = desk.getByRole("textbox", { name: "Filter scenes", exact: true })
  await filter.fill("Sequence 2")
  await button(desk, "37 · Synopsis").click()
  await button(desk, "Paste cells").click()
  await modal.getByLabel("Cells from a spreadsheet").fill("Before the turn\tHold\nAfter the turn\t雲")
  await button(modal, "Review changes").click()
  await expect(modal).toContainText("Sequence 200")
  await button(modal, "Apply changes · 2").click()
  await button(bar, "Save").click()
  await expect(bar).toContainText("3")
  const rows = (await read(3)).rows
  expect(rows[36].scene).toMatchObject({ title: "Sequence 29", notes: "Hold" })
  expect(rows[37].scene.notes).toBe("")
  expect(rows[207].scene).toMatchObject({ title: "Sequence 200", notes: "雲" })
  await filter.fill("Sequence 28")
  await button(desk, "289 · Notes").click()
  await cell.fill("Last note")
  await cell.press("Control+s")
  await expect(bar).toContainText("4")
  expect((await read(4, 288)).rows[0].scene.notes).toBe("Last note")
  await shot(page, "table-" + browserName)
  await button(bar, "Undo").click()
  await expect(bar).toContainText("5")
  expect((await read(5, 288)).rows[0].scene.notes).toBe("")
})

test("paged structure appends rows to a nested group and opens the new scene in the reader", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, modal, read } = await start(page, 0, true)
  await page.setViewportSize({ width: 390, height: 780 })
  await button(desk, "Toggle scene details").click()
  await button(desk, "The lost ferry").click()
  expect(await desk.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await button(desk, "Scene table").click()
  await expect(desk.locator(".sct-grid tbody tr")).toHaveCount(2)
  await button(desk, "Append scenes").click()
  const cells = modal.getByLabel("Cells from a spreadsheet")
  await cells.fill("Helm\tINT. SHIP\tThe bell rings\tSilence\nReturn")
  await button(modal, "Review changes").click()
  await expect(modal.getByRole("alert")).toContainText("Row 2")
  await cells.fill("Helm\tINT. SHIP\tThe bell rings\tSilence\nReturn\t\t\t")
  await button(modal, "Review changes").click()
  await button(modal, "Apply changes · 2").click()
  await button(desk, "Open in script · Helm").click()
  await expect(page.locator(".pg-scroll .read-chapter")).toHaveAccessibleName("Helm")
  const rows = (await read(2)).rows
  expect(rows[3].scene).toMatchObject({ section: "The lost ferry", title: "Helm", notes: "Silence" })
  expect(rows[4].scene.title).toBe("Return")
  expect(rows[5].scene.id).toBe("stairs")
})

test("paged structure opens cast and playback, then brings the saved group alongside the writer", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, modal } = await start(page, 0, true)
  const info = desk.locator(".structure-info")
  await info.getByRole("button", { name: /Mara Vale/ }).click()
  await expect(page.locator(".sk-identity")).toContainText("Mara Vale")
  await button(page.locator(".sk-top"), "Close").click()
  await button(desk, "Aftermath").click()
  await button(info, "Play from here").click()
  await expect(modal.locator(".read-chapter")).toHaveAccessibleName("Black Water")
  await button(modal, "Back").click()
  await button(info, "Edit group").click()
  await modal.getByLabel("Title").fill("Last lights")
  await button(modal, "Save").click()
  await button(desk, "More actions · Last lights").click()
  await page.getByRole("menuitem", { name: "Open alongside", exact: true }).click()
  await expect(page.locator(".sw-reference")).toContainText("Last lights")
  await expect(page.locator(".sw-reference")).toContainText("Black Water")
})
