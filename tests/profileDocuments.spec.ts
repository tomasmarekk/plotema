import { readFile } from "node:fs/promises"
import { expect, type Locator, type Page } from "@playwright/test"
import { makeProject, type Asset, type Project } from "../src/model"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({ managed: true, trace: "off", screenshot: "off", video: "off" })

async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
const notes = {
  name: "Dialogue notes.txt",
  mimeType: "text/plain",
  buffer: Buffer.from("\uFEFFArrival\r\n東京\tصوت\n<em>Character detail</em>"),
}
async function setup(page: Page) {
  const project = makeProject("The gathering", "Late train")
  project.outline = [{ type: "scene", id: project.scenes[0].id }]
  project.scenes[0].blocks[0].text = "The platform fills with steam."
  project.characters = [{ id: "lee", name: "Lee Moss", description: "", color: "#556644", profile: {} }]
  const saved = await request(page, "save", { project })
  const pdf = await request<string>(page, "screenplayPdf", {
    project: saved,
    paper: "letter",
    includeTitle: false,
    showNumbers: true,
  })
  const script = { name: "Reading copy.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf, "base64") }
  const profile = await open(page, saved.title, false)
  return { profile, script, id: saved.id, title: saved.title }
}
async function open(page: Page, title: string, paged: boolean) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  if (paged) {
    await button(page.locator(".pg-head"), "Characters").click()
    const profile = page.locator(".sk-catalog")
    await expect(profile.locator(".sk-identity")).toContainText("Lee Moss")
    await profile.getByRole("tab", { name: "Assets", exact: true }).click()
    return profile
  }
  await page.locator(".workbench-bar").getByRole("tab", { name: "Characters", exact: true }).click()
  await expect(page.locator(".cast-name")).toHaveValue("Lee Moss")
  return page.locator(".cast-sheet")
}
async function upload(page: Page, profile: Locator, files: (typeof notes)[]) {
  await button(profile, "Add files").click()
  const form = page.getByRole("dialog", { name: "Add files", exact: true })
  await form.getByLabel("Choose file").setInputFiles(files)
  await button(form, "Add · " + files.length).click()
  return form
}
async function read(page: Page, profile: Locator, file: typeof notes) {
  const pending = page.waitForEvent("download")
  await button(profile, "Download document · " + file.name).click()
  const receipt = await pending
  expect(receipt.suggestedFilename()).toBe(file.name)
  expect((await readFile(await receipt.path())).equals(file.buffer)).toBe(true)
}

test("attach, retrieve and detach profile documents across growth without changing the original files", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(110000)
  await signIn(page, "editor")
  const { id, title, profile, script } = await setup(page)
  let reads = 0
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.postDataJSON().action === "getAsset") reads++
  })
  await expect(await upload(page, profile, [script, notes])).toHaveCount(0)
  await expect(profile.locator(".asset-entry")).toHaveCount(2)
  await expect(
    profile.locator(".asset-entry audio,.asset-entry img,.asset-entry iframe,.asset-entry object"),
  ).toHaveCount(0)
  expect(reads).toBe(0)
  await read(page, profile, notes)
  await read(page, profile, script)
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const book = await request(page, "get", { id })
  const [pdf, text] = book.assets!
  expect(book.characters[0].profile?.assetIds).toEqual([pdf.id, text.id])
  expect(book.characters[0].profile?.portrait).toBeFalsy()
  await page.reload()
  const notesCleanup = growCastProject(book)
  const grown = await request(page, "expandScript", { id, revision: book.revision, project: book })
  await page.reload()
  const cast = await open(page, title, true)
  await read(page, cast, script)
  await cast.getByRole("tab", { name: "Voice", exact: true }).click()
  await expect(cast.getByText("Voice references · 0", { exact: true })).toBeVisible()
  await cast.getByRole("tab", { name: "Assets", exact: true }).click()
  await expect(cast.locator(".asset-entry").last()).toContainText(notes.buffer.length + " B")
  await expect(cast.getByText("Images, audio and documents", { exact: true })).toBeVisible()
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 860 })
    const entry = cast.locator(".asset-entry").last()
    await entry.scrollIntoViewIfNeeded()
    await expect(button(entry, "Download document · " + notes.name)).toBeInViewport({ ratio: 1 })
    await expect(button(entry, "Detach · " + notes.name)).toBeInViewport({ ratio: 1 })
    expect(await entry.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/documents-" + width + "-" + browserName + ".png",
        animations: "disabled",
      })
  }
  await page.setViewportSize({ width: 1440, height: 860 })
  await button(cast, "Detach · " + notes.name).click()
  await button(cast.locator(".sk-footer"), "Save").click()
  const revision = grown.revision + 1
  await expect(cast.locator(".sk-identity")).toContainText("Revision " + revision)
  const docList = await request<{ rows: (Asset & { usage: number })[] }>(page, "scriptAssets", {
    id,
    revision,
    filter: "document",
  })
  expect(docList.rows.map((a) => [a.id, a.usage])).toEqual([
    [pdf.id, 1],
    [text.id, 0],
  ])
  await button(cast.locator(".sk-footer"), "Close").click()
  await button(page.locator(".pg-head"), "Assets").click()
  const media = page.locator(".pg-media-dialog")
  await media.locator(".ar-kind").first().click()
  await page.getByRole("menuitem", { name: "Documents", exact: true }).click()
  await media.locator(".ar-file").filter({ hasText: notes.name }).click()
  await read(page, media, notes)
  await button(media.locator(".pg-media-bar"), "Close").click()
  await request(page, "saveScriptCards", { id, revision, notes: notesCleanup })
  const full = await request(page, "compactScript", { id, revision: revision + 1 })
  expect(full.id).toBe(id)
  expect(full.characters[0].profile?.assetIds).toEqual([pdf.id])
  expect(full.assets).toEqual(book.assets)
  await page.reload()
  const again = await open(page, title, false)
  await read(page, again, script)
  await expect(again.locator(".asset-entry")).toHaveCount(1)
  await button(again, "Choose from library").click()
  const library = page.getByRole("dialog", { name: "Choose from library", exact: true })
  await library.getByRole("button", { name: /Dialogue notes\.txt/ }).click()
  await read(page, again, notes)
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const restored = await request(page, "get", { id })
  expect(restored.assets).toEqual(book.assets)
  expect(restored.characters[0].profile?.assetIds).toEqual([pdf.id, text.id])
})

test("document batches and portable imports validate every file before any upload", async ({
  page,
  signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const { profile, script } = await setup(page)
  let uploads = 0
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.postDataJSON().action === "putAsset") uploads++
  })
  const form = await upload(page, profile, [script, { ...notes, buffer: Buffer.from([0xff, 0x01]) }])
  await expect(form.getByRole("alert")).toBeVisible()
  expect(uploads).toBe(0)
  await form.getByLabel("Choose file").setInputFiles([script, notes])
  await button(form, "Add · 2").click()
  await expect(form).toHaveCount(0)
  await expect(page.locator(".save-state")).toHaveText("Saved")
  expect(uploads).toBe(2)
  await button(page, "Export").click()
  const dialog = page.getByRole("dialog").last()
  const downloading = page.waitForEvent("download")
  await button(dialog, "Export").click()
  const file = await downloading
  const buffer = await readFile(await file.path())
  const bundle = JSON.parse(buffer.toString())
  expect(bundle.format).toBe("plotema-1")
  const [pdf, text] = bundle.project.assets
  expect(bundle.media[pdf.hash].base64).toBe(script.buffer.toString("base64"))
  expect(bundle.media[text.hash].base64).toBe(notes.buffer.toString("base64"))
  await page.getByRole("button", { name: /^Projects · .+/ }).click()
  await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
  await button(page, "Import").click()
  uploads = 0
  const bad = Buffer.from(notes.buffer)
  bad[bad.length - 1] = 0
  bundle.media[text.hash].base64 = bad.toString("base64")
  async function importFile(buffer: Buffer) {
    await dialog
      .locator("input[type=file]")
      .setInputFiles({ name: file.suggestedFilename(), mimeType: "application/json", buffer })
    await button(dialog, "Import").click()
  }
  await importFile(Buffer.from(JSON.stringify(bundle)))
  await expect(dialog.getByRole("alert")).toBeVisible()
  expect(uploads).toBe(0)
  await importFile(buffer)
  await expect(dialog).toHaveCount(0)
  expect(uploads).toBe(2)
  await page.locator(".workbench-bar").getByRole("tab", { name: "Characters", exact: true }).click()
  await read(page, page.locator(".cast-sheet"), notes)
  await read(page, page.locator(".cast-sheet"), script)
})

test("paged document retrieval respects revoked access and a stale detach preserves the saved link", async ({
  page,
  browser,
  signIn,
}) => {
  test.setTimeout(80000)
  await signIn(page, "editor")
  const project = makeProject("Briefing room", "The gate")
  project.characters = [{ id: "lee", name: "Lee Moss", description: "", color: "#556644", profile: {} }]
  const { id, title } = project
  await request(page, "createPagedScript", { project })
  const cast = await open(page, title, true)
  const footer = cast.locator(".sk-footer")
  await expect(await upload(page, cast, [notes])).toHaveCount(0)
  await button(footer, "Save").press("Enter")
  await expect(cast.locator(".sk-identity")).toContainText("Revision 2")
  const snapshot = async (revision: number) =>
    request<{ rows: (Asset & { usage: number })[] }>(page, "scriptAssets", {
      id,
      revision,
      filter: "document",
    })
  const [doc] = (await snapshot(2)).rows
  expect(doc.usage).toBe(1)
  async function access(edit: boolean) {
    const { version } = await request<{ version: number }>(page, "projectAccess", { id })
    await request(page, "updateProjectAccess", {
      id,
      version,
      owner: users.editor.username,
      members: edit ? [{ username: users.successor.username, access: "editor" }] : [],
    })
  }
  await access(true)
  const peer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    const sheet = await open(peer, title, true)
    await read(peer, sheet, notes)
    await access(false)
    const denial = peer.waitForResponse(
      (r) => r.url().endsWith("/api/call") && r.request().postDataJSON().action === "getAsset",
    )
    const downloads: string[] = []
    peer.on("download", (file) => downloads.push(file.suggestedFilename()))
    await button(sheet, "Download document · " + notes.name).press("Enter")
    expect((await denial).status()).toBe(404)
    await expect(sheet.locator(".document-download").getByRole("alert")).toBeVisible()
    expect(downloads).toEqual([])
  } finally {
    await peer.close()
  }
  await page.bringToFront()
  await button(cast, "Detach · " + notes.name).press("Enter")
  await button(footer, "Cancel").click()
  await button(page.getByRole("dialog").last(), "Cancel").click()
  await expect(button(footer, "Save")).toBeEnabled()
  expect((await snapshot(2)).rows[0].usage).toBe(1)
  await request(page, "saveScriptAsset", {
    id,
    revision: 2,
    assetId: doc.id,
    name: doc.name,
    description: "Newer revision",
  })
  await button(footer, "Save").click()
  await expect(cast.locator(".sk-alert")).toBeVisible()
  expect((await snapshot(3)).rows[0].usage).toBe(1)
  const download = page.waitForEvent("download")
  await button(cast.locator(".sk-alert"), "Export").click()
  const draft = JSON.parse(await readFile(await (await download).path(), "utf8"))
  expect(draft.fields.profile.assetIds).toEqual([])
  expect(JSON.stringify(draft)).not.toContain(notes.buffer.toString("base64"))
  await page.reload()
  await read(page, await open(page, title, true), notes)
})
