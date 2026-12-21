import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import { growCastProject } from "./castGrowth"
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
test("catch up a speaking role across releases and print only its current replacement sheets", async ({
  page,
  signIn,
}) => {
  test.setTimeout(80000)
  page.setDefaultTimeout(9500)
  await signIn(page, "editor")
  const script = example()
  script.scenes.slice(1).forEach((scene) => {
    scene.pageBreakBefore = true
  })
  let saved = await call(page, "save", { project: script })
  const { id } = saved
  const issue = (n: number, name: string, color: string) =>
    call<Edition>(page, "editionCreate", {
      id,
      revision: saved.revision,
      latest: n - 1,
      base: n === 1 ? null : n - 1,
      name,
      color,
      date: "2026-03-1" + n,
      paper: "letter",
      includeTitle: true,
      showNumbers: true,
    })
  await issue(1, "Table read", "white")
  saved.scenes[0].blocks[4].text = "Did you call from the reef?"
  saved.scenes[1].blocks[0].speaker = "ida"
  saved = await call(page, "save", { project: saved })
  await issue(2, "First revisions", "blue")
  saved.scenes[3].blocks[2].text = "How many years have you been answering him?"
  saved = await call(page, "save", { project: saved })
  await issue(3, "Shooting draft", "pink")
  await enter(page, saved)
  await archive(page)
  const form = modal(page)
  const pick = async (name: RegExp, option: RegExp) => {
    await form.getByRole("button", { name }).click()
    await page.getByRole("option", { name: option }).click()
  }
  await pick(/Selected pages/, /By page label/)
  await form.getByLabel("Page labels", { exact: true }).fill("5")
  await button(form, "Replacement pages").click()
  await expect(form.locator(".ep-list nav > button")).toHaveCount(1)
  await pick(/Recipient.s copy/, /Table read/)
  await expect(form.locator(".ep-list nav > button")).toHaveCount(3)
  await pick(/Pages needed/, /Speaking roles/)
  await expect(button(form, "Save selected PDF")).toBeDisabled()
  await expect(button(form, "Change list CSV")).toBeDisabled()
  await form.locator(".world-search label").click()
  const lookup = form.locator(".world-search input")
  await expect(lookup).toBeFocused()
  await lookup.fill("Mara")
  await expect(form.locator(".ep-choices").getByRole("checkbox")).toHaveCount(1)
  await form.getByText("Mara Vale", { exact: true }).click()
  await expect(form.locator(".ep-withdraw-icon")).toBeVisible()
  await expect(button(form, "Save selected PDF")).toHaveText("Save selected PDF2")
  await button(form, "Page 1 · Replace").click()
  if (!(await form.locator(".ed-old").count())) await button(form, "Compare pages").click()
  await expect(form.locator(".ed-old svg")).toContainText("Eli?")
  await expect(form.locator(".ed-new svg")).toContainText("Did you call")
  await button(form, "Page 2 · Withdraw").click()
  await expect(form.locator(".ed-old svg")).toContainText("What did you leave")
  await expect(form.locator(".ed-new")).toHaveCount(0)
  await expect(form.locator(".ep-withdraw")).toContainText("No replacement will print")
  await form.getByText(/Show retained pages/).click()
  await expect(button(form, "Page 6 · Keep")).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")))
  const printed = page.locator(".proof-print svg")
  await expect(printed).toHaveCount(2)
  await expect(printed.first()).toHaveAttribute("aria-label", "Page 1")
  await expect(printed.last()).toHaveAttribute("aria-label", "Page 4")
  await expect(printed.first()).toContainText("Did you call")
  await expect(printed.last()).toContainText("How many years")
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")))
  const pdf = await save(page)
  expect(pdf).toEqual(
    Buffer.from(await call<string>(page, "editionPdf", { id, seq: 3, pages: [1, 4] }), "base64"),
  )
  const pending = page.waitForEvent("download")
  await button(form, "Change list CSV").click()
  const csv = await readFile(await (await pending).path(), "utf8")
  expect(csv).toContain('"withdraw","2","1","3"')
  expect(csv).toContain('"keep","6","1","3"')
  expect(csv).not.toContain("Mara")
  await lookup.fill("")
  await form.getByText("Ida Finch", { exact: true }).click()
  await expect(button(form, "Page 2 · Replace")).toBeVisible()
  await form.getByText("Mara Vale", { exact: true }).click()
  await expect(button(form, "Page 2 · Insert")).toBeVisible()
  await pick(/Pages needed/, /^Scenes$/)
  await expect(button(form, "Save selected PDF")).toBeDisabled()
  await form.getByText(/The Night Watch/).click()
  await expect(button(form, "Page 1 · Replace")).toBeVisible()
  await pick(/Recipient.s copy/, /^First copy$/)
  await expect(button(form, "Save selected PDF")).toBeDisabled()
  await form.getByText(/The Night Watch/).click()
  await expect(button(form, "Page 1 · Insert")).toBeVisible()
  await button(form, "Back").click()
  await expect(form.getByLabel("Page labels", { exact: true })).toHaveValue("5")
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")))
  await expect(printed).toHaveCount(1)
  await expect(printed.first()).toHaveAttribute("aria-label", "Page 5")
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")))
  expect(await call(page, "get", { id })).toEqual(saved)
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

async function screenplay(page: Page, grow: boolean) {
  const script = makeProject("Night Service", "Switchboard")
  const [office] = script.scenes
  script.titlePage = { authors: "T. Reed", contact: "Private number" }
  office.heading = "INT. SWITCHBOARD - NIGHT"
  office.blocks = [makeBlock("action", "The last light goes out.")]
  const platform = makeScene("Platform")
  platform.heading = "EXT. PLATFORM - DAWN"
  platform.pageBreakBefore = true
  platform.blocks = [makeBlock("action", "A train arrives.")]
  script.scenes.push(platform)
  script.outline = script.scenes.map(({ id }) => ({ type: "scene" as const, id }))
  const saved = await call(page, "save", { project: script })
  const { id } = saved
  const white = await call<Edition>(page, "editionCreate", {
    id, revision: 1, latest: 0, base: null, name: "Table read", color: "white",
    date: "2026-03-16", paper: "letter", includeTitle: true, showNumbers: true,
  })
  const original = await call<string>(page, "editionPdf", { id, seq: 1 })
  saved.scenes[0].blocks[0].text = Array.from({ length: 60 }, (_, i) => "Line " + (i + 1) + ".").join("\n")
  const notes = grow ? growCastProject(saved) : []
  await call(page, "expandScript", { id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, script.title).click()
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  return { id, notes, original, white, office }
}

test("paged editions retain page locks, reprints and inserts across growth and return", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page, "editor")
  const { id, white, original, notes } = await screenplay(page, true)
  const actions: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action.startsWith("edition") || action === "scriptEditionCover") expect(payload.project).toBeUndefined()
    await route.continue()
  })
  await archive(page)
  const form = modal(page)
  await expect(form.locator(".ed-new svg")).toContainText("T. Reed")
  expect((await save(page)).toString("base64")).toBe(original)
  await prepare(page, "Second unit")
  await button(form, "Edition preview").click()
  await expect(form.locator(".ed-new svg")).toContainText("BLUE")
  await expect(form).not.toContainText("Private number")
  await button(form, "Compare pages").click()
  await expect(form.locator(".ed-old svg")).toContainText("The last light goes out.")
  await expect(form.locator(".ed-new svg")).toContainText("Line 1.")
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ animations: "disabled", path: out + "/locks-" + browserName + ".png" })
  await button(form, "Next page").click()
  await expect(form.locator(".ed-new svg")).toContainText("1A.")
  await release(page)
  const blue = await call<Edition>(page, "editionRead", { id, seq: 2 })
  expect(blue.summary).toMatchObject({ revision: 2, base: 1, color: "blue" })
  expect(blue.layout.pages.slice(0, 4).map((p) => p.label)).toEqual(["Title", "1", "1A", "2"])
  expect(blue.changes[0].issued).toBe(1)
  await form.getByRole("button", { name: /Selected pages/ }).click()
  await page.getByRole("option", { name: "By page label", exact: true }).click()
  await form.getByLabel("Page labels", { exact: true }).fill("1A")
  const inserted = await save(page)
  expect(inserted.toString("latin1")).toContain("/Count 1 /Kids")
  await button(form, "Replacement pages").click()
  await expect(button(form, "Page 1A · Insert")).toBeVisible()
  await button(form, "Back").click()
  await button(form, "Back").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  expect(actions).toContain("scriptEditionCover")
  expect(actions.filter((action) => ["get", "save", "openProject", "scriptSetup"].includes(action))).toEqual([])
  await call(page, "saveScriptCards", { id, revision: 2, notes })
  const full = await call(page, "compactScript", { id, revision: 3 })
  expect(full.id).toBe(id)
  expect(full.titlePage?.contact).toBe("Private number")
  expect(await call(page, "editionRead", { id, seq: 1 })).toEqual(white)
  expect(await call(page, "editionRead", { id, seq: 2 })).toEqual(blue)
  expect(await call(page, "editionPdf", { id, seq: 2, pages: [2] })).toBe(inserted.toString("base64"))
})

test("paged editions reject an obsolete proof and reload the reader without issuing it", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { id, office } = await screenplay(page, false)
  await archive(page)
  await prepare(page, "Cancelled draft")
  const form = modal(page)
  await button(form, "Edition preview").click()
  await expect(button(form, "Issue edition")).toBeEnabled()
  await call(page, "saveScriptCards", {
    id, revision: 2, notes: [{ id: office.id, before: office.notes, after: "New private note" }],
  })
  await button(form, "Issue edition").click()
  await button(page.getByRole("dialog", { name: "Issue edition", exact: true }), "Issue edition").click()
  await expect(form.getByRole("alert")).toContainText("script or edition list has changed")
  await expect(button(form, "Issue edition")).toBeDisabled()
  await button(form, "Back").click()
  await button(form, "Back").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  expect(await call(page, "editionList", { id })).toHaveLength(1)
})
