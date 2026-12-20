import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

async function call(page: Page, action: string, payload: object) {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}

async function start(page: Page, project: Project) {
  page.on("pageerror", (e) => {
    throw e
  })
  const { id } = await call(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const open = button(page.locator(".pg-head"), "World")
  await open.click()
  const world = page.locator(".script-world")
  const bar = world.locator("header").first()
  const panel = world.locator(".world-panel")
  const dialog = page.getByRole("dialog").last()
  return { id, open, world, bar, panel, dialog }
}

test("paged world links late scenes, attaches media and retries one sparse revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Night train", "Depot")
  project.scenes[0].blocks[0].text = "Depot manuscript"
  for (let i = 1; i < 2601; i++) project.scenes.push(makeScene("Landing " + i))
  project.scenes.at(-1)!.blocks[0].text = "Final manuscript"
  const writes: object[] = []
  const offsets: number[] = []
  const reads: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    reads.push(action)
    if (action === "scriptWorld") offsets.push(payload.offset)
    if (action === "saveScriptWorld") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { open, world, bar, panel, dialog } = await start(page, project)
  await button(world, "New template").click()
  expect(offsets).toEqual([0, 2560])
  await dialog.getByRole("button", { name: /Start from$/ }).click()
  await page.getByRole("option", { name: "Object", exact: true }).click()
  await dialog.getByLabel("Name", { exact: true }).fill("Wardrobe")
  await dialog.getByLabel("Field name 1", { exact: true }).fill("Supervisor")
  await button(dialog, "Create").click()
  await button(world, "New entry").click()
  await dialog.getByLabel("Name", { exact: true }).fill("Blue uniform")
  await button(dialog, "Create").click()
  await panel.getByLabel("Supervisor").fill("Alex Reed")
  await panel.getByLabel("Quantity").fill("0")
  await button(bar, "Undo").click()
  await expect(panel.getByLabel("Quantity")).toHaveValue("")
  await button(bar, "Redo").click()
  await expect(panel.getByLabel("Quantity")).toHaveValue("0")
  await panel.getByRole("tab", { name: "Links" }).click()
  await button(panel, "Add link").click()
  await dialog.getByLabel("Search by name or ID").fill("Landing 2600")
  await dialog.getByRole("button", { name: /^Scene · Landing 2600/ }).click()
  await dialog.getByLabel("Relationship").fill("Recovered at")
  await button(dialog, "Attach").click()
  await panel.getByRole("tab", { name: "Assets" }).click()
  await button(panel, "Add files").click()
  const png = await readFile("src-tauri/icons/128x128.png")
  await dialog.locator("input[type=file]").setInputFiles({
    name: "Uniform.png",
    mimeType: "image/png",
    buffer: png,
  })
  await button(dialog, "Add · 1").click()
  await expect(panel.locator(".world-cover")).toHaveJSProperty("naturalWidth", 128)
  await expect(button(world, "Export table")).toBeDisabled()
  await button(bar, "Save").press("Control+s")
  await expect(button(world, "Export table")).toBeEnabled()
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).not.toHaveProperty("scenes")
  expect(writes[0]).toMatchObject({
    revision: 1,
    entries: [{ name: "Blue uniform" }],
    assets: [{ name: "Uniform.png" }],
  })
  expect(reads).not.toContain("get")
  expect(reads).not.toContain("openProject")
  const download = page.waitForEvent("download")
  await button(world, "Export table").click()
  const csv = await readFile(await (await download).path(), "utf8")
  for (const text of ["Supervisor", "Alex Reed", "Landing 2600"]) expect(csv).toContain(text)
  await button(bar, "Close").click()
  await open.click()
  await expect(panel.getByLabel("Supervisor")).toHaveValue("Alex Reed")
  await panel.getByRole("tab", { name: "Assets" }).click()
  await expect(panel.locator(".world-cover")).toHaveJSProperty("naturalWidth", 128)
  await panel.getByRole("tab", { name: "Links" }).click()
  await button(panel, "Open · Landing 2600").click()
  await expect(page.locator(".read-chapter")).toContainText("Final manuscript")
})

test("paged world protects drafts on close and recovers a conflicting edit without overwriting", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = { ...example(), title: "North Point Archive" }
  const { id, bar, panel, dialog, world, open } = await start(page, project)
  await expect(panel.locator("h2")).toHaveText("Bus fare")
  await panel.getByLabel("Aliases").fill("Ticket office")
  await button(bar, "Close").click()
  await button(dialog, "Close").click()
  await expect(panel.getByLabel("Aliases")).toHaveValue("Ticket office")
  const entry = project.world!.entries.find((item) => item.name === "Bus fare")!
  await call(page, "saveScriptWorld", {
    id,
    revision: 1,
    templates: [],
    entries: [{ ...entry, aliases: "Platform" }],
    assets: [],
    removeEntries: [],
    removeTemplates: [],
  })
  await button(bar, "Save").click()
  await button(world, "Copy changes").click()
  const backup = JSON.parse(await dialog.locator("textarea").inputValue())
  expect(backup).toMatchObject({ id, revision: 1, entries: [{ id: entry.id, aliases: "Ticket office" }] })
  expect(backup.entries).toHaveLength(1)
  await button(dialog, "Close").click()
  await button(world, "Load latest").click()
  await button(dialog, "Discard draft").click()
  await open.click()
  await expect(panel.getByLabel("Aliases")).toHaveValue("Platform")
})

test("paged world shows backlinks and deletion impact, and batches only checked records", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const project = { ...example(), title: "Continuity desk" }
  const { id, bar, panel, dialog, world } = await start(page, project)
  const table = world.locator(".world-table")
  const more = button(panel, "More actions")
  await expect(panel.locator("h2")).toHaveText("Bus fare")
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/catalog-" + browserName + ".png",
      animations: "disabled",
    })
  }
  await more.click()
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  await expect(dialog).toContainText("Elements · 1")
  await button(dialog, "Cancel").click()
  await panel.getByRole("tab", { name: "Links" }).click()
  await button(panel, "Open · Eli Ward").click()
  await expect(dialog.getByRole("heading", { name: "Eli Ward" })).toBeVisible()
  await button(dialog, "Close").click()
  await panel.getByRole("tab", { name: "Overview" }).click()
  await world.getByRole("tab", { name: "Connections" }).click()
  await world.getByRole("button", { name: /^Open · Mara’s coat/ }).click()
  await expect(panel.locator("h2")).toHaveText("Mara’s coat")
  await world.getByRole("button", { name: /^Open · Bus fare/ }).click()
  await expect(panel.locator("h2")).toHaveText("Bus fare")
  await world.getByRole("tab", { name: "Table", exact: true }).click()
  const names = ["Bus fare", "Mara’s coat"]
  for (const name of names) await table.getByRole("checkbox", { name, exact: true }).press("Space")
  await button(world.locator(".world-batch"), "Tags").click()
  await page.getByRole("menuitem", { name: "Add tag", exact: true }).click()
  await dialog.getByLabel("Tag", { exact: true }).fill("Sunrise")
  await button(dialog, "Save").click()
  await button(bar, "Save").click()
  await expect(button(bar, "Save")).toBeDisabled()
  await expect(button(world, "Export table")).toBeEnabled()
  const { catalog } = await call(page, "scriptWorld", { id, revision: 2 })
  const tagged = catalog.world.entries.filter((item: { tags: string }) => item.tags.includes("Sunrise"))
  expect(tagged.map((item: { name: string }) => item.name).sort()).toEqual(names)
  await page.setViewportSize({ width: 880, height: 600 })
  await button(table, "Bus fare").click()
  await expect(panel.locator("h2")).toHaveText("Bus fare")
  await expect(button(bar, "Close")).toBeInViewport()
  await expect(button(panel, "Close")).toBeInViewport()
  expect(await world.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})
