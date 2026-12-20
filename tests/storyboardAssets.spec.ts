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
  await button(list, "Filter assets · All").click()
  await page.getByRole("menuitem", { name: "Unused", exact: true }).click()
  await expect(button(list, "Filter assets · Unused")).toBeVisible()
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

async function captureLinks(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png", animations: "disabled" })
}

test("paged media links select across pages, merge references and recover the same revision after a lost reply", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Night train", "Harbor")
  const source = await image(page, "boards", 48)
  const target = await image(page, "sunrise", 96)
  project.assets = [source, ...Array.from({ length: 42 }, (_, i) => ({
    ...source, id: "extra" + i, name: "Study " + i + ".png",
  })), target]
  project.characters = [{ id: "lee", name: "Lee", description: "", color: "#bfa655" }]
  project.scenes = Array.from({ length: 97 }, (_, i) => makeScene("Harbor " + (i + 1)))
  project.scenes[1].assetIds = [target.id]
  const { id } = await request(page, "createPagedScript", { project })
  const writes: string[] = []
  const actions: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "saveScriptLinks") {
      writes.push(payload.requestId)
      expect(payload.project).toBeUndefined()
      if (writes.length === 1) {
        expect(payload.expected).toBe(96)
        expect(payload.selection.picks).toHaveLength(1)
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        expect((await response.json()).revision).toBe(2)
        return route.abort()
      }
    }
    await route.continue()
  })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Assets").click()
  const modal = page.locator(".pg-media-dialog")
  const info = modal.locator(".media-info")
  const revision = modal.locator(".pg-media-bar")
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true })
  const changes = async (label: string, version: number) => {
    await button(modal, label).click()
    await button(dialog(label), label).click()
    await expect(revision).toContainText("Revision " + version)
  }
  await button(info, "Attach to records").click()
  const attach = dialog("Attach to records")
  const visible = attach.locator(".ar-use")
  await expect(visible).toHaveCount(40)
  await attach.locator(".ar-fields input").fill("Harbor")
  await expect(attach.locator(".ar-batch")).toContainText("1–40 / 97")
  await attach.locator(".ar-batch .checkbox__control").click()
  await expect(attach.locator(".ar-footer")).toContainText("97 / 98")
  await button(attach, "Next page of matches").click()
  await expect(visible.first()).toContainText("Harbor 41")
  await visible.first().getByRole("button").click()
  await expect(attach.locator(".ar-footer")).toContainText("96 / 98")
  await attach.getByRole("button", { name: /Selected only/ }).click()
  await expect(attach.locator(".ar-batch")).toContainText("1–40 / 96")
  await captureLinks(page, "link-records")
  await button(attach, "Attach").click()
  await expect(revision).toContainText("Revision 2")
  await expect(info.getByRole("heading")).toContainText("96")
  expect(writes).toHaveLength(2)
  expect(writes[0]).toBe(writes[1])
  await button(info, "Replace references").click()
  const replace = dialog("Replace references")
  const candidates = replace.locator(".ar-candidates")
  await expect(candidates.locator(".ar-file")).toHaveCount(40)
  await button(candidates, "Next page of matches").click()
  await candidates.getByRole("button", { name: /sunrise.png/ }).click()
  await expect(replace.locator(".ar-sample img").last()).toHaveJSProperty("naturalWidth", 96)
  const rows = replace.locator(".ar-use")
  await expect(rows.nth(1)).toContainText("Already attached")
  await rows.nth(1).getByRole("button").click()
  await expect(replace.locator(".ar-footer")).toContainText("Already attached")
  await replace.locator(".ar-fields input").fill("Harbor 97")
  await expect(rows).toHaveCount(1)
  await rows.first().getByRole("button").click()
  await expect(replace.locator(".ar-footer")).toContainText("2 / 96")
  await replace.getByRole("button", { name: /Selected only/ }).click()
  await expect(rows).toHaveCount(2)
  await captureLinks(page, "replace-uses")
  await button(replace, "Replace selected").click()
  await expect(revision).toContainText("Revision 3")
  await expect(info.getByRole("heading")).toContainText("94")
  await changes("Undo", 4)
  await expect(info.getByRole("heading")).toContainText("96")
  await changes("Redo", 5)
  await expect(info.getByRole("heading")).toContainText("94")
  expect(actions).not.toContain("get")
  expect(actions).not.toContain("save")
  expect(actions).not.toContain("putAsset")
  expect(actions).not.toContain("scriptMediaPage")
  const result = await request(page, "compactScript", { id, revision: 5 })
  expect(result.id).toBe(id)
  expect(result.assets).toEqual(project.assets)
  expect(result.characters).toEqual(project.characters)
  const scenes = structuredClone(project.scenes)
  scenes.forEach((s, i) => {
    if (i !== 40) s.assetIds = [i === 1 || i === 96 ? target.id : source.id]
  })
  expect(result.scenes).toEqual(scenes)
})

test("paged media links preview local WAVs privately, block impossible offsets and undo a new file", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const file = (length: number, tag: number) => {
    const data = Buffer.from(wave(), "base64").subarray(0, length * 16000 + 44)
    data.writeUInt32LE(data.length - 8, 4)
    data.writeUInt32LE(data.length - 44, 40)
    data[122] = tag
    return data
  }
  const key = async (data: Buffer) => request<Pick<Asset, "hash" | "bytes" | "mime">>(page, "putAsset", {
    mime: "audio/wav", base64: data.toString("base64"),
  })
  const original = await key(file(3, 0))
  const short = file(1, 1)
  const fresh = file(2, 2)
  project.assets = [
    { ...original, name: "Original.wav", id: "original", description: "" },
    { ...await key(short), name: "Short.wav", id: "short", description: "" },
  ]
  project.scenes[0].blocks[2].timing = { audioId: "original", gapMs: 120, offsetMs: 100, durationMs: 420 }
  project.scenes[0].blocks[4].timing = { audioId: "original", gapMs: 200, offsetMs: 1350, durationMs: 480 }
  const { id } = await request(page, "createPagedScript", { project })
  const { origin } = new URL(page.url())
  const invalid = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action: "saveScriptLinks", username: users.editor.username, payload: {
      id, revision: 1, assetId: "original", target: "short", expected: 2,
      selection: { groups: [{ filter: { kind: "cue" }, checked: true }] },
    } },
  })
  expect((await invalid.json()).code).toBe("invalid")
  let puts = 0
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call") && req.postDataJSON().action === "putAsset") puts++
  })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Assets").click()
  const main = page.locator(".pg-media-dialog")
  const open = button(main, "Replace references")
  await open.click()
  const dialog = page.getByRole("dialog", { name: "Replace references" })
  const pick = async (buffer: Buffer) => {
    const choose = page.waitForEvent("filechooser")
    await button(dialog, "Choose file").click()
    await (await choose).setFiles({ name: "Return.wav", mimeType: "audio/wav", buffer })
  }
  await pick(short)
  const right = dialog.locator(".ar-sample").last()
  await expect(right).toContainText("Short.wav")
  await expect(right).toContainText("1.000 s")
  await dialog.locator(".ar-batch .checkbox__control").click()
  const apply = button(dialog, "Replace selected")
  await expect(dialog.locator(".ar-footer")).toContainText("Recording too short")
  await expect(apply).toBeDisabled()
  await captureLinks(page, "blocked-offset")
  await pick(fresh)
  await expect(right).toContainText("Return.wav")
  expect(puts).toBe(0)
  await button(dialog, "Cancel").click()
  await expect(dialog).toBeHidden()
  expect(puts).toBe(0)
  await open.click()
  await pick(fresh)
  await expect(right).toContainText("Return.wav")
  await dialog.locator(".ar-use").last().getByRole("button").click()
  await expect(apply).toBeEnabled()
  await captureLinks(page, "replace-recording")
  await apply.click()
  await expect(main.locator(".pg-media-bar")).toContainText("Revision 2")
  expect(puts).toBe(1)
  await expect(main.locator(".media-info h2")).toContainText("1")
  await expect(main.locator(".ar-file")).toHaveCount(3)
  await button(main, "Undo").click()
  await button(page.getByRole("dialog", { name: "Undo" }), "Undo").click()
  await expect(main.locator(".ar-file")).toHaveCount(2)
  await expect(main.locator(".media-info h2")).toContainText("2")
  await button(main, "Redo").click()
  await button(page.getByRole("dialog", { name: "Redo" }), "Redo").click()
  await expect(main.locator(".ar-file")).toHaveCount(3)
  const result = await request(page, "compactScript", { id, revision: 4 })
  expect(result.assets!.slice(0, 2)).toEqual(project.assets)
  expect(result.assets![2].name).toBe("Return.wav")
  const expected = structuredClone(project.scenes)
  expected[0].blocks[4].timing!.audioId = result.assets![2].id
  expect(result.scenes).toEqual(expected)
  expect(puts).toBe(1)
})

test("paged media links import unique files, confirm removal and recover an empty library", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Night shift", "Harbor")
  project.scenes = [makeScene("Late train")]
  const { id } = await request(page, "createPagedScript", { project })
  const writes: string[] = []
  let uploads = 0
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "putAsset") uploads++
    if (action === "addScriptAssets") {
      expect(payload.assets).toHaveLength(1)
      writes.push(payload.requestId)
      if (writes.length === 1) {
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        expect((await response.json()).revision).toBe(2)
        return route.abort()
      }
    }
    await route.continue()
  })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Assets").click()
  const modal = page.locator(".pg-media-dialog")
  const bar = modal.locator(".pg-media-bar")
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true })
  const change = async (label: string, version: number) => {
    await button(modal, label).click()
    await button(dialog(label), label).click()
    await expect(bar).toContainText("Revision " + version)
  }
  const add = async (...names: string[]) => {
    await button(bar, "Add files").click()
    const upload = dialog("Add files")
    await upload.locator('input[type="file"]').setInputFiles(names.map((name) => ({
      name, mimeType: "audio/wav", buffer: Buffer.from(wave(), "base64"),
    })))
    await button(upload, "Add · " + names.length).click()
    await expect(upload).toHaveCount(0)
  }
  await button(bar, "Add files").click()
  const upload = dialog("Add files")
  const selection = Array.from({ length: 14 }, (_, i) => ({
    name: "Version " + i + ".wav", mimeType: "audio/wav", buffer: Buffer.from(wave(), "base64"),
  }))
  selection[13].buffer = Buffer.from("invalid")
  await upload.locator('input[type="file"]').setInputFiles(selection)
  await expect(upload).toContainText("1–12 / 14")
  await expect(upload.getByText("Version 13.wav")).toHaveCount(0)
  await button(upload, "Assets · 13–14").click()
  await expect(upload.getByText("Version 13.wav")).toBeVisible()
  await button(upload, "Add · 14").click()
  await expect(upload.getByRole("alert")).toBeVisible()
  await button(upload, "Cancel").click()
  expect(uploads).toBe(0)
  expect(writes).toHaveLength(0)
  await add("Read.wav", "Second name.wav")
  await expect(bar).toContainText("Revision 2")
  expect(writes).toHaveLength(2)
  expect(writes[1]).toBe(writes[0])
  const entries = modal.locator(".ar-file")
  await expect(entries).toHaveCount(1)
  await add("Renamed.wav")
  await expect(entries).toHaveCount(1)
  await expect(entries).toContainText("Read.wav")
  expect(uploads).toBe(1)
  expect(writes).toHaveLength(2)
  await change("Undo", 3)
  await expect(entries).toHaveCount(0)
  await change("Redo", 4)
  const info = modal.locator(".media-info")
  await button(info, "Attach to records").click()
  const attach = dialog("Attach to records")
  await attach.locator(".ar-use").filter({ hasText: "Late train" }).getByRole("button").click()
  await button(attach, "Attach").click()
  await expect(info.getByRole("heading")).toContainText("Used in · 1")
  await button(modal, "Delete · Read.wav").click()
  const remove = dialog("Delete")
  await expect(remove).toContainText("Used in · 1")
  await captureLinks(page, "remove-file")
  await button(remove, "Cancel").click()
  await expect(bar).toContainText("Revision 5")
  await button(modal, "Delete · Read.wav").click()
  await button(remove, "Delete").click()
  await expect(bar).toContainText("Revision 6")
  await expect(entries).toHaveCount(0)
  await change("Undo", 7)
  await expect(info.getByRole("heading")).toContainText("Used in · 1")
  await change("Redo", 8)
  await expect(entries).toHaveCount(0)
  await change("Undo", 9)
  const restored = await request(page, "compactScript", { id, revision: 9 })
  expect(restored.id).toBe(id)
  expect(restored.assets).toHaveLength(1)
  expect(restored.assets?.[0].name).toBe("Read.wav")
  expect(restored.scenes[0].assetIds).toEqual([restored.assets?.[0].id])
})

test("paged media links locate known files beyond the first page without a new revision", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = makeProject("Night ferry", "Docks")
  const source = await image(page, "Ferry", 48)
  const file = await request<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", {
    mime: "audio/wav", base64: wave(),
  })
  project.assets = [...Array.from({ length: 40 }, (_, i) => ({
    ...source, id: "extra" + i, name: "Study " + i + ".png",
  })), { ...file, id: "final", name: "Final.wav", description: "" }]
  await request(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Assets").click()
  const modal = page.locator(".pg-media-dialog")
  await button(modal, "Add files").click()
  const upload = page.getByRole("dialog", { name: "Add files", exact: true })
  await upload.locator('input[type="file"]').setInputFiles({
    name: "Duplicate.wav", mimeType: "audio/wav", buffer: Buffer.from(wave(), "base64"),
  })
  await button(upload, "Add · 1").click()
  await expect(modal.locator('.ar-file[aria-pressed="true"]')).toContainText("Final.wav")
  await expect(modal.locator(".pg-media-bar")).toContainText("Revision 1")
  await expect(modal.locator(".ar-file")).toHaveCount(1)
  const search = modal.locator(".media-index input")
  await search.fill(".")
  await expect(modal.locator(".ar-file")).toHaveCount(40)
  await button(modal.locator(".media-index"), "Next page of matches").click()
  await expect(modal.locator(".ar-file")).toHaveCount(1)
  await button(modal, "Delete · Final.wav").click()
  await button(page.getByRole("dialog", { name: "Delete", exact: true }), "Delete").click()
  await expect(modal.locator(".pg-media-bar")).toContainText("Revision 2")
  await expect(search).toHaveValue(".")
  await expect(modal.locator(".ar-file")).toHaveCount(40)
  await button(modal, "Undo").click()
  await button(page.getByRole("dialog", { name: "Undo", exact: true }), "Undo").click()
  await expect(search).toHaveValue(".")
  await expect(modal.locator('.ar-file[aria-pressed="true"]')).toContainText("Final.wav")
  await expect(modal.locator(".ar-file")).toHaveCount(1)
})

for (const paged of [false, true]) {
  test((paged ? "paged" : "full") + " media links detach one cue without deleting its recording or duration", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    const project = example()
    const original = await request<Pick<Asset, "hash" | "bytes" | "mime">>(page, "putAsset", {
      mime: "audio/wav", base64: wave(),
    })
    project.assets = [{ ...original, name: "Beacon.wav", id: "original", description: "Studio recording" }]
    const scene = project.scenes[0]
    scene.blocks[2].timing = { audioId: "original", gapMs: 120, offsetMs: 100, durationMs: 420 }
    scene.blocks[4].timing = { audioId: "original", gapMs: 200, offsetMs: 1350, durationMs: 480 }
    if (paged) {
      await request(page, "createPagedScript", { project })
      await button(page, "Refresh projects").click()
      await button(page, project.title).click()
      await button(page.locator(".pg-head"), "Assets").click()
    } else await showLibrary(page, project)
    const info = page.locator(".media-info")
    const main = page.locator(".pg-media-dialog")
    const modal = page.getByRole("dialog", { name: "Detach references" })
    const open = button(info, "Detach references")
    const detach = button(modal, "Detach")
    const read = async (revision: number) => {
      if (paged) return (await request<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
        id: project.id, sceneId: scene.id, position: 0, revision,
      })).scene
      const result = await request(page, "get", { id: project.id })
      expect(result.assets).toEqual(project.assets)
      expect(result.revision).toBe(revision)
      return result.scenes[0]
    }
    const writes: string[] = []
    page.on("request", (req) => {
      if (!req.url().endsWith("/api/call")) return
      const { action, payload } = req.postDataJSON()
      if (["assetLinks", "saveScriptLinks"].includes(action)) {
        expect(payload.detach).toBe(true)
        expect(payload.target).toBeUndefined()
        writes.push(action)
      }
      if (["putAsset", "removeScriptAsset"].includes(action)) writes.push(action)
    })
    const filter = info.getByRole("textbox", { name: "Find by name, text or ID" })
    await filter.fill(scene.blocks[4].id)
    await expect(info.locator(".ar-open")).toHaveCount(1)
    await open.click()
    await expect(detach).toBeDisabled()
    await expect(modal).toContainText("The file stays in the library")
    const row = modal.locator(".ar-use").last().getByRole("button")
    await row.click()
    await expect(detach).toBeEnabled()
    await expect(modal.locator(".ar-footer")).toContainText("Duration and gap stay intact")
    await button(modal, "Cancel").click()
    expect(writes).toEqual([])
    expect(await read(1)).toEqual(scene)
    await open.click()
    await row.click()
    await expect(detach).toBeEnabled()
    await captureLinks(page, paged ? "detach-paged" : "detach-full")
    await page.setViewportSize({ width: 390, height: 760 })
    await expect(detach).toBeInViewport()
    await detach.click()
    await expect(modal).toHaveCount(0)
    await page.setViewportSize({ width: 1480, height: 940 })
    await expect(info).toContainText("Used in · 1")
    await expect(filter).toHaveValue(scene.blocks[4].id)
    await expect(info.locator(".ar-open")).toHaveCount(0)
    if (!paged) {
      await page.keyboard.press("Control+s")
      await expect.poll(async () => (await request(page, "get", { id: project.id })).revision).toBe(2)
    }
    const edited = structuredClone(scene)
    edited.blocks[4].timing = { gapMs: 200, durationMs: 480 }
    expect(await read(2)).toEqual(edited)
    if (paged) {
      await expect(main.locator(".ar-file")).toHaveCount(1)
      await button(main, "Undo").click()
      await button(page.getByRole("dialog", { name: "Undo" }), "Undo").click()
    } else {
      await page.keyboard.press("Control+z")
      await page.keyboard.press("Control+s")
      await expect.poll(async () => (await request(page, "get", { id: project.id })).revision).toBe(3)
    }
    await expect(info).toContainText("Used in · 2")
    await expect(filter).toHaveValue(scene.blocks[4].id)
    await expect(info.locator(".ar-open")).toHaveCount(1)
    expect(await read(3)).toEqual(scene)
    if (paged) {
      await button(main, "Redo").click()
      await button(page.getByRole("dialog", { name: "Redo" }), "Redo").click()
      await expect(info).toContainText("Used in · 1")
      expect(await read(4)).toEqual(edited)
      await expect(main.locator(".ar-file")).toHaveCount(1)
    }
    expect(writes).toEqual([paged ? "saveScriptLinks" : "assetLinks"])
  })
}

test("paged media links detach matching scenes across pages and keep an exception after retry", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Offshore", "Harbor")
  const file = await image(page, "tide", 53)
  project.assets = [file]
  project.scenes = Array.from({ length: 97 }, (_, i) => ({
    ...makeScene((i === 95 ? "Estuary " : "Harbor ") + (i + 1)), assetIds: [file.id],
  }))
  const { id } = await request(page, "createPagedScript", { project })
  const writes: string[] = []
  const forbidden: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (["get", "save", "putAsset", "removeScriptAsset", "compactScript"].includes(action)) forbidden.push(action)
    if (action === "saveScriptLinks") {
      writes.push(payload.requestId)
      expect(payload.detach).toBe(true)
      expect(payload.target).toBeUndefined()
      expect(payload.expected).toBe(95)
      expect(payload.selection.picks).toHaveLength(1)
      if (writes.length === 1) {
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        expect((await response.json()).revision).toBe(2)
        return route.abort()
      }
    }
    await route.continue()
  })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Assets").click()
  const main = page.locator(".pg-media-dialog")
  const info = main.locator(".media-info")
  const filter = info.getByRole("textbox", { name: "Find by name, text or ID" })
  await filter.fill("Harbor")
  await expect(info.locator(".sk-page")).toContainText("1–40 / 96")
  await button(info, "Next page of matches").click()
  await expect(info.locator(".ar-open").first()).toContainText("Harbor 41")
  await button(info, "Detach references").click()
  const modal = page.getByRole("dialog", { name: "Detach references" })
  const rows = modal.locator(".ar-use")
  await modal.locator(".ar-fields input").fill("Harbor")
  await expect(modal.locator(".ar-batch")).toContainText("96")
  await modal.locator(".ar-batch .checkbox__control").click()
  await expect(modal.locator(".ar-footer")).toContainText("96 / 97")
  await button(modal, "Next page of matches").click()
  await expect(rows.first()).toContainText("Harbor 41")
  await rows.first().getByRole("button").click()
  await expect(modal.locator(".ar-footer")).toContainText("95 / 97")
  await button(modal, "Detach").click()
  await expect(main.locator(".pg-media-bar")).toContainText("Revision 2")
  await expect(info.getByRole("heading")).toContainText("Used in · 2")
  await expect(filter).toHaveValue("Harbor")
  await expect(info.locator(".sk-page")).toContainText("1–1 / 1")
  await expect(info.locator(".ar-open")).toContainText("Harbor 41")
  expect(writes).toEqual([expect.any(String), writes[0]])
  expect(forbidden).toEqual([])
  const result = await request(page, "compactScript", { id, revision: 2 })
  expect(result.assets).toEqual(project.assets)
  expect(result.scenes.filter((s) => s.assetIds?.includes(file.id)).map((s) => s.title)).toEqual([
    "Harbor 41", "Estuary 96",
  ])
})

test("media selection follows the same filtered file across editor switches and reopening the library", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const file = await image(page, "sheet", 47)
  project.assets = Array.from({ length: 45 }, (_, i) => ({
    ...file, id: "sketch" + i, name: "Study " + i + ".png",
  }))
  project.scenes[0].assetIds = ["sketch0"]
  const { list, read } = await showLibrary(page, project)
  const search = list.getByRole("textbox")
  const selected = list.locator('.ar-file[aria-pressed="true"]')
  await search.fill("Study")
  await list.locator(".ar-kind").click()
  await page.getByRole("menuitem", { name: "Unused", exact: true }).click()
  for (const range of ["13–24", "25–36", "37–44"]) await button(list, "Assets · " + range).click()
  await list.getByRole("button", { name: /Study 43\.png/ }).click()
  await expect(selected).toContainText("Study 43.png")
  const requests: string[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    if (action === "scriptAssets" && !payload.assetId) requests.push(payload.locateId ?? "")
  })
  const expand = "Switch to paged script"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  const libraryDialog = page.locator(".pg-media-dialog")
  await expect(libraryDialog).toBeVisible()
  await expect(search).toHaveValue("Study")
  await expect(list.locator(".ar-kind")).toContainText("Unused")
  await expect(selected).toContainText("Study 43.png")
  await expect(list.locator(".ar-file")).toHaveCount(4)
  expect(requests).toEqual(["sketch43"])
  await list.getByRole("button", { name: /Study 44\.png/ }).click()
  await button(libraryDialog, "Close").click()
  const reader = page.locator(".pg-head")
  await page.setViewportSize({ width: 390, height: 800 })
  await button(reader, "Assets").click()
  await expect(libraryDialog.locator(".media-stage")).toContainText("Study 44.png")
  await button(libraryDialog, "Back").click()
  await expect(selected).toContainText("Study 44.png")
  await expect(list.locator(".ar-file")).toHaveCount(4)
  expect(requests).toEqual(["sketch43", "sketch44"])
  await expect(list.locator(".sk-page")).toContainText("41–44 / 44")
  await button(list, "Previous page of matches").click()
  await expect(list.locator(".sk-page")).toContainText("1–40 / 44")
  await button(list, "Next page of matches").click()
  await list.getByRole("button", { name: /Study 44\.png/ }).click()
  await expect(libraryDialog.locator(".media-stage")).toBeVisible()
  await button(libraryDialog, "Close").click()
  await page.setViewportSize({ width: 1480, height: 940 })
  const compact = "Switch to full editor"
  await button(reader, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await expect(page.locator(".scene-title")).toHaveText(project.scenes[0].title)
  await library(page)
  await expect(search).toHaveValue("Study")
  await expect(list.locator(".ar-kind")).toContainText("Unused")
  await expect(selected).toContainText("Study 44.png")
  const result = await read()
  expect(result.revision).toBe(3)
  expect(result.assets).toEqual(project.assets)
})

test("media use filters and pages follow the file in both editors without leaking to another file", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Field recordings", "Prologue")
  const file = await image(page, "pier", 41)
  project.assets = [file, { ...file, id: "copy", name: "Second plate.png" }]
  project.scenes = Array.from({ length: 97 }, (_, i) => ({
    ...makeScene((i < 86 ? "Ferry " : "Landing ") + (i + 1)), assetIds: [file.id, "copy"],
  }))
  const { info, list, read } = await showLibrary(page, project)
  const filter = info.getByRole("textbox", { name: "Find by name, text or ID" })
  const pager = info.locator(".sk-page")
  const rows = info.locator(".ar-open")
  await filter.fill("Ferry")
  await expect(pager).toContainText("1–40 / 86")
  await button(info, "Next page of matches").click()
  await expect(rows.first()).toContainText("Ferry 41")
  await page.setViewportSize({ width: 880, height: 620 })
  await expect(rows.first()).toBeInViewport({ ratio: 0.99 })
  await expect(pager).toBeInViewport({ ratio: 0.99 })
  await page.setViewportSize({ width: 1480, height: 940 })
  const uses: { assetId: string; query: string; offset: number }[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    if (action === "scriptAssets" && payload.assetId)
      uses.push({ assetId: payload.assetId, query: payload.query, offset: payload.offset })
  })
  const expand = "Switch to paged script"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  const modal = page.locator(".pg-media-dialog")
  await expect(modal).toBeVisible()
  await expect(filter).toHaveValue("Ferry")
  await expect(pager).toContainText("41–80 / 86")
  await expect(rows.first()).toContainText("Ferry 41")
  expect(uses).toEqual([{ assetId: file.id, query: "Ferry", offset: 40 }])
  await button(info, "Next page of matches").click()
  await expect(rows).toHaveCount(6)
  await button(modal, "Close").click()
  const reader = page.locator(".pg-head")
  await page.setViewportSize({ width: 390, height: 800 })
  await button(reader, "Assets").click()
  await expect(filter).toHaveValue("Ferry")
  await expect(rows.first()).toContainText("Ferry 81")
  await expect(pager).toContainText("81–86 / 86")
  await button(modal, "Close").click()
  await page.setViewportSize({ width: 1480, height: 940 })
  const compact = "Switch to full editor"
  await button(reader, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await expect(page.locator(".scene-title")).toHaveText("Ferry 1")
  await library(page)
  await expect(filter).toHaveValue("Ferry")
  await expect(rows).toHaveCount(6)
  await expect(rows.last()).toContainText("Ferry 86")
  await list.getByRole("button", { name: /Second plate\.png/ }).click()
  await expect(filter).toHaveValue("")
  await expect(pager).toContainText("1–40 / 97")
  await expect(rows).toHaveCount(40)
  const result = await read()
  expect(result.revision).toBe(3)
  expect(result.scenes).toEqual(project.scenes)
  expect(result.assets).toEqual(project.assets)
})

test("a renamed file outside its filter stays inspectable across both switches", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  const file = await image(page, "board", 51)
  project.assets = Array.from({ length: 44 }, (_, i) => ({
    ...file, id: "board" + i, name: "Board " + i + ".png",
  }))
  const { info, list, read } = await showLibrary(page, project)
  const search = list.getByRole("textbox")
  const stage = page.locator(".media-stage")
  const cards = list.locator(".ar-file")
  await search.fill("Board 43.png")
  await expect(cards).toHaveCount(1)
  await expect(stage).toContainText("Board 43.png")
  await button(info, "More actions").click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  const modal = page.getByRole("dialog", { name: "Rename", exact: true })
  await modal.getByRole("textbox").fill("Harbor.png")
  await button(modal, "Save").click()
  await expect(stage).toContainText("Harbor.png")
  await expect(cards).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(2)
  const expand = "Switch to paged script"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  const dialog = page.locator(".pg-media-dialog")
  await expect(dialog).toBeVisible()
  await expect(stage).toContainText("Harbor.png")
  await expect(search).toHaveValue("Board 43.png")
  await expect(cards).toHaveCount(0)
  await button(dialog, "Close").click()
  const compact = "Switch to full editor"
  await button(page.locator(".pg-head"), compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await expect(page.locator(".scene-title")).toHaveText(project.scenes[0].title)
  await library(page)
  await expect(search).toHaveValue("Board 43.png")
  await expect(cards).toHaveCount(0)
  await expect(stage).toContainText("Harbor.png")
  await search.fill("Board 1.png")
  await expect(stage).toContainText("Board 1.png")
  expect((await read()).assets?.[43]).toEqual({ ...project.assets[43], name: "Harbor.png" })
})

test("clear a media filter and reveal the inspected file on its own page in either editor", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const file = await image(page, "drawing", 53)
  project.assets = Array.from({ length: 448 }, (_, i) => ({
    ...file, id: "ink" + i, name: (i === 4 || i === 446 ? "Approved " : "Version ") + i + ".png",
  }))
  const { info, list, read } = await showLibrary(page, project)
  const search = list.getByRole("textbox")
  const stage = page.locator(".media-stage")
  const notice = list.getByRole("status").filter({ hasText: "Selected outside results" })
  const chosen = list.locator('.ar-file[aria-pressed="true"]')
  const reveal = async () => {
    await expect(notice).toContainText("Harbor.png")
    await button(list, "Clear filters").press("Enter")
    await expect(search).toHaveValue("")
    await expect(notice).toHaveCount(0)
    await expect(chosen).toContainText("Harbor.png")
    await expect(chosen).toBeFocused()
    await expect(chosen).toBeInViewport({ ratio: 0.95 })
    await expect(stage).toContainText("Harbor.png")
  }
  await search.fill("Approved")
  await list.getByRole("button", { name: /Approved 446\.png/ }).click()
  await button(info, "More actions").click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  const rename = page.getByRole("dialog", { name: "Rename", exact: true })
  await rename.getByRole("textbox").fill("Harbor.png")
  await button(rename, "Save").click()
  await expect(list.locator(".ar-file")).toHaveText([/Approved 4\.png/])
  await reveal()
  await search.fill("No such file")
  await expect(list.locator(".ar-file")).toHaveCount(0)
  await expect(notice).toContainText("Harbor.png")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(2)
  const expand = "Switch to paged script"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  await expect(page.locator(".pg-media-dialog")).toBeVisible()
  await expect(search).toHaveValue("No such file")
  await expect(stage).toContainText("Harbor.png")
  const lookups: string[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    if (action === "scriptAssets" && !payload.assetId) lookups.push(payload.locateId)
  })
  await reveal()
  expect(lookups).toEqual(["ink446"])
  await expect(page.locator(".pg-media-bar")).toContainText("Revision 3")
})

test("distinguish an empty asset library from an empty search in both editors", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { list } = await showLibrary(page, makeProject("Night shift", "Harbor"))
  const clear = button(list, "Clear filters")
  async function check() {
    await expect(list.locator(".ar-filter")).toContainText("0 / 0")
    await expect(list).not.toContainText("No matches")
    await expect(clear).toHaveCount(0)
    await list.getByRole("textbox").fill("Harbor")
    await expect(list).toContainText("No matches")
    await clear.click()
    await expect(list.getByRole("textbox")).toHaveValue("")
    await expect(list.locator(".ar-filter")).toContainText("0 / 0")
    await expect(list).not.toContainText("No matches")
  }
  await check()
  const expand = "Switch to paged script"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  await expect(page.locator(".pg-media-dialog")).toBeVisible()
  await check()
  await expect(list).toContainText("PNG, JPEG, WebP")
})

test("a paged image usage opens its exact panel among repeated scene-local IDs", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = makeProject("Light study", "Harbour")
  project.scenes.push(makeScene("Sea wall"))
  project.assets = [await image(page, "cloud", 48)]
  for (const scene of project.scenes) {
    scene.shots = [{
      ...example().scenes[0].shots![0],
      panels: [
        { id: "opening", action: "A beam.", durationMs: 1100 },
        { id: "closing", action: scene.title + " fades.", durationMs: 930, imageId: "cloud" },
      ],
    }]
  }
  await request(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Assets").click()
  const info = page.locator(".pg-media-dialog .media-info")
  await expect(info.getByRole("button", { name: /^Storyboard/ })).toHaveCount(2)
  await info.getByRole("button", { name: /Storyboard.*Sea wall/ }).click()
  const modal = page.locator(".pg-timing")
  await expect(modal.locator(".pg-timing-title")).toContainText("Sea wall")
  await expect(modal.locator(".sb-screen img")).toHaveJSProperty("naturalWidth", 48)
  await expect(modal.locator(".sb-entry[aria-pressed=true]")).toContainText("Sea wall fades.")
  await expect(button(modal, "Save")).toBeDisabled()
  await button(modal, "Close").click()
  await expect(page.locator(".pg-tools")).toContainText("Sea wall")
})
