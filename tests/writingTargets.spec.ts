import { expect, type Page, type Locator } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"
import { makeProject, makeScene, type Project } from "../src/model"
import type { Target } from "../src/writingTargets"
import { example } from "../src/example"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})
const desk = (page: Page) => page.locator(".wt-dialog")
const popup = (page: Page) => page.getByRole("dialog").last()
const heading = (page: Page) => desk(page).locator(".wt-summary h2")
const savedName = "Opening window"
const text = (root: Locator, name: string) => root.getByRole("textbox", { name, exact: true })
const menu = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true })

async function request<T>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}
async function load(page: Page, project = example()) {
  const original = await request<Project>(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await expect(page.locator(".script-pane")).toBeVisible()
  const ref = { id: original.id }
  return {
    original,
    read: () => request<Project>(page, "get", ref),
    plans: () => request<Target[]>(page, "targetList", ref),
  }
}
async function searchScope(input: Locator, query: string) {
  await input.click()
  await input.press("ControlOrMeta+a")
  await input.page().keyboard.insertText(query)
  await expect(input).toHaveValue(query)
}
async function open(page: Page) {
  await page.locator("footer").getByRole("button", { name: /^Writing targets · ≈\d+ words$/ }).click()
  await expect(desk(page).locator(".wt-measures")).toBeVisible()
}
async function save(page: Page, title: string) {
  const dialog = popup(page)
  await dialog.getByRole("textbox", { name: /^Name/ }).fill(title)
  await button(dialog, "Save").click()
  await expect(heading(page)).toHaveText(title)
  await expect(page.locator(".wt-form")).toHaveCount(0)
}

test("a chapter can carry a shared writing target without revising the manuscript", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = await load(page)
  const report = desk(page)
  await page.clock.setFixedTime(new Date(2035, 8, 2, 12))
  await button(page, "Tools").click()
  await menu(page, "Writing targets").click()
  await button(report, "New target").click()
  const form = popup(page)
  const part = form.getByRole("combobox", { name: "Part of script" })
  await searchScope(part, "The Call")
  await page.getByRole("option", { name: /^The Call\b/ }).click()
  await text(form, "Minimum").fill("200")
  await text(form, "Maximum").fill("220")
  await button(form, "Calendar Deadline").click()
  await page.getByRole("gridcell").filter({ hasText: /^10$/ }).click()
  await expect(button(form, "Clear · Deadline")).toBeVisible()
  await button(form, "Saturday").click()
  await form.getByRole("checkbox", { name: "Share with project editors" }).press("Space")
  await save(page, savedName)
  await expect(report.locator(".wt-summary")).toContainText("Per writing day")
  await expect(report.locator(".wt-summary")).toContainText("To add")
  const plans = await data.plans()
  expect(plans).toHaveLength(1)
  expect(plans[0]).toMatchObject({
    name: savedName,
    shared: true,
    version: 1,
    settings: { min: 200, max: 220, metric: "words", baseline: 1, days: 63, deadline: "2035-09-10" },
  })
  expect(plans[0].settings.scope).toMatch(/^(section|group):/)
  expect(await data.read()).toEqual(data.original)
  await button(report, "Close").click()
  await open(page)
  await expect(heading(page)).toHaveText(savedName)
  await button(report, "Edit target").click()
  await button(form, "Clear · Deadline").click()
  for (const invalid of ["1234567890", "-1", "12.5", "0"]) {
    await text(form, "Maximum").fill(invalid)
    await expect(text(form, "Maximum")).toHaveValue(invalid)
    await expect(button(form, "Save")).toBeDisabled()
  }
  await text(form, "Maximum").fill("15")
  await expect(button(form, "Save")).toBeDisabled()
  await text(form, "Minimum").clear()
  await button(form, "Save").click()
  await expect(report.locator(".wt-summary")).toContainText("To cut")
  expect((await data.plans())[0]).toMatchObject({ version: 2, settings: { min: 0, max: 15, deadline: "" } })
  await button(report, "More actions · " + savedName).click()
  await menu(page, "Save a copy").click()
  await expect(text(form, "Maximum")).toHaveValue("15")
  await save(page, "Personal trial")
  expect(await data.plans()).toHaveLength(2)
  await button(report, "More actions · Personal trial").click()
  await menu(page, "Delete target").click()
  await button(form, "Delete").click()
  await expect(button(report, "Personal trial")).toHaveCount(0)
  expect(await data.plans()).toHaveLength(1)
  expect(await data.read()).toEqual(data.original)
})

test("changes follow saved revisions, keep reductions signed and export only matching rows", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = await load(page)
  await open(page)
  const report = desk(page)
  await button(report, "New target").click()
  await text(popup(page), "Minimum").fill("100")
  await save(page, "First draft")
  await button(report, "Close").click()
  const block = data.original.scenes[0].blocks[4]
  await page.locator("#b-" + block.id).fill("Who is this?")
  await open(page)
  await expect(report.locator(".wt-data")).toHaveAttribute("data-compare", "true")
  await expect(report.locator(".wt-columns")).toContainText("#1#2")
  await button(report, "Spoken words").click()
  await button(report, "Sort").click()
  await menu(page, "Largest increases").click()
  await report.getByRole("checkbox", { name: "Changes only" }).press("Space")
  const records = report.locator(".wt-record:not(.wt-columns)")
  await expect(records).toHaveCount(1)
  await expect(records).toContainText("+2")
  await button(report, "Revision to compare").click()
  await button(popup(page), "Current draft only").click()
  await expect(report.locator(".wt-data")).toHaveAttribute("data-compare", "false")
  await button(report, "Revision to compare").click()
  await popup(page).locator(".wl-revision").filter({ hasText: "#1" }).click()
  await expect(report.locator(".wt-data")).toHaveAttribute("data-compare", "true")
  await text(report, "Filter scenes").fill("Night Watch")
  await expect(records).toHaveCount(1)
  const ready = page.waitForEvent("download")
  await button(report, "Export matching scenes as CSV").click()
  const download = await ready
  const lines = (await readFile(await download.path(), "utf8")).trim().split("\r\n")
  expect(lines).toHaveLength(2)
  expect(lines[0]).toContain("change_spoken")
  expect(lines[1]).toContain('"The Night Watch"')
  expect(lines[1]).not.toContain("Who is this?")
  expect(lines[1]).toMatch(/,2,\d+,2,0,0$/)
  await text(report, "Filter scenes").clear()
  await button(report, "Show in script · 2 · A Familiar Voice").click()
  await expect(report).toHaveCount(0)
  await expect(page.locator(".scene-title")).toHaveText("A Familiar Voice")
  expect((await data.read()).revision).toBe(2)
  await page.locator("#b-" + data.original.scenes[1].blocks[1].id).fill("Bus fare.")
  await open(page)
  await button(report, "Spoken words").click()
  await expect(report.locator(".wt-columns")).toContainText("#1#3")
  await button(report, "Sort").click()
  await menu(page, "Largest cuts").click()
  await expect(records.first()).toContainText("A Familiar Voice")
  await expect(records.first()).toContainText("-5")
})

test("a narrow target editor keeps the selected storyline, validates limits and cancels without a save", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = await load(page)
  await page.setViewportSize({ width: 320, height: 710 })
  await open(page)
  const report = desk(page)
  const within = async (root: Locator) =>
    expect.poll(() => root.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await within(report.locator(".wt-inner"))
  await searchScope(report.getByRole("combobox"), "siblings")
  await page.getByRole("option", { name: /^A debt between siblings/ }).click()
  await button(report, "Dialogue lines").click()
  await report.locator(".wt-mobile").click()
  await button(popup(page), "New target").click()
  const form = popup(page)
  await within(form.locator(".wt-form"))
  await expect(form.getByRole("combobox", { name: "Part of script" })).toHaveValue("A debt between siblings")
  await text(form, "Maximum").fill("10")
  await button(form, "Cancel").click()
  expect(await data.plans()).toHaveLength(0)
  await button(popup(page), "New target").click()
  await text(form, "Maximum").fill("10")
  await save(page, "Cap")
  const targets = await data.plans()
  expect(targets[0]).toMatchObject({ shared: false, settings: { metric: "lines", max: 10, min: 0 } })
  expect(targets[0].settings.scope).toMatch(/^story:/)
  await within(report.locator(".wt-inner"))
  await button(report, "Close").click()
  expect(await data.read()).toEqual(data.original)
})

test("long scene lists load more options and support keyboard selection beyond the first page", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Sequence", "Opening")
  for (let i = 1; i <= 88; i++) project.scenes.push(makeScene("Reel " + i))
  await load(page, project)
  await open(page)
  const report = desk(page)
  const scope = report.getByRole("combobox")
  await searchScope(scope, "Reel")
  const choices = page.getByRole("listbox").filter({ has: page.getByRole("option", { name: /^Reel \d+/ }) })
  const options = choices.getByRole("option")
  await expect(options).toHaveCount(40)
  await expect.poll(() => choices.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(340)
  await options.last().scrollIntoViewIfNeeded()
  await expect(options).toHaveCount(80)
  await searchScope(scope, "Reel 78")
  await expect(options).toHaveCount(1)
  await scope.press("ArrowDown")
  await scope.press("Enter")
  await expect(scope).toHaveValue("Reel 78")
  await expect(report.locator(".wt-record:not(.wt-columns)")).toHaveCount(1)
  await expect(button(report, "Show in script · 79 · Reel 78")).toBeVisible()
})

test("a missing scene leaves the target visible and requires explicit reassignment", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = await load(page)
  await request(page, "targetSave", {
    id: data.original.id,
    revision: 1,
    viewId: "draft",
    version: 0,
    name: "Prologue",
    shared: false,
    settings: {
      scope: "scene:removed",
      metric: "words",
      min: 270,
      max: 300,
      deadline: "",
      days: 31,
      baseline: 1,
    },
  })
  await open(page)
  const report = desk(page)
  await button(report, "Prologue").click()
  await expect(report.getByRole("alert")).toContainText("missing or omitted")
  await expect(report.locator(".wt-measures")).toHaveCount(0)
  await expect(button(report, "Export matching scenes as CSV")).toBeDisabled()
  await button(report, "Edit target").click()
  const form = popup(page)
  await expect(button(form, "Save")).toBeDisabled()
  await searchScope(form.getByRole("combobox"), "The Night Watch")
  await page.getByRole("option", { name: /^The Night Watch/ }).click()
  await button(form, "Save").click()
  await expect(report.locator(".wt-measures")).toBeVisible()
  expect((await data.plans())[0].settings.scope).toBe("scene:watch")
  expect(await data.read()).toEqual(data.original)
})
