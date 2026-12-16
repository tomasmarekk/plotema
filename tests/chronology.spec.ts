import { readFile } from "node:fs/promises"
import { expect, type Page, type Locator } from "@playwright/test"
import { example } from "../src/example"
import type { Project, StoryEvent } from "../src/model"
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
