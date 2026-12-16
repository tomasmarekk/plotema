import { expect, type Page } from "@playwright/test"
import { makeProject, makeScene, type Asset, type Project } from "../src/model"
import { example } from "../src/example"
import { wave } from "./wave"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})

async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.editor.username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function image(page: Page, id: string, width: number): Promise<Asset> {
  const base64 = await page.evaluate((width) => {
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = 32
    canvas.getContext("2d")!.fillRect(0, 0, width, 16)
    return canvas.toDataURL("image/png").split(",")[1]
  }, width)
  const media = await request<Pick<Asset, "hash" | "bytes" | "mime">>(page, "putAsset", {
    mime: "image/png",
    base64,
  })
  return { ...media, id, name: id + ".png", description: "" }
}

async function library(page: Page) {
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Assets").click()
  await expect(page.locator(".media-index")).toBeVisible()
}

test("the library opens the exact panel and detaches only the deleted image across scene-local IDs", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Light study", "Harbour")
  project.scenes.push(makeScene("Sea wall"))
  project.assets = [await image(page, "cloud", 48), await image(page, "tower", 64)]
  for (const scene of project.scenes) {
    const lineId = scene.blocks[0].id
    scene.blocks[0].text = "The lighthouse falls dark."
    scene.shots = [
      {
        id: "wide",
        title: "Evening",
        framing: "Wide",
        movement: "",
        lens: "",
        setup: "Boat",
        minutes: 10,
        castIds: [],
        notes: "Preserve reflections.",
        panels: [
          { id: "opening", action: "A beam.", durationMs: 1100, imageId: "tower", lineId },
          { id: "closing", action: scene.title + " fades.", durationMs: 930, imageId: "cloud", lineId },
        ],
      },
    ]
  }
  const saved = await request(page, "save", { project })
  const get = () => request(page, "get", { id: saved.id })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("Harbour")
  await library(page)
  const info = page.locator(".media-info")
  await expect(info.getByRole("button", { name: /^Storyboard/ })).toHaveCount(2)
  await info.getByRole("button", { name: /Storyboard.*01\.02.*Sea wall/ }).click()
  await expect(page.locator(".sb-screen img")).toHaveJSProperty("naturalWidth", 48)
  await expect(page.locator(".sb-entry[aria-pressed=true]")).toContainText("Sea wall fades.")
  await library(page)
  await button(info, "More actions").click()
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  await button(page.getByRole("dialog"), "Delete").click()
  await expect(page.locator(".media-preview img")).toHaveJSProperty("naturalWidth", 64)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get()).assets?.length).toBe(1)
  const expected = structuredClone(saved.scenes)
  for (const scene of expected) delete scene.shots![0].panels[1].imageId
  expect((await get()).scenes).toEqual(expected)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get()).scenes).toEqual(saved.scenes)
  expect((await get()).assets).toEqual(saved.assets)
})

test("a late failure from a previous image never hides the active preview", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = makeProject("Reference frames", "Early light")
  const cloud = await image(page, "cloud", 48)
  const tower = await image(page, "tower", 64)
  p.assets = [cloud, tower]
  await request(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(page.locator(".scene-title")).toHaveText("Early light")
  await library(page)
  const preview = page.locator(".media-preview img")
  await expect(preview).toHaveJSProperty("naturalWidth", 48)
  let release!: () => void
  const wait = new Promise<void>((ready) => {
    release = ready
  })
  await page.route("**/api/call", async (route) => {
    const data = route.request().postDataJSON()
    if (data.action !== "getAsset" || data.payload.hash !== tower.hash) return route.continue()
    await wait
    await route.fulfill({ status: 404, json: { code: "not_found" } })
  })
  const requested = page.waitForRequest(
    (req) => req.url().endsWith("/api/call") && req.postDataJSON().payload?.hash === tower.hash,
  )
  const list = page.locator(".media-index")
  await list.getByRole("button", { name: /tower\.png/ }).click()
  await requested
  await expect(preview).toHaveCount(0)
  await list.getByRole("button", { name: /cloud\.png/ }).click()
  await expect(preview).toHaveJSProperty("naturalWidth", 48)
  const failure = page.waitForResponse(
    (response) => response.url().endsWith("/api/call") && response.status() === 404,
  )
  release()
  await (await failure).finished()
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
  await expect(preview).toHaveJSProperty("naturalWidth", 48)
})

async function showLibrary(page: Page, project: Project) {
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(page.locator(".scene-title")).toHaveText(saved.scenes[0].title)
  await library(page)
  return {
    saved,
    info: page.locator(".media-info"),
    list: page.locator(".media-index"),
    read: () => request(page, "get", { id: saved.id }),
  }
}

test("media links replace the marked scenes, floor and portrait together and undo without altering the files", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  const original = await image(page, "tone", 52)
  const updated = await image(page, "gold", 64)
  p.assets = [original, updated]
  p.characters[0].profile = {
    ...p.characters[0].profile,
    portrait: original.id,
    assetIds: [original.id, updated.id],
  }
  p.locations![0].mapId = original.id
  p.floors = [{ id: "tower", name: "Roof", locationId: p.locations![0].id, assetId: original.id }]
  p.scenes[0].assetIds = [original.id]
  p.scenes[1].assetIds = [original.id]
  p.world!.entries[1].assetIds = [original.id]
  p.world!.entries[1].cover = original.id
  const { saved, info, list, read } = await showLibrary(page, p)
  await expect(info).toContainText("Used in · 6")
  const filter = list.getByRole("textbox")
  await list.locator(".world-search label").click()
  await expect(filter).toBeFocused()
  await filter.fill("roof")
  await expect(list.locator(".ar-file")).toHaveCount(1)
  await filter.fill("")
  await button(info, "Replace references").click()
  const root = page.getByRole("dialog", { name: "Replace references" })
  const apply = button(root, "Replace selected")
  await expect(apply).toBeDisabled()
  await root.getByRole("button", { name: /gold.png/ }).click()
  await expect(root.locator(".ar-sample img").last()).toHaveJSProperty("naturalWidth", 64)
  const rows = root.locator(".ar-use")
  await expect(rows.filter({ hasText: "Mara Vale" })).toContainText("Already attached")
  const choose = async (word: string) => rows.filter({ hasText: word }).getByRole("button").click()
  await choose("Mara Vale")
  await choose("Roof")
  await expect(root.locator(".ar-footer")).toContainText("Map pins")
  await choose("Mara’s coat")
  const query = root.locator(".ar-fields input")
  await query.fill("night watch")
  await expect(rows).toHaveCount(1)
  await root.locator(".ar-batch .checkbox__control").click()
  await root.getByRole("button", { name: /Selected only/ }).click()
  await expect(rows).toHaveCount(4)
  await expect(apply).toContainText("4")
  expect(await read()).toEqual(saved)
  await apply.click()
  await expect(root).toHaveCount(0)
  await expect(page.locator(".media-preview img")).toHaveJSProperty("naturalWidth", 64)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(saved.revision + 1)
  const expected = structuredClone(saved)
  expected.characters[0].profile!.portrait = updated.id
  expected.characters[0].profile!.assetIds = [updated.id]
  expected.floors![0].assetId = updated.id
  expected.world!.entries[1].assetIds = [updated.id]
  expected.world!.entries[1].cover = updated.id
  expected.scenes[0].assetIds = [updated.id]
  const after = await read()
  expect(after).toEqual({ ...expected, updatedAt: after.updatedAt, revision: after.revision })
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(after.revision + 1)
  const reverted = await read()
  expect(reverted).toEqual({ ...saved, updatedAt: reverted.updatedAt, revision: reverted.revision })
})

test("media links attach a file to multiple records, preserve a portrait and filter unused assets", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.assets = [await image(page, "study", 65), await image(page, "portrait", 66)]
  p.characters[0].profile = { ...p.characters[0].profile, portrait: "portrait" }
  const { saved, info, list, read } = await showLibrary(page, p)
  await expect(button(info, "Replace references")).toHaveCount(0)
  await button(list, "Filter assets").click()
  await page.getByRole("menuitem", { name: "Unused", exact: true }).click()
  await expect(list.locator(".ar-file")).toHaveCount(1)
  await button(info, "Attach to records").click()
  const root = page.getByRole("dialog", { name: "Attach to records" })
  const query = root.locator(".ar-fields input")
  for (const word of ["Mara Vale", "North Point", "The Night Watch", "Mara’s coat"]) {
    await query.fill(word)
    await root
      .locator(".ar-use")
      .filter({ has: page.getByText(word, { exact: true }) })
      .getByRole("button")
      .click()
  }
  await expect(button(root, "Attach")).toContainText("4")
  await button(root, "Attach").click()
  await expect(root).toHaveCount(0)
  await expect(list.locator(".ar-file")).toHaveCount(0)
  await button(list, "Clear filters").click()
  await expect(list.locator(".ar-file")).toHaveCount(2)
  await expect(info).toContainText("Used in · 4")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(saved.revision + 1)
  const after = await read()
  expect(after.characters[0].profile).toEqual({ ...saved.characters[0].profile, assetIds: ["study"] })
  expect(after.locations![0].assetIds).toEqual(["study"])
  expect(after.locations![0].mapId).toBeUndefined()
  expect(after.scenes[0].assetIds).toEqual(["study"])
  expect(after.world!.entries[1].assetIds).toEqual(["study"])
  await button(info, "Attach to records").click()
  await query.fill("Mara Vale")
  await expect(root.locator(".ar-use")).toHaveCount(0)
  await button(root, "Cancel").click()
  expect(await read()).toEqual(after)
})

test("media links open repeated cues independently and keep offsets when replacing just one", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  const audio = async (id: string, n: number) => {
    const data = Buffer.from(wave(), "base64").subarray(0, id === "pickup" ? 16044 : 48044)
    data.writeUInt32LE(data.length - 8, 4)
    data.writeUInt32LE(data.length - 44, 40)
    data[125] = n
    const content = await request<Pick<Asset, "mime" | "bytes" | "hash">>(page, "putAsset", {
      mime: "audio/wav",
      base64: data.toString("base64"),
    })
    return { ...content, id, name: id + ".wav", description: "" }
  }
  p.assets = [await audio("read", 1), await audio("pickup", 2), await image(page, "frame", 41)]
  for (const pos of [2, 4])
    p.scenes[0].blocks[pos].timing = { audioId: "read", offsetMs: pos * 150, durationMs: 500, gapMs: 75 }
  const { info, read, saved } = await showLibrary(page, p)
  const cues = info.getByRole("button", { name: /^Timing/ })
  await expect(cues).toHaveCount(2)
  await cues.last().click()
  await expect(page.locator(".tc-in-head")).toContainText("Cue 05")
  await expect(page.getByRole("textbox", { name: "Start offset (ms)" })).toHaveValue("600")
  await library(page)
  await button(info, "Replace references").click()
  const root = page.getByRole("dialog", { name: "Replace references" })
  await expect(root.locator(".ar-file")).toHaveCount(1)
  await root.getByRole("button", { name: /pickup.wav/ }).click()
  await expect(root.locator(".ar-sample audio")).toHaveCount(2)
  await expect(root.locator(".ar-sound svg path")).toHaveCount(2)
  await expect(root.locator(".ar-sound").last()).toContainText("1.000 s")
  await expect(root.locator(".ar-sound").first()).toContainText("3.000 s")
  await expect(root.locator(".ar-use .ar-short")).toHaveCount(1)
  await expect(root.locator(".ar-use").last()).toContainText("Recording too short")
  await expect
    .poll(() =>
      root.locator(".ar-sound").evaluateAll((nodes) =>
        nodes.every((node) => {
          const audio = node.querySelector("audio")!
          return audio.error
            ? !!node.querySelector('[role="status"]') && audio.hidden
            : audio.readyState >= 1 && !audio.hidden
        }),
      ),
    )
    .toBe(true)
  await root.locator(".ar-use").last().getByRole("button").click()
  await expect(root.locator(".ar-footer")).toContainText("Recording too short for this cue · 1")
  await button(root, "Replace selected").click()
  await expect(root).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(saved.revision + 1)
  const expected = structuredClone(saved.scenes)
  expected[0].blocks[4].timing!.audioId = "pickup"
  expect((await read()).scenes).toEqual(expected)
})

test("media links preview local art without uploading until confirmed, reuse existing content and save a new file once", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const original = await image(page, "stage", 48)
  const libraryAsset = await image(page, "candidate", 54)
  project.assets = [original, libraryAsset]
  project.scenes[0].assetIds = [original.id]
  const { saved, read, info } = await showLibrary(page, project)
  const art = async (width: number) => ({
    name: "new.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      await page.evaluate((w) => {
        const c = document.createElement("canvas")
        c.width = w
        c.height = 32
        c.getContext("2d")!.fillRect(0, 0, w, 16)
        return c.toDataURL("image/png").split(",")[1]
      }, width),
      "base64",
    ),
  })
  const upload = await art(96)
  let puts = 0
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call") && req.postDataJSON().action === "putAsset") puts++
  })
  const root = page.getByRole("dialog", { name: "Replace references" })
  const file = root.locator("input[type=file]")
  const confirm = button(root, "Replace selected")
  await button(info, "Replace references").click()
  await root.locator(".ar-batch .checkbox__control").click()
  await file.setInputFiles(await art(48))
  await expect(root.getByRole("alert")).toContainText("current file")
  await expect(confirm).toBeDisabled()
  await file.setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("bad") })
  await expect(root.locator(".ar-issue")).toBeVisible()
  await expect(confirm).toBeDisabled()
  await file.setInputFiles(await art(54))
  await expect(root.locator(".ar-file[aria-pressed=true]")).toContainText("candidate.png")
  await expect(confirm).toBeEnabled()
  await file.setInputFiles(upload)
  await expect(root.locator(".ar-sample img").last()).toHaveJSProperty("naturalWidth", 96)
  await button(root, "Cancel").click()
  await expect(root).toHaveCount(0)
  expect(await read()).toEqual(saved)
  expect(puts).toBe(0)
  await button(info, "Replace references").click()
  const chooser = page.waitForEvent("filechooser")
  await button(root, "Choose file").click()
  await (await chooser).setFiles(upload)
  await root.locator(".ar-batch .checkbox__control").click()
  await expect(confirm).toBeEnabled()
  await confirm.click()
  await expect(root).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(saved.revision + 1)
  const updated = await read()
  expect(updated.assets).toHaveLength(3)
  expect(updated.assets!.slice(0, 2)).toEqual(saved.assets)
  expect(updated.scenes[0].assetIds).toEqual([updated.assets![2].id])
  expect(puts).toBe(1)
  await expect(page.locator(".media-preview img")).toHaveJSProperty("naturalWidth", 96)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).assets).toEqual(saved.assets)
  expect((await read()).scenes).toEqual(saved.scenes)
})
