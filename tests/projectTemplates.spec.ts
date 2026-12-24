import { expect, type Page, type Locator } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { makeBlock, makeChoice, makeProject, makeScene, type Project, type Summary, type Analysis } from "../src/model"
import type { Listing, Stored, Template } from "../src/projectTemplates"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1366, height: 840 },
})

const modal = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true })
async function request<T>(page: Page, action: string, payload: object = {}): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function created(page: Page, title: string) {
  const desk = modal(page, "New project")
  await desk.getByRole("textbox", { name: "Title" }).fill(title)
  await button(desk, "Create").click()
  await expect(page.locator(".project-select")).toContainText(title)
  const summary = (await request<Summary[]>(page, "list")).find((p) => p.title === title)
  return request<Project>(page, "get", { id: summary!.id })
}
async function fileMenu(page: Page, name: string) {
  await button(page, "File").click()
  await page.getByRole("menuitem", { name, exact: true }).click()
  return modal(page, name)
}
async function saveTemplate(page: Page, desk: Locator, name: string) {
  await button(desk, "Save template").click()
  const save = modal(page, "Save template")
  await save.getByRole("textbox", { name: "Template name" }).fill(name)
  await button(save, "Save").click()
  await expect(save).toHaveCount(0)
  const reference = (await request<Listing[]>(page, "templateList")).find((x) => x.name === name)
  return request<Stored>(page, "templateGet", { id: reference!.id })
}
async function exported(page: Page, desk: Locator): Promise<Template> {
  await button(desk, "Export template").click()
  const download = page.waitForEvent("download")
  await button(modal(page, "Export template"), "Export").click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/\.plotema-template\.json$/)
  return JSON.parse(await readFile(await file.path(), "utf8"))
}

test("a draft stays with its author while template export, library and script remain independent", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "New project").click()
  const desk = modal(page, "New project")
  const line = "The bell rings twice in the empty carriage."
  const title = "The 4:10 to Dawn"
  await expect(desk.getByText(/Only the new project gets these first-scene edits/)).toBeVisible()
  await desk.getByLabel("Scene name").fill("Lost property")
  await desk.getByLabel("Scene heading").fill("INT. NIGHT TRAIN")
  await desk.getByLabel("Synopsis").fill("An abandoned scarf")
  await desk.getByLabel("Opening action").fill(line)
  await button(desk, "Cancel").click()
  await button(modal(page, "Unsaved changes"), "Cancel").click()
  await expect(desk.getByLabel("Opening action")).toHaveValue(line)
  await button(desk, "Branching story").click()
  const spin = desk.getByRole("textbox", { name: "Routes" })
  await spin.fill("3")
  await spin.press("Tab")
  await expect(desk.locator(".pt-map text")).toHaveCount(7)
  const data = await exported(page, desk)
  for (const secret of ["Lost property", "INT. NIGHT TRAIN", "An abandoned scarf", line])
    expect(JSON.stringify(data)).not.toContain(secret)
  expect(data.links).toHaveLength(8)
  const stored = await saveTemplate(page, desk, "A three-way fork")
  expect(stored.template).toEqual({ ...data, name: "A three-way fork" })
  await button(desk, "First scene").click()
  await expect(desk.getByLabel("Opening action")).toHaveValue(line)
  const p = await created(page, title)
  expect(p.scenes).toHaveLength(7)
  expect(p.scenes[0]).toMatchObject({
    title: "Lost property",
    heading: "INT. NIGHT TRAIN",
    synopsis: "An abandoned scarf",
    blocks: [{ kind: "action", text: line }],
  })
  const analysis = await request<Analysis>(page, "analyze", { project: p })
  expect(analysis).toMatchObject({ complete: true, reachable: 7, endings: 2 })
  const other = await fileMenu(page, "New project")
  await button(other, "A three-way fork").click()
  const q = await created(page, "New passengers")
  expect(q.scenes[0]).toMatchObject({
    title: "Opening image",
    synopsis: "",
    heading: "",
    blocks: [{ text: "" }],
  })
  expect(new Set([...p.scenes, ...q.scenes].map((s) => s.id)).size).toBe(14)
  expect(q.scenes[0].choices.map((c) => c.target)).toEqual(q.scenes.slice(1, 4).map((s) => s.id))
  expect(await request(page, "get", { id: p.id })).toEqual(p)
})

test("series episode counts and storyline assignments survive creation and independent reuse", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "New project").click()
  const desk = modal(page, "New project")
  await button(desk, "Series").click()
  const count = desk.getByRole("textbox", { name: "Episodes" })
  await count.fill("2")
  await count.press("Tab")
  await desk.getByRole("button", { name: "Storylines 2" }).click()
  await expect(desk.locator(".pt-schema")).toHaveCount(2)
  const p = await created(page, "Morning shift")
  expect(p.scenes).toHaveLength(10)
  expect(await request(page, "analyze", { project: p })).toMatchObject({
    reachable: 10,
    endings: 1,
    complete: true,
  })
  expect(p.outline).toHaveLength(2)
  expect(p.scenes[8].storylineIds).toEqual(p.storylines!.map((a) => a.id))
  const source = await fileMenu(page, "Save as project template")
  await expect(source.locator(".pt-paper")).toContainText("Group 2")
  const plain = await exported(page, source)
  expect(plain.storylines).toEqual([])
  expect(plain.outline[0]).toMatchObject({ type: "group", kind: "episode", title: "Group 1" })
  expect(JSON.stringify(plain)).not.toContain("Cold open")
  await source.getByText("Storyline names and assignments", { exact: true }).click()
  await source.getByText("Group and scene titles", { exact: true }).click()
  await expect(source.locator(".pt-paper")).toContainText("Cold open")
  const saved = await saveTemplate(page, source, "Weekly serial")
  expect(saved.template.storylines).toHaveLength(2)
  expect(saved.template.storylines[1].scenes).toEqual([2, 3, 7, 8])
  expect(JSON.stringify(saved.template)).not.toContain(p.id)
  await expect(source).toHaveCount(0)
  expect(await request(page, "get", { id: p.id })).toEqual(p)
})

test("build a reusable outline from a saved project without importing conditions or source wording", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  const source = await fileMenu(page, "New project")
  await button(source, "Use a project").click()
  await expect(source.locator(".pt-paper")).toContainText("Scene 1")
  await expect(source.getByRole("checkbox", { name: "Choice text" })).toBeDisabled()
  await source.getByText("Scene connections", { exact: true }).click()
  await source.getByText("World templates", { exact: true }).click()
  await expect(source.getByText(/Connections become unconditional/)).toBeVisible()
  const t = await exported(page, source)
  expect(t.links.length).toBeGreaterThan(2)
  expect(t.links.every((l) => /^Choice \d+$/.test(l.label))).toBe(true)
  expect(t.worldTemplates.length).toBeGreaterThan(0)
  expect(JSON.stringify(t)).not.toMatch(/Night Watch|Check the logbook|Mara Vale|The Last Signal/)
  const p = await created(page, "Another watch")
  expect(p.characters).toEqual([])
  expect(p.world?.entries).toEqual([])
  expect(p.scenes.every((s) => s.blocks.length === 1 && s.blocks[0].text === "")).toBe(true)
  for (const scene of p.scenes)
    for (const choice of scene.choices) {
      expect(choice.condition).toBe("")
      expect(choice.effect).toBe("")
      expect(choice.logic).toBeUndefined()
      expect(choice.prior).toBeUndefined()
    }
})

test("a paged template keeps its source through a refresh and starts an independent project", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Private ferry draft", "Pier")
  const [pier] = project.scenes
  const deck = makeScene("On deck")
  project.scenes.push(deck)
  project.characters = [{ id: "pilot", name: "Private captain", description: "", color: "#238899" }]
  pier.blocks = [makeBlock("dialogue", "Private departure time", "pilot")]
  pier.notes = "Private direction"
  pier.choices = [makeChoice(deck.id, "Private crossing", "paid")]
  project.storylines = [
    { id: "crossing", title: "Voyage", color: "#238899", summary: "Private outline", status: "draft", beats: [] },
  ]
  deck.storylineIds = ["crossing"]
  const { id, revision } = await request<Summary>(page, "createPagedScript", { project })
  await request(page, "updateProjectAccess", {
    id,
    version: 1,
    owner: users.editor.username,
    members: [{ username: users.successor.username, access: "reviewer" }],
  })
  await button(page, "New project").click()
  const desk = modal(page, "New project")
  await button(desk, "Use a project").click()
  const source = desk.getByRole("combobox", { name: "Source project" })
  await expect(source).toHaveValue(project.title)
  const titles = desk.getByRole("checkbox", { name: "Group and scene titles" })
  await titles.press("Space")
  await expect(desk.locator(".pt-paper")).toContainText(pier.title)
  const name = "Another crossing"
  await desk.getByRole("textbox", { name: "Title" }).fill(name)

  // The head changes while the preview is open. A more recent project
  // then displaces the initially selected source at the top of the list.
  const location = { id, position: 0, sceneId: pier.id }
  await request(page, "saveParagraph", {
    ...location, revision, lineId: pier.blocks[0].id, text: "Private revised dialogue",
  })
  await request(page, "save", { project: makeProject("Morning shift", "Office") })
  const links = desk.getByRole("checkbox", { name: "Scene connections" })
  await links.press("Space")
  await expect(desk.getByRole("alert")).toContainText("A newer revision exists")
  for (const action of ["Create", "Save template"]) await expect(button(desk, action)).toBeDisabled()
  expect(await request(page, "templateList")).toEqual([])
  await button(desk, "Refresh projects").click()
  await expect(desk.locator(".pt-paper")).toContainText(deck.title)
  await expect(source).toHaveValue(project.title)
  await expect(titles).toBeChecked()
  await expect(links).toBeChecked()
  await expect(desk.getByRole("textbox", { name: "Title" })).toHaveValue(name)
  await source.press("ArrowDown")
  const row = page.getByRole("option").filter({ hasText: project.title })
  await expect(row).toContainText("Paged script")
  await expect(row).toContainText("Revision 2")
  await source.press("Escape")
  await desk.getByRole("checkbox", { name: "Storyline names and assignments" }).press("Space")
  const { template } = await saveTemplate(page, desk, "Ferry outline")
  expect(template.links).toEqual([{ from: 0, to: 1, label: "Choice 1" }])
  expect(template.storylines).toEqual([{ title: "Voyage", color: "#238899", scenes: [1] }])
  const copy = await created(page, name)
  expect(copy.scenes.map((scene) => scene.title)).toEqual(["Pier", "On deck"])
  expect(copy.scenes[0].choices).toMatchObject([{ target: copy.scenes[1].id, condition: "", effect: "" }])
  expect(copy.scenes[1].storylineIds).toEqual([copy.storylines![0].id])
  expect(copy.characters).toEqual([])
  for (const scene of copy.scenes) expect(scene.blocks).toMatchObject([{ kind: "action", text: "" }])
  const shared = JSON.stringify([template, copy])
  for (const excluded of ["Private", id, pier.id, deck.id, pier.blocks[0].id, pier.choices[0].id])
    expect(shared).not.toContain(excluded)
  expect(await request(page, "history", { id: copy.id })).toHaveLength(1)
  expect(await request(page, "projectAccess", { id: copy.id })).toMatchObject({ members: [] })
  expect(await request(page, "scriptScene", { ...location, revision: 2 })).toMatchObject({
    scene: { notes: pier.notes, blocks: [{ text: "Private revised dialogue" }] },
  })

  const peer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    await expect(button(peer, project.title)).toBeVisible()
    await button(peer, "New project").click()
    const theirs = modal(peer, "New project")
    await button(theirs, "Use a project").click()
    await expect(theirs).toContainText("No editable projects are available.")
    await expect(button(theirs, "Save template")).toBeDisabled()
  } finally {
    await peer.close()
  }
})

test("an unlinked outline identifies a later playback start separately from the opening draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "New project").click()
  const desk = modal(page, "New project")
  const template: Template = {
    format: "plotema-template-1",
    name: "Later start".padEnd(120, "x"),
    description: "",
    outline: ["Prologue", "At the gate", "Inside"].map((title) => ({ type: "scene", title })),
    start: 1,
    links: [],
    storylines: [],
    lineFields: [],
    worldTemplates: [],
  }
  await desk.locator('input[type="file"]').setInputFiles({
    name: "gate.plotema-template.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(template)),
  })
  const entry = desk.locator(".pt-tree").filter({ hasText: "First playable scene" })
  await expect(entry).toContainText("At the gate")
  expect(await exported(page, desk)).toEqual(template)
  await button(desk, "First scene").click()
  await expect(entry).toContainText("At the gate")
  await desk.getByLabel("Opening action").fill("A bell rings.")
  const p = await created(page, "A later start")
  expect(p.startSceneId).toBe(p.scenes[1].id)
  expect(p.scenes[0].blocks[0].text).toBe("A bell rings.")
  expect(p.scenes[1].blocks[0].text).toBe("")
  const source = await fileMenu(page, "Save as project template")
  await expect(source.locator(".pt-tree").filter({ hasText: "First playable scene" })).toContainText(
    "Scene 2",
  )
  const exportedPlan = await exported(page, source)
  expect(exportedPlan.start).toBe(1)
  expect(exportedPlan.links).toEqual([])
})

test("the new project dialog keeps its title and actions visible on a compact screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await page.setViewportSize({ width: 390, height: 780 })
  await button(page, "New project").click()
  const desk = modal(page, "New project")
  await button(desk, "Audio drama").click()
  await expect(desk.getByRole("checkbox", { name: "Link scenes for playback" })).toBeChecked()
  await desk.getByText("Link scenes for playback", { exact: true }).click()
  await desk.getByRole("button", { name: "Fields 2" }).click()
  await expect(desk.locator(".pt-field")).toHaveCount(2)
  for (const el of [
    desk.getByRole("heading", { name: "New project" }),
    desk.getByLabel("Title"),
    button(desk, "Create"),
  ]) {
    await expect(el).toBeInViewport({ ratio: 0.98 })
  }
  expect(
    await desk.evaluate((e) => [e.scrollHeight - e.clientHeight, e.scrollWidth - e.clientWidth]),
  ).toEqual([0, 0])
  const p = await created(page, "Audio test")
  expect(p.scenes.every((s) => s.choices.length === 0)).toBe(true)
  expect(p.lineFields?.map((f) => f.name)).toEqual(["Music cue", "Microphone direction"])
})

async function addProfile(desk: Locator, kind: "character" | "location", name: string, role = "") {
  const label = "New " + kind
  await button(desk, label).click()
  const form = modal(desk.page(), label)
  await form.getByLabel("Name").fill(name)
  if (role) await form.getByLabel("Story role").fill(role)
  await form.getByLabel("Description").fill(name + " notes")
  await button(form, "Add").click()
  await expect(form).toHaveCount(0)
}
test("cast and location links follow the chosen outline and remain outside library and export data", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "New project").click()
  const desk = modal(page, "New project")
  const cast = desk.getByRole("button", { name: /^Cast & locations/ })
  await desk.getByLabel("Scene name").fill("A late train")
  await button(desk, "Series").click()
  await cast.click()
  await addProfile(desk, "character", "June", "Driver")
  const sceneList = desk.locator(".pt-scene-list")
  await sceneList.getByText("A late train").click()
  await desk.getByLabel("Filter scenes").fill("Episode 2")
  await desk.getByText("Select matches · 5", { exact: true }).click()
  await expect(sceneList.getByRole("checkbox", { checked: true })).toHaveCount(5)
  await addProfile(desk, "character", "Oren")
  await addProfile(desk, "location", "Clock tower")
  await sceneList.getByText("A late train").click()
  await button(desk, "Cancel").click()
  await button(modal(page, "Unsaved changes"), "Cancel").click()
  await button(desk, "Blank project").click()
  await cast.click()
  await expect(button(desk, "June")).toBeVisible()
  await expect(sceneList.getByRole("checkbox")).not.toBeChecked()
  await button(desk, "Series").click()
  const first = desk.locator(".pt-tree").filter({ hasText: "A late train" })
  await expect(first).toContainText("Clock tower")
  await expect(first).toContainText("June")
  const data = await exported(page, desk)
  const library = await saveTemplate(page, desk, "Two voices")
  expect(library.template).toEqual({ ...data, name: "Two voices" })
  for (const value of ["June", "Driver", "Oren", "Clock tower", "A late train"])
    expect(JSON.stringify(data)).not.toContain(value)
  await expect(first).toContainText("June")
  const p = await created(page, "Last train")
  expect(p.characters).toMatchObject([
    { name: "June", description: "June notes", profile: { role: "Driver" } },
    { name: "Oren" },
  ])
  expect(p.locations).toMatchObject([{ name: "Clock tower", description: "Clock tower notes" }])
  expect(p.scenes[0].locationId).toBe(p.locations![0].id)
  expect(p.scenes.filter((s) => s.locationId)).toHaveLength(1)
  expect(p.scenes.map((s) => s.castIds ?? [])).toEqual(
    p.scenes.map((_, i) => (i === 0 || (i >= 5 && i < 10) ? [p.characters[0].id] : [])),
  )
  expect(p.scenes.flatMap((s) => s.blocks).filter((b) => b.kind === "dialogue")).toEqual([])
})

test("bulk location changes require review and keep assignments outside the filter", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "New project").click()
  const desk = modal(page, "New project")
  await button(desk, "Novel").click()
  await desk.getByRole("textbox", { name: "Chapters", exact: true }).fill("30")
  await desk.getByRole("textbox", { name: "Chapters", exact: true }).press("Tab")
  await button(desk, "Cast & locations").click()
  await addProfile(desk, "character", "Noor")
  await desk.getByLabel("Filter scenes").fill("Scene 1")
  await desk.getByText("Select matches · 30", { exact: true }).click()
  await addProfile(desk, "location", "Harbour")
  await desk.getByText("Select matches · 60", { exact: true }).click()
  await addProfile(desk, "location", "Yard")
  await desk.getByLabel("Filter scenes").fill("Chapter 3")
  const assign = desk.getByText("Select matches · 2", { exact: true })
  await assign.click()
  const change = modal(page, "Replace assigned locations?")
  await expect(change).toContainText("Harbour")
  await button(change, "Cancel").click()
  await expect(desk.locator(".pt-scene-list").getByRole("checkbox", { checked: true })).toHaveCount(0)
  await assign.click()
  await button(change, "Replace").click()
  await expect(desk.locator(".pt-scene-list").getByRole("checkbox", { checked: true })).toHaveCount(2)
  await button(desk, "Edit").click()
  const edit = modal(page, "Edit location")
  await edit.getByLabel("Name").fill(" HARBOUR ")
  await expect(button(edit, "Save")).toBeDisabled()
  await edit.getByLabel("Name").fill("Courtyard")
  await button(edit, "Save").click()
  const p = await created(page, "After sunset")
  expect(p.scenes.map((s) => s.castIds ?? [])).toEqual(
    p.scenes.map((_, i) => (i % 2 === 0 ? [p.characters[0].id] : [])),
  )
  expect(p.locations?.map((l) => l.name)).toEqual(["Harbour", "Courtyard"])
  expect(p.scenes.map((s) => s.locationId)).toEqual(
    p.scenes.map((_, i) => p.locations![[4, 5].includes(i) ? 1 : 0].id),
  )
})

test("a small screen can plan a silent role, delete a location and use the cast in the editor", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await page.setViewportSize({ width: 390, height: 780 })
  await button(page, "New project").click()
  const desk = modal(page, "New project")
  await button(desk, "Blank project").click()
  await button(desk, "Cast & locations").click()
  await addProfile(desk, "character", "June", "Driver")
  await desk.locator(".pt-scene-list .checkbox").click()
  await addProfile(desk, "character", "Oren")
  await addProfile(desk, "location", "Sidings")
  await desk.locator(".pt-scene-list .checkbox").click()
  await expect(button(desk, "June")).toBeInViewport()
  await expect(button(desk, "Sidings")).toBeInViewport()
  await button(desk, "Delete").click()
  await button(modal(page, "Delete · Sidings"), "Delete").click()
  await expect(button(desk, "Sidings")).toHaveCount(0)
  await button(desk, "Cancel").click()
  await button(modal(page, "Unsaved changes"), "Cancel").click()
  await page.setViewportSize({ width: 1366, height: 840 })
  const p = await created(page, "Late arrival")
  expect(p.scenes[0].castIds).toEqual([p.characters[0].id])
  expect(p.scenes[0].locationId).toBeUndefined()
  expect(p.locations ?? []).toHaveLength(0)
  const line = page.locator(".manuscript .paragraph textarea").first()
  await line.press("Control+2")
  await line.press("F2")
  const picker = modal(page, "Change speaker")
  await expect(picker.getByRole("menuitem").first()).toContainText("June")
  await picker.getByRole("menuitem", { name: "Oren" }).click()
  await expect(button(page, "Choose speaker 1 · Oren")).toHaveText("Oren")
})
