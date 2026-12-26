import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"
import { probeWave, wave } from "./wave"

test.use({ managed: true, trace: "off", screenshot: "off", video: "off" })

async function request(page: Page, action: string, payload: object, status = 200) {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(status)
  return response.json()
}

async function start(page: Page) {
  const project = makeProject("Night train", "Platform")
  project.characters = [{ id: "m", name: "Mira", color: "#2255ee", description: "Night shift" }]
  const [first] = project.scenes
  const last = makeScene("Terminus")
  project.scenes.push(last)
  first.notes = "Keep for the director.\nLate change."
  first.blocks = [makeBlock("dialogue", "Wait for {name}.\nLast call 🚆", "m")]
  first.blocks[0].meta = {
    voice: "recorded",
    translations: { ja: { text: "お待ちください。", status: "final" } },
  }
  first.choices = [makeChoice(last.id, "Board", "aboard", "!late")]
  first.choices[0].translations = { ar: { text: "اصعد", status: "review" } }
  const saved = await request(page, "save", { project }) as Project
  saved.outline = saved.scenes.map(({ id }) => ({ type: "scene", id }))
  growCastProject(saved)
  await request(page, "expandScript", { id: saved.id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  const open = button(page.locator(".pg-head"), "Export · .jsonl")
  await expect(open).toBeEnabled()
  const popup = page.getByRole("dialog", { name: "Export · .jsonl", exact: true })
  return { saved, open, popup }
}

test("hosted transfer downloads only a complete revision and can be cancelled between pages", async ({
  page, signIn, browserName,
}) => {
  await signIn(page, "editor")
  const { saved, open, popup } = await start(page)
  const actions: string[] = []
  const offsets: number[] = []
  let downloads = 0
  page.on("download", () => { downloads++ })
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "scriptTransfer") {
      offsets.push(payload.offset)
      if (offsets.length === 2) {
        held.resolve()
        await release.promise
        return route.abort()
      }
    }
    await route.continue()
  })
  await open.click()
  await expect(popup).toContainText("private notes")
  await expect(popup).toContainText("media references")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-transfer.png", animations: "disabled"})
  await button(popup, "Export").click()
  await held.promise
  try {
    await expect(popup.getByRole("status")).toContainText("/ 519")
    await button(popup, "Cancel").click()
    await expect(popup).toHaveCount(0)
  } finally {
    release.resolve()
  }
  expect(downloads).toBe(0)
  await open.click()
  const complete = page.waitForEvent("download")
  await button(popup, "Export").click()
  const download = await complete
  expect(download.suggestedFilename()).toBe("Night train.jsonl")
  const data = await readFile(await download.path(), "utf8")
  expect(Buffer.byteLength(data)).toBeGreaterThan(8 * 1024 * 1024)
  const rows = data.trimEnd().split("\n").map((row) => JSON.parse(row))
  const { scenes, ...metadata } = saved
  expect(rows[0]).toEqual({
    format: "plotema-script/1", sceneCount: 519,
    project: { ...metadata, revision: 0, updatedAt: 0, scenes: [] },
  })
  expect(rows.slice(1)).toEqual(scenes)
  expect(offsets[0]).toBe(0)
  expect(offsets[1]).toBeGreaterThan(0)
  expect(offsets[2]).toBe(0)
  expect(offsets.length).toBeGreaterThan(5)
  expect(downloads).toBe(1)
  for (const action of ["get", "save", "compactScript", "copyScript"])
    expect(actions).not.toContain(action)
})

test("hosted transfer abandons the download if a writer changes the script", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { saved, open, popup } = await start(page)
  let changed = false
  let downloads = 0
  page.on("download", () => { downloads++ })
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptTransfer" && payload.offset > 0 && !changed) {
      changed = true
      await request(page, "saveParagraph", {
        id: saved.id, revision: 2, position: 0, sceneId: saved.scenes[0].id,
        lineId: saved.scenes[0].blocks[0].id, text: "Stop the train.",
      })
    }
    await route.continue()
  })
  await open.click()
  await button(popup, "Export").click()
  await expect(popup.getByRole("alert")).toBeVisible()
  expect(changed).toBe(true)
  expect(downloads).toBe(0)
  await button(popup, "Check latest revision").click()
  await expect(popup).toHaveCount(0)
  await expect(page.locator(".script-browser")).toContainText("Stop the train.")
  await open.click()
  await expect(popup).toContainText("Revision 3")
  await page.keyboard.press("Escape")
  await expect(popup).toHaveCount(0)
  expect(downloads).toBe(0)
})

function bundledTake() {
  const project = makeProject("Night service", "Platform")
  const [scene] = project.scenes
  const base64 = wave()
  const bytes = Buffer.from(base64, "base64")
  const hash = createHash("sha256").update(bytes).digest("hex")
  const mime = "audio/wav"
  const clip = { mime, hash, bytes: bytes.length }
  project.assets = [
    { ...clip, id: "reference", name: "Platform.wav", description: "Station sound" },
    { ...clip, id: "take", name: "Mira.wav", description: "Final take" },
  ]
  project.characters = [{ id: "m", name: "Mira", color: "#2255ee", description: "" }]
  scene.assetIds = ["reference"]
  scene.blocks = [
    { ...makeBlock("dialogue", "It’s the last train.", "m"), timing: { durationMs: 480, offsetMs: 1200, audioId: "take" } },
    { ...makeBlock("action", "The doors close."), timing: { durationMs: 2500 } },
  ]
  const header = { format: "plotema-script-media/1", sceneCount: 1, project: { ...project, scenes: [] } }
  const file = (data: string) => ({
    name: "Night service.plotema-media.jsonl",
    mimeType: "application/octet-stream",
    buffer: Buffer.from([header, { hash, mime, base64: data }, scene].map((row) => JSON.stringify(row)).join("\n")),
  })
  // The WAV still decodes, but the samples no longer match the catalog digest.
  bytes[bytes.length - 1] ^= 1
  const damaged = file(bytes.toString("base64"))
  return { project, scene, header, media: { hash, mime, base64 }, upload: file(base64), damaged }
}

test("import a bundled take, play it after reopening and export both catalog entries with one file", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(60000)
  await page.addInitScript(() => {
    class MutedClip extends Audio {
      constructor() {
        super()
        this.muted = true
        this.addEventListener("playing", () => sessionStorage.setItem("played", String(this.currentTime)))
      }
    }
    Object.defineProperty(window, "Audio", { value: MutedClip })
  })
  await signIn(page, "editor")
  const { project, scene, header, media, upload, damaged } = bundledTake()
  const { hash, mime, base64 } = media
  const unpublished = async () => {
    expect(await request(page, "list", {})).toEqual([])
    expect(await request(page, "getAsset", { hash }, 404)).toMatchObject({ code: "not_found" })
  }
  await unpublished()
  await button(page, "Import").click()
  await button(page, "Import paged script · .jsonl").click()
  const dialog = page.getByRole("dialog", { name: "Import paged script", exact: true })
  const choose = dialog.getByLabel("Choose file")
  await choose.setInputFiles(damaged)
  await button(dialog, "Preview").click()
  await expect(dialog.getByRole("alert")).toContainText("JSONL")
  await expect(button(dialog, "Create copy")).toHaveCount(0)
  await unpublished()
  await choose.setInputFiles(upload)
  await button(dialog, "Preview").click()
  await expect(button(dialog, "Create copy")).toBeFocused()
  await expect(dialog).toContainText("Assets 2")
  await expect(dialog).toContainText("Media files 1")
  await unpublished()
  await button(dialog, "Create copy").click()
  const chapter = page.locator(".read-chapter")
  await expect(chapter).toContainText(scene.blocks[0].text)
  const entries = await request(page, "list", {})
  expect(entries).toHaveLength(1)
  const [{ id }] = entries
  expect(id).not.toBe(project.id)
  expect(entries[0]).toMatchObject({ title: project.title, revision: 1, paged: true })
  expect(await request(page, "getAsset", { hash })).toEqual({ mime, base64 })
  await button(chapter, "Edit paragraph · 2").click()
  const edit = page.getByRole("dialog", { name: "Edit paragraph", exact: true })
  scene.blocks[1].text = "The last carriage slips away."
  await edit.getByRole("textbox").fill(scene.blocks[1].text)
  await button(edit, "Save changes").click()
  await expect(chapter).toContainText(scene.blocks[1].text)
  await page.reload()
  await button(page, project.title).click()
  await expect(chapter).toContainText(scene.blocks[1].text)
  const head = page.locator(".pg-head")
  await expect(head).toContainText("Revision 2")
  await button(head, "File").click()
  await page.getByRole("menuitem", { name: "Read", exact: true }).click()
  const reader = page.locator(".readthrough")
  await expect(reader.locator(".read-chapter")).toContainText(scene.blocks[0].text)
  await button(reader, "Table read").click()
  const table = page.locator(".tr-reader")
  await expect(table.locator(".tr-output")).toContainText("Audio clip")
  const support = await probeWave(page, base64)
  const audio = page.waitForRequest((req) => req.url().endsWith("/api/call") && req.postDataJSON().action === "getAsset")
  await button(table, "Play").click()
  expect((await audio).postDataJSON().payload.hash).toBe(hash)
  if (browserName === "webkit" && support === 4) {
    await expect(table.getByRole("alert")).toContainText("Cannot play this recording")
  } else {
    expect(support).toBe(0)
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem("played")))).toBeGreaterThanOrEqual(1.19)
  }
  await button(table, "Back").click()
  await button(reader, "Close").click()

  const popup = page.getByRole("dialog", { name: "Export · .jsonl", exact: true })
  const transfers: object[] = []
  let downloads = 0
  let change = false
  page.on("download", () => { downloads++ })
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptTransfer") {
      transfers.push(payload)
      // The first page has already delivered the header and the complete audio.
      if (change && payload.includeMedia && payload.offset === 1) {
        change = false
        await request(page, "saveParagraph", {
          id, revision: 2, position: 0, sceneId: scene.id, lineId: scene.blocks[1].id, text: "A whistle sounds.",
        })
      }
    }
    await route.continue()
  })
  const summary = { id, revision: 2, summary: true }
  const selectMedia = async () => {
    await button(head, "Export · .jsonl").click()
    const include = popup.getByRole("checkbox", { name: "Include media files" })
    await expect(include).not.toBeChecked()
    expect(transfers).toEqual([])
    await include.press("Space")
    await expect(popup).toContainText("Media files 1")
    expect(transfers).toEqual([summary])
  }
  await selectMedia()
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await popup.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-transfer-media.png", animations: "disabled" })
  const completed = page.waitForEvent("download")
  await button(popup, "Export").click()
  const download = await completed
  await expect(popup).toHaveCount(0)
  expect(download.suggestedFilename()).toBe(upload.name)
  const data = await readFile(await download.path(), "utf8")
  expect(data.trimEnd().split("\n").map((row) => JSON.parse(row))).toEqual([
    { ...header, project: { ...header.project, id } }, media, scene,
  ])
  const pages = [summary, ...[0, 1].map((offset) => ({ id, revision: 2, offset, includeMedia: true }))]
  expect(transfers).toEqual(pages)
  expect(downloads).toBe(1)

  transfers.length = 0
  change = true
  await selectMedia()
  await button(popup, "Export").click()
  await expect(popup.getByRole("alert")).toBeVisible()
  expect(transfers).toEqual(pages)
  await button(popup, "Check latest revision").click()
  await expect(chapter).toContainText("A whistle sounds.")
  expect(downloads).toBe(1)
})
