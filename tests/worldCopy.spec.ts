import { expect, type Locator, type Page } from "@playwright/test"
import { makeProject, type Asset, type Project } from "../src/model"
import { blankEntry } from "../src/worldModel"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 940 },
})

async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, username: users.editor.username, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

const check = (root: Locator, name: string) => root.getByRole("checkbox", { name, exact: true })
async function select(root: Locator, name: string) {
  const control = check(root, name)
  await expect(control).not.toBeChecked()
  await control.press("Space")
}

async function library(page: Page, project: Project) {
  await button(page, project.title).click()
  await expect(page.locator(".workbench-bar")).toBeVisible()
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "World").click()
  await button(page.locator(".world"), "World library").click()
  return page.getByRole("dialog", { name: "World library", exact: true })
}

async function setup(page: Page, match = false) {
  const archive = makeProject("Relay Bay archive", "Inventory")
  const watch = blankEntry("watch", "kit", "Harbor watch")
  watch.description = "A brass watch from the pilot house."
  watch.status = "final"
  watch.aliases = "Timekeeper"
  watch.values = { inscription: "To our navigator", spares: 0, wound: false, alloy: "metal" }
  watch.links = [
    { kind: "entry", target: "key", label: "Wound with" },
    { kind: "location", target: "hut", label: "Stored at" },
    { kind: "scene", target: archive.scenes[0].id, label: "First appearance" },
  ]
  const key = blankEntry("key", "kit", "Winding key")
  key.description = "The key has a square socket."
  key.links = [{ kind: "entry", target: "watch", label: "Fits" }]
  archive.world = {
    templates: [
      {
        id: "kit",
        name: "Instruments",
        color: "#447bbb",
        fields: [
          { id: "inscription", name: "Inscription", kind: "text" },
          { id: "spares", name: "Spare parts", kind: "number" },
          { id: "wound", name: "Wound", kind: "switch" },
          {
            id: "alloy",
            name: "Material",
            kind: "list",
            options: [
              { id: "metal", name: "Brass" },
              { id: "iron", name: "Iron" },
            ],
          },
        ],
      },
    ],
    entries: [watch, key],
  }
  const image = {
    mime: "image/png",
    base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  }
  const data = await call<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", image)
  archive.assets = [{ ...data, id: "detail", name: "Dial.png", description: "An annotated dial." }]
  watch.cover = "detail"
  watch.assetIds = ["detail"]
  archive.locations = [
    { id: "hut", name: "Signal hut", description: "Beyond the tidal gate.", mapId: "detail" },
  ]
  const source = await call(page, "save", { project: archive })
  const local = makeProject("After the flood", "Morning watch")
  local.scenes[0].blocks[0].text = "The hand stops at noon."
  if (match) {
    const current = blankEntry("desk", "inventory", "Station clock")
    current.description = "A clock for the railway office."
    current.values = { body: "metal", code: "Keep this inscription." }
    current.status = "final"
    local.world = {
      templates: [
        {
          id: "inventory",
          name: "Continuity props",
          color: "#775522",
          fields: [
            { id: "code", kind: "paragraph", name: "Inscription" },
            {
              id: "body",
              kind: "list",
              name: "Material",
              options: [
                { id: "metal", name: "Iron" },
                { id: "yellow", name: "Brass" },
              ],
            },
          ],
        },
      ],
      entries: [current],
    }
  }
  const before = await call(page, "save", { project: local })
  await button(page, "Refresh projects").click()
  const dialog = await library(page, before)
  await button(dialog, source.title).click()
  await select(dialog, "Include · Harbor watch")
  const read = () => call(page, "get", { id: before.id })
  const readSource = () => call(page, "get", { id: source.id })
  return { before, source, dialog, read, readSource, image }
}

async function preview(dialog: Locator) {
  await button(dialog, "Preview").click()
  const save = button(dialog, "Save to project")
  await expect(save).toBeEnabled()
  return save
}

async function apply(dialog: Locator) {
  await (await preview(dialog)).click()
  await expect(dialog).toHaveCount(0)
}

test("copy an interlinked set and one shared image in a single undoable revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { dialog, read, readSource, before, source, image } = await setup(page)
  const detail = dialog.locator(".wlib-detail")
  for (const name of ["Description", "Inscription", "Spare parts", "Wound", "Material"]) {
    await expect(check(detail, "Use source · " + name)).toBeChecked()
  }
  await select(detail, "Use source · Cover image")
  await select(dialog, "Include · Winding key")
  await select(detail, "Link to · Harbor watch")
  await button(dialog, "Locations").click()
  await select(dialog, "Include · Signal hut")
  await select(detail, "Use source · Location map")
  await button(dialog, "Entries").click()
  await button(dialog, "Harbor watch").click()
  await select(detail, "Link to · Winding key")
  await select(detail, "Link to · Signal hut")
  const save = await preview(dialog)
  await expect(check(dialog, "Remember matches on this device")).toBeChecked()
  expect(await read()).toEqual(before)
  await save.click()
  await expect(dialog).toHaveCount(0)
  const saved = await read()
  expect(saved.revision).toBe(before.revision + 1)
  expect(saved.scenes).toEqual(before.scenes)
  expect(saved.world?.templates).toHaveLength(1)
  expect(saved.world?.entries).toHaveLength(2)
  expect(saved.locations).toHaveLength(1)
  expect(saved.assets).toHaveLength(1)
  const template = saved.world!.templates[0]
  const watch = saved.world!.entries.find((e) => e.name === "Harbor watch")!
  const key = saved.world!.entries.find((e) => e.name === "Winding key")!
  const [place] = saved.locations!
  const [art] = saved.assets!
  expect(art.hash).toBe(source.assets![0].hash)
  expect(await call<typeof image>(page, "getAsset", { hash: art.hash })).toEqual(image)
  expect(place).toMatchObject({ name: "Signal hut", mapId: art.id, description: "Beyond the tidal gate." })
  expect(watch).toMatchObject({ templateId: template.id, status: "draft", cover: art.id, assetIds: [art.id] })
  expect(watch.id).not.toBe("watch")
  expect(key.id).not.toBe("key")
  expect(watch.links).toHaveLength(2)
  expect(watch.links).toEqual(
    expect.arrayContaining([
      { kind: "entry", target: key.id, label: "Wound with" },
      { kind: "location", target: place.id, label: "Stored at" },
    ]),
  )
  expect(key.links).toEqual([{ kind: "entry", target: watch.id, label: "Fits" }])
  const field = (name: string) => template.fields.find((f) => f.name === name)!
  expect(watch.values).toEqual({
    [field("Inscription").id]: "To our navigator",
    [field("Spare parts").id]: 0,
    [field("Wound").id]: false,
    [field("Material").id]: field("Material").options!.find((o) => o.name === "Brass")!.id,
  })
  await button(page, "Edit").click()
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click()
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(saved.revision + 1)
  const undone = await read()
  expect(undone).toEqual({ ...before, revision: saved.revision + 1, updatedAt: undone.updatedAt })
  expect(await readSource()).toEqual(source)
})

test("compare a saved transfer after reload and accept one changed field without losing a local description", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { dialog, read, before, source } = await setup(page)
  await apply(dialog)
  const first = await read()
  expect(first.assets ?? []).toHaveLength(0)
  expect(first.world!.entries[0].links).toEqual([])
  const panel = page.locator(".world-panel")
  await expect(panel.locator("h2")).toHaveText("Harbor watch")
  const override = "Local prop with a blue enamel face."
  await panel.getByLabel("Description", { exact: true }).fill(override)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).world?.entries[0].description).toBe(override)
  const edited = await read()
  const original = source.world!.entries[0].description
  const revised = "A silver watch from the repair shop."
  const newInscription = "For Captain Mora"
  source.world!.entries[0].description = revised
  source.world!.entries[0].values.inscription = newInscription
  const updated = await call(page, "save", { project: source })
  await page.reload()
  const again = await library(page, before)
  await button(again, "Compare again · " + source.title).click()
  await expect(check(again, "Include · Harbor watch")).toBeChecked()
  await button(again, "Harbor watch").click()
  const detail = again.locator(".wlib-detail")
  for (const text of [original, revised, override]) await expect(detail).toContainText(text)
  await expect(check(detail, "Use source · Description")).not.toBeChecked()
  await expect(button(again, "Preview")).toBeDisabled()
  await select(detail, "Use source · Inscription")
  await apply(again)
  const saved = await read()
  const previous = edited.world!.entries[0]
  const field = edited.world!.templates[0].fields.find((f) => f.name === "Inscription")!
  expect(saved.world).toEqual({
    ...edited.world,
    entries: [{ ...previous, values: { ...previous.values, [field.id]: newInscription } }],
  })
  expect(saved.revision).toBe(edited.revision + 1)
  expect(await call(page, "get", { id: source.id })).toEqual(updated)
})

test("match an existing template and use the local option for the selected source label", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { dialog, read, before } = await setup(page, true)
  const detail = dialog.locator(".wlib-detail")
  await button(detail, "Match fields").click()
  await button(detail, "Match existing").click()
  await button(detail, "Continuity props").click()
  await button(dialog, "Entries").click()
  await button(dialog, "Harbor watch").click()
  await button(detail, "Match existing").click()
  await button(detail, "Station clock").click()
  await expect(check(detail, "Use source · Description")).not.toBeChecked()
  await expect(check(detail, "Use source · Inscription")).not.toBeChecked()
  await select(detail, "Use source · Material")
  await apply(dialog)
  const saved = await read()
  const current = before.world!.entries[0]
  expect(saved.world).toEqual({
    ...before.world,
    entries: [{ ...current, status: "review", values: { ...current.values, body: "yellow" } }],
  })
  expect(saved.scenes).toEqual(before.scenes)
  expect(saved.assets ?? []).toHaveLength(0)
})

test("a stale source on a narrow screen leaves the preview uncommitted and can be discarded", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await page.setViewportSize({ width: 390, height: 780 })
  const { dialog, read, before, source } = await setup(page)
  await dialog.getByLabel("Name in this project", { exact: true }).fill("Night watch")
  const save = await preview(dialog)
  source.world!.entries[0].description = "Revised after the preview."
  await call(page, "save", { project: source })
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith("/api/call") && r.request().postDataJSON().action === "worldCopyApply",
    ),
    save.click(),
  ])
  expect(response.status()).toBe(409)
  await expect(dialog.getByRole("alert")).toContainText("A project has changed.")
  await expect(save).toBeDisabled()
  await button(dialog, "Back").click()
  await button(dialog, "Close").click()
  const prompt = page.getByRole("dialog", { name: "Discard your selections?", exact: true })
  await button(prompt, "Discard").click()
  await expect(dialog).toHaveCount(0)
  expect(await read()).toEqual(before)
})

test("narrow a large library by template and resolve a duplicate without recording a match", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const archive = makeProject("Railway archive", "Platform")
  const tool = { id: "tool", name: "Equipment", color: "#447bbb", fields: [] }
  const pass = { ...tool, id: "pass", name: "Tickets" }
  archive.world = {
    templates: [tool, pass],
    entries: Array.from({ length: 520 }, (_, i) =>
      blankEntry("item-" + i, i < 517 ? "tool" : "pass", "Card " + i),
    ),
  }
  const saved = await call(page, "save", { project: archive })
  const local = makeProject("Last train", "Waiting room")
  local.world = { templates: [{ ...tool, id: "local-tool", name: "Tickets" }], entries: [] }
  const before = await call(page, "save", { project: local })
  await button(page, "Refresh projects").click()
  const dialog = await library(page, before)
  await button(dialog, saved.title).click()
  await expect(button(dialog, "Select matches")).toBeDisabled()
  await dialog.locator(".wlib-categories .select__trigger").click()
  await page.getByRole("option", { name: "Tickets", exact: true }).click()
  await button(dialog, "Select matches").click()
  await expect(check(dialog, "Include · Card 519")).toBeChecked()
  await expect(button(dialog, "Preview")).toBeDisabled()
  await button(dialog, "Templates").click()
  await dialog.getByRole("button", { name: /Check names/ }).click()
  await dialog.getByLabel("Name in this project", { exact: true }).fill("Night tickets")
  const save = await preview(dialog)
  await check(dialog, "Remember matches on this device").press("Space")
  await save.click()
  await expect(dialog).toHaveCount(0)
  const after = await call(page, "get", { id: before.id })
  expect(after.world?.entries.map((x) => x.name)).toEqual(["Card 517", "Card 518", "Card 519"])
  expect(after.world?.templates.map((t) => t.name)).toEqual(["Tickets", "Night tickets"])
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "World library", exact: true }).click()
  await expect(button(dialog, saved.title)).toBeVisible()
  await expect(dialog.getByText("Recent transfers on this device")).toHaveCount(0)
})
