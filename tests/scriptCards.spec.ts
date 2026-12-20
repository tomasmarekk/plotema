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
async function start(page: Page, extra = 0) {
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
  const open = button(page.locator(".pg-head"), "Scene cards")
  await open.click()
  const desk = page.locator(".cb-desk")
  await expect(desk.locator(".cb-card").first()).toBeVisible()
  const bar = page.locator(".script-cards-body > header")
  const read = (revision: number, offset = 0) => call(page, "scriptCards", { id, revision, offset })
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
