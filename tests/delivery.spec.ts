import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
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
