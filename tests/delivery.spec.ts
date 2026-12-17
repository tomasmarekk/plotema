import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { gunzipSync } from "node:zlib"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1540, height: 1010 },
})

async function invoke<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true })
async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await tab(page, "Delivery").click()
  await expect(page.locator(".dl-hash code")).toBeVisible()
  return saved
}

async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_DELIVERY_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/delivery-" + name + ".png", animations: "disabled" })
}
async function download(page: Page, name: string) {
  const request = page.waitForEvent("download")
  await button(page, name).click()
  return readFile(await (await request).path())
}

test("resolve a delivery issue, verify exported bytes and play a localized route", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const choice = project.scenes[0].choices[0]
  choice.translations = { FR: { text: "test label", status: "draft" } }
  const saved = await enter(page, project)
  const publish = button(page, "Download JSON")
  await button(page.locator(".dl-tags"), "FR").click()
  const issue = page.locator(".dl-issue").filter({ hasText: choice.label })
  await expect(issue).toContainText("Translation needs approval")
  await expect(publish).toBeDisabled()
  await expect(button(page, "Download HTML")).toBeDisabled()
  await shot(page, "strict")
  await button(issue, "Localize").click()
  const edit = page.getByRole("textbox", { name: "Translation", exact: true })
  await expect(edit).toHaveValue("test label")
  await edit.fill("Répondre à l’appel")
  await button(page.locator(".rs-status"), "Final").click()
  await shot(page, "localize")
  await tab(page, "Build").click()
  await expect(page.locator(".dl-coverage")).toContainText("fr")
  await expect(issue).toHaveCount(0)
  await expect(publish).toBeDisabled()
  await page.getByTitle("Fall back to source text").click()
  await expect(publish).toBeEnabled()
  await shot(page, "build")
  const digest = await page.locator(".dl-hash code").textContent()
  const data = await download(page, "Download JSON")
  expect(createHash("sha256").update(data).digest("hex")).toBe(digest)
  expect(data.toString()).not.toContain(project.scenes[0].notes)
  expect(data.toString()).not.toContain("Fog swallows")
  const pkg = JSON.parse(data.toString())
  expect(pkg.format).toBe("plotema-runtime-1")
  expect(pkg.translations.fr[choice.id]).toBe("Répondre à l’appel")
  const persisted = await invoke(page, "get", { id: saved.id })
  expect(persisted.scenes[0].choices[0].translations).toEqual({
    FR: { text: "Répondre à l’appel", status: "final" },
  })
  await button(page, "Run test").click()
  await button(page, "Répondre à l’appel").click()
  await expect(page.locator(".dl-transcript")).toContainText(project.scenes[1].title)
  await expect(page.locator(".dl-state[data-changed=true]")).not.toHaveCount(0)
  await button(page, "Continue").click()
  await expect(button(page, "Show Ida the page")).toBeDisabled()
  await shot(page, "play")
  await button(page, "Back").click()
  await expect(page.locator(".dl-transcript")).toContainText(project.scenes[1].title)
  await button(page, "Restart test").click()
  await expect(button(page, "Répondre à l’appel")).toBeEnabled()
})

test("reuse build settings, change entry scene and protect against invalid imports", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const saved = await enter(page, project)
  await button(page, "Entry scene").click()
  await page.getByRole("dialog").getByRole("textbox").fill("stairs")
  await page.locator(".dl-scenes button").filter({ hasText: "stairs" }).click()
  await page.getByTitle("Include action and directions").click()
  await expect(button(page, "Download JSON")).toBeEnabled()
  const options = await download(page, "Export build settings")
  expect(JSON.parse(options.toString())).toMatchObject({
    directions: true,
    startSceneId: "stairs",
    reachableOnly: true,
  })
  const scoped = JSON.parse((await download(page, "Download JSON")).toString())
  expect(scoped.scenes).toHaveLength(5)
  await button(page, "All scenes").click()
  await expect(button(page, "Download JSON")).toBeEnabled()
  const all = JSON.parse((await download(page, "Download JSON")).toString())
  expect(all.scenes).toHaveLength(project.scenes.length)
  expect(all.strings[saved.scenes[0].blocks[0].id]).toContain("Fog swallows")
  const file = page.locator(".dl-config input[type=file]")
  const load = (buffer: Buffer) =>
    file.setInputFiles({ name: "options.json", mimeType: "application/json", buffer })
  await load(options)
  await expect(button(page, "Connected scenes")).toHaveAttribute("aria-pressed", "true")
  await expect(button(page, "Download JSON")).toBeEnabled()
  expect(JSON.parse((await download(page, "Download JSON")).toString())).toEqual(scoped)
  await load(Buffer.from("{}"))
  await expect(page.getByRole("dialog")).toContainText("These settings are invalid")
  await page.keyboard.press("Escape")
  await expect(button(page, "Entry scene")).toContainText(project.scenes[3].title)
})

test("review approved choice text after a writer revises the source", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  const saved = await enter(page, project)
  await tab(page, "Localize").click()
  await button(page, "Add language").click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("textbox").fill("de")
  await button(modal, "Add").click()
  const first = project.scenes[0].choices[0]
  await page.getByRole("textbox", { name: "Find text, scene, speaker or ID" }).fill(first.id)
  await expect(page.locator(".rs-source")).toHaveText(first.label)
  await page.getByRole("textbox", { name: "Translation", exact: true }).fill("Anruf annehmen")
  await button(page.locator(".rs-status"), "Final").click()
  const status = async () =>
    (await invoke(page, "get", { id: saved.id })).scenes[0].choices[0].translations?.de?.status
  await expect.poll(status).toEqual("final")
  await tab(page, "Build").click()
  await button(page, "Run test").click()
  await button(page, "Edit choice · " + first.label).click()
  await modal.getByRole("textbox", { name: "Choice text" }).fill("Answer in a whisper")
  await button(modal, "Save").click()
  await expect.poll(status).toEqual("review")
  await page.reload()
  await button(page, project.title).click()
  await tab(page, "Delivery").click()
  await button(page.locator(".dl-tags"), "de").click()
  await expect(page.locator(".dl-issue").filter({ hasText: "Answer in a whisper" })).toContainText(
    "Translation needs approval",
  )
})

test("a single offline HTML file returns a verified route to the delivery inspector", async ({
  page,
  signIn,
  browser,
}, info) => {
  await signIn(page, "editor")
  const project = example()
  project.scenes[0].notes = "Internal-only note 3405"
  project.characters[0].description = "Internal-only profile 3405"
  const literal = "A </script> <em>signal</em> & a light."
  project.scenes[0].blocks[2].text = literal
  const saved = await enter(page, project)
  const digest = await page.locator(".dl-hash code").textContent()
  const html = await download(page, "Download HTML")
  const content = html.toString()
  expect(content.startsWith("<!doctype html>")).toBe(true)
  expect(content.includes("Internal-only")).toBe(false)
  expect(content.includes(literal)).toBe(false)
  const local = info.outputPath("story.html")
  await writeFile(local, html)
  const reader = await browser.newContext({
    offline: true,
    acceptDownloads: true,
    viewport: { width: 390, height: 780 },
  })
  const opened = await reader.newPage()
  const requests: string[] = []
  opened.on("request", (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url())
  })
  const errors: string[] = []
  opened.on("pageerror", (e) => errors.push(e.message.slice(0, 140)))
  try {
    await opened.goto(pathToFileURL(local).href)
    await expect(opened.locator("h1")).toHaveText("The Night Watch")
    await expect(opened.getByText(literal, { exact: true })).toBeVisible()
    expect(await opened.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await opened.keyboard.press("1")
    await expect(opened.locator("h1")).toHaveText("A Familiar Voice")
    await button(opened, "Continue").click()
    await expect(button(opened, "Ask Eli about the light")).toBeEnabled()
    await expect(button(opened, "Show Ida the page")).toHaveCount(0)
    const route = await download(opened, "Save route")
    const path = [saved.scenes[0].choices[0].id, saved.scenes[1].choices[0].id]
    expect(JSON.parse(route.toString())).toEqual({
      format: "plotema-playtest-1",
      sha256: digest,
      path,
      locale: "",
    })
    await button(opened, "Back").click()
    await button(opened, "Back").click()
    await button(opened, "Check the logbook").click()
    await button(opened, "Continue").click()
    await expect(button(opened, "Show Ida the page")).toBeEnabled()
    await expect(button(opened, "Ask Eli about the light")).toHaveCount(0)
    const file = { name: "route.json", mimeType: "application/json", buffer: route }
    await button(opened, "Settings").click()
    const chooser = opened.waitForEvent("filechooser")
    await opened.getByRole("menuitem", { name: "Load route", exact: true }).click()
    await (await chooser).setFiles(file)
    await expect(button(opened, "Ask Eli about the light")).toBeEnabled()
    await button(opened, "Keep the lamp burning").click()
    await expect(opened.locator(".end")).toContainText("Ending")
    expect(requests).toEqual([])
    expect(errors).toEqual([])

    await button(page, "Run test").click()
    const upload = page.locator(".dl-debug input[type=file]")
    await expect(button(page, "Load route")).toBeEnabled()
    await upload.setInputFiles(file)
    await expect(page.locator(".dl-transcript h2")).toHaveText(saved.scenes[3].title)
    await expect(button(page, "Show Ida the page")).toBeDisabled()
    const invalid = async (changes: object) =>
      upload.setInputFiles({
        ...file,
        buffer: Buffer.from(JSON.stringify({ ...JSON.parse(route.toString()), ...changes })),
      })
    await invalid({ sha256: "0".repeat(64) })
    await expect(page.locator(".dl-debug [role=alert]")).toContainText("different build")
    await invalid({ path: [path[1]] })
    await expect(page.locator(".dl-debug [role=alert]")).toContainText("Cannot read")
    await expect(button(page, "Ask Eli about the light")).toBeEnabled()
    await button(page, "Back").click()
    await expect(page.locator(".dl-transcript h2")).toHaveText("A Familiar Voice")
  } finally {
    await reader.close()
  }
})

test("offline reading supports translated choices, journal history, theme and the matching source archive", async ({
  page,
  signIn,
  browser,
}, info) => {
  await signIn(page, "editor")
  const project = example()
  project.objectives![0].published = true
  project.scenes[0].choices[0].translations = { fr: { text: "Répondre à l’appel", status: "final" } }
  await enter(page, project)
  await button(page.locator(".dl-tags"), "fr").click()
  await page.getByTitle("Fall back to source text").click()
  const local = info.outputPath("translated.html")
  await writeFile(local, await download(page, "Download HTML"))
  const ctx = await browser.newContext({ offline: true, viewport: { width: 360, height: 716 } })
  const reader = await ctx.newPage()
  try {
    await reader.goto(pathToFileURL(local).href)
    await button(reader, "Language").click()
    await reader.getByRole("menuitem", { name: /français/i }).click()
    await button(reader, "Répondre à l’appel").click()
    await expect(reader.locator("article")).toHaveAttribute("lang", "fr")
    await expect(reader.locator(".original").first()).toHaveText("Source text")
    await button(reader, "Journal").click()
    await expect(reader.locator("aside")).toContainText("Eli wants me to turn off the light")
    await reader.locator("aside").getByRole("button", { name: "Back · 1" }).click()
    await expect(button(reader, "Répondre à l’appel")).toBeVisible()
    await button(reader, "Settings").click()
    await reader.getByRole("menuitem", { name: "Light", exact: true }).click()
    await expect(reader.locator("html")).toHaveClass("light")
    await button(reader, "Settings").click()
    await reader.getByRole("menuitem", { name: "Larger text", exact: true }).click()
    await expect(reader.locator("article")).toHaveAttribute("data-large", "true")
    expect(await reader.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await button(reader, "Settings").click()
    const pending = reader.waitForEvent("download")
    await reader.getByRole("menuitem", { name: /Source code/ }).click()
    const source = await readFile(await (await pending).path())
    const archive = gunzipSync(source).toString("utf8")
    for (const path of [
      "crates/reader/src/lib.rs",
      "src/reader/main.tsx",
      "scripts/build-reader.mjs",
      "LICENSE",
      "NOTICES.txt",
    ])
      expect(archive.includes(path)).toBe(true)
    expect(archive.includes("Répondre à l’appel")).toBe(false)
    const bad = { format: "plotema-playtest-1", sha256: "wrong", locale: "", path: [] }
    await reader
      .locator("input")
      .setInputFiles({
        name: "bad.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(bad)),
      })
    await expect(reader.getByRole("alert")).toContainText("different build")
    await expect(button(reader, "Répondre à l’appel")).toBeEnabled()
  } finally {
    await ctx.close()
  }
})
