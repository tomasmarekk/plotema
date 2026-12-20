import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { example } from "../src/example"
import type { Asset, Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  viewport: { width: 1440, height: 940 },
  trace: "off",
  screenshot: "off",
  video: "off",
})

const image = {
  mime: "image/png",
  base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
}

async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, username: users.editor.username, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}

async function setup(page: Page) {
  const file = await call<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", image)
  const project = example()
  project.id = "map-inspector"
  project.title = "North Point plans"
  project.assets = [{ ...file, id: "plan", name: "Blueprint.png", description: "" }]
  project.locations = [
    { ...project.locations![0], mapId: "plan", assetIds: ["plan"] },
    { id: "quay", name: "Ferry quay", description: "" },
  ]
  project.floors = [
    { id: "gallery", locationId: "north-point", name: "Lantern gallery", assetId: "plan" },
    { id: "drum", locationId: "north-point", name: "Service deck", assetId: "plan" },
    { id: "stairs", locationId: "north-point", name: "Stairwell" },
    { id: "berth", locationId: "quay", name: "West berth", assetId: "plan" },
  ]
  project.scenes[0].floorId = "gallery"
  project.mapMarks = [
    {
      id: "lever",
      locationId: "north-point",
      floorId: "gallery",
      label: "Light switch",
      kind: "spot",
      points: [{ x: 0.6, y: 0.3 }],
      color: "#77ce9a",
      notes: "Mara steps away.",
      link: { kind: "scene", target: project.scenes[0].id },
    },
    {
      id: "pier",
      locationId: "quay",
      floorId: "berth",
      label: "Route to the ship",
      kind: "path",
      points: [
        { x: 0, y: 0.2 },
        { x: 0.75, y: 0.85 },
      ],
      color: "#ca87af",
      notes: "",
      link: { kind: "location", target: "north-point" },
    },
  ]
  const saved = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(page.locator(".workbench-bar")).toBeVisible()
  const read = () => call(page, "get", { id: saved.id })
  async function persisted(revision: number) {
    await page.keyboard.press("Control+s")
    await expect.poll(async () => (await read()).revision).toBe(revision)
    return read()
  }
  return { saved, read, persisted }
}

const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true })

async function undo(page: Page) {
  await button(page, "Edit").click()
  await item(page, "Undo").click()
}

test("the scene inspector guards a placed pin and moves only that scene between floors and locations", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, read, persisted } = await setup(page)
  const inspector = page.locator(".inspector")
  await page.getByRole("tab", { name: "Scene", exact: true }).click()
  await expect(inspector).toContainText("Lantern gallery")
  const move = page.getByRole("dialog", { name: "Move to · Stairwell", exact: true })
  const changeFloor = async () => {
    await button(inspector, "Floor · Lantern gallery").click()
    await expect(item(page, "West berth")).toHaveCount(0)
    await item(page, "Stairwell").click()
    await expect(move).toContainText("Changing floors clears the current pin.")
  }
  await changeFloor()
  await button(move, "Cancel").click()
  await expect(inspector).toContainText("Lantern gallery")
  expect(await read()).toEqual(saved)
  await changeFloor()
  await button(move, "Confirm").click()
  await expect(inspector).toContainText("Stairwell")
  const moved = await persisted(saved.revision + 1)
  expect(moved.scenes[0].locationId).toBe("north-point")
  expect(moved.scenes[0].floorId).toBe("stairs")
  expect(moved.scenes[0].pin).toBeUndefined()
  expect(moved.scenes.slice(1)).toEqual(saved.scenes.slice(1))
  expect(moved.mapMarks).toEqual(saved.mapMarks)
  await undo(page)
  await expect(inspector).toContainText("Lantern gallery")
  const restored = await persisted(moved.revision + 1)
  expect(restored.scenes).toEqual(saved.scenes)

  await button(inspector, "Attach · Location").click()
  await item(page, "Ferry quay").click()
  await button(page.getByRole("dialog", { name: "Move to · Ferry quay" }), "Confirm").click()
  await expect(inspector).toContainText("Main floor")
  const transferred = await persisted(restored.revision + 1)
  expect(transferred.scenes[0].locationId).toBe("quay")
  expect(transferred.scenes[0].pin).toBeUndefined()
  expect(transferred.scenes[0].floorId).toBeUndefined()
  expect(transferred.mapMarks).toEqual(saved.mapMarks)
  await button(inspector, "Floor · Main floor").click()
  await expect(item(page, "Lantern gallery")).toHaveCount(0)
  await item(page, "West berth").click()
  await expect(inspector).toContainText("West berth")
  expect((await persisted(transferred.revision + 1)).scenes[0].floorId).toBe("berth")
})

test("a shared image opens the precise floor or main plan even when the active scene is upstairs", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, read } = await setup(page)
  expect(saved.scenes[0].floorId).toBe("gallery")
  const details = page.locator(".media-info")
  const floors = page.locator(".at-floors")
  for (const [usage, floor] of [
    ["North Point · Service deck", "Service deck"],
    ["North Point", "Main floor"],
    ["Ferry quay · West berth", "West berth"],
    ["North Point · Lantern gallery", "Lantern gallery"],
  ]) {
    await page.keyboard.press("Control+g")
    await button(page.getByRole("dialog"), "Assets").click()
    await details.getByText(usage, { exact: true }).click()
    const active = floors.getByRole("button", { pressed: true })
    await expect(active).toHaveCount(1)
    await expect(active.getByText(floor, { exact: true })).toBeVisible()
  }
  expect(await read()).toEqual(saved)
})

test("portable export includes one shared image and deleting it keeps grid plans, annotations and pins", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, persisted } = await setup(page)
  await button(page, "Export").click()
  const download = page.waitForEvent("download")
  await button(page.getByRole("dialog", { name: "Export", exact: true }), "Export").click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/\.plotema$/)
  const bundle = JSON.parse(await readFile(await file.path(), "utf8"))
  expect(bundle.format).toBe("plotema-1")
  expect(bundle.media).toEqual({ [saved.assets![0].hash]: image })
  expect(bundle.project.floors).toEqual(saved.floors)
  expect(bundle.project.mapMarks).toEqual(saved.mapMarks)
  expect(bundle.project.scenes[0].floorId).toBe("gallery")

  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Assets").click()
  const details = page.locator(".media-info")
  await expect(details.getByText("North Point · Lantern gallery", { exact: true })).toBeVisible()
  await expect(details.getByText("Ferry quay · West berth", { exact: true })).toBeVisible()
  await expect(details).not.toContainText("Stairwell")
  await button(details, "More actions").click()
  await item(page, "Delete").click()
  await button(page.getByRole("dialog", { name: "Delete · Blueprint.png" }), "Delete").click()
  await expect(page.locator(".media-empty")).toBeVisible()
  const cleared = await persisted(saved.revision + 1)
  expect(cleared.assets ?? []).toHaveLength(0)
  expect(cleared.locations![0].mapId).toBeUndefined()
  expect(cleared.locations![0].assetIds ?? []).toHaveLength(0)
  expect(cleared.floors).toEqual(saved.floors!.map(({ id, locationId, name }) => ({ id, locationId, name })))
  expect(cleared.mapMarks).toEqual(saved.mapMarks)
  expect(cleared.scenes).toEqual(saved.scenes)
  await undo(page)
  await expect(details).toContainText("Lantern gallery")
  const restored = await persisted(cleared.revision + 1)
  expect(restored).toEqual({ ...saved, revision: restored.revision, updatedAt: restored.updatedAt })
  expect(await call(page, "getAsset", { hash: restored.assets![0].hash })).toEqual(image)
})
