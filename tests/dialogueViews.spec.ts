import { readFile } from "node:fs/promises"
import { expect, type Page, type Locator } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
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
