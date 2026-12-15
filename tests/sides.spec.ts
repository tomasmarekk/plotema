import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import type { Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1420, height: 910 },
})
const desk = (p: Page) => p.locator(".sd-desk")
const last = (p: Page) => p.getByRole("dialog").last()
const field = (p: Page, name: string) => desk(p).getByRole("textbox", { name })
const click = (p: Page, name: string) => button(desk(p), name).click()
const check = (page: Page, name: string) => desk(page).getByRole("checkbox", { name, exact: true })
async function submit(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function prepare(page: Page, viaPresence = false) {
  const project = example()
  project.scenes[0].notes = "Internal story notes"
  const saved = await submit(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  await button(page.locator(".cast-roster"), "Eli Ward").click()
  if (viaPresence) await button(page, "Character presence").click()
  await button(page, "Actor sides").click()
  await expect(desk(page).locator(".sd-person")).toHaveText("Eli Ward")
  return async () => expect(await submit(page, "get", { id: saved.id })).toEqual(saved)
}
const note = "Wait two beats before asking the question."
const name = "Monday callback"
async function select(page: Page) {
  await click(page, "Start here · 3")
  await click(page, "End here · 5")
  await click(page, "Add excerpt")
  await field(page, "Note for the performer").fill(note)
}

test("a trimmed scene has the same public cues, notes and boundaries in proof, PDF and editable text", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const unchanged = await prepare(page)
  const d = desk(page)
  const all = button(d, "Add whole scenes")
  await check(page, "Whole scene · 01 · The Night Watch").press("Space")
  await expect(all).toBeEnabled()
  await select(page)
  await expect(all).toBeDisabled()
  await click(page, "Preview sides")
  await field(page, "Public title").fill("Callback")
  await field(page, "Public role").fill("Radio operator")
  await field(page, "Recipient").fill("Studio C")
  const paper = d.locator(".proof-paper")
  await expect(paper).toContainText("FOR: Studio C")
  await expect(paper.locator('[data-kind="character"]')).toHaveText(["RADIO OPERATOR", "READER 1"])
  await expect(paper).toContainText("Eli?")
  await expect(paper).not.toContainText(
    /The Night Watch|LIGHTHOUSE|MARA VALE|ELI WARD|Fog swallows|wash of static|Internal story notes/,
  )
  await expect(paper.locator("rect").first()).toHaveAttribute("fill", "#FFE082")
  await click(page, "Plain text")
  const txt = last(page).locator("pre")
  await expect(txt).toContainText(note)
  await expect(txt).toContainText("READER 1\nEli?")
  const content = await txt.textContent()
  expect(content).not.toMatch(
    /The Night Watch|LIGHTHOUSE|MARA VALE|ELI WARD|Fog swallows|wash of static|Internal story notes/,
  )
  const textDownload = page.waitForEvent("download")
  await button(last(page), "Save .txt").click()
  const file = await textDownload
  expect(file.suggestedFilename()).toBe("Callback - Radio operator.txt")
  expect(await readFile(await file.path(), "utf8")).toBe(content)
  const pdfDownload = page.waitForEvent("download")
  await click(page, "Save PDF")
  const pdf = await pdfDownload
  expect(pdf.suggestedFilename()).toBe("Callback - Radio operator.pdf")
  expect((await readFile(await pdf.path())).subarray(0, 5).toString()).toBe("%PDF-")
  for (const name of ["Show other character names", "Include scene headings", "Highlight this role"]) {
    await check(page, name).press("Space")
  }
  await expect(paper).toContainText("LIGHTHOUSE")
  await expect(paper).toContainText("MARA VALE")
  await expect(paper.locator("rect")).toHaveCount(0)
  await click(page, "Script excerpts")
  await click(page, "Character")
  await button(last(page), "Mara Vale").click()
  await click(page, "Preview sides")
  await expect(field(page, "Recipient")).toHaveValue("")
  await expect(field(page, "Public role")).toHaveValue("")
  await expect(button(d, "Save PDF")).toBeDisabled()
  await expect(button(d, "Plain text")).toBeDisabled()
  await unchanged()
})

test("disjoint excerpts can be reordered, saved and deleted without changing the source", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const unchanged = await prepare(page, true)
  const d = desk(page)
  await select(page)
  await click(page, "Add another passage")
  await click(page, "End here · 4")
  await expect(button(d, "Add excerpt")).toBeDisabled()
  await click(page, "Excerpt · 7")
  await click(page, "Add excerpt")
  await click(page, "Move up · 2")
  await expect(d.locator(".sd-card").first()).toContainText("7–7")
  await click(page, "Preview sides")
  const paper = d.locator(".proof-paper")
  await expect(paper).toContainText("turn off the light")
  await expect(paper).not.toContainText("North Point")
  await d.locator(".sd-page-list button").nth(1).click()
  await expect(paper).toContainText("North Point")
  await click(page, "Script excerpts")
  await page.keyboard.press("Control+s")
  await last(page).getByRole("textbox", { name: "Internal draft name" }).fill(name)
  await button(last(page), "Save draft").click()
  await expect(d.locator(".sd-saved")).toBeVisible()
  await click(page, "Back")
  await button(page, "Actor sides").click()
  await click(page, "Drafts")
  await page.locator(".sd-drafts button").filter({ hasText: name }).click()
  await expect(d.locator(".sd-card")).toHaveCount(2)
  await expect(d.locator(".sd-card").last()).toContainText(note)
  await click(page, "More actions")
  await page.getByRole("menuitem", { name: "Delete draft" }).click()
  await button(last(page), "Delete draft").click()
  await expect(d.locator(".sd-card")).toHaveCount(0)
  await click(page, "Drafts")
  await expect(page.locator(".sd-drafts")).not.toContainText(name)
  await unchanged()
})

test("compact editing separates whole scenes from a partial range and protects unsaved work", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const unchanged = await prepare(page)
  await page.setViewportSize({ width: 390, height: 810 })
  const d = desk(page)
  await click(page, "Scenes")
  await field(page, "Filter scenes").fill("The Night Watch")
  await check(page, "Select all matches").press("Space")
  await expect(button(d, "Add whole scenes")).toBeEnabled()
  await click(page, "Script")
  await click(page, "Excerpt · 3")
  await click(page, "Scenes")
  await expect(button(d, "Add whole scenes")).toBeDisabled()
  await click(page, "Script")
  await click(page, "Add excerpt")
  await click(page, "Excerpts · 1")
  await expect(d.locator(".sd-card")).toContainText("3–3")
  await click(page, "Preview sides")
  await expect(d.locator(".proof-paper")).toContainText("Meridian")
  await click(page, "Settings")
  await field(page, "Public title").fill("Read through")
  await click(page, "Print preview")
  await expect(d.locator(".proof-paper")).toContainText("Read through")
  expect(await d.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await click(page, "Back")
  await click(page, "Back")
  await button(last(page), "Cancel").click()
  await expect(d.locator(".sd-paragraph[data-here=true]")).toHaveCount(1)
  await click(page, "Back")
  await button(last(page), "Discard").click()
  await expect(d).toBeHidden()
  await unchanged()
})
