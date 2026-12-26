import { readFile } from "node:fs/promises"
import { expect, type Page, type Locator } from "@playwright/test"
import { example } from "../src/example"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import type { SavedView } from "../src/dialogueView"
import { test, button, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })
async function call<T = Project>(
  page: Page,
  action: string,
  payload: object,
  actor: "editor" | "admin" = "editor",
): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users[actor].username, action, payload },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
const tab = (page: Page, name: string) =>
  page.locator(".workbench-bar").getByRole("tab", { name, exact: true })
async function enter(page: Page) {
  await button(page, "Refresh projects").click()
  await button(page, "The Last Signal").click()
  await tab(page, "Dialogue").click()
  return page.locator(".production-grid:not(.pg-compact)")
}
const modal = (page: Page) => page.getByRole("dialog").last()
async function choose(page: Page, trigger: Locator, name: string) {
  await trigger.click()
  await page.getByRole("option", { name, exact: true }).click()
}
async function capture(page: Page, name: string) {
  if (!process.env.PLOTEMA_VIEW_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/views-" + name + ".png", animations: "disabled" })
}
async function confirm(page: Page, label = "Save") {
  await button(modal(page), label).click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
}
test("dialogue controls announce the current view, filters, language, selection and cue duration", async ({
  page, signIn,
}) => {
  await page.setViewportSize({ width: 1540, height: 980 })
  await signIn(page, "editor")
  const project = example()
  const lines = project.scenes[0].blocks.filter((b) => b.kind === "dialogue")
  lines[1].timing = { durationMs: 2450 }
  await call(page, "save", { project })
  const grid = await enter(page)
  const view = button(grid, "Views · All dialogue")
  const csv = grid.locator(".pg-csv")
  const inspector = page.locator(".properties")
  await expect(view).toBeVisible()
  await expect(button(grid, "Workload")).toHaveAccessibleDescription("Dialogue workload")
  await expect(csv).toHaveAccessibleName("Export results · CSV · 12")
  await expect(button(grid, "Filter")).toHaveAccessibleDescription("Advanced filters")
  await expect(button(inspector, "Scene timing · Estimated")).toBeVisible()
  await grid.locator("[data-line-id]").nth(1).locator(".pg-text").click()
  await page.keyboard.press("Escape")
  await expect(button(inspector, "Scene timing · 2450 ms")).toBeVisible()
  await grid.locator("[data-line-id] .pg-mark [data-slot=checkbox-control]").first().click()
  await expect(csv).toHaveAccessibleName("Export selection · CSV · 1")
  async function pick(name: string, value: string) {
    await button(grid, name).press("Enter")
    await page.getByRole("menuitem", { name: value, exact: true }).click()
  }
  await pick("Filter by · Speaker", "Eli Ward")
  await expect(button(grid, "Filter by · Speaker · Eli Ward")).toBeVisible()
  await expect(view).toHaveAccessibleDescription("Modified")
  await pick("Filter by · Status", "Final")
  await pick("Filter by · Recording", "Recorded")
  await expect(button(grid, "Filter by · Status · Final")).toBeVisible()
  await expect(button(grid, "Filter by · Recording · Recorded")).toBeVisible()
  await expect(button(grid, "Filter · 3")).toHaveAccessibleDescription("Advanced filters")
  await pick("Translation · Source", "Français")
  await expect(button(grid, "Translation · Français")).toBeVisible()
  await expect(button(grid, "Filter by · Status")).toBeVisible()
  await expect(button(grid, "Filter · 1")).toHaveAccessibleDescription("Advanced filters")
  await pick("Translation · Français", "Source")
  await expect(button(grid, "Translation · Source")).toBeVisible()
})

async function nightWatch(page: Page) {
  const project = example()
  project.scenes[0].title = "On the bridge"
  project.scenes[0].blocks = Array.from({ length: 91 }, (_, i) => ({
    id: "cue" + i,
    speaker: project.characters[0].id,
    kind: "dialogue" as const,
    text: "Night watch " + (i + 1),
  }))
  await call(page, "save", { project })
  const grid = await enter(page)
  const search = grid.locator(".pg-query input")
  await search.fill("Night watch")
  return { grid, search }
}

test("jump between filtered dialogue pages by number without losing focus or checked lines", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { grid, search } = await nightWatch(page)
  const rows = grid.locator("[data-line-id]")
  const target = grid.getByLabel("Page", { exact: true })
  const go = button(grid, "Go to page")
  for (const width of [1440, 1024, 880]) {
    await page.setViewportSize({ width, height: 660 })
    for (const control of [target, go, button(grid, "Next page"), button(grid, "Previous page")])
      await expect(control).toBeInViewport({ ratio: 1 })
    expect(await grid.locator(".table__footer").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    const input = (await target.boundingBox())!
    const arrow = (await button(grid, "Next page").boundingBox())!
    expect(Math.abs(input.y + input.height / 2 - arrow.y - arrow.height / 2)).toBeLessThan(2)
    await capture(page, "pages-" + width)
  }
  await rows.first().locator(".pg-mark [data-slot=checkbox-control]").click()
  for (const value of ["0", "4", "1.5", "-1"]) {
    await target.fill(value)
    await expect(go).toBeDisabled()
    await target.press("Enter")
    await expect(rows.first()).toHaveAttribute("data-line-id", "cue0")
  }
  await target.press("Escape")
  await expect(target).toHaveValue("1")
  await target.fill("3")
  await target.press("Enter")
  await expect(rows).toHaveCount(11)
  await expect(rows.first()).toHaveAttribute("data-line-id", "cue80")
  await expect(target).toBeFocused()
  await rows.last().locator(".pg-mark [data-slot=checkbox-control]").click()
  await expect(grid.locator(".pg-csv")).toHaveAccessibleName("Export selection · CSV · 2")
  await button(grid, "Previous page").click()
  await expect(target).toHaveValue("2")
  await target.fill("1")
  await go.click()
  await expect(rows.first()).toHaveAttribute("data-marked", "true")
  await expect(grid.locator(".pg-csv")).toHaveAccessibleName("Export selection · CSV · 2")
  await search.fill("Night watch 91")
  await expect(rows).toHaveCount(1)
  await expect(target).toHaveCount(0)
})

test("create a production column, edit across pages and export only approved columns in view order", async ({
  page,
  signIn,
}) => {
  test.setTimeout(75000)
  await signIn(page, "editor")
  const script = example()
  const scene = script.scenes[0]
  scene.blocks = Array.from({ length: 48 }, (_, i) => ({
    id: "row" + (i + 1),
    speaker: i % 2 ? "mara" : script.characters[1].id,
    kind: "dialogue" as const,
    text: "Night watch " + (i + 1),
    meta: {
      assignee: "Internal team",
      voice: i % 3 ? "pending" : "recorded",
      status: i % 3 ? "review" : "final",
    },
  }))
  const { id } = await call(page, "save", { project: script })
  const grid = await enter(page)
  const form = modal(page)
  await button(grid, "Production fields").click()
  await button(form, "Add field").click()
  await form.getByLabel("Field name", { exact: true }).fill("Booth")
  await capture(page, "schema")
  await confirm(page, "Save fields")
  await button(grid, "Arrange columns").click()
  await form.getByLabel("Width (px) · Booth").fill("157")
  await button(form, "Pin column · Booth").click()
  await capture(page, "layout")
  await confirm(page)
  const row = (n: number) => grid.locator('[data-line-id="row' + n + '"]')
  const first = row(1)
  await expect(first.locator(".pg-text")).toHaveAccessibleName("Night watch 1 · Edit cell · row1")
  await expect(first.locator(".pg-col-status button")).toHaveAccessibleName("Final · Status · row1")
  const voice = first.locator(".pg-col-voice button")
  await expect(voice).toHaveAccessibleName("Recorded · Source recording · row1")
  await voice.press("Enter")
  await page.getByRole("menuitem", { name: "Pending", exact: true }).click()
  await expect(voice).toHaveAccessibleName("Pending · Source recording · row1")
  const mark = async (n: number) => row(n).locator(".pg-mark [data-slot=checkbox-control]").click()
  await mark(1)
  await button(grid, "Next page").click()
  await mark(43)
  await button(grid, "Edit field values").click()
  await form.getByLabel("Value", { exact: true }).fill("A3")
  await confirm(page, "Apply to selection")
  await expect(row(43).locator(".pg-col-custom")).toHaveText("A3")
  await button(grid, "Previous page").click()
  await expect(row(1).locator(".pg-col-custom")).toHaveText("A3")
  await expect(row(2).locator(".pg-col-custom")).toHaveText("—")
  await button(grid, "A3 · Booth · row1").click()
  await form.getByLabel("Value", { exact: true }).fill("A1")
  await confirm(page)
  await grid.locator(".pg-query input").fill("Night watch ")
  await expect(row(1).locator(".pg-col-custom")).toHaveText("A1")
  await expect(row(1).locator(".pg-col-custom button")).toHaveAccessibleName("A1 · Booth · row1")
  const scroll = grid.locator(".pg-scroll")
  await scroll.evaluate((el) => (el.scrollLeft = el.scrollWidth))
  expect(
    await row(1)
      .locator(".pg-col-custom")
      .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
  ).toBe(157)
  await scroll.evaluate((el) => (el.scrollLeft = 0))
  await capture(page, "grid")
  await mark(1)
  await mark(2)
  await button(grid, "Custom CSV").click()
  await button(form, "Clear").click()
  for (const name of ["Text", "Booth"])
    await form.locator(".dv-check").filter({ hasText: name }).locator("[data-slot=checkbox-control]").click()
  await expect(form.locator("pre")).toContainText("A1")
  await capture(page, "report")
  const downloaded = page.waitForEvent("download")
  await confirm(page, "Export")
  const data = await readFile(await (await downloaded).path(), "utf8")
  expect(data).toBe('\uFEFF"Booth","text"\r\n"A1","Night watch 1"\r\n"","Night watch 2"\r\n')
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const p = await call(page, "get", { id })
  const key = p.lineFields![0].id
  expect(p.scenes[0].blocks[42].meta?.values?.[key]).toBe("A3")
  expect(p.scenes[0].blocks[1].meta?.values?.[key]).toBeUndefined()
})

test("combine checkpoint and rule groups, sort, share a view and return from the script", async ({
  page,
  browser,
  signIn,
}) => {
  test.setTimeout(75000)
  await signIn(page, "editor")
  const script = example()
  script.lineFields = [{ id: "cost", name: "Priority", kind: "number" }]
  const p = await call(page, "save", { project: script })
  const { id } = p
  await call(page, "checkpointCreate", { id, revision: 1, name: "Table read", note: "", color: "blue" })
  const spoken = p.scenes.flatMap((s) => s.blocks.filter((b) => b.kind === "dialogue"))
  for (const [i, b] of spoken.slice(0, 4).entries()) {
    b.meta = { ...b.meta, values: { cost: [5, 9, 6, 0][i] }, tags: i === 2 ? "hold" : "ready" }
  }
  await call(page, "save", { project: p })
  const grid = await enter(page)
  const form = modal(page)
  const rows = grid.locator("[data-line-id]")
  await button(grid, "Filter").click()
  await expect(form.locator(".dv-editor")).toBeVisible()
  await choose(page, form.locator(".select__trigger").first(), "#1 · Table read")
  await button(form, "Add condition").click()
  const rules = form.locator(".dv-rule")
  async function rule(i: number, col: string, op: string, value: string) {
    const row = rules.nth(i),
      triggers = row.locator(".select__trigger")
    await choose(page, triggers.nth(0), col)
    await choose(page, triggers.nth(1), op)
    await row.locator("input.input").fill(value)
  }
  await rule(0, "Priority", "At least", "6")
  await button(form, "AND · Add condition").click()
  await rule(1, "Tags", "Contains", "ready")
  await button(form, "Add alternative group").click()
  await rule(2, "Priority", "Equal to", "0")
  await capture(page, "filters")
  await confirm(page)
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toHaveAttribute("data-line-id", spoken[1].id)
  await button(grid, "Sort").click()
  await button(form, "Add sort").click()
  await choose(page, form.locator(".select__trigger").first(), "Priority")
  await button(form, "Add sort").click()
  await capture(page, "sort")
  await confirm(page)
  await expect(rows.first()).toHaveAttribute("data-line-id", spoken[3].id)
  await button(grid, "Save as new view").click()
  await form.getByLabel("Name", { exact: true }).fill("Director review")
  await form.locator("[data-slot=checkbox-control]").click()
  await confirm(page)
  await expect(grid.locator(".dv-current")).toHaveText("Director review")
  const listed = await call<SavedView[]>(page, "viewList", { id })
  expect(listed).toMatchObject([
    { shared: true, version: 1, settings: { since: 1, sorts: [{ column: "field/cost" }, { column: "id" }] } },
  ])
  await tab(page, "Script").click()
  await tab(page, "Dialogue").click()
  await expect(rows).toHaveCount(2)
  await button(grid, "Views · Director review").click()
  await capture(page, "library")
  await button(form, "Update view").click()
  await form.getByLabel("Name", { exact: true }).fill("Director sign-off")
  await confirm(page)
  const admin = await browser.newPage()
  try {
    await signIn(admin, "admin")
    const other = await enter(admin)
    await button(other, "Views · All dialogue").click()
    await modal(admin).locator(".dv-row").filter({ hasText: "Director sign-off" }).click()
    await expect(other.locator("[data-line-id]")).toHaveCount(2)
    await button(other, "Views · Director sign-off").click()
    await expect(button(modal(admin), "Delete view")).toHaveCount(0)
    await expect(button(modal(admin), "Update view")).toHaveCount(0)
  } finally {
    await admin.close()
  }
  await button(grid, "Views · Director sign-off").click()
  await button(form, "Delete view").click()
  await confirm(page, "Delete")
  expect(await call(page, "viewList", { id })).toEqual([])
})
test("open a studio view, edit the inspector, detect stale saves and recover a deleted column", async ({
  page,
  signIn,
}) => {
  test.setTimeout(75000)
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await signIn(page, "editor")
  await page.setViewportSize({ width: 1720, height: 975 })
  const script = example()
  script.lineFields = [
    {
      id: "stage",
      name: "Studio",
      kind: "list",
      options: [
        { id: "A", name: "Stage A" },
        { id: "B", name: "Remote" },
      ],
    },
    { id: "day", name: "Call day", kind: "number" },
  ]
  const actors = script.scenes.flatMap((s) => s.blocks.filter((b) => b.kind === "dialogue"))
  actors.forEach(
    (b, i) => (b.meta = { ...b.meta, values: { stage: i % 3 ? "A" : "B", day: Math.floor(i / 4) + 1 } }),
  )
  const p = await call(page, "save", { project: script })
  const { id } = p
  const settings = {
    locale: "",
    query: "",
    speaker: "",
    status: "",
    voice: "",
    groups: [],
    sorts: [
      { column: "field/day", direction: "ascending" },
      { column: "scene", direction: "ascending" },
    ],
    columns: ["speaker", "scene", "text", "field/stage", "field/day", "status", "voice"].map((id, i) => ({
      id,
      pinned: i === 0,
      width: [119, 157, 370, 104, 101, 110, 110][i],
    })),
  }
  const seed = { id, viewId: "call-sheet", version: 0, shared: false, name: "Studio call sheet", settings }
  await call(page, "viewSave", seed)
  const grid = await enter(page),
    form = modal(page)
  const open = async (from: string, name: string) => {
    await button(grid, "Views · " + from).click()
    await form.locator(".dv-row").filter({ hasText: name }).click()
  }
  await open("All dialogue", seed.name)
  const rows = grid.locator("[data-line-id]")
  await expect(rows).toHaveCount(actors.length)
  await rows.first().locator(".pg-text").click()
  await page.keyboard.press("Escape")
  const day = page.locator(".lf-inspector button").filter({ hasText: "Call day" })
  await day.click()
  await form.getByLabel("Value", { exact: true }).fill("2")
  await confirm(page)
  await expect(day).toContainText("2")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await capture(page, "studio")
  await call(page, "viewSave", { ...seed, version: 1, name: "Updated elsewhere" })
  await button(grid, "Views · " + seed.name).click()
  await button(form, "Update view").click()
  await button(form, "Save").click()
  await expect(form.getByRole("alert")).toContainText("The saved view changed")
  await button(form, "Cancel").click()
  await call(page, "viewSave", {
    ...seed,
    name: "Retired column",
    viewId: "retired",
    settings: { ...settings, sorts: [], columns: [{ id: "field/removed", width: 115, pinned: true }] },
  })
  await open(seed.name, "Retired column")
  await expect(grid.getByRole("alert")).toContainText("unavailable data")
  await expect(rows).toHaveCount(0)
  await expect(button(grid, "Custom CSV")).toBeDisabled()
  await expect(grid.locator(".pg-csv")).toBeDisabled()
  await button(grid, "Arrange columns").click()
  await button(form, "Text").click()
  await confirm(page)
  await expect(rows).toHaveCount(actors.length)
  await expect(rows.first().locator(".pg-text")).toHaveText(actors[0].text)
  expect(errors).toEqual([])
})

test("reach line actions with arrows and keep Tab editing in the next row", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await call(page, "save", { project: example() })
  const grid = await enter(page)
  const rows = grid.locator("[data-line-id]")
  const first = rows.first()
  await first.focus()
  await expect(first).toBeFocused()
  // Move through the checkbox, ID, scene, speaker and text in the default view.
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight")
  await expect(first.locator(".pg-text")).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(first.locator(".pg-col-status button")).toBeFocused()
  await page.keyboard.press("ArrowRight")
  const voice = first.locator(".pg-col-voice button")
  await expect(voice).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(voice).toBeFocused()
  await page.keyboard.press("F2")
  await expect(first.locator("textarea")).toBeFocused()
  await page.keyboard.press("Tab")
  const second = rows.nth(1)
  await expect(second.locator("textarea")).toBeFocused()
  const original = await second.locator("textarea").inputValue()
  await second.locator("textarea").fill("Discard this change")
  await page.keyboard.press("Escape")
  await expect(second.locator(".pg-text")).toBeFocused()
  await expect(second.locator(".pg-text")).toHaveText(original)

  await page.keyboard.press("F2")
  await expect(second.locator("textarea")).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(first.locator("textarea")).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(first.locator(".pg-text")).toBeFocused()
  await page.keyboard.press("F2")
  const query = grid.locator(".pg-query input")
  await query.click()
  await expect(grid.locator("textarea")).toHaveCount(0)
  await expect(query).toBeFocused()
})

test("keep both edges of the focused dialogue cell visible on a narrow screen", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await call(page, "save", { project: example() })
  const grid = await enter(page)
  await page.setViewportSize({ width: 390, height: 810 })
  const rows = grid.locator("[data-line-id]")
  const first = rows.first()
  const second = rows.nth(1)
  async function visible(cell: Locator) {
    await expect(cell).toBeFocused()
    await expect(cell).toBeInViewport({ ratio: 0.99 })
    await expect
      .poll(() =>
        cell.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return [r.left + 4, r.right - 4].every((x) =>
            el.contains(document.elementFromPoint(x, r.top + r.height / 2)),
          )
        }),
      )
      .toBe(true)
  }
  await first.focus()
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight")
  const voice = first.locator(".pg-col-voice button")
  await visible(voice)
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await visible(voice)
  await page.keyboard.press("F2")
  await visible(first.locator("textarea"))
  await page.keyboard.press("Tab")
  await visible(second.locator("textarea"))
  await page.keyboard.press("Escape")
  await visible(second.locator(".pg-text"))
})

test("reveal dialogue commands with a mouse or keyboard when the sidebar narrows the grid", async ({
  page,
  signIn,
}) => {
  await page.setViewportSize({ width: 880, height: 620 })
  await signIn(page, "editor")
  await call(page, "save", { project: example() })
  const grid = await enter(page)
  const tools = grid.locator(".dv-toolbar")
  const group = tools.locator("..")
  const earlier = button(group, "Show earlier commands")
  const later = button(group, "Show more commands")
  const report = button(tools, "Custom CSV")
  await expect(report).not.toBeInViewport()
  await expect(later).toBeInViewport({ ratio: 0.99 })
  await later.click()
  await expect(report).toBeInViewport({ ratio: 0.99 })
  await expect(later).toHaveCount(0)
  await expect(earlier).toBeVisible()
  await report.click()
  await expect(modal(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(modal(page)).toHaveCount(0)
  await earlier.click()
  await expect(earlier).toHaveCount(0)
  await expect(later).toBeVisible()
  const commands = tools.getByRole("button")
  await commands.first().focus()
  for (let i = 0; i < (await commands.count()); i++) {
    const command = commands.nth(i)
    await expect(command).toBeFocused()
    await expect(command).toBeInViewport({ ratio: 0.99 })
    await expect
      .poll(() =>
        command.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return [r.left + 4, r.right - 4].every((x) =>
            el.contains(document.elementFromPoint(x, r.top + r.height / 2)),
          )
        }),
      )
      .toBe(true)
    if (i + 1 < (await commands.count())) await page.keyboard.press("Tab")
  }
  await expect(report).toBeFocused()
  await page.setViewportSize({ width: 1900, height: 940 })
  await expect(earlier).toHaveCount(0)
  await expect(later).toHaveCount(0)
  await expect(report).toBeInViewport({ ratio: 0.99 })
})

test("keep the next CSV column under the pointer when the preview arrives", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await call(page, "save", { project: example() })
  const grid = await enter(page)
  await button(grid, "Custom CSV").click()
  const form = modal(page)
  const preview = form.locator("pre")
  const speaker = form.getByRole("checkbox", { name: "Speaker", exact: true })
  const mark = (name: string) =>
    form.locator(".dv-check").filter({ hasText: name }).locator("[data-slot=checkbox-control]")
  await expect(preview).toBeVisible()
  await button(form, "Clear").click()
  await expect(button(form, "Export")).toBeDisabled()
  await expect(form).toContainText("Select at least one column to preview the CSV.")
  await expect(speaker).not.toBeChecked()
  const pending = Promise.withResolvers<void>()
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action === "lineReport") await pending.promise
    await route.continue()
  })
  try {
    await mark("Text").click()
    await expect(form.getByRole("checkbox", { name: "Text", exact: true })).toBeChecked()
    const point = await mark("Speaker").evaluate((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    await page.mouse.move(point.x, point.y)
    pending.resolve()
    await expect(preview).toContainText('"text"')
    await page.mouse.click(point.x, point.y)
    await expect(speaker).toBeChecked()
    await expect(preview).toContainText('"speaker","text"')
  } finally {
    pending.resolve()
  }
})

test("full dialogue restores the checked set and chosen page and never exports a partial selection", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { grid, search } = await nightWatch(page)
  const rows = grid.locator("[data-line-id]")
  const mark = (id: string) => grid.locator(`[data-line-id="${id}"] .pg-mark [data-slot=checkbox-control]`)
  await mark("cue0").click()
  const target = grid.getByLabel("Page", { exact: true })
  await target.fill("3")
  await target.press("Enter")
  await mark("cue90").click()
  await button(grid, "Previous page").click()
  await expect(rows.first()).toHaveAttribute("data-line-id", "cue40")
  await tab(page, "Script").click()
  await tab(page, "Dialogue").click()
  await expect(search).toHaveValue("Night watch")
  await expect(rows.first()).toHaveAttribute("data-line-id", "cue40")
  const csv = button(grid, "Export selection · CSV · 2")
  await expect(csv).toBeEnabled()
  await search.fill("Night watch 91")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toHaveAttribute("data-marked", "true")
  const warning = grid.getByRole("alert")
  await expect(warning).toContainText("Some selected lines are no longer in these results.")
  await expect(csv).toBeDisabled()
  for (const name of ["Prepare recording", "Excel review", "Paste rows", "Custom CSV", "Workload"])
    await expect(button(grid, name)).toBeDisabled()
  await expect(grid.locator(".pg-bulk")).toHaveCount(0)
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Dialogue workload", exact: true }).click()
  await expect(modal(page).getByRole("alert")).toContainText("Some selected lines")
  await page.keyboard.press("Escape")
  await expect(modal(page)).toHaveCount(0)
  await search.fill("Night watch")
  await expect(warning).toHaveCount(0)
  await expect(rows.first()).toHaveAttribute("data-marked", "true")
  await expect(csv).toBeEnabled()
  await search.fill("Night watch 91")
  await tab(page, "Script").click()
  await tab(page, "Dialogue").click()
  await expect(csv).toBeDisabled()
  await page.setViewportSize({ width: 880, height: 660 })
  const remove = button(warning, "Remove from selection · 1")
  await expect(remove).toBeInViewport({ ratio: 1 })
  await capture(page, "hidden-selection")
  await remove.click()
  await expect(warning).toHaveCount(0)
  const single = button(grid, "Export selection · CSV · 1")
  await expect(single).toBeEnabled()
  await search.fill("Night watch 80")
  await expect(single).toBeDisabled()
  await expect(warning).toContainText("None of the selected lines are in these results.")
  await button(warning, "Clear selection · 1").click()
  await expect(button(grid, "Export results · CSV · 1")).toBeEnabled()
})

test("editing a checked line out of the results does not widen the CSV to the remaining lines", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { grid, search } = await nightWatch(page)
  const line = grid.locator('[data-line-id="cue0"]')
  await line.locator(".pg-mark [data-slot=checkbox-control]").click()
  await line.locator(".pg-text").click()
  await line.locator("textarea").fill("Revised after the reading")
  await search.focus()
  await expect(line).toHaveCount(0)
  await expect(button(grid, "Export selection · CSV · 1")).toBeDisabled()
  await expect(grid.getByRole("alert")).toContainText("None of the selected lines")
  await search.fill("Revised")
  await expect(line).toHaveAttribute("data-marked", "true")
  const file = page.waitForEvent("download")
  await button(grid, "Export selection · CSV · 1").click()
  const csv = await readFile(await (await file).path(), "utf8")
  expect(csv).toContain('"Revised after the reading"')
  expect(csv).not.toContain("Night watch")
  expect(csv.split("\r\n").filter(Boolean)).toHaveLength(2)
})

for (const mode of ["source", "cleared translation", "translation and project", "unchanged"] as const) {
  test("recover the active Full dialogue cell on access loss · " + mode, async ({ page, browser, signIn }) => {
    const owner = await browser.newPage()
    try {
      await signIn(owner, "admin")
      const project = productionScript()
      project.scenes.length = 2
      project.scenes[1].blocks[0].meta!.translations = { fr: { text: "Bonjour.", status: "final" } }
      const saved = await call(owner, "save", { project }, "admin")
      const { id, revision } = saved
      const grant = async (allow: boolean) => {
        const { version } = await call<{ version: number }>(owner, "projectAccess", { id }, "admin")
        await call(owner, "updateProjectAccess", {
          id, version, owner: users.admin.username,
          members: allow ? [{ username: users.editor.username, access: "editor" }] : [],
        }, "admin")
      }
      await grant(true)
      await page.bringToFront()
      await signIn(page, "editor")
      const grid = await enter(page)
      const row = (n: number) => grid.locator("[data-line-id=cue" + n + "]")
      const prior = "Earlier change awaiting save."
      if (mode === "translation and project") {
        await page.route("**/api/call", (route) =>
          ["save", "saveScenes"].includes(route.request().postDataJSON().action) ? route.abort() : route.continue(),
        )
        await row(1).press("F2")
        await row(1).getByRole("textbox").fill(prior)
        await row(1).getByRole("textbox").press("Control+s")
        await expect(button(page, "Try again")).toBeVisible()
      }
      const translated = mode === "cleared translation" || mode === "translation and project"
      if (translated) {
        await button(grid, "Translation · Source").click()
        await page.getByRole("menuitem", { name: "Français", exact: true }).click()
      }
      await row(2).press("F2")
      const input = row(2).getByRole("textbox")
      const start = translated ? "Bonjour." : saved.scenes[1].blocks[0].text
      await expect(input).toHaveValue(start)
      const text = mode === "cleared translation" ? "" : "Wait…\nÉcoute 🌊"
      await input.fill(text)
      if (mode === "unchanged") await input.fill(start)
      // Changing window focus would commit the cell before the access poll.
      await expect(input).toBeFocused()
      await grant(false)
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      await expect(grid).toHaveCount(0)
      const recover = button(page, "Download draft")
      const download = async () => {
        const file = page.waitForEvent("download")
        await recover.click()
        return JSON.parse(await readFile(await (await file).path(), "utf8"))
      }
      if (mode !== "unchanged") {
        await expect(recover).toBeVisible()
        if (mode === "translation and project") {
          await page.keyboard.press("Escape")
          await expect(button(page, "Discard")).toBeVisible()
          await page.keyboard.press("Escape")
          await expect(recover).toBeVisible()
        }
        expect(await download()).toEqual({
          id, revision, sceneId: "landing2", lineId: "cue2", ...(translated ? { locale: "fr" } : {}), text,
        })
        if (mode === "translation and project")
          expect((await download()).scenes[0].blocks[0].text).toBe(prior)
      }
      await expect(recover).toHaveCount(0)
      expect(await call(owner, "get", { id }, "admin")).toEqual(saved)
    } finally {
      await owner.close()
    }
  })
}

test("block invalid final translations in Full dialogue for a line and a cross-page selection", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = productionScript()
  project.scenes.length = 41
  const first = project.scenes[0].blocks[0]
  first.text = "Send %1$s to gate %2$d."
  first.meta!.translations = { fr: { text: "Porte %2$d pour %1$s.", status: "review" } }
  const last = project.scenes[40].blocks[0]
  last.text = "Wait for {name}."
  last.meta!.translations = { FR: { text: "Attends.", status: "draft" } }
  const saved = await call(page, "save", { project })
  const read = () => call(page, "get", { id: saved.id })
  const grid = await enter(page)
  await button(grid, "Translation · Source").press("Enter")
  await page.getByRole("menuitem", { name: "Français", exact: true }).press("Enter")
  const mark = (id: string) => grid.getByRole("checkbox", { name: "Line ID · " + id, exact: true })
  await mark(first.id).press("Space")
  await button(grid, "Next page").click()
  const row = grid.locator('[data-line-id="cue41"]')
  const status = row.locator(".pg-col-status button")
  const bulk = button(grid.locator(".pg-bulk"), "Status")
  const error = grid.locator(".pg-error[role=alert]")
  async function approve(trigger: Locator) {
    await trigger.press("Enter")
    await page.getByRole("menuitem", { name: "Final", exact: true }).press("Enter")
  }
  await expect(status).toHaveText("Draft")
  await approve(status)
  await expect(status).toHaveText("Draft")
  await expect(error).toContainText("Placeholder mismatch")
  await expect(error).toContainText(last.id)
  await button(error, "Close").click()
  await mark(last.id).press("Space")
  await approve(bulk)
  await expect(button(grid, "Export selection · CSV · 2")).toBeEnabled()
  await expect(error).toContainText("Placeholder mismatch")
  await expect(error).toContainText(last.id)
  await expect(mark(last.id)).toBeChecked()
  await expect(status).toHaveText("Draft")
  await capture(page, "blocked-translation")
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  expect(await read()).toEqual(saved)

  const corrected = "Attends {name}."
  await row.locator(".pg-text").press("F2")
  await expect(error).toHaveCount(0)
  await row.locator("textarea").fill(corrected)
  await page.keyboard.press("Enter")
  await expect(row.locator(".pg-text")).toHaveText(corrected)
  await approve(bulk)
  await expect(status).toHaveText("Final")
  await expect(grid.locator(".pg-bulk")).toHaveCount(0)
  await page.keyboard.press("Control+s")
  const expected = structuredClone(saved.scenes)
  expected[0].blocks[0].meta!.translations!.fr.status = "final"
  expected[40].blocks[0].meta!.translations!.FR = { text: corrected, status: "final" }
  await expect.poll(async () => (await read()).scenes).toEqual(expected)
})

test("edit the flagged translation on another page without changing the checked lines", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = productionScript()
  project.scenes.length = 41
  const bad = project.scenes[39].blocks[0]
  bad.text = "Follow {leader}"
  bad.meta!.translations = { fr: { text: "Suivre", status: "draft" } }
  const last = project.scenes[40].blocks[0]
  last.meta!.translations = { fr: { text: "Marée", status: "review" } }
  const saved = await call(page, "save", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "en", theme: "light" })))
  await page.reload()
  await button(page, saved.title).click()
  await tab(page, "Dialogue").click()
  const grid = page.locator(".production-grid:not(.pg-compact)")
  await button(grid, "Translation · Source").press("Enter")
  await page.getByRole("menuitem", { name: "Français", exact: true }).press("Enter")
  const check = (id: string) => grid.getByRole("checkbox", { name: "Line ID · " + id, exact: true })
  await check(bad.id).press("Space")
  await button(grid, "Next page").click()
  await check(last.id).press("Space")
  const approve = async () => {
    await button(grid.locator(".pg-bulk"), "Status").press("Enter")
    await page.getByRole("menuitem", { name: "Final", exact: true }).press("Enter")
  }
  await approve()
  const warning = grid.locator(".pg-error[role=alert]")
  const edit = button(warning, "Edit cell · cue40")
  await expect(warning).toContainText("{leader}")
  await expect(check(last.id)).toBeChecked()
  await expect(edit).toBeVisible()
  await edit.focus()
  await capture(page, "approval-jump")
  await edit.press("Enter")
  const input = grid.getByRole("textbox", { name: "Edit cell · cue40" })
  await expect(input).toBeFocused()
  await expect(input).toBeInViewport()
  await expect(input).toHaveValue("Suivre")
  await expect(check(bad.id)).toBeChecked()
  await input.press("Escape")
  await expect(input).toHaveCount(0)
  await expect(button(grid, "Export selection · CSV · 2")).toBeEnabled()
  expect(await call(page, "get", { id: saved.id })).toEqual(saved)
  await approve()
  await edit.press("Enter")
  await input.fill("Suivre {leader}")
  await input.press("Enter")
  await approve()
  await expect(grid.locator(".pg-bulk")).toHaveCount(0)
  await page.keyboard.press("Control+s")
  const expected = structuredClone(saved.scenes)
  expected[39].blocks[0].meta!.translations!.fr = { text: "Suivre {leader}", status: "final" }
  expected[40].blocks[0].meta!.translations!.fr.status = "final"
  await expect.poll(async () => (await call(page, "get", { id: saved.id })).scenes).toEqual(expected)
})

test("repair a flagged translation across pages in Paged dialogue before approving both checked lines", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = productionScript()
  project.scenes.length = 41
  const bad = project.scenes[39].blocks[0]
  bad.text = "Follow {leader}"
  bad.meta!.translations = { fr: { text: "Suivre", status: "draft" } }
  const last = project.scenes[40].blocks[0]
  last.meta!.translations = { fr: { text: "Marée", status: "review" } }
  const { id } = await call(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  const grid = page.getByRole("dialog", { name: "Dialogue", exact: true })
  await button(grid, "Filter").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filters.getByRole("combobox", { name: "Target language", exact: true }).fill("fr")
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await button(filters, "Show results").click()
  const row = (line: string) => grid.locator(`[data-line-id="${line}"]`)
  const check = (line: string) => row(line).getByRole("checkbox")
  await expect(row(bad.id)).toContainText("Suivre")
  await check(bad.id).press("Space")
  await button(grid, "Next page").click()
  await check(last.id).press("Space")
  const preview = page.getByRole("dialog", { name: "Translation · fr · Status · 2", exact: true })
  const approve = async () => {
    await button(grid, "Edit selection · 2").press("Enter")
    await page.getByRole("menuitem", { name: "Translation · fr · Status", exact: true }).press("Enter")
    await preview.getByRole("radio", { name: "Final" }).press("Space")
  }
  const apply = button(preview, "Apply changes")
  const edit = button(preview, "Edit cell · cue40")
  const input = row(bad.id).getByRole("textbox", { name: "Edit cell · fr · cue40", exact: true })
  await approve()
  await expect(preview).toContainText("Placeholder mismatch")
  await expect(apply).toBeDisabled()
  await expect(edit).toBeVisible()
  await edit.focus()
  await capture(page, "paged-approval-jump")
  await edit.press("Enter")
  await expect(input).toBeFocused()
  await expect(input).toBeInViewport()
  await expect(input).toHaveValue("Suivre")
  await expect(row(bad.id)).toHaveAttribute("data-checked", "true")
  await input.press("Escape")
  await expect(row(bad.id)).toBeFocused()
  await expect(check(bad.id)).toBeChecked()
  expect((await call(page, "scriptPage", { id })).revision).toBe(1)
  await button(grid, "Next page").click()
  await expect(check(last.id)).toBeChecked()

  await approve()
  await edit.press("Enter")
  await expect(input).toBeFocused()
  await page.keyboard.insertText(" {leader}")
  await expect(input).toHaveValue("Suivre {leader}")
  await input.press("Control+s")
  await expect(grid.locator("header")).toContainText("Revision 2")
  await expect(check(bad.id)).toBeChecked()
  await button(grid, "Next page").click()
  await expect(check(last.id)).toBeChecked()
  await approve()
  await expect(apply).toBeEnabled()
  await apply.press("Enter")
  await expect(grid.locator("header")).toContainText("Revision 3")
  bad.meta!.translations!.fr = { text: "Suivre {leader}", status: "final" }
  last.meta!.translations!.fr.status = "final"
  for (const position of [39, 40]) {
    const expected = project.scenes[position]
    const { scene } = await call<{ scene: typeof expected }>(page, "scriptScene", {
      id, revision: 3, position, sceneId: expected.id,
    })
    expect(scene).toEqual(expected)
  }
})

test("Paged approval ignores hidden cells and older previews and rechecks the revision before repair", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = productionScript()
  project.scenes.length = 2
  const line = project.scenes[0].blocks[0]
  line.id = "cue" + "5".repeat(125)
  line.text = "Follow {leader}"
  line.meta!.translations = { fr: { text: "Suivre", status: "draft" } }
  const { id } = await call(page, "createPagedScript", { project })
  for (const [viewId, name, columns] of [
    ["source", "Source review", ["id", "text", "status"]],
    ["paired", "Paired review", ["id", "text", "translation", "status"]],
  ] as const) {
    await call(page, "viewSave", {
      id, viewId, name, version: 0, shared: false,
      settings: {
        ...productionSettings(), locale: "fr", status: "", groups: [],
        columns: columns.map((id) => ({ id, width: 184, pinned: false })),
      },
    })
  }
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Dialog").click()
  const grid = page.getByRole("dialog", { name: "Dialog", exact: true })
  const row = grid.locator(`[data-line-id="${line.id}"]`)
  const preview = page.getByRole("dialog", { name: "Překlad · fr · Stav · 1", exact: true })
  const edit = button(preview, "Upravit buňku · " + line.id)
  async function approve() {
    await button(grid, "Upravit výběr · 1").click()
    await page.getByRole("menuitem", { name: "Překlad · fr · Stav", exact: true }).click()
    await preview.getByRole("radio", { name: "Hotovo" }).press("Space")
    await expect(preview).toContainText("Neshoda zástupných výrazů")
    await expect(button(preview, "Použít změny")).toBeDisabled()
  }
  await button(grid, "Zobrazení · Všechny dialogy").click()
  await modal(page).locator(".dv-row").filter({ hasText: "Source review" }).click()
  await expect(row).not.toContainText("Suivre")
  await row.getByRole("checkbox").press("Space")
  await approve()
  await expect(preview).toContainText(line.id)
  await expect(edit).toHaveCount(0)
  await button(preview, "Zrušit").click()
  await button(grid, "Zobrazení · Source review").click()
  await modal(page).locator(".dv-row").filter({ hasText: "Paired review" }).click()
  await expect(row).toContainText("Suivre")
  await expect(row.getByRole("checkbox")).toBeChecked()

  let legacy = true
  const hold = Promise.withResolvers<void>()
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (legacy && action === "previewScriptDialogue") {
      const response = await route.fetch()
      const json = await response.json()
      delete json.firstPlaceholderId
      return route.fulfill({ response, json })
    }
    if (action === "scriptDialogue" && payload.resume?.anchor === line.id) await hold.promise
    await route.continue()
  })
  await approve()
  await expect(edit).toHaveCount(0)
  await button(preview, "Zrušit").click()
  await page.setViewportSize({ width: 390, height: 844 })
  legacy = false
  await approve()
  await expect(edit).toBeInViewport({ ratio: 1 })
  await edit.focus()
  await expect(edit).toBeFocused()
  expect(await preview.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await capture(page, "paged-approval-narrow-cs")
  await call(page, "applyScriptDialogue", {
    id, revision: 1, lineIds: [line.id], change: { assignee: "Another editor" },
  })
  try {
    await edit.press("Enter")
    await expect(grid.locator(".pd-views")).toHaveAttribute("inert", "")
    await expect(grid.locator("textarea")).toHaveCount(0)
  } finally {
    hold.resolve()
  }
  await expect(grid.getByRole("alert")).toContainText("Během čtení se scénář změnil")
  await button(grid, "Načíst nejnovější").click()
  await expect(grid.locator("header")).toContainText("Verze 2")
  await expect(row.getByRole("checkbox")).toBeChecked()
  await expect(row).toContainText("Suivre")
  await expect(grid.locator("textarea")).toHaveCount(0)
  await expect(button(grid, "Zavřít")).toBeEnabled()
})

test("an omitted dialogue line blocks only the requested translation approvals", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = productionScript()
  project.scenes.length = 2
  project.scenes[1].omitted = true
  project.scenes[1].productionNumber = "2A"
  for (const scene of project.scenes)
    scene.blocks[0].meta!.translations = { fr: { text: "La marée", status: "draft" } }
  const saved = await call(page, "save", { project })
  const grid = await enter(page)
  await button(grid, "Translation · Source").click()
  await page.getByRole("menuitem", { name: "Français", exact: true }).click()
  const check = (id: string) => grid.getByRole("checkbox", { name: "Line ID · " + id, exact: true })
  await check("cue1").press("Space")
  await check("cue2").press("Space")
  await button(grid.locator(".pg-bulk"), "Status").click()
  await page.getByRole("menuitem", { name: "Final", exact: true }).click()
  const error = grid.locator(".pg-error[role=alert]")
  const statuses = grid.locator(".pg-col-status button")
  await expect(error).toContainText("Omitted · cue2")
  await expect(button(error, "Edit cell · cue2")).toHaveCount(0)
  await expect(statuses).toHaveText(["Draft", "Draft"])
  await expect(check("cue1")).toBeChecked()
  await expect(check("cue2")).toBeChecked()
  await statuses.first().click()
  await page.getByRole("menuitem", { name: "Final", exact: true }).click()
  await expect(statuses).toHaveText(["Final", "Draft"])
  await expect(error).toHaveCount(0)
  await expect(check("cue2")).toBeChecked()
  await page.keyboard.press("Control+s")
  const expected = structuredClone(saved.scenes)
  expected[0].blocks[0].meta!.translations!.fr.status = "final"
  await expect.poll(async () => (await call(page, "get", { id: saved.id })).scenes).toEqual(expected)
})

test("a stale or incomplete check cannot approve edited dialogue in Full", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = productionScript()
  project.scenes.length = 1
  const line = project.scenes[0].blocks[0]
  line.text = "Call %s at %d."
  line.meta!.translations = { fr: { text: "Appelle %s à %d.", status: "draft" } }
  const saved = await call(page, "save", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "dark" })))
  await page.reload()
  await button(page, saved.title).click()
  await tab(page, "Dialog").click()
  const grid = page.locator(".production-grid:not(.pg-compact)")
  await button(grid, "Překlad · Originál").press("Enter")
  await page.getByRole("menuitem", { name: "Français", exact: true }).press("Enter")
  const row = grid.locator('[data-line-id="cue1"]')
  const status = row.locator(".pg-col-status button")
  const error = grid.locator(".pg-error[role=alert]")
  const approve = async () => {
    await status.press("Enter")
    await page.getByRole("menuitem", { name: "Hotovo", exact: true }).press("Enter")
  }
  const pending = Promise.withResolvers<void>()
  let attempt = 0
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "localizationCheck") return route.continue()
    const n = ++attempt
    if (n > 2) return route.continue()
    const response = await route.fetch()
    if (n === 1) return route.fulfill({ response, json: { ...await response.json(), truncated: true } })
    await pending.promise
    await route.fulfill({ response })
  })
  await approve()
  await expect(error).toContainText("Výsledky nejsou úplné")
  await expect(status).toHaveText("Koncept")
  await button(error, "Zavřít").click()

  const edited = "À %d, appelle %s."
  try {
    await approve()
    await expect.poll(() => attempt).toBe(2)
    await expect(grid.getByLabel("Načítání…")).toBeVisible()
    await row.locator(".pg-text").press("F2")
    await row.locator("textarea").fill(edited)
    await page.keyboard.press("Enter")
  } finally {
    pending.resolve()
  }
  await expect(grid.getByLabel("Načítání…")).toHaveCount(0)
  await expect(row.locator(".pg-text")).toHaveText(edited)
  await expect(status).toHaveText("Koncept")
  await page.setViewportSize({ width: 390, height: 844 })
  await approve()
  await expect(error).toContainText("Neshoda zástupných výrazů")
  await expect(error).toContainText("Formátovací kódy bez čísla ponechte v původním pořadí.")
  await expect(status).toHaveText("Koncept")
  await expect(button(error, "Zavřít")).toBeInViewport()
  const repair = button(error, "Upravit buňku · cue1")
  await expect(repair).toBeInViewport()
  await repair.focus()
  await capture(page, "stale-translation-cs")
  await repair.press("Enter")
  const input = row.locator("textarea")
  await expect(input).toBeFocused()
  await expect(input).toBeInViewport()
  await expect(input).toHaveValue(edited)
  await input.press("Escape")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await call(page, "get", { id: saved.id }))
    .scenes[0].blocks[0].meta!.translations!.fr).toEqual({ text: edited, status: "draft" })
})

test("dialogue IDs stay selectable when automatic clipboard access is denied", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  await call(page, "save", { project })
  const grid = await enter(page)
  const row = grid.locator("[data-line-id]").first()
  const id = await row.getAttribute("data-line-id")
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => { throw new DOMException("Denied", "NotAllowedError") } },
    })
  })
  const copy = row.getByRole("button", { name: /Copy ID/ })
  await copy.press("Space")
  const field = page.getByRole("dialog", { name: "Copy ID" }).getByRole("textbox")
  await expect(field).toHaveValue(id!)
  await expect.poll(() =>
    field.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!)),
  ).toBe(id)
  await page.keyboard.press("Escape")
  await expect(field).toHaveCount(0)
  await expect(row.getByRole("checkbox")).not.toBeChecked()
  await expect(grid.locator(".dialogue-hints")).toBeVisible()
})

function productionScript() {
  const script = makeProject("The Last Signal", "First call")
  script.characters = [{ id: "ida", name: "Ida Lee", color: "#117799", description: "Internal biography" }]
  script.lineFields = [
    { id: "priority", name: "Priority", kind: "number" },
    {
      id: "stage",
      name: "Studio",
      kind: "list",
      options: [
        { id: "east", name: "East" },
        { id: "west", name: "West" },
      ],
    },
    { id: "read", name: "Delivered", kind: "switch" },
  ]
  script.scenes = Array.from({ length: 96 }, (_, i) => {
    const scene = makeScene("Landing " + (i + 1))
    scene.id = "landing" + (i + 1)
    scene.notes = "Do not include in production tables."
    const b = makeBlock("dialogue", "Tide " + (i + 1) + " · 今日", "ida")
    b.id = "cue" + (i + 1)
    b.meta = {
      status: "review",
      assignee: "Internal editor",
      values: {
        priority: i + 1,
        stage: i % 2 ? "east" : "west",
        read: i % 3 === 0,
      },
    }
    scene.blocks = [b]
    return scene
  })
  return script
}

function productionSettings() {
  return {
    query: "",
    speaker: "",
    status: "review",
    locale: "",
    voice: "",
    columns: ["id", "speaker", "text", "field/priority", "field/stage", "field/read", "status"].map(
      (id, i) => ({
        id,
        pinned: i === 0,
        width: id === "text" ? 344 : i === 0 ? 108 : 152,
      }),
    ),
    groups: [{ rules: [{ column: "field/priority", op: "gte", value: "5" }] }],
    sorts: [{ column: "field/priority", direction: "descending" }],
  }
}
async function viewShot(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

test("a shared production view survives growth with private layouts, sorted paste and a cross-page report", async ({
  page,
  signIn,
  browser,
  browserName,
}) => {
  test.setTimeout(90000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await signIn(page, "editor")
  const project = await call(page, "save", { project: productionScript() })
  const { id } = project
  const settings = productionSettings()
  await call(page, "viewSave", {
    id,
    viewId: "shift",
    name: "Session order",
    version: 0,
    settings,
    shared: true,
  })
  await call(page, "viewSave", { id, viewId: "own", name: "My notes", version: 0, settings, shared: false })
  const full = await enter(page)
  await button(full, "Views · All dialogue").click()
  await modal(page).locator(".dv-row").filter({ hasText: "Session order" }).click()
  await expect(full.locator("[data-line-id]").first()).toHaveAttribute("data-line-id", "cue96")
  await expect(button(full, "Export results · CSV · 92")).toBeEnabled()
  await button(full, "Arrange columns").click()
  await modal(page).getByLabel("Width (px) · Priority").fill("169")
  await confirm(page)
  await button(full, "Views · Session order").click()
  await button(modal(page), "Update view").click()
  await confirm(page)
  const library = await call<SavedView[]>(page, "viewList", { id })
  expect(library.find((v) => v.viewId === "shift")?.version).toBe(2)
  await page.reload()
  let seed = 193
  for (let n = 0; n < 520; n++) {
    const scene = makeScene("Additional scene " + n)
    scene.notes = Array.from({ length: 1500 }, () => {
      seed = (48271 * seed) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 潮"
    }).join("")
    project.scenes.push(scene)
  }
  expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
  await call(page, "expandScript", { id, revision: 1, project })
  const peer = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  try {
    peer.on("pageerror", (e) => errors.push(e.message))
    await signIn(peer, "admin")
    const requests: string[] = []
    peer.on("request", (req) => {
      if (req.url().endsWith("/api/call")) requests.push(req.postDataJSON().action)
    })
    await button(peer, project.title).click()
    await button(peer.locator(".pg-head"), "Dialogue").click()
    const table = peer.getByRole("dialog", { name: "Dialogue", exact: true })
    const form = modal(peer)
    await button(table, "Views · All dialogue").click()
    await expect(form.locator(".dv-row")).toHaveCount(2)
    await expect(form).not.toContainText("My notes")
    await form.locator(".dv-row").filter({ hasText: "Session order" }).click()
    const rows = table.locator("[data-line-id]")
    const row = (n: number) => table.locator('[data-line-id="cue' + n + '"]')
    await expect(rows.first()).toHaveAttribute("data-line-id", "cue96")
    await expect(rows).toHaveCount(40)
    await expect(row(96)).toContainText("East")
    await expect(row(96).locator('[data-column="field/priority"]')).toHaveText("96")
    const numberHeader = table.locator('th[data-column="field/priority"]')
    await expect(numberHeader).toHaveCSS("width", "169px")
    await expect(numberHeader).toHaveCSS("text-align", /^(end|right)$/)
    await button(table, "Views · Session order").click()
    await expect(button(form, "Update view")).toHaveCount(0)
    await expect(button(form, "Delete view")).toHaveCount(0)
    await button(form, "Close").click()
    await row(96).getByRole("checkbox").press("Space")
    await button(table, "Next page").click()
    await row(54).getByRole("checkbox").press("Space")
    await expect(button(table, "Export selection · CSV · 2")).toBeEnabled()
    await viewShot(peer, "production-" + browserName)
    await button(table, "Custom CSV").click()
    await button(form, "Clear").click()
    for (const name of ["ID", "Priority", "Studio"])
      await form.getByRole("checkbox", { name, exact: true }).press("Space")
    const expected = '"ID","Priority","Studio"\r\n"cue96","96","East"\r\n"cue54","54","East"\r\n'
    await expect(form.locator(".dv-preview pre")).toContainText("cue54")
    const file = peer.waitForEvent("download")
    await button(form, "Export").click()
    const csv = await readFile(await (await file).path(), "utf8")
    expect(csv).toBe("\uFEFF" + expected.replace('"ID"', '"id"'))
    await button(table, "Paste rows").click()
    await choose(peer, form.locator(".select__trigger").first(), "Use selected rows in grid order")
    await form.getByRole("textbox", { name: "Cells from a spreadsheet" }).fill("Studio A\nStudio B")
    await button(form, "Compare changes").click()
    await expect(form.locator(".gp-row code")).toHaveText(["cue96", "cue54"])
    await button(form, "Apply selected edits").click()
    await expect(row(54)).toContainText("Studio B")
    await expect(row(54).getByRole("checkbox")).toBeChecked()
    await expect(table.locator("header")).toContainText("Revision 3")
    await button(table, "Previous page").click()
    await expect(row(96)).toContainText("Studio A")
    await expect(row(95)).toContainText("Tide 95")
    await expect(row(96).getByRole("checkbox")).toBeChecked()
    await button(table, "Close").click()
    await button(peer.locator(".pg-head"), "Dialogue").click()
    await expect(row(96).getByRole("checkbox")).toBeChecked()
    expect(requests).not.toContain("get")
    expect(requests).not.toContain("openProject")
    expect(await call<SavedView[]>(page, "viewList", { id })).toEqual(library)
    expect(errors).toEqual([])
  } finally {
    await peer.close()
  }
})

test("paged authors can save a layout, filter across pages, recover a stale view and keep their selection", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(75000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await signIn(page, "editor")
  const project = productionScript()
  const { id } = project
  await call(page, "createPagedScript", { project })
  const settings = {
    ...productionSettings(),
    sorts: [],
    groups: [],
    columns: [{ id: "field/retired", width: 130, pinned: true }],
  }
  await call(page, "viewSave", {
    id,
    viewId: "retired",
    version: 0,
    name: "Old stage",
    shared: false,
    settings,
  })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  const grid = page.getByRole("dialog", { name: "Dialogue", exact: true })
  const form = modal(page)
  const rows = grid.locator("[data-line-id]")
  const row = (n: number) => grid.locator('[data-line-id="cue' + n + '"]')
  await button(grid, "Views · All dialogue").click()
  await form.locator(".dv-row").filter({ hasText: "Old stage" }).click()
  await expect(grid.getByRole("alert")).toContainText("unavailable data")
  await expect(rows).toHaveCount(0)
  await expect(button(grid, "Custom CSV")).toBeDisabled()
  await button(grid, "Arrange columns").click()
  for (const name of ["Text", "Priority", "Studio"]) await button(form, name).click()
  await button(form, "Pin column · Priority").click()
  await button(form, "Save").click()
  await expect(rows).toHaveCount(40)
  await button(grid, "Advanced filters").click()
  await button(form, "Add condition").click()
  const triggers = form.locator(".dv-rule .select__trigger")
  await choose(page, triggers.nth(0), "Priority")
  await choose(page, triggers.nth(1), "At least")
  await form.locator(".dv-rule input.input").fill("7")
  await button(form, "Save").click()
  await expect(rows.first()).toHaveAttribute("data-line-id", "cue7")
  await button(grid, "Sort").click()
  await button(form, "Add sort").click()
  await choose(page, form.locator(".select__trigger").first(), "Priority")
  await choose(page, form.locator(".select__trigger").nth(1), "Descending")
  await button(form, "Save").click()
  await expect(rows.first()).toHaveAttribute("data-line-id", "cue96")
  await expect(button(grid, "Export results · CSV · 90")).toBeEnabled()
  await button(grid, "Save as new view").click()
  await form.getByLabel("Name", { exact: true }).fill("Final calls")
  await button(form, "Save").click()
  await expect(button(grid, "Views · Final calls")).toBeEnabled()
  const list = await call<SavedView[]>(page, "viewList", { id })
  const saved = list.find((v) => v.name === "Final calls")!
  expect(saved).toMatchObject({
    shared: false,
    settings: { sorts: [{ column: "field/priority", direction: "descending" }] },
  })
  expect(saved.settings.columns[0].pinned).toBe(true)
  await button(grid, "Next page").click()
  await row(55).getByRole("checkbox").press("Space")
  await row(55).getByText("Tide 55 · 今日").click()
  const editor = row(55).getByRole("textbox")
  await editor.fill("Last light.")
  await editor.press("Enter")
  await expect(row(55)).toContainText("Last light.")
  await expect(row(55).getByRole("checkbox")).toBeChecked()
  await expect(row(55)).toBeFocused()
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(grid.locator(".pd-views")).toBeVisible()
  expect(await grid.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await grid.locator(".pd-scroll").evaluate((el) => {
    el.scrollLeft = el.scrollWidth
  })
  const sticky = row(55).locator('[data-column="field/priority"]')
  await expect(sticky).toBeInViewport()
  await expect(sticky).toHaveCSS("position", "sticky")
  await viewShot(page, "narrow-production-" + browserName)
  await grid.getByRole("searchbox").fill("East")
  await expect(button(grid, "Custom CSV")).toBeDisabled()
  await expect(row(96)).toBeVisible()
  await expect(row(55)).toHaveCount(0)
  await expect(button(grid, "Paste rows")).toBeDisabled()
  await grid.getByRole("searchbox").clear()
  await expect(button(grid, "Export selection · CSV · 1")).toBeEnabled()
  await page.setViewportSize({ width: 1280, height: 840 })
  await call(page, "viewSave", {
    id,
    viewId: saved.viewId,
    name: "Updated elsewhere",
    shared: false,
    version: 1,
    settings: saved.settings,
  })
  await button(grid, "Views · Final calls").click()
  await button(form, "Update view").click()
  await button(form, "Save").click()
  await expect(form.getByRole("alert")).toContainText("The saved view changed")
  await button(form, "Cancel").click()
  await button(grid, "Reset view").click()
  await expect(button(grid, "Views · All dialogue")).toBeEnabled()
  await button(grid, "Next page").click()
  await expect(row(55).getByRole("checkbox")).toBeChecked()
  expect(errors).toEqual([])
})

async function fieldGrid(page: Page, script: Project) {
  const { id } = script
  await call(page, "createPagedScript", { project: script })
  await call(page, "viewSave", {
    id,
    viewId: "mix",
    version: 0,
    name: "Sound desk",
    shared: false,
    settings: productionSettings(),
  })
  await button(page, "Refresh projects").click()
  await button(page, script.title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  const grid = page.getByRole("dialog", { name: "Dialogue", exact: true })
  const row = (n: number) => grid.locator('[data-line-id="cue' + n + '"]')
  await button(grid, "Views · All dialogue").click()
  await modal(page).locator(".dv-row").filter({ hasText: "Sound desk" }).click()
  await expect(row(96)).toBeVisible()
  return { grid, row }
}

test("paged production fields edit only checked values across pages and preserve the original saved layout", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(80000)
  await signIn(page, "editor")
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const script = productionScript()
  const { id } = script
  const { grid, row } = await fieldGrid(page, script)
  const form = page.locator(".lf-sheet")
  const edits: string[] = []
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call")) edits.push(req.postDataJSON().action)
  })
  await row(96).getByRole("checkbox").press("Space")
  await button(grid, "Next page").click()
  await row(55).getByRole("checkbox").press("Space")
  await button(grid, "Production fields").click()
  await expect(button(form, "Delete · Priority")).toBeDisabled()
  await button(form, "Add field").click()
  await form.getByLabel("Field name", { exact: true }).fill("Booth")
  await button(form, "Save fields").click()
  await expect(grid.locator("header")).toContainText("Revision 2")
  await expect(grid.getByRole("columnheader", { name: "Booth" })).toHaveCount(1)
  await expect(row(55).getByRole("checkbox")).toBeChecked()
  await button(grid, "Edit selection · 2").click()
  await page.getByRole("menuitem", { name: "Edit field values", exact: true }).click()
  const field = (name: string) => form.locator(".lf-list button").filter({ hasText: name })
  await expect(form.locator(".lf-existing")).toContainText("Mixed values")
  const input = form.getByLabel("Value", { exact: true })
  await input.fill("1.5")
  await expect(form.getByRole("alert")).toContainText("Enter a whole number")
  await button(form, "Undo").click()
  await field("Studio").click()
  await choose(page, form.locator(".select__trigger"), "East")
  await field("Delivered").click()
  await button(form, "Clear value").click()
  await field("Booth").click()
  await input.fill("B7 · 海")
  const apply = button(form, "Apply to selection")
  await expect(apply).toBeDisabled()
  await form.getByRole("checkbox").press("Space")
  await viewShot(page, "field-review-" + browserName)
  await apply.click()
  await expect(grid.locator("header")).toContainText("Revision 3")
  await expect(button(row(55), "B7 · 海 · Booth · cue55")).toBeVisible()
  await expect(button(row(55), "East · Studio · cue55")).toBeVisible()
  await expect(button(row(55), "— · Delivered · cue55")).toBeVisible()
  await expect(row(55).getByRole("checkbox")).toBeChecked()
  await button(row(55), "55 · Priority · cue55").press("Enter")
  await expect(input).toHaveValue("55")
  await input.fill("1")
  await button(form, "Save").click()
  await expect(grid.locator("header")).toContainText("Revision 4")
  await expect(grid.getByRole("alert")).toContainText("Some selected lines")
  await expect(button(grid, "Custom CSV")).toBeDisabled()
  await expect(button(grid, "Edit selection · 2")).toHaveCount(0)
  expect(edits.filter((a) => a === "applyScriptDialogue")).toHaveLength(2)
  expect(edits).not.toContain("openProject")
  expect(edits).not.toContain("get")
  const views = await call<SavedView[]>(page, "viewList", { id })
  expect(views[0].settings).toEqual(productionSettings())
  const restored = await call(page, "compactScript", { id, revision: 4 })
  const key = restored.lineFields!.find((f) => f.name === "Booth")!.id
  for (const n of [96, 55]) {
    const values = script.scenes[n - 1].blocks[0].meta!.values!
    delete values.read
    values.stage = "east"
    values[key] = "B7 · 海"
    if (n === 55) values.priority = 1
  }
  expect(restored.scenes).toEqual(script.scenes)
  expect(errors).toEqual([])
})

test("paged field drafts survive a conflicting write and omitted checks block the whole selection", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(65000)
  await signIn(page, "editor")
  const script = productionScript()
  script.scenes[94].omitted = true
  script.scenes[94].productionNumber = "95A"
  const { grid, row } = await fieldGrid(page, script)
  const pick = (n: number) => row(n).getByRole("checkbox").press("Space")
  await pick(96)
  await pick(95)
  await button(grid, "Edit selection · 2").click()
  await page.getByRole("menuitem", { name: "Edit field values", exact: true }).click()
  await expect(modal(page).getByRole("alert")).toContainText("Omitted · 1")
  await button(modal(page), "Close").click()
  await expect(row(95).locator(".pd-field")).toHaveCount(0)
  await pick(95)
  await button(row(96), "96 · Priority · cue96").click()
  await page.setViewportSize({ width: 390, height: 780 })
  const form = page.locator(".lf-sheet")
  const input = form.getByLabel("Value", { exact: true })
  await input.fill("12")
  await call(page, "applyScriptDialogue", {
    id: script.id,
    revision: 1,
    lineIds: ["cue96"],
    change: { values: { priority: 42 } },
  })
  await button(form, "Save").click()
  await expect(form.getByRole("alert")).toContainText("The script changed")
  await expect(input).toHaveValue("12")
  await expect(input).toBeInViewport()
  await expect(button(form, "Save")).toHaveCount(0)
  await viewShot(page, "field-conflict-" + browserName)
  await button(form, "Load latest").click()
  await button(modal(page), "Cancel").click()
  await expect(input).toHaveValue("12")
  await button(form, "Load latest").click()
  await button(modal(page), "Discard").click()
  await expect(form).toHaveCount(0)
  await expect(grid.locator("header")).toContainText("Revision 2")
  await expect(button(row(96), "42 · Priority · cue96")).toBeVisible()
  await expect(row(96).getByRole("checkbox")).toBeChecked()
  await expect(row(96)).toBeFocused()
  const result = await call<{ counts: Record<string, { value: number }> }>(page, "scriptLineFields", {
    id: script.id,
    revision: 2,
    lineIds: ["cue96"],
  })
  expect(result.counts.priority.value).toBe(42)
})

test("the All dialogue preset restores the same workbook order and scope across both storage switches", async ({
  page,
  signIn,
}) => {
  test.setTimeout(80000)
  await page.setViewportSize({ width: 1540, height: 980 })
  await signIn(page, "editor")
  const input = productionScript()
  input.scenes[47].omitted = true
  input.scenes[47].productionNumber = "48A"
  const project = await call(page, "save", { project: input })
  const { id } = project
  const all = project.scenes.filter((s) => !s.omitted).map((s) => s.blocks[0].id)
  const sorted = all.slice(4).reverse()
  await call(page, "viewSave", {
    id,
    viewId: "calls",
    name: "Priority calls",
    version: 0,
    settings: productionSettings(),
    shared: false,
  })
  const library = await call<SavedView[]>(page, "viewList", { id })
  async function check(grid: Locator, revision: number) {
    async function verify(from: string, name: string, first: string, count: number, expected: string[]) {
      await button(grid, "Views · " + from).click()
      await modal(page).locator(".dv-row").filter({ hasText: name }).click()
      await expect(grid.locator("[data-line-id]").first()).toHaveAttribute("data-line-id", first)
      await expect(button(grid, "Export results · CSV · " + count)).toBeEnabled()
      await button(grid, "Excel review").click()
      const review = page.getByRole("dialog", { name: "Excel review", exact: true })
      await expect(review.locator(".xr-preview")).toContainText("Lines · " + expected.length)
      await expect(review.locator(".xr-row").first()).toContainText("Tide " + first.slice(3) + " · 今日")
      const sent = page.waitForRequest(
        (r) => r.url().endsWith("/api/call") && r.postDataJSON().action === "workbookExport",
      )
      const exported = page.waitForEvent("download")
      await button(review, "Export workbook").click()
      expect((await sent).postDataJSON().payload).toEqual({ id, revision, lineIds: expected })
      expect((await exported).suggestedFilename()).toMatch(/\.xlsx$/i)
      await button(review, "Close").click()
      await expect(review).toHaveCount(0)
    }
    await verify("All dialogue", "Priority calls", "cue96", 92, sorted)
    await verify("Priority calls", "All dialogue", "cue1", 96, all)
    expect(await call<SavedView[]>(page, "viewList", { id })).toEqual(library)
  }
  await check(await enter(page), 1)
  await call(page, "expandScript", { id, revision: 1, project })
  await page.reload()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  await check(page.getByRole("dialog", { name: "Dialogue", exact: true }), 2)
  await call(page, "compactScript", { id, revision: 2 })
  await page.reload()
  await check(await enter(page), 3)
})

test("a saved dialogue filter compares an oversized checkpoint after compaction and tracks local edits", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await signIn(page, "editor")
  const project = await call(page, "save", { project: productionScript() })
  const { id } = project
  project.scenes[0].blocks[0].text = "Old recording"
  project.scenes[95].blocks[0].meta!.assignee = "Second unit"
  let seed = 7243
  for (let i = 0; i < 465; i++) {
    const scene = makeScene("Field report " + i)
    scene.notes = Array.from({ length: 1650 }, () => {
      seed = (seed * 48271) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 潮"
    }).join("")
    project.scenes.push(scene)
  }
  expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
  await call(page, "expandScript", { id, revision: 1, project })
  await call(page, "checkpointCreate", { id, revision: 2, name: "Field read", note: "", color: "blue" })
  await call(page, "viewSave", {
    id, viewId: "large", name: "Session changes", version: 0, shared: false,
    settings: { ...productionSettings(), groups: [], since: 2 },
  })
  await call(page, "restoreScriptRevision", { id, revision: 2, fromRevision: 1 })
  const restored = await call(page, "compactScript", { id, revision: 3 })
  expect(restored.id).toBe(id)
  const grid = await enter(page)
  await button(grid, "Views · All dialogue").click()
  await modal(page).locator(".dv-row").filter({ hasText: "Session changes" }).click()
  await expect(button(grid, "Export results · CSV · 2")).toBeEnabled()
  const rows = grid.locator("[data-line-id]")
  await expect(rows.locator(".pg-text")).toHaveText(["Tide 96 · 今日", "Tide 1 · 今日"])
  await viewShot(page, "checkpoint-" + browserName)
  const line = grid.locator('[data-line-id="cue1"]')
  await line.locator(".pg-mark [data-slot=checkbox-control]").click()
  await line.locator(".pg-text").click()
  const compare = Promise.withResolvers<void>()
  const save = Promise.withResolvers<void>()
  const failRead = Promise.withResolvers<void>()
  let interrupt = false
  const drafts: Project["scenes"][] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "dialogueCheckpoint") {
      drafts.push(payload.scenes)
      if (interrupt) {
        interrupt = false
        await failRead.promise
        return route.abort("failed")
      }
      await compare.promise
    }
    if (action === "save" || action === "saveScenes") await save.promise
    await route.continue()
  })
  const exportLine = button(grid, "Export selection · CSV · 1")
  try {
    await line.locator("textarea").fill("Old recording")
    await page.keyboard.press("Shift+Tab")
    await expect.poll(() => drafts.length).toBe(1)
    expect(drafts[0].map((s) => s.id)).toEqual(["landing1"])
    expect(drafts[0][0].notes).toBe("")
    await expect(exportLine).toBeDisabled()
    await expect(button(grid, "Workload")).toBeDisabled()
    await expect(rows.first().locator("textarea")).toBeFocused()
    compare.resolve()
    await expect(grid.getByRole("alert")).toContainText("None of the selected lines")
    await expect(rows.first().locator("textarea")).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(rows.locator(".pg-text")).toHaveText(["Tide 96 · 今日"])
    await expect(exportLine).toBeDisabled()
    await page.keyboard.press("Control+z")
    await expect(line).toHaveAttribute("data-marked", "true")
    await expect(exportLine).toBeEnabled()

    // A disconnected comparison must not discard text typed in the next cell.
    interrupt = true
    await line.locator(".pg-text").click()
    await line.locator("textarea").fill("Take two")
    await page.keyboard.press("Shift+Tab")
    const next = rows.first().locator("textarea")
    await next.fill("Still typing")
    failRead.resolve()
    const retry = button(grid, "Try again")
    await expect(retry).toBeVisible()
    await expect(exportLine).toBeDisabled()
    await expect(next).toBeFocused()
    await expect(next).toHaveValue("Still typing")
    await page.keyboard.press("Escape")
    await retry.click()
    await expect(exportLine).toBeEnabled()
    await expect(line.locator(".pg-text")).toHaveText("Take two")
  } finally {
    compare.resolve()
    failRead.resolve()
    save.resolve()
  }
  expect(errors).toEqual([])
})

test("dialogue handoff resumes checked rows, hidden omissions, order and position in the same project", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(80000)
  await page.setViewportSize({ width: 1540, height: 980 })
  await signIn(page, "editor")
  const input = productionScript()
  input.scenes[47].omitted = true
  input.scenes[47].productionNumber = "48A"
  const project = await call(page, "save", { project: input })
  const { id } = project
  await call(page, "viewSave", {
    id, viewId: "shift", name: "Session order", version: 0, settings: productionSettings(), shared: false,
  })
  const complete = await enter(page)
  const desk = page.getByRole("dialog", { name: "Dialogue", exact: true })
  const rows = (grid: Locator) => grid.locator("[data-line-id]")
  const row = (grid: Locator, n: number) => grid.locator('[data-line-id="cue' + n + '"]')
  const selected = (grid: Locator, n: number) => button(grid, "Export selection · CSV · " + n)
  const toggle = async (grid: Locator, n: number) =>
    row(grid, n).locator("[data-slot=checkbox-control]").first().click()
  const omitted = (grid: Locator) => grid.getByRole("checkbox", { name: "Include omitted scenes" })
  const expand = "Switch to paged script"
  const compact = "Switch to full editor"
  async function grow() {
    await button(page, "File").click()
    await page.getByRole("menuitem", { name: expand }).click()
    await button(page.getByRole("dialog", { name: expand }), expand).click()
    await expect(desk).toBeVisible()
    await expect(button(desk, "Views · Session order")).toBeVisible()
  }
  async function shrink() {
    await button(desk, "Close").click()
    await button(page, compact).click()
    await button(page.getByRole("dialog", { name: compact }), compact).click()
    await tab(page, "Dialogue").click()
    await expect(button(complete, "Views · Session order")).toBeVisible()
  }
  await button(complete, "Views · All dialogue").click()
  await modal(page).locator(".dv-row").filter({ hasText: "Session order" }).click()
  await expect(rows(complete).first()).toHaveAttribute("data-line-id", "cue96")
  await toggle(complete, 95)
  await button(complete, "Next page").click()
  await toggle(complete, 48)
  await expect(selected(complete, 2)).toBeEnabled()
  await omitted(complete).press("Space")
  await expect(selected(complete, 2)).toBeDisabled()
  await expect(button(complete, "Remove from selection · 1")).toBeVisible()
  await button(complete, "Next page").click()
  const resume: { lineIds: string[]; anchor?: string }[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call") || req.method() !== "POST") return
    const { action, payload } = req.postDataJSON()
    if (action === "scriptDialogue" && payload.resume) resume.push(payload.resume)
  })
  await grow()
  await expect(rows(desk).first()).toHaveAttribute("data-line-id", "cue56")
  expect(resume.some((r) => r.anchor === "cue56" && r.lineIds.join() === "cue95,cue48")).toBe(true)
  await expect(omitted(desk)).not.toBeChecked()
  await expect(selected(desk, 2)).toBeDisabled()
  await expect(button(desk, "Remove from selection · 1")).toBeVisible()
  await viewShot(page, "handoff-blocked-" + browserName)
  await shrink()
  await expect(rows(complete).first()).toHaveAttribute("data-line-id", "cue56")
  await expect(omitted(complete)).not.toBeChecked()
  await expect(selected(complete, 2)).toBeDisabled()
  await expect(button(complete, "Remove from selection · 1")).toBeVisible()
  await omitted(complete).press("Space")
  await expect(selected(complete, 2)).toBeEnabled()
  await button(complete, "Next page").click()
  await expect(row(complete, 48).getByRole("checkbox")).toBeChecked()
  await grow()
  await expect(row(desk, 48)).toHaveAttribute("data-checked", "true")
  await toggle(desk, 48)
  await button(desk, "Next page").click()
  await toggle(desk, 6)
  await expect(selected(desk, 2)).toBeEnabled()
  const csv = async (grid: Locator) => {
    const pending = page.waitForEvent("download")
    await selected(grid, 2).click()
    return readFile(await (await pending).path(), "utf8")
  }
  const report = async (grid: Locator) => {
    await button(grid, "Custom CSV").click()
    const preview = modal(page)
    await button(preview, "Clear").click()
    for (const name of ["ID", "Priority", "Studio"])
      await preview.getByRole("checkbox", { name, exact: true }).press("Space")
    const pending = page.waitForEvent("download")
    await button(preview, "Export").click()
    const content = await readFile(await (await pending).path(), "utf8")
    expect(content.match(/cue[0-9]+/g)).toEqual(["cue95", "cue6"])
    return content
  }
  const pagedCsv = await csv(desk)
  const pagedReport = await report(desk)
  await shrink()
  await expect(rows(complete).first()).toHaveAttribute("data-line-id", "cue16")
  await expect(row(complete, 6).getByRole("checkbox")).toBeChecked()
  const output = await csv(complete)
  expect(output.match(/cue[0-9]+/g)).toEqual(["cue6", "cue95"])
  expect(pagedCsv).toBe(output)
  expect(await report(complete)).toBe(pagedReport)
  const returned = await call(page, "get", { id })
  expect(returned.revision).toBe(5)
  expect(returned.scenes).toEqual(project.scenes)
})
