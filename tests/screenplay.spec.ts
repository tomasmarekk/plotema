import { readFile } from "node:fs/promises"
import { expect, type Page, type Locator } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { test, button, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })
const dialog = (p: Page) => p.getByRole("dialog").last()
const menu = (p: Page, name: string) => p.getByRole("menuitem", { name, exact: true })
async function enter(page: Page, project: Project) {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action: "save", payload: { project } },
  })
  expect(response.status()).toBe(200)
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
}
async function capture(page: Page, name: string) {
  if (!process.env.PLOTEMA_PROOF_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/proof-" + name + ".png", animations: "disabled" })
}
async function choose(page: Page, root: Locator, name: string) {
  await root.click()
  await page.getByRole("option", { name, exact: true }).click()
}
async function file(page: Page, label: string) {
  await button(page, "File").click()
  await menu(page, label).click()
}
async function save(page: Page, label: string) {
  const event = page.waitForEvent("download")
  await button(dialog(page), label).click()
  const download = await event
  return readFile(await download.path())
}
test("issue production numbers, withhold contact details and print only selected script pages", async ({
  page,
  signIn,
}) => {
  test.setTimeout(80000)
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  const script = example()
  await enter(page, script)
  await file(page, "Screenplay setup")
  const modal = dialog(page)
  await modal.getByLabel("Start at", { exact: true }).fill("10")
  await button(modal, "Fill gaps").click()
  await modal.getByLabel("Scene number · 02").fill("10A")
  await modal.locator(".ss-scene").nth(1).getByText("Omitted", { exact: true }).click()
  await modal.locator(".ss-scene").nth(2).getByText("Start on new page", { exact: true }).click()
  await capture(page, "numbers")
  await modal.getByRole("tab", { name: "Title page" }).click()
  await modal.getByLabel("Credit", { exact: true }).fill("Written by")
  await modal.getByLabel("Authors", { exact: true }).fill("Alex North")
  await modal.getByLabel("Contact", { exact: true }).fill("Private contact")
  await modal.getByLabel("Draft date", { exact: true }).fill("Table read · May 18")
  await capture(page, "title")
  await button(modal, "Save").click()
  await expect(modal).toHaveCount(0)
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await expect(page.locator(".scene-link .ordinal").filter({ hasText: "#10A" }).first()).toBeVisible()
  await page.keyboard.press("Control+p")
  const paper = modal.locator(".proof-scroll svg.proof-paper")
  await expect(paper).toContainText("Alex North")
  await expect(paper).not.toContainText("Private contact")
  await modal.getByText("Include contact details", { exact: true }).click()
  await expect(paper).toContainText("Private contact")
  await modal.getByText("Include contact details", { exact: true }).click()
  await expect(paper).not.toContainText("Private contact")
  await choose(page, modal.getByRole("button", { name: /Paper size/ }), "A4")
  await expect(paper).toHaveAttribute("viewBox", "0 0 595.28 841.89")
  await capture(page, "cover")
  await button(modal, "Next page").click()
  await expect(paper).toContainText("10A")
  await expect(paper).toContainText("OMITTED")
  await expect(paper).not.toContainText(script.scenes[1].heading)
  await capture(page, "layout")
  await choose(page, modal.getByRole("button", { name: /Pages/ }), "Page range")
  const field = modal.getByLabel("Script pages", { exact: true })
  await field.fill("2, 1")
  await expect(button(modal, "Save PDF")).toBeDisabled()
  await field.fill("2")
  await expect(paper.locator('[data-kind="folio"]')).toHaveText("2.")
  await capture(page, "subset")
  const bytes = await save(page, "Save PDF")
  expect(bytes.subarray(0, 8).toString()).toBe("%PDF-1.7")
  expect(bytes.toString("latin1")).toContain("/Count 1 /Kids")
  expect(bytes.toString("latin1")).toContain("/St 2 >>")
  expect(bytes.toString("latin1")).not.toContain("/P (Title)")
  await page.emulateMedia({ media: "print" })
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")))
  await expect(page.locator(".proof-print svg")).toHaveCount(1)
  await expect(page.locator(".proof-print")).not.toContainText("Private contact")
  await expect(page.locator(".proof-print svg")).toBeVisible()
  await expect(page.locator(".studio")).toBeHidden()
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")))
  await page.emulateMedia({ media: "screen" })
  await button(modal, "Open scene in script").click()
  await expect(page.locator(".scene-title")).toHaveText(script.scenes[2].title)
  await page.keyboard.press("Control+p")
  await modal.locator(".proof-scenes").getByText(script.scenes[3].title, { exact: true }).click()
  await button(modal, "Open scene in script").click()
  await expect(page.locator(".scene-title")).toHaveText(script.scenes[3].title)
  await file(page, "Export")
  await choose(page, modal.getByRole("button", { name: /File format/ }), "Fountain (.fountain)")
  const text = (await save(page, "Export")).toString()
  expect(text).toContain("Alex North")
  expect(text).toContain("OMITTED #10A#")
  expect(text).not.toContain(script.scenes[1].heading)
  expect(text).not.toContain("Private contact")
})
test("manual paragraph breaks survive reopening and can be removed from the editor", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  page.setDefaultTimeout(7500)
  const project = example()
  await enter(page, project)
  await button(page, "More actions 3").click()
  await menu(page, "Insert page break").click()
  await expect(page.locator(".script-break")).toHaveText("Manual page break")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await file(page, "Page preview")
  const sheet = dialog(page).locator(".proof-paper")
  await expect(sheet).toContainText("THE LAST SIGNAL")
  await button(dialog(page), "Next page").click()
  await expect(sheet).toContainText("Fog swallows")
  await expect(sheet).not.toContainText("North Point, this is")
  await button(dialog(page), "Next page").click()
  await expect(sheet).toContainText("North Point, this is")
  await button(dialog(page), "Back").click()
  await file(page, "Projects")
  await button(page, project.title).click()
  await button(page, "More actions 3").click()
  await menu(page, "Remove page break").click()
  await expect(page.locator(".script-break")).toHaveCount(0)
})

test("page preview keeps the outline bounded and can locate an issued scene across batches", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  for (let n = 1; n <= 120; n++) {
    project.outline!.push({ type: "scene", id: "extra" + n })
    project.scenes.push({
      id: "extra" + n,
      title: "Bridge " + n,
      heading: "EXT. NORTH PIER " + n + " - NIGHT",
      productionNumber: "R" + n,
      status: "draft",
      notes: "",
      synopsis: "",
      choices: [],
      pageBreakBefore: true,
      blocks: [{ id: "extraLine" + n, kind: "action", speaker: "", text: "A delivery van turns." }],
    })
  }
  await enter(page, project)
  await file(page, "Page preview")
  const modal = dialog(page)
  const outline = modal.locator(".proof-scenes")
  await expect(outline.getByText("The Night Watch", { exact: true })).toBeVisible()
  expect(await outline.getByRole("button").count()).toBeLessThan(40)
  await button(modal, "Last page").click()
  await expect(outline.locator('[aria-current="page"]')).toContainText("Bridge 120")
  const search = outline.getByLabel("Find a scene, heading or number")
  await search.fill("#R97")
  await expect(outline.locator("button")).toHaveCount(1)
  await outline.getByText("Bridge 97", { exact: true }).click()
  await expect(modal.locator(".proof-paper")).toContainText("NORTH PIER 97")
  await search.fill("north pier 63")
  await outline.getByText("Bridge 63", { exact: true }).click()
  await search.clear()
  await expect(outline.locator('[aria-current="page"]')).toContainText("Bridge 63")
  await button(modal, "Open scene in script").click()
  await expect(page.locator(".scene-title")).toHaveText("Bridge 63")
})
