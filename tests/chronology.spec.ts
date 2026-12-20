import { readFile } from "node:fs/promises"
import { expect, type Page, type Locator } from "@playwright/test"
import { example } from "../src/example"
import { makeScene, type Project, type StoryEvent } from "../src/model"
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
function sample() {
  const project = example()
  project.calendarOrigin = "1948-10-19"
  project.locations!.push(
    ...[
      ["pier", "Packet pier"],
      ["boat", "The Curlew"],
      ["office", "Harbour office"],
    ].map(([id, name]) => ({ id, name, description: "" })),
  )
  function event(
    id: string,
    title: string,
    start: number,
    duration: number,
    sceneId: string,
    locationId: string,
    characters: string[],
    arc: string,
    branch = "",
    after = "",
    delay = 0,
  ): StoryEvent {
    return {
      id,
      title,
      start,
      duration,
      sceneId: sceneId || undefined,
      description: "",
      color: project.storylines!.find((a) => a.id === arc)!.color,
      status: "review",
      locationId,
      characterIds: characters,
      storylineIds: [arc],
      branch,
      after: after ? [{ eventId: after, delay }] : [],
    }
  }
  project.events = [
    event("ferry", "The last crossing", 975, 75, "", "boat", ["eli"], "signal"),
    event("pages", "The missing page", 1040, 25, "log", "office", ["ida"], "manifest"),
    event("arrival", "The night watch", 1140, 60, "watch", "north-point", ["mara"], "signal"),
    event(
      "call",
      "The first distress call",
      1205,
      18,
      "answer",
      "north-point",
      ["mara"],
      "signal",
      "",
      "arrival",
      5,
    ),
    event("key", "Return the key", 1195, 15, "", "pier", ["mara"], "fare"),
    event(
      "rescue",
      "Follow the flare",
      1245,
      75,
      "reef",
      "boat",
      ["eli", "mara"],
      "signal",
      "Rescue",
      "call",
      10,
    ),
    event(
      "names",
      "Read the names",
      1255,
      25,
      "list",
      "office",
      ["mara", "ida"],
      "manifest",
      "Silence",
      "call",
      15,
    ),
    event("stairs", "Someone on the stairs", 1310, 20, "stairs", "north-point", ["ida"], "manifest"),
    event("dark", "Lights out", 1340, 35, "dark", "north-point", ["eli"], "fare", "Silence"),
    event("relief", "A debt repaid", 1365, 40, "dawn", "pier", ["eli"], "fare", "Rescue", "rescue", 20),
  ]
  project.events[2].description =
    "Mara takes the night shift alone. She has until the fog lifts to prove the lost ferry is still at sea."
  return project
}
const chronology = (page: Page) => page.getByRole("tab", { name: "Chronology", exact: true })
async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  return saved
}
async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_CHRONOLOGY_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/chronology-" + name + ".png", animations: "disabled" })
}
const field = (root: Locator, name: string) => root.getByRole("textbox", { name, exact: true })
test("compare a linked event with the script, preview hidden overlaps and undo a multi-event edit", async ({
  page,
  signIn,
}) => {
  test.setTimeout(65000)
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  const input = sample()
  input.scenes[0].castIds = ["ida"]
  input.events![0].start = 1160
  input.events![0].duration = 25
  input.events![2].title = "The keeper takes over"
  input.events![2].status = "draft"
  const saved = await enter(page, input)
  await chronology(page).click()
  const compare = button(page.locator(".ce-toolbar"), "Compare with script")
  await compare.click()
  const root = page.getByRole("dialog", { name: "Compare with script" })
  await button(root, "The keeper takes over").click()
  const preview = root.locator(".er-summary")
  const choose = (s: string) => root.getByText(s, { exact: true }).first().click()
  const apply = button(root, "Apply changes")
  await expect(apply).toBeDisabled()
  await choose("Eli Ward")
  await expect(preview).toContainText("The last crossing")
  await expect(preview).toContainText("00:25")
  await expect(preview).toContainText("The Curlew")
  await expect(apply).toBeEnabled()
  await choose("Title")
  await expect(preview).toContainText("The Night Watch")
  await button(root, "New overlaps · 1").click()
  await expect(root.locator("section[tabindex]")).toBeFocused()
  await expect(root.getByRole("checkbox", { name: "Ida Finch", exact: true })).not.toBeChecked()
  await expect(root.getByRole("checkbox", { name: "Description", exact: true })).not.toBeChecked()
  const search = field(root, "Find events")
  await search.fill("Someone on the stairs")
  await expect(root.locator(".er-sidebar nav>button")).toHaveCount(1)
  await button(root, "Select across results").click()
  await page.getByRole("menuitem", { name: /^Title · 1/ }).click()
  await expect(apply).toContainText("2")
  await button(root, "Selected outside results · 1").click()
  await expect(root.locator(".er-sidebar nav>button")).toHaveCount(2)
  await expect(preview).toContainText("The last crossing")
  expect(await invoke(page, "get", { id: saved.id })).toEqual(saved)
  await apply.click()
  await expect(root).toHaveCount(0)
  await expect(page.locator(".ce-inspector")).toContainText("The Night Watch")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const next = await invoke(page, "get", { id: saved.id })
  const expected = saved.events!.map((event) => {
    if (event.id === "arrival") return { ...event, title: "The Night Watch", characterIds: ["mara", "eli"] }
    if (event.id === "stairs") return { ...event, title: "Footsteps Below" }
    return event
  })
  expect(next.events).toEqual(expected)
  expect(next.scenes).toEqual(saved.scenes)
  await button(page, "Undo").click()
  await expect(page.locator(".ce-inspector")).toContainText("The keeper takes over")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  expect((await invoke(page, "get", { id: saved.id })).events).toEqual(saved.events)
})

test("chronology comparison respects the current filter and never applies an older preview", async ({
  page,
  signIn,
}) => {
  test.setTimeout(55000)
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  const saved = await enter(page, sample())
  await chronology(page).click()
  await field(page.locator(".ce-toolbar"), "Find events").fill("The night watch")
  await button(page.locator(".ce-toolbar"), "Compare with script").click()
  const root = page.getByRole("dialog", { name: "Compare with script" })
  await expect(root.locator(".er-sidebar nav>button")).toHaveCount(1)
  const apply = button(root, "Apply changes")
  const toggle = root.getByText("All differences in this event", { exact: true })
  await toggle.click()
  await expect(apply).toBeEnabled()
  await toggle.click()
  await expect(apply).toBeDisabled()
  await root.getByText("Title", { exact: true }).first().click()
  await expect(apply).toBeEnabled()
  await button(root, "Clear selection").click()
  await expect(apply).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(root).toHaveCount(0)
  expect(await invoke(page, "get", { id: saved.id })).toEqual(saved)
})

test("inspect timeline conflicts, move chains, undo and export visible rows", async ({ page, signIn }) => {
  test.setTimeout(50000)
  page.setDefaultTimeout(6500)
  await signIn(page, "editor")
  const saved = await enter(page, sample())
  await chronology(page).click()
  const side = page.locator(".ce-inspector")
  const item = page.locator(".cx-event").filter({ hasText: "The night watch" }).first()
  await expect(page.locator(".ce-tools").first()).toContainText("Continuity · 2")
  await item.click()
  await expect(side).toContainText("Simultaneous appearances")
  await shot(page, "timeline")
  await button(side, "Move events").click()
  const modal = page.getByRole("dialog")
  await expect(modal.locator(".ce-preview")).toContainText("Proposed times · 5")
  await shot(page, "shift")
  await button(modal, "Confirm").click()
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const moved = await invoke(page, "get", { id: saved.id })
  expect(moved.events?.find((e) => e.id === "call")?.start).toBe(1265)
  expect(moved.scenes).toEqual(saved.scenes)
  await button(page, "Undo").click()
  await expect(side).toContainText("1948-10-19 19:00")
  await button(page, "Event list").click()
  await button(page, "Script order").click()
  await expect(page.locator(".ce-grid tbody tr").first()).toContainText("The night watch")
  await shot(page, "table")
  await page.getByRole("textbox", { name: "Find events" }).fill("Rescue")
  await expect(page.locator(".ce-grid tbody tr")).toHaveCount(2)
  const file = page.waitForEvent("download")
  await button(page, "Export visible events as CSV").click()
  const data = await readFile(await (await file).path(), "utf8")
  expect(data).toContain("Follow the flare")
  expect(data).not.toContain("Read the names")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  expect((await invoke(page, "get", { id: saved.id })).events).toEqual(saved.events)
})
test("create a prequel from the script and import only unlinked scenes", async ({ page, signIn }) => {
  test.setTimeout(45000)
  page.setDefaultTimeout(6500)
  await signIn(page, "editor")
  const saved = await enter(page, example())
  await button(page, "Scene options").click()
  await page.getByRole("menuitem", { name: "Chronology" }).click()
  const modal = page.getByRole("dialog")
  await expect(field(modal, "Name")).toHaveValue("The Night Watch")
  await field(modal, "Name").fill("The winter before")
  await modal.getByTitle("Unscheduled").click()
  await field(modal, "Day").fill("0")
  await field(modal, "Time").fill("23:45")
  await shot(page, "form")
  await button(modal, "Save").click()
  await expect(page.locator(".ce-inspector")).toContainText("Day 0 23:45")
  await button(page, "Calendar").click()
  await field(modal, "Day 1 date").fill("2024-03-01")
  await button(modal, "Save").click()
  await expect(page.locator(".ce-inspector")).toContainText("2024-02-29 23:45")
  await button(page, "From scene").click()
  await page.getByRole("menuitem", { name: /Add scenes as events/ }).click()
  await button(modal, "Add").click()
  await expect(page.locator(".ce-grid tbody tr")).toHaveCount(saved.scenes.length - 1)
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await page.reload()
  await button(page, saved.title).click()
  await chronology(page).click()
  await expect(page.locator(".ce-inspector")).toContainText("2024-02-29 23:45")
  const loaded = await invoke(page, "get", { id: saved.id })
  expect(loaded.events).toHaveLength(saved.scenes.length)
  expect(loaded.events![0]).toMatchObject({ title: "The winter before", start: -15, sceneId: "watch" })
  expect(loaded.events!.slice(1).every((e) => e.start === undefined)).toBe(true)
})
test("preview a conflict fix, follow a character and remove a dependency safely", async ({
  page,
  signIn,
}) => {
  test.setTimeout(45000)
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  const saved = await enter(page, sample())
  await chronology(page).click()
  const side = page.locator(".ce-inspector")
  await page.locator(".cx-event").filter({ hasText: "The night watch" }).first().click()
  await button(side, "Return the key +00:05").click()
  const modal = page.getByRole("dialog")
  await expect(modal.locator(".ce-preview")).toContainText("Continuity · 1")
  await button(modal, "Cancel").click()
  await button(side, "Mara Vale").click()
  const n = saved.events!.filter((e) => e.characterIds.includes("mara")).length
  await button(page, "Chronology · " + n).click()
  await button(page, "Event list").click()
  await expect(page.locator(".ce-grid tbody tr")).toHaveCount(n)
  await button(side, "Delete event").click()
  await expect(modal).toContainText("The first distress call")
  await button(modal, "Delete").click()
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const loaded = await invoke(page, "get", { id: saved.id })
  expect(loaded.events).toHaveLength(saved.events!.length - 1)
  expect(loaded.events!.find((e) => e.id === "call")?.after).toEqual([])
  expect(loaded.events!.find((e) => e.id === "key")?.start).toBe(1195)
  expect(loaded.scenes).toEqual(saved.scenes)
})

async function pagedCalendar(page: Page, project: Project, grow = false) {
  page.on("pageerror", (e) => {
    throw e
  })
  const { id } = await invoke(page, grow ? "save" : "createPagedScript", { project })
  if (grow) {
    let seed = 41
    for (let i = 1; i <= 520; i++) {
      const scene = makeScene("Landing " + i)
      scene.notes = Array.from({ length: 1500 }, () => {
        seed = (48271 * seed) % 2147483647
        return seed.toString(16).padStart(8, "0") + " 潮"
      }).join("")
      scene.blocks[0].text = "The ship returns on tide " + i
      if (i === 520) {
        scene.productionNumber = "98B"
        scene.castIds = ["ida"]
        scene.locationId = "pier"
        scene.storylineIds = ["signal"]
      }
      project.scenes.push(scene)
      project.outline!.push({ type: "scene", id: scene.id })
    }
    expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
    await invoke(page, "expandScript", { id, revision: 1, project: { ...project, revision: 1 } })
  }
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const reader = page.locator(".pg-head")
  await button(reader, "Chronology").click()
  const shell = page.locator(".script-world")
  const bar = shell.locator(".script-world-body > header")
  const tools = shell.locator(".ce-toolbar")
  const side = shell.locator(".ce-inspector")
  const modal = page.getByRole("dialog").last()
  const night = shell.locator(".cx-event").filter({ hasText: "The night watch" }).first()
  await expect(shell.locator(".ce-tools").first()).toContainText("Continuity · 2")
  return { id, reader, shell, bar, tools, side, modal, night }
}

test("paged chronology previews a chain, selectively imports late scenes and retries one save after growth", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(80000)
  page.setDefaultTimeout(10500)
  await signIn(page, "editor")
  const project = sample()
  const writes: object[] = []
  const checks: string[] = []
  const offsets: number[] = []
  const actions: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "scriptWorld" && payload.chronology) offsets.push(payload.offset)
    if (action === "scriptEventCheck") {
      checks.push(payload.query.kind)
      expect(Object.keys(payload).sort()).toEqual(["draft", "id", "query", "revision"])
      expect(JSON.stringify(payload)).not.toContain("The ship returns")
    }
    if (action === "saveScriptWorld") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { id, shell, bar, tools, side, modal, night } = await pagedCalendar(page, project, true)
  expect(offsets).toEqual([0, 256, 512])
  await night.click()
  await expect(side).toContainText("Simultaneous appearances")
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/timeline-" + browserName + ".png",
      animations: "disabled",
    })
  }
  await button(side, "Move events").click()
  await expect(modal.locator(".ce-preview")).toContainText("Proposed times · 5")
  await button(modal, "Confirm").click()
  await expect(side).toContainText("1948-10-19 20:00")
  await button(bar, "Undo").click()
  await expect(side).toContainText("1948-10-19 19:00")
  await button(bar, "Redo").click()
  await button(tools, "1948-10-19").click()
  await field(modal, "Day 1 date").fill("2024-02-29")
  await button(modal, "Save").click()
  await expect(side).toContainText("2024-02-29 20:00")
  await button(shell, "Event list").click()
  await button(shell, "Script order").click()
  await expect(shell.locator(".ce-grid tbody tr").first()).toContainText("The night watch")
  const find = field(tools, "Find events")
  await find.fill("Rescue")
  await expect(shell.locator(".ce-grid tbody tr")).toHaveCount(2)
  const download = page.waitForEvent("download")
  await button(tools, "Export visible events as CSV").click()
  const csv = await readFile(await (await download).path(), "utf8")
  expect(csv).toContain("2024-02-29")
  expect(csv).toContain("Follow the flare")
  expect(csv).not.toContain("Read the names")
  await find.fill("")
  await button(tools, "From scene").click()
  await page.getByRole("menuitem", { name: /Add scenes as events/ }).click()
  await expect(button(modal, "Add")).toBeDisabled()
  const query = field(modal, "Find a scene, heading or number")
  await query.fill("98B")
  await modal.getByText("#98B · Landing 520", { exact: true }).click()
  await query.fill("Landing 134")
  await modal.getByText("Select matching scenes · 1", { exact: true }).click()
  await expect(modal).toContainText("Selected scenes · 2")
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/selection-" + browserName + ".png",
      animations: "disabled",
    })
  }
  await button(modal, "Add").click()
  const rows = shell.locator(".ce-grid tbody tr")
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText("Landing 134")
  await expect(rows.last()).toContainText("Landing 520")
  expect(writes).toEqual([])
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 3")
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).toMatchObject({
    id,
    revision: 2,
    chronology: { calendarOrigin: "2024-02-29", removeEvents: [] },
  })
  expect(JSON.stringify(writes[0])).not.toContain("The ship returns")
  const events = (writes[0] as { chronology: { events: StoryEvent[] } }).chronology.events
  expect(events).toHaveLength(7)
  expect(events.at(-1)).toMatchObject({
    title: "Landing 520",
    sceneId: project.scenes.at(-1)!.id,
    characterIds: ["ida"],
    storylineIds: ["signal"],
    locationId: "pier",
  })
  expect(events.find((e) => e.id === "call")?.start).toBe(1265)
  expect(checks).toEqual(expect.arrayContaining(["chronology", "eventCsv", "eventShift"]))
  expect(
    actions.filter((s) => ["get", "save", "copyScript", "compactScript", "openProject"].includes(s)),
  ).toEqual([])
  await rows.last().getByText("Landing 520", { exact: true }).first().click()
  await side.getByRole("button", { name: /98B.*Landing 520/ }).click()
  await expect(page.locator(".pg-scroll")).toContainText("The ship returns on tide 520")
})

test("paged chronology compares with the script and follows character and map backlinks", async ({
  page,
  signIn,
}) => {
  page.setDefaultTimeout(9500)
  await signIn(page, "editor")
  const project = sample()
  const { id, shell, tools, bar, side, night, modal } = await pagedCalendar(page, project)
  await night.click()
  await button(side, "Mara Vale").click()
  const count = project.events!.filter((e) => e.characterIds.includes("mara")).length
  await button(modal, "Chronology · " + count).click()
  await expect(shell.locator(".ce-tools").first()).toContainText(count + " / 10")
  await button(side, "North Point").click()
  await expect(shell.locator(".at-heading")).toContainText("North Point")
  await button(shell, "Chronology · 4").click()
  await expect(shell.locator(".ce-tools").first()).toContainText("4 / 10")
  await button(tools, "Compare with script").click()
  await button(modal, "The night watch").click()
  await modal.getByText("Title", { exact: true }).first().click()
  await button(modal, "Apply changes").click()
  await expect(side).toContainText("The Night Watch")
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 2")
  const full = await invoke(page, "compactScript", { id, revision: 2 })
  expect(full.events).toEqual(
    project.events!.map((e) => (e.id === "arrival" ? { ...e, title: "The Night Watch" } : e)),
  )
  expect(full.scenes).toEqual(project.scenes)
})

test("paged chronology preserves a stale draft when another editor changes the calendar", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const { id, shell, bar, tools, modal } = await pagedCalendar(page, sample())
  await page.setViewportSize({ width: 390, height: 844 })
  for (const root of [bar, tools, shell.locator(".ce-tools").first()]) {
    await expect.poll(() => root.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/compact-" + browserName + ".png", animations: "disabled"})
  }
  await button(tools, "1948-10-19").click()
  await field(modal, "Day 1 date").fill("2024-03-01")
  await invoke(page, "saveScriptWorld", {
    id,
    revision: 1,
    assets: [],
    templates: [],
    entries: [],
    removeEntries: [],
    removeTemplates: [],
    chronology: { events: [], removeEvents: [], calendarOrigin: "2025-01-01" },
  })
  await button(modal, "Save").click()
  await button(shell, "Copy changes").click()
  const draft = JSON.parse(await modal.locator("textarea").inputValue())
  expect(draft.chronology).toEqual({ calendarOrigin: "2024-03-01", events: [], removeEvents: [] })
  await button(modal, "Close").click()
  await expect(button(bar, "Save")).toBeDisabled()
  await expect(button(shell, "Load latest")).toBeVisible()
  expect((await invoke(page, "compactScript", { id, revision: 2 })).calendarOrigin).toBe("2025-01-01")
})
