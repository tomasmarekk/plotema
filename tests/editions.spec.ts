import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import type { Edition, EditionSummary } from "../src/editions"
import { test, button, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })
const modal = (p: Page) => p.getByRole("dialog").last()
async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
async function capture(page: Page, name: string) {
  if (!process.env.PLOTEMA_EDITION_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/editions-" + name + ".png", animations: "disabled" })
}
async function enter(page: Page, project: Project) {
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
}
async function archive(page: Page) {
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Script editions", exact: true }).click()
  await expect(button(modal(page), "New edition")).toBeEnabled()
}
async function prepare(page: Page, name: string) {
  await button(modal(page), "New edition").click()
  await modal(page).getByLabel("Edition name", { exact: true }).fill(name)
  await modal(page).getByLabel("Issue date", { exact: true }).fill("2026-03-19")
}
async function release(page: Page) {
  await button(modal(page), "Issue edition").click()
  await expect(page.getByRole("dialog", { name: "Issue edition", exact: true })).toBeVisible()
  await button(modal(page), "Issue edition").click()
  await expect(button(modal(page), "Save selected PDF")).toBeEnabled()
}
async function save(page: Page) {
  const pending = page.waitForEvent("download")
  await button(modal(page), "Save selected PDF").click()
  return readFile(await (await pending).path())
}
test("issue a white script, compare a blue revision, print one insert and reprint the unchanged original", async ({
  page,
  signIn,
}) => {
  test.setTimeout(80000)
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  const script = example()
  script.titlePage = { authors: "A. Writer", contact: "Do not print" }
  script.scenes[1].pageBreakBefore = true
  const { id } = await call(page, "save", { project: script })
  await enter(page, script)
  await archive(page)
  await prepare(page, "Table read")
  await capture(page, "setup")
  await button(modal(page), "Edition preview").click()
  await expect(modal(page).locator(".ed-new svg")).toContainText("A. Writer")
  await expect(modal(page).locator(".ed-new svg")).not.toContainText("Do not print")
  await expect(modal(page).locator(".ed-new svg")).toContainText("WHITE")
  expect(await call(page, "editionList", { id })).toEqual([])
  await release(page)
  const original = await save(page)
  await button(modal(page), "Back").click()
  const text = page.locator("#b-" + script.scenes[0].blocks[0].id)
  await text.fill(
    Array.from({ length: 58 }, (_, i) => "The north light flashes again. Beat " + (i + 1) + ".").join("\n"),
  )
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await archive(page)
  await prepare(page, "Lighting changes")
  await capture(page, "locks")
  await button(modal(page), "Edition preview").click()
  const form = modal(page)
  await expect(form.locator(".ed-new svg")).toContainText("BLUE")
  await expect(form.locator(".ed-new [data-kind=mark]").first()).toBeVisible()
  await button(form, "Compare pages").click()
  await expect(form.locator(".ed-old svg")).toContainText("Fog swallows")
  await expect(form.locator(".ed-new svg")).toContainText("Beat 1.")
  await capture(page, "compare")
  await button(form, "Next page").click()
  await expect(form.locator(".ed-new svg")).toContainText("1A.")
  await expect(form.locator(".ed-old")).toContainText("No previous page")
  await release(page)
  const all = await call<EditionSummary[]>(page, "editionList", { id })
  expect(all.map((s) => s.seq)).toEqual([2, 1])
  expect(all[0]).toMatchObject({ name: "Lighting changes", changed: 2, base: 1 })
  const detail = await call<Edition>(page, "editionRead", { id, seq: 2 })
  expect(detail.layout.pages.map((p) => p.label).slice(0, 4)).toEqual(["Title", "1", "1A", "2"])
  expect(detail.changes.slice(0, 4).map((c) => c.kind)).toEqual([
    "unchanged",
    "revised",
    "inserted",
    "unchanged",
  ])
  await form
    .locator(".ed-page-list")
    .getByRole("button", { name: /^Page 1A ·/ })
    .click()
  await capture(page, "archive")
  await form.getByRole("button", { name: /Selected pages/ }).click()
  await page.getByRole("option", { name: "By page label", exact: true }).click()
  const field = form.getByLabel("Page labels", { exact: true })
  await field.fill("2-1A")
  await expect(button(form, "Save selected PDF")).toBeDisabled()
  await field.fill("1A")
  const extracted = (await save(page)).toString("latin1")
  expect(extracted).toContain("/Count 1 /Kids")
  expect(extracted).toContain("/P <FEFF00310041>")
  const pending = page.waitForEvent("download")
  await button(form, "Page list CSV").click()
  const csv = await readFile(await (await pending).path(), "utf8")
  expect(csv.trim().split(/\r?\n/)).toHaveLength(2)
  expect(csv).toContain('"1A"')
  expect(csv).not.toContain("The Night Watch")
  expect(csv).not.toContain("Do not print")
  await button(form, "#1 · Table read").click()
  await expect(form.locator(".ed-new svg")).toContainText("WHITE")
  expect(await save(page)).toEqual(original)
  await button(form, "New edition").click()
  await button(modal(page), "Edition preview").click()
  await expect(button(modal(page), "Issue edition")).toBeDisabled()
  await expect(modal(page).getByRole("status")).toContainText("printed script is unchanged")
})
test("a stale edition preview cannot freeze another writer's work", async ({ page, signIn }) => {
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  const project = await call(page, "save", { project: example() })
  await enter(page, project)
  await archive(page)
  await prepare(page, "Shooting draft")
  await button(modal(page), "Edition preview").click()
  await expect(button(modal(page), "Issue edition")).toBeEnabled()
  project.scenes[0].blocks[0].text = "Changed in another window."
  await call(page, "save", { project })
  await button(modal(page), "Issue edition").click()
  await button(page.getByRole("dialog", { name: "Issue edition", exact: true }), "Issue edition").click()
  await expect(modal(page).getByRole("alert")).toContainText("script or edition list has changed")
  expect(await call(page, "editionList", { id: project.id })).toEqual([])
})
