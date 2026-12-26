import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import { makeScene, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1540, height: 1010 },
})

async function invoke(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}
const detail = (page: Page) => page.locator(".btc-detail")
const table = (page: Page) => page.locator(".btc-table")
const panel = (page: Page) => page.locator(".btc")
async function enter(page: Page, project = example()) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Storylines", exact: true }).click()
  await button(page, "Beat coverage").click()
  await expect(detail(page)).toBeVisible()
  return saved
}
async function capture(page: Page, name: string) {
  if (!process.env.PLOTEMA_BEAT_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_BEAT_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

test("inspect a missed reveal, compare two paths to the same ending and write at the fork", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const saved = await enter(page)
  const pick = table(page).getByRole("button", { name: /The bus fare · .*First Light · Sometimes/ })
  await pick.click()
  await expect(button(detail(page), "With this beat")).toBeVisible()
  await expect(detail(page)).toContainText("Answer the call")
  await expect(detail(page)).toContainText("First difference")
  await expect(detail(page)).toContainText("First Light")
  await capture(page, "with")
  await button(detail(page), "Without this beat").click()
  await expect(detail(page)).toContainText("Check the logbook")
  await expect(detail(page)).not.toContainText("Answer the call")
  await capture(page, "without")
  await button(detail(page), "Play").click()
  await expect(page.locator(".player")).toContainText("First Light")
  await button(page.locator(".player"), "Back to beat coverage").click()
  await expect(button(detail(page), "Without this beat")).toHaveAttribute("aria-pressed", "true")
  await expect(pick).toHaveAttribute("aria-pressed", "true")
  await button(detail(page), "Edit path in script").click()
  await expect(page.locator(".flow-index")).toHaveText("1 / 4")
  await expect(
    page.getByRole("article", { name: "The Night Watch", exact: true }).locator(".scene-title"),
  ).toHaveText("The Night Watch")
  expect((await invoke(page, "get", { id: saved.id })).revision).toEqual(saved.revision)
})

test("filter columns and export every matching beat without editorial text", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = example()
  const story = p.storylines![0]
  const extra = makeScene("An impossible return")
  p.scenes.push(extra)
  p.outline!.push({ type: "scene", id: extra.id })
  for (let i = 0; i < 83; i++)
    story.beats.push({
      id: "cover" + i,
      title: "Revelation " + i,
      description: "Editorial only",
      status: "draft",
      sceneId: "answer",
    })
  await enter(page, p)
  const top = panel(page)
  const input = top.getByRole("searchbox")
  await input.fill("Revelation")
  await expect(table(page).locator("tbody tr")).toHaveCount(40)
  await button(table(page).locator(".table__footer"), "Continue").click()
  await expect(table(page).locator("tbody")).toContainText("Revelation 40")
  const file = page.waitForEvent("download")
  await button(top, "Export filtered results (CSV)").click()
  const text = await readFile(await (await file).path(), "utf8")
  expect(text.trim().split("\r\n")).toHaveLength(84)
  expect(text).toContain("Revelation 82")
  expect(text).not.toContain("Editorial only")
  expect(text).toContain("First Light [dawn]")
  await input.fill("")
  const end = top.getByRole("combobox", { name: "Ending B" })
  await end.fill("impossible")
  await page.getByRole("option", { name: /impossible return/ }).click()
  await expect(detail(page)).toContainText("No playable path reaches this ending")
  await expect(button(detail(page), "Play")).toHaveCount(0)
  await expect(table(page).locator("thead")).toContainText("An impossible return")
  await button(top, "Filter by ending").click()
  await page.getByRole("menuitem", { name: "All endings" }).click()
  await expect(button(detail(page), "Play")).toBeVisible()
  await top.getByRole("combobox", { name: "Storyline", exact: true }).fill("siblings")
  await page.getByRole("option", { name: /debt between/ }).click()
  await expect(table(page).locator("tbody tr")).toHaveCount(4)
  await top
    .locator(".btc-filters")
    .getByRole("button", { name: /Sometimes/ })
    .click()
  await expect(table(page).locator("tbody tr")).toHaveCount(2)
  await capture(page, "filtered")
})

test("recompute a changed beat in place, undo and open its source", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await enter(page)
  const target = table(page).getByRole("button", { name: /Landfall · .*First Light · Never/ })
  await target.click()
  await expect(detail(page)).toContainText("Without this beat")
  await button(detail(page), "Edit beat").click()
  const form = page.getByRole("dialog", { name: "Edit beat" })
  await form.getByLabel("Title", { exact: true }).fill("A crossing")
  await form.getByRole("combobox", { name: "Linked scene", exact: true }).fill("First Light")
  await page.getByRole("option", { name: /First Light/ }).click()
  await button(form, "Save").click()
  await expect(
    table(page).getByRole("button", { name: /A crossing · .*First Light · Always/ }),
  ).toHaveAttribute("aria-pressed", "true")
  await expect(detail(page)).toContainText("With this beat")
  await page.keyboard.press("Control+z")
  await expect(target).toHaveAttribute("aria-pressed", "true")
  await button(detail(page), "Show in script · Black Water").click()
  await expect(page.locator(".scene-title")).toHaveText("Black Water")
})

test("handle a loose beat, a narrow light window and a language change", async ({ page, signIn }) => {
  await page.addInitScript(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
  await signIn(page, "editor")
  const p = example()
  p.storylines![1].beats.push({ id: "draft", title: "Unanswered", description: "", status: "draft" })
  await enter(page, p)
  await table(page).getByRole("button", { name: "Unanswered · All endings · Unplaced" }).click()
  await expect(detail(page)).toContainText("Link this beat to a scene")
  await expect(button(detail(page), "Play")).toHaveCount(0)
  await table(page)
    .getByRole("button", { name: /The bus fare · .*First Light · Sometimes/ })
    .click()
  await expect(button(detail(page), "Play")).toBeEnabled()
  await capture(page, "light")
  await page.setViewportSize({ width: 880, height: 810 })
  await table(page)
    .getByRole("button", { name: /Landfall · .*Black Water · Always/ })
    .click()
  await expect(button(detail(page), "Play")).toBeInViewport()
  await expect(panel(page)).toHaveCSS("display", "flex")
  await button(page, "Settings").click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: /^English / }).click()
  await page.getByRole("option", { name: "Français" }).click()
  await expect(page.locator("html")).toHaveAttribute("lang", "fr")
  await button(dialog, "Fermer").click()
  await expect(dialog).toHaveCount(0)
  await expect(panel(page)).toHaveAttribute("aria-label", "Couverture des temps forts")
  await expect(detail(page)).toContainText("Toujours")
  await expect(detail(page)).toContainText("Avec ce temps fort")
  await expect.poll(() => panel(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2)
  await table(page)
    .getByRole("button", { name: /The bus fare · .*First Light · Parfois/ })
    .click()
  await expect(detail(page).getByRole("button", { name: "Jouer", exact: true })).toBeInViewport()
  await capture(page, "narrow")
})

test("paged beat coverage distinguishes a shared scene from one of its choices across all endings", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const debt = project.storylines!.find((s) => s.id === "fare")!
  const decision = debt.beats.find((b) => b.id === "fare-c")!
  const scene = project.scenes.find((s) => s.id === decision.sceneId)!
  const choice = scene.choices.find((c) => c.target === "list")!
  decision.anchor = { kind: "choice", id: choice.id }
  await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page, "Storylines").click()
  const desk = page.locator(".psl-dialog")
  await desk.locator(".psl-track").filter({ hasText: debt.title }).click()
  await expect(desk.locator(".psl-title")).toContainText(debt.title)
  const beat = (title: string) => desk.locator(".psl-beat").filter({ hasText: title })
  await expect(beat(decision.title)).not.toContainText("Sometimes")
  await button(desk, "Beat coverage").click()
  await expect(beat("Recognition")).toContainText("Always")
  await expect(beat("The bus fare")).toContainText("Sometimes")
  await expect(beat(decision.title)).toContainText("Sometimes")
  await expect(beat("A parting gift")).toContainText("Sometimes")
  await capture(page, "paged")
  await beat(decision.title).locator(".psl-location").click()
  await expect(desk).toHaveCount(0)
  await expect(page.locator(".read-chapter")).toHaveAccessibleName(scene.title)
  await expect(page.locator('[data-selected-choice="true"]')).toContainText("Show Ida the page")
})
