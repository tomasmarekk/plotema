import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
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

async function start(page: Page, project: Project, grow = false) {
  page.on("pageerror", (e) => {
    throw e
  })
  const saved = await call(page, grow ? "save" : "createPagedScript", { project })
  const { id } = saved
  const notes: { id: string; before: string; after: string }[] = []
  if (grow) {
    for (const scene of saved.scenes.slice(1, 4)) {
      const after = scene.notes
      scene.notes = ("Production notes for " + scene.title + " / ").repeat(95000).slice(0, 2850000)
      notes.push({ id: scene.id, before: scene.notes, after })
    }
    expect(Buffer.byteLength(JSON.stringify(saved))).toBeGreaterThan(8 * 1024 * 1024)
    await call(page, "expandScript", { id, revision: 1, project: saved })
  }
  async function restore(revision: number) {
    await call(page, "saveScriptCards", { id, revision, notes })
    const full = await call(page, "compactScript", { id, revision: revision + 1 })
    expect(full.id).toBe(id)
    expect(full.scenes).toEqual(project.scenes)
    return full.world
  }
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const open = button(page.locator(".pg-head"), "World")
  await open.click()
  const world = page.locator(".script-world")
  const bar = world.locator("header").first()
  const panel = world.locator(".world-panel")
  const dialog = page.getByRole("dialog").last()
  return { id, open, world, bar, panel, dialog, restore }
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
  const { id, bar, panel, dialog, world, restore } = await start(page, project, true)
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
  const { catalog } = await call(page, "scriptWorld", { id, revision: 3 })
  const tagged = catalog.world.entries.filter((item: { tags: string }) => item.tags.includes("Sunrise"))
  expect(tagged.map((item: { name: string }) => item.name).sort()).toEqual(names)
  await page.setViewportSize({ width: 880, height: 600 })
  await button(table, "Bus fare").click()
  await expect(panel.locator("h2")).toHaveText("Bus fare")
  await expect(button(bar, "Close")).toBeInViewport()
  await expect(button(panel, "Close")).toBeInViewport()
  expect(await world.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(await restore(3)).toEqual(catalog.world)
})

function coast() {
  const project = example()
  project.scenes[0].notes = "The lighthouse clerk writes about the copper bell."
  for (let i = 1; i <= 1050; i++) {
    const scene = makeScene("Landing " + i)
    scene.blocks[0].text = "Bayonet and eBay " + i
    project.scenes.push(scene)
    project.outline!.push({ type: "scene", id: scene.id })
  }
  const last = project.scenes.at(-1)!
  last.productionNumber = "98B"
  last.blocks = Array.from({ length: 44 }, (_, i) =>
    makeBlock("action", i === 43 ? "白い海岸を歩く / On the ferry at dusk." : "An empty platform " + i),
  )
  return project
}

test("paged mentions find late paragraphs with draft aliases and keep confirmed links through navigation", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const project = coast()
  const offsets: number[] = []
  const writes: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptWorldMentions") offsets.push(payload.offset)
    if (action === "saveScriptWorld") writes.push(payload)
    await route.continue()
  })
  const { id, bar, panel, dialog, open } = await start(page, project)
  const aliases = "Copper bell, 海岸, Two coins, Bay"
  await panel.getByLabel("Aliases").fill(aliases)
  await panel.getByRole("tab", { name: "Mentions in the script" }).click()
  const matches = panel.locator(".world-mention")
  await expect(matches).toHaveCount(2)
  await expect(matches.last()).toContainText("#98B")
  await expect(matches.last()).toContainText("白い海岸を歩く")
  await expect(matches.first()).toContainText("A Familiar Voice")
  expect(offsets).toEqual([0, 512, 1024])
  expect(writes).toHaveLength(0)
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/mentions-" + browserName + ".png",
      animations: "disabled",
    })
  }
  await button(panel, "Attach · A Familiar Voice").click()
  await expect(matches).toHaveCount(1)
  await button(bar, "Undo").click()
  await expect(matches).toHaveCount(2)
  await button(bar, "Redo").click()
  await expect(matches).toHaveCount(1)
  expect(offsets).toEqual([0, 512, 1024])
  await matches.getByRole("button", { name: /98B.*Landing 1050/ }).click()
  await button(dialog, "Cancel").click()
  await expect(matches).toHaveCount(1)
  await matches.getByRole("button", { name: /98B.*Landing 1050/ }).click()
  await button(dialog, "Save").click()
  const target = page.locator('.pg-scroll [data-current-line="true"]')
  await expect(target).toContainText("On the ferry at dusk")
  await expect(target).toBeInViewport()
  expect(writes).toHaveLength(1)
  const { catalog } = await call(page, "scriptWorld", { id, revision: 2 })
  const record = catalog.world.entries.find((r: { id: string }) => r.id === "bus-fare")
  expect(record.aliases).toBe(aliases)
  expect(
    record.links.filter((link: { kind: string }) => link.kind === "scene").map((link: { target: string }) => link.target),
  ).toEqual(["dawn", "answer"])
  await open.click()
  await panel.getByRole("tab", { name: "Mentions in the script" }).click()
  await expect(matches).toHaveCount(1)
  await expect(matches).toContainText("Landing 1050")
})

test("paged mentions open a choice by identity rather than its scene's first choice", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  project.scenes[0].choices[1].label = "Find the brass key"
  const entry = project.world!.entries.find((e) => e.id === "bus-fare")!
  entry.aliases = "Brass key"
  const { panel } = await start(page, project)
  await panel.getByRole("tab", { name: "Mentions in the script" }).click()
  await panel.locator(".world-mention").getByRole("button", { name: /01.*The Night Watch/ }).click()
  const choice = page.locator('.pg-choices [data-selected-choice="true"]')
  await expect(choice).toContainText("Find the brass key")
  await expect(choice).toBeInViewport()
})

test("Full mentions open the same choice for editing", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  project.scenes[0].choices[1].label = "Find the brass key"
  const entry = project.world!.entries.find((e) => e.id === "bus-fare")!
  entry.aliases = "Brass key"
  await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "World", exact: true }).click()
  const panel = page.locator(".world-panel")
  await panel.getByRole("tab", { name: "Mentions in the script" }).click()
  await panel.locator(".world-mention").getByRole("button", { name: /01.*The Night Watch/ }).click()
  const dialog = page.getByRole("dialog", { name: "Edit choice" })
  await expect(dialog.getByLabel("Choice text")).toHaveValue("Find the brass key")
})

test("paged mentions discard incomplete scans and retain the draft on a competing revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = coast()
  const { id, panel, dialog, world } = await start(page, project)
  let interrupted = false
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptWorldMentions" && payload.offset === 512) {
      if (!interrupted) {
        interrupted = true
        return route.abort("failed")
      }
      await call(page, "saveScriptWorld", {
        id,
        revision: 1,
        templates: [],
        entries: [{ ...project.world!.entries[0], description: "Another writer" }],
        assets: [],
        removeEntries: [],
        removeTemplates: [],
      })
    }
    await route.continue()
  })
  await panel.getByLabel("Aliases").fill("Harbor, 海岸")
  await panel.getByRole("tab", { name: "Mentions in the script" }).click()
  await expect(button(panel, "Try again")).toBeVisible()
  await expect(panel.locator(".world-mention")).toHaveCount(0)
  await button(panel, "Try again").click()
  await button(world, "Copy changes").click()
  const draft = JSON.parse(await dialog.locator("textarea").inputValue())
  expect(draft.entries[0].aliases).toBe("Harbor, 海岸")
  await button(dialog, "Close").click()
  await expect(panel.locator(".world-mention")).toHaveCount(0)
  await expect(button(world, "Load latest")).toBeVisible()
})

test("paged world duplicates, filters and removes a typed entry before retiring the unused template", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const spare = project.world!.templates.find((t) => t.id === "object")!
  project.world!.templates.push({ ...spare, id: "spares", name: "Spare props" })
  const { id, bar, panel, dialog, world, restore } = await start(page, project, true)
  const more = button(panel, "More actions")
  const option = (name: string) => page.getByRole("menuitem", { name, exact: true })
  await more.click()
  await option("Duplicate").click()
  await dialog.getByLabel("Name", { exact: true }).fill("Ticket from home")
  await button(dialog, "Create").click()
  await expect(panel.locator("h2")).toHaveText("Ticket from home")
  await expect(panel.getByLabel("Quantity")).toHaveValue("2")
  await panel.getByLabel("Quantity").fill("0")
  await panel.getByLabel("Aliases").fill("Annex")
  await button(bar, "Save").click()
  await expect(bar).toContainText("3")
  const search = world.getByLabel("Find entries, tags or values")
  await search.fill("Annex")
  await expect(world.locator(".world-table tbody tr")).toHaveCount(1)
  const before = (await call(page, "scriptWorld", { id, revision: 3 })).catalog.world
  const created = before.entries.find((e: { name: string }) => e.name === "Ticket from home")
  expect(created.values.quantity).toBe(0)
  expect(created.links).toEqual(project.world!.entries.find((e) => e.name === "Bus fare")!.links)
  await more.click()
  await option("Delete").click()
  await button(dialog, "Delete").click()
  await search.fill("")
  await button(world, "More actions · Spare props").click()
  await option("Delete").click()
  await button(dialog, "Delete").click()
  await button(bar, "Save").click()
  await expect(bar).toContainText("4")
  const after = (await call(page, "scriptWorld", { id, revision: 4 })).catalog.world
  expect(after.entries).toEqual(project.world!.entries)
  expect(after.templates).toEqual(project.world!.templates.slice(0, -1))
  expect(await restore(4)).toEqual(after)
})
