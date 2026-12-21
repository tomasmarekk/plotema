import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeProject, makeScene, type Project, type Block } from "../src/model"
import { example } from "../src/example"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
const desk = (p: Page) => p.getByRole("dialog", { name: "Dialogue workload", exact: true })
const top = (p: Page) => p.getByRole("dialog").last()
const grid = (p: Page) => p.locator(".production-grid:not(.pg-compact)")
const totals = (p: Page) => desk(p).locator(".wl-totals strong")
const detail = (p: Page) => desk(p).locator(".wl-detail")
const row = (p: Page, name: string) =>
  desk(p)
    .locator(".table__row")
    .filter({ has: button(p, name) })
const tab = (p: Page, name: string) => desk(p).getByRole("tab", { name, exact: true })
async function choose(page: Page, key: string, name: string) {
  await button(desk(page), key).click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}
async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}
async function enter(page: Page, p: Project) {
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Dialogue", exact: true }).click()
  await button(grid(page), "Workload").click()
  await expect(desk(page).locator(".wl-totals")).toBeVisible()
}
const line = (id: string, text: string, speaker = "river", meta?: Block["meta"]): Block => ({
  id,
  text,
  speaker,
  kind: "dialogue",
  meta,
})
async function rewrite(page: Page) {
  const s = makeProject("Winter train", "Departure")
  s.characters = [
    { id: "river", name: "River", color: "#c8c0ff", description: "", profile: { actor: "Robin Gray" } },
    { id: "lee", name: "Lee", color: "#6fc1be", description: "", profile: { actor: "J. Luna" } },
    { id: "ava", name: "Ava", color: "#bf9545", description: "", profile: { actor: "Robin Gray" } },
  ]
  s.lineFields = [{ id: "studio", name: "Sound stage", kind: "text" }]
  s.scenes.push(makeScene("A night crossing"), {
    ...makeScene("Outtakes"),
    omitted: true,
    productionNumber: "103",
  })
  s.scenes[0].blocks = [
    line("rewrite", "We leave tomorrow", "river", { voice: "recorded" }),
    line("cut", "The storm passed", "lee"),
    line("transfer", "Get on board", "lee"),
    line("untouched", "Time to go", "ava", {
      status: "final",
      voice: "recorded",
      translations: { fr: { text: "En route", status: "final" } },
    }),
  ]
  s.scenes[1].blocks = [
    line("off", "I see nothing", "", { assignee: "Sam", values: { studio: "Stage Two" } }),
  ]
  s.scenes[2].blocks = [line("omitted", "This scene was omitted", "river")]
  const p = await request(page, "save", { project: s })
  await request(page, "checkpointCreate", {
    id: p.id,
    revision: p.revision,
    name: "Read-through",
    note: "",
    color: "blue",
  })
  p.scenes[0].blocks = [
    line("rewrite", "We leave tonight", "river", {
      voice: "pickup",
      status: "review",
      values: { studio: "Stage One" },
    }),
    p.scenes[0].blocks[3],
    line("new", "Bell at midnight", "lee", { voice: "pending", values: { studio: "Stage Two" } }),
  ]
  p.scenes[1].blocks.push(
    line("transfer", "Get on board", "river", { voice: "pending", values: { studio: "Stage One" } }),
  )
  return request(page, "save", { project: p })
}
async function compare(page: Page) {
  await button(desk(page), "Compare with").click()
  await top(page)
    .getByRole("button", { name: /Read-through/ })
    .click()
  await expect(tab(page, "Changes")).toHaveAttribute("aria-selected", "true")
}

test("a zero net rewrite still shows additions, removals, edits, transfers and the original words", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const s = await rewrite(page)
  await enter(page, s)
  await expect(totals(page)).toHaveText(["5", "15", "4", "4", "1"])
  await compare(page)
  await expect(totals(page)).toHaveText(["1", "1", "1", "1", "1"])
  await expect(row(page, "Total").locator('[data-key="delta"]')).toHaveText("0")
  await row(page, "Lee").locator('[data-key="left"]').click()
  await expect(detail(page)).toContainText("Get on board")
  await expect(detail(page).locator(".wl-reading")).toHaveCount(1)
  await row(page, "Lee").locator('[data-key="removed"]').click()
  await expect(detail(page)).toContainText("The storm passed")
  await expect(detail(page).locator(".wl-reading button")).toHaveCount(0)
  await expect(detail(page).locator("footer button")).toBeDisabled()
  await row(page, "River").locator('[data-key="edited"]').click()
  await expect(detail(page)).toContainText("We leave tomorrow")
  await expect(detail(page)).toContainText("We leave tonight")
  await button(detail(page), "Open in script · rewrite").click()
  await expect(desk(page)).toHaveCount(0)
  await expect(page.locator("#b-rewrite")).toBeFocused()
  expect((await request(page, "get", { id: s.id })).revision).toBe(2)
})

test("select a studio batch across scenes, compare that scope and export a real workbook", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const s = await rewrite(page)
  await enter(page, s)
  await choose(page, "Group by", "Sound stage")
  await row(page, "Stage One").locator('[data-key="remaining"]').click()
  await expect(detail(page).locator(".wl-reading")).toHaveCount(2)
  await expect(detail(page).locator(".wl-batch")).toContainText("Source words 6")
  await expect(detail(page).locator(".wl-batch")).toContainText("00:02.250")
  await button(detail(page), "Select in Dialogue · 2").click()
  await button(top(page), "Confirm").click()
  await expect(grid(page).locator('[data-marked="true"]')).toHaveCount(2)
  await button(grid(page), "Workload").click()
  await expect(button(desk(page), "Line scope")).toContainText("Selected lines · 2")
  await compare(page)
  await expect(totals(page)).toHaveText(["0", "0", "1", "1", "1"])
  await choose(page, "Line scope", "All dialogue")
  await expect(totals(page)).toHaveText(["1", "1", "1", "1", "1"])
  await button(desk(page), "Export workbook").click()
  await expect(top(page)).toContainText("excludes dialogue text")
  const ready = page.waitForEvent("download")
  await button(top(page), "Export").click()
  const download = await ready
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/)
  const bytes = await readFile(await download.path())
  expect(bytes.readUInt32LE(0)).toBe(0x04034b50)
  expect(bytes.includes(Buffer.from("xl/worksheets/sheet3.xml"))).toBe(true)
  await expect(desk(page)).toBeVisible()
})

test("group shared performers, distinguish translation and voice work, and include omissions on demand", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const s = await rewrite(page)
  await button(page, "Refresh projects").click()
  await button(page, s.title).click()
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Dialogue workload", exact: true }).click()
  await choose(page, "Group by", "Voice actor")
  await expect(row(page, "Robin Gray").locator('[data-key="lines"]')).toHaveText("3")
  await choose(page, "Text language", "Français")
  await expect(totals(page)).toHaveText(["5", "15", "2", "4", "1"])
  await tab(page, "Progress").click()
  await row(page, "Robin Gray").locator('[data-key="missing"]').click()
  await expect(detail(page).locator(".wl-reading")).toHaveCount(2)
  await expect(detail(page)).toContainText("Translation missing")
  await detail(page).locator("input").fill("rewrite")
  await expect(detail(page).locator(".wl-reading")).toHaveCount(1)
  await expect(detail(page)).toContainText("Pickup")
  await desk(page).getByText("Include omitted scenes", { exact: true }).click()
  await expect(row(page, "Robin Gray").locator('[data-key="lines"]')).toHaveText("4")
  await expect(row(page, "Unassigned").locator('[data-key="lines"]')).toHaveText("1")
})

test("a newer saved revision blocks stale export and keeps the workbook dialog open", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const s = await request(page, "save", { project: example() })
  await enter(page, s)
  await button(desk(page), "Export workbook").click()
  await request(page, "save", { project: { ...s, title: "New session" } })
  let downloaded = false
  page.on("download", () => {
    downloaded = true
  })
  await button(top(page), "Export").click()
  await expect(top(page).getByRole("alert")).toBeVisible()
  expect(downloaded).toBe(false)
  await button(top(page), "Cancel").click()
  await choose(page, "Group by", "Scene")
  await expect(desk(page).getByRole("alert")).toBeVisible()
  await expect(totals(page)).toHaveCount(0)
})

test("page a large cast, sort by speaker and gather a filtered translation batch", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const s = makeProject("Night Service", "Crew roll")
  s.characters = Array.from({ length: 85 }, (_, i) => ({
    id: "crew-" + i,
    name: "Crew " + (i + 1),
    description: "",
    color: "#bf9545",
  }))
  s.scenes[0].blocks = s.characters.flatMap(({ id }) => [
    line("a-" + id, "Night watch", id, { translations: { fr: { text: "La garde", status: "final" } } }),
    line("b-" + id, "Day watch", id),
  ])
  await enter(page, await request(page, "save", { project: s }))
  await page.setViewportSize({ width: 880, height: 615 })
  const master = desk(page).locator(".wl-master")
  const count = master.locator(".table__footer")
  await expect(count).toContainText("1–35 / 85")
  await master.getByRole("columnheader", { name: "Speaker" }).click()
  await expect(master.locator(".wl-name").nth(1)).toHaveAccessibleName("Crew 1")
  await count.getByRole("button").nth(1).click()
  await expect(count).toContainText("36–70 / 85")
  await expect(master.locator(".wl-name").nth(1)).toHaveAccessibleName("Crew 36")
  await button(detail(page), "Line details · 13–24").click()
  await expect(detail(page).locator(".wl-reading").first()).toHaveAttribute("data-id", "a-crew-6")
  await master.locator("input").fill("Crew 85")
  await expect(count).toContainText("1–1 / 1")
  await expect(totals(page).first()).toHaveText("170")
  await detail(page).locator("input").fill("Day watch")
  await expect(detail(page).locator(".wl-batch")).toContainText("Source words 170")
  await button(master, "Crew 85").click()
  await expect(detail(page).locator("input")).toHaveValue("")
  await expect(detail(page).locator(".wl-reading")).toHaveCount(2)
  await button(desk(page), "Close").click()
  const query = grid(page).locator(".pg-query input")
  await query.fill("Night watch")
  await button(grid(page), "Workload").click()
  await expect(button(desk(page), "Line scope")).toContainText("Filtered lines · 85")
  await choose(page, "Text language", "Français")
  await expect(totals(page)).toHaveText(["85", "170", "170", "85", "0"])
  await expect(detail(page).locator(".wl-batch")).toContainText("Translated words 170")
  await detail(page).locator("input").fill("a-crew-84")
  await button(detail(page), "Select in Dialogue · 1").click()
  await button(top(page), "Confirm").click()
  await expect(grid(page).locator('[data-marked="true"]')).toHaveAttribute("data-line-id", "a-crew-84")
  await expect(button(grid(page), "Translation · Français")).toContainText("Français")
})

test("a compact screen reveals the selected lines without overflowing the report", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await enter(page, await rewrite(page))
  await page.setViewportSize({ width: 430, height: 760 })
  await button(desk(page).locator(".wl-master"), "River").click()
  await expect(detail(page).locator(".wl-reading")).toHaveCount(2)
  await expect(detail(page).locator("footer button")).toBeInViewport()
  for (const selector of [
    ".modal__body",
    ".wl-settings",
    ".wl-panes",
    ".wl-totals",
    ".wl-detail",
    ".wl-batch",
  ]) {
    const overflow = await desk(page)
      .locator(selector)
      .evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow, selector).toBeLessThanOrEqual(1)
  }
})

async function pagedGrid(page: Page, project: Project) {
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  return page.getByRole("dialog", { name: "Dialogue", exact: true })
}

test("paged workload compares an earlier full checkpoint and follows transferred dialogue above the editor limit", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(95000)
  await signIn(page, "editor")
  const project = await rewrite(page)
  let seed = 3617
  for (let i = 0; i < 465; i++) {
    const scene = makeScene("Log " + i)
    scene.notes = Array.from({ length: 1650 }, () => {
      seed = (seed * 48271) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 潮"
    }).join("")
    project.scenes.push(scene)
  }
  expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
  const { id } = project
  await request(page, "expandScript", { id, revision: 2, project })
  const errors: string[] = [],
    actions: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
  })
  const table = await pagedGrid(page, project)
  await button(table, "Workload").click()
  await expect(totals(page)).toHaveText(["5", "15", "4", "4", "1"])
  await compare(page)
  await expect(totals(page)).toHaveText(["1", "1", "1", "1", "1"])
  await row(page, "Lee").locator('[data-key="removed"]').click()
  await expect(detail(page)).toContainText("The storm passed")
  await expect(detail(page).locator("footer button")).toBeDisabled()
  await row(page, "Lee").locator('[data-key="left"]').click()
  await expect(detail(page)).toContainText("Get on board")
  await row(page, "River").locator('[data-key="edited"]').click()
  await expect(detail(page)).toContainText("We leave tomorrow")
  await detail(page).locator("input").fill("tomorrow")
  await expect(detail(page)).toContainText("We leave tonight")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/compare-" + browserName + ".png",
      animations: "disabled",
    })
  await choose(page, "Group by", "Sound stage")
  await expect(row(page, "Stage One").locator('[data-key="lines"]')).toHaveText("2")
  await row(page, "Stage One").locator('[data-key="lines"]').click()
  await button(detail(page), "Select in Dialogue · 2").click()
  await button(top(page), "Confirm").click()
  for (const key of ["rewrite", "transfer"])
    await expect(table.locator('[data-line-id="' + key + '"]').getByRole("checkbox")).toBeChecked()
  await button(table, "Workload").click()
  await expect(button(desk(page), "Line scope")).toContainText("Selected lines · 2")
  await compare(page)
  await expect(totals(page)).toHaveText(["0", "0", "1", "1", "1"])
  await choose(page, "Line scope", "All dialogue")
  await expect(totals(page)).toHaveText(["1", "1", "1", "1", "1"])
  await button(desk(page), "Export workbook").click()
  const ready = page.waitForEvent("download")
  await button(top(page), "Export").click()
  const bytes = await readFile(await (await ready).path())
  expect(bytes.includes(Buffer.from("xl/worksheets/sheet3.xml"))).toBe(true)
  await row(page, "River").locator('[data-key="edited"]').click()
  await button(detail(page), "Open in script · rewrite").click()
  await expect(page.locator(".scene-writer textarea:focus")).toHaveValue("We leave tonight")
  expect(actions).not.toContain("get")
  expect(actions).not.toContain("openProject")
  expect(errors).toEqual([])
})

test("paged workload pages a filtered language batch, selects every match and finds an old paged cue after compaction", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(75000)
  await signIn(page, "editor")
  const project = await rewrite(page)
  const { id } = project
  for (let i = 1; i <= 86; i++)
    project.scenes.push({
      ...makeScene("Landing " + i),
      blocks: [
        line("cue" + i, "Call " + i + " · 今日", i % 2 ? "river" : "ava", {
          voice: i % 3 === 0 ? "pickup" : "pending",
          translations: { fr: { text: "Message " + i, status: i % 2 ? "draft" : "final" } },
        }),
      ],
    })
  await request(page, "expandScript", { id, revision: 2, project })
  await request(page, "checkpointCreate", { id, revision: 3, name: "Studio call", note: "", color: "blue" })
  const table = await pagedGrid(page, project)
  await table.getByLabel("Search script", { exact: true }).fill("Call ")
  await expect(button(table, "Export results · CSV · 86")).toBeVisible()
  await button(table, "Workload").click()
  await expect(button(desk(page), "Line scope")).toContainText("Filtered lines · 86")
  await choose(page, "Group by", "Voice actor")
  await choose(page, "Text language", "Français")
  await expect(row(page, "Robin Gray").locator('[data-key="lines"]')).toHaveText("86")
  await expect(detail(page).locator(".wl-batch")).toContainText("Translated words 172")
  await button(detail(page), "Next page").click()
  await expect(detail(page).locator(".wl-reading").first()).toHaveAttribute("data-id", "cue21")
  await button(detail(page), "Previous page").click()
  await expect(detail(page).locator(".wl-reading").first()).toHaveAttribute("data-id", "cue1")
  await tab(page, "Progress").click()
  await row(page, "Robin Gray").locator('[data-key="pickup"]').click()
  await expect(button(detail(page), "Select in Dialogue · 28")).toBeEnabled()
  await detail(page).locator("input").fill("Message 84")
  await expect(detail(page).locator(".wl-reading").first()).toHaveAttribute("data-id", "cue84")
  await expect(button(detail(page), "Select in Dialogue · 1")).toBeEnabled()
  await page.setViewportSize({ width: 430, height: 760 })
  await expect(detail(page).locator("input")).toHaveValue("Message 84")
  await detail(page).scrollIntoViewIfNeeded()
  await expect(button(detail(page), "Select in Dialogue · 1")).toBeEnabled()
  await expect.poll(() => desk(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/narrow-" + browserName + ".png",
      animations: "disabled",
    })
  await page.setViewportSize({ width: 1480, height: 940 })
  await expect(detail(page).locator("input")).toHaveValue("Message 84")
  await detail(page).locator("input").clear()
  await button(detail(page), "Select in Dialogue · 28").click()
  await button(top(page), "Confirm").click()
  await expect(button(table, "Export selection · CSV · 28")).toBeEnabled()
  await expect(table.locator('[data-line-id="cue3"]')).toContainText("Message 3")
  await expect(table.locator('[data-line-id="cue3"]').getByRole("checkbox")).toBeChecked()
  await expect(table.locator('[data-line-id="cue4"]').getByRole("checkbox")).not.toBeChecked()
  await button(table, "Next page").click()
  await button(table, "Next page").click()
  await expect(table.locator('[data-line-id="cue84"]').getByRole("checkbox")).toBeChecked()
  await page.reload()
  const full = await request(page, "compactScript", { id, revision: 3 })
  full.scenes.at(-1)!.blocks[0].text = "New wording"
  await request(page, "save", { project: full })
  await enter(page, full)
  await button(desk(page), "Compare with").click()
  await top(page)
    .getByRole("button", { name: /Studio call/ })
    .click()
  await expect(totals(page)).toHaveText(["0", "0", "1", "0", "0"])
  await row(page, "Ava").locator('[data-key="edited"]').click()
  await expect(detail(page)).toContainText("Call 86 · 今日")
  await expect(detail(page)).toContainText("New wording")
  await button(detail(page), "Select in Dialogue · 1").click()
  await button(top(page), "Confirm").click()
  await expect(grid(page).locator('[data-marked="true"]')).toHaveAttribute("data-line-id", "cue86")
})

test("paged workload rejects stale confirmation without changing the existing grid selection", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await rewrite(page)
  const { id } = project
  await request(page, "expandScript", { id, revision: 2, project })
  const table = await pagedGrid(page, project)
  const check = (line: string) => table.locator('[data-line-id="' + line + '"]').getByRole("checkbox")
  await check("new").press("Space")
  await button(table, "Workload").click()
  await expect(button(desk(page), "Line scope")).toContainText("Selected lines · 1")
  await choose(page, "Line scope", "All dialogue")
  await button(detail(page), "Select in Dialogue · 5").click()
  project.scenes[0].blocks[0].text = "We leave at dawn"
  await request(page, "saveScenes", { id, revision: 3, scenes: [project.scenes[0]] })
  await button(top(page), "Confirm").click()
  await expect(top(page).getByRole("alert")).toBeVisible()
  await button(top(page), "Cancel").click()
  await button(desk(page), "Close").click()
  await expect(button(table, "Export selection · CSV · 1")).toBeEnabled()
  await expect(check("new")).toBeChecked()
  await expect(check("rewrite")).not.toBeChecked()
  const saved = await request<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
    id,
    revision: 4,
    position: 0,
    sceneId: project.scenes[0].id,
  })
  expect(saved.scene.blocks[0].text).toBe("We leave at dawn")
})
