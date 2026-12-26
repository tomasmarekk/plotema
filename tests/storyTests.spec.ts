import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import type { StoryTest } from "../src/storyTests"
import { example } from "../src/example"
import { makeChoice, type Project } from "../src/model"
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

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true })
async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")

  return saved
}

async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_QA_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/story-test-" + name + ".png", animations: "disabled" })
}
async function download(page: Page, name: string) {
  const request = page.waitForEvent("download")
  await button(page.getByRole("dialog"), name).click()
  return readFile(await (await request).path())
}

const reference = (project: Project) => ({ id: project.id, revision: project.revision })
const record = (page: Page, project: Project, name: string, ids: string[], start = "") =>
  invoke<StoryTest>(page, "storyTestSave", {
    ...reference(project),
    name,
    notes: "Editorial context for " + name,
    route: { start, initial: [], initialValues: {}, path: ids },
  })
const cases = (page: Page, project: Project) => invoke<StoryTest[]>(page, "storyTestList", reference(project))
async function open(page: Page, project: Project) {
  await page.reload()
  await button(page, project.title).click()
  await tab(page, "Story tests").click()
}
async function capture(page: Page, name: string) {
  const dialog = page.getByRole("dialog")
  await button(page, "Save as test").click()
  await dialog.getByRole("textbox", { name: "Test name" }).fill(name)
  await dialog.getByRole("textbox", { name: "Test notes" }).fill("Internal review only")
  await shot(page, "capture")
  await button(dialog, "Save test").click()
  await button(dialog, "View test").click()
  await expect(page.locator(".qt-heading h2")).toHaveText(name)
}

async function reviewTest(page: Page, name: string) {
  await tab(page, "Characters").click()
  await button(page, "Character arcs").click()
  await button(page, "Review all arcs").click()
  await button(page.locator(".arc-check-right"), "Save as test").click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.locator(".capture-turn")).toContainText("Ida has heard him too")
  await dialog.getByRole("textbox", { name: "Test name" }).fill(name)
  return dialog
}

test("an arc review can save a failing plan and open the earlier visit behind the difference", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  const dialog = await reviewTest(page, "Trust after the logbook")
  await expect(dialog.getByRole("radio", { name: /Use the planned arrival/ })).toBeChecked()
  await expect(dialog).toContainText("This path will fail")
  await shot(page, "plan")
  await button(dialog, "Save test").click()
  await button(dialog, "View test").click()
  await button(page, "Run test").click()
  await expect(page.locator(".qt-outcome")).toContainText("Arrival level differs")
  await expect(page.locator(".qt-levels b")).toHaveText(["+4", "+2", "-4", "+2"])
  await shot(page, "levels")
  const [test] = await cases(page, p)
  expect(test.route.start).toBe("")
  expect(test.scenes).toEqual(["watch", "log", "stairs"])
  expect(test.turn).toEqual({
    arcId: "faith",
    pointId: "key",
    characterId: "mara",
    step: 2,
    arrival: 4,
    after: 2,
  })
  await button(page, "Last change · Step 1 · The Logbook").click()
  await expect(page.locator(".flow-index")).toHaveText("2 / 3")
  await expect(page.locator(".cast-context")).toContainText("+1 → -4")
  p.characterArcs![0].points.find((pt) => pt.id === "warning")!.value = 4
  const fixed = await invoke(page, "save", { project: p })
  await open(page, fixed)
  await button(page, "Run all").click()
  await expect(page.locator(".qt-outcome")).toContainText("Passed")
  await expect(page.locator(".qt-levels b")).toHaveText(["+4", "+2", "+4", "+2"])
  expect(await cases(page, fixed)).toEqual([test])
})

test("keeping a path's actual arrival tracks its exit through an explicit recapture and a removed point", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  const dialog = await reviewTest(page, "Archive branch")
  await dialog.getByText(/Keep this path’s arrival/).click()
  await expect(dialog).not.toContainText("This path will fail")
  await button(dialog, "Save test").click()
  await button(dialog, "View test").click()
  await button(page, "Run test").click()
  await expect(page.locator(".qt-outcome")).toContainText("Passed")
  p.characterArcs![0].points.find((pt) => pt.id === "key")!.value = -3
  const next = await invoke(page, "save", { project: p })
  await open(page, next)
  await button(page, "Run all").click()
  await expect(page.locator(".qt-outcome")).toContainText("Level after the scene differs")
  await button(page, "Accept new result").click()
  await expect(dialog.locator(".qt-replace")).toContainText("+2 → -3")
  await button(dialog, "Accept new result").click()
  await expect(page.locator(".qt-baseline")).toContainText("Revision 2")
  await button(page, "Run test").click()
  await expect(page.locator(".qt-outcome")).toContainText("Passed")
  const [saved] = await cases(page, next)
  expect(saved.turn).toMatchObject({ step: 2, arrival: -4, after: -3 })
  next.characterArcs![0].points = next.characterArcs![0].points.filter((pt) => pt.id !== "key")
  const cut = await invoke(page, "save", { project: next })
  await open(page, cut)
  await button(page, "Run all").click()
  await expect(page.locator(".qt-outcome")).toContainText("Turning point missing")
  await expect(button(page, "Accept new result")).toHaveCount(0)
})

test("a full cast shares one route while each turn keeps its own arrival and result", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  project.characterArcs![2].points[0].expected = 3
  const p = await enter(page, project)
  const dialog = await reviewTest(page, "The two keepers")
  await dialog.getByText(/Keep this path’s arrival/).click()
  await button(dialog, "Check a turning point").click()
  await button(dialog, "Check all turning points · 6").click()
  await expect(dialog.locator(".capture-turn")).toContainText("Turning points · 7")
  await shot(page, "ensemble")
  await button(dialog, "Save test").click()
  await button(dialog, "View test").click()
  const [test] = await cases(page, p)
  expect(test.turn).toBeUndefined()
  expect(test.turns).toHaveLength(7)
  expect(test.turns!.slice(4).map((t) => [t.arcId, t.step, t.arrival, t.after])).toEqual([
    ["duty", 2, 5, 1],
    ["faith", 2, -4, 2],
    ["silence", 2, 3, 0],
  ])
  await button(page, "Run test").click()
  const list = page.locator(".qt-turn-list")
  const rows = list.locator(".qt-turn-row")
  await expect(list).toContainText("Passed · 6")
  const search = list.locator(".checkpoint-tools input")
  await search.fill("An unwritten scene")
  await expect(list.getByRole("status")).toHaveText("No matches")
  await expect(page.locator(".qt-levels")).toHaveCount(0)
  await search.fill("Break the silence")
  await expect(rows).toHaveCount(1)
  await search.clear()
  await expect(list.locator('[aria-pressed="true"]')).toContainText("Break the silence")
  await expect(page.locator(".qt-levels b")).toHaveText(["+3", "0", "-5", "0"])
  await shot(page, "ensemble-run")
  await button(list, "Differences only · 1").click()
  await expect(rows).toHaveCount(1)
  await button(list, "Differences only · 1").click()
  await rows.filter({ hasText: "Ida has heard him too" }).click()
  await expect(page.locator(".qt-levels b")).toHaveText(["-4", "+2", "-4", "+2"])
  await expect(button(page, "Last change · Step 1 · The Logbook")).toBeVisible()
  p.characterArcs![0].points.find((pt) => pt.id === "key")!.value = -3
  const next = await invoke(page, "save", { project: p })
  await open(page, next)
  await button(page, "Run all").click()
  await button(list, "Differences only · 2").click()
  await expect(rows).toHaveCount(2)
  await button(page, "Accept new result").click()
  const replacement = dialog.locator(".qt-replace")
  await expect(replacement).toHaveCount(2)
  await expect(replacement.first()).toContainText("+2 → -3")
  await expect(replacement.last()).toContainText("+3 → -5")
  await button(dialog, "Accept new result").click()
  await expect(page.locator(".qt-baseline")).toContainText("Revision 2")
  await button(page, "Run test").click()
  await expect(list).toContainText("Passed · 7")
  next.characterArcs![1].points = next.characterArcs![1].points.filter((pt) => pt.id !== "doubt")
  const cut = await invoke(page, "save", { project: next })
  await open(page, cut)
  await button(page, "Run all").click()
  await expect(list).toContainText("Missing")
  await expect(button(page, "Accept new result")).toHaveCount(0)
  await expect(rows.filter({ hasText: "Break the silence" })).toContainText("Passed")
})

test("filtering checks and removing one visit leaves the other visit on a loop intact", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.scenes[1].title = "On the air"
  p.scenes[1].choices[0].target = "watch"
  p.scenes[1].choices[0].label = "Call again"
  const saved = await enter(page, p)
  await button(page, "Play").click()
  for (const label of ["Answer the call", "Call again", "Check the logbook"])
    await button(page.locator(".player"), label).click()
  await button(page, "Save as test").click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("textbox", { name: "Test name" }).fill("On the second call")
  await page.setViewportSize({ width: 390, height: 780 })
  await button(dialog, "Check a turning point").click()
  await dialog.locator(".search-field__input").fill("A familiar voice")
  await button(dialog, "Check all matches · 2").click()
  await expect(dialog.locator(".turn-entry")).toHaveCount(2)
  await button(dialog, "Remove the check from this test · A familiar voice · 1").click()
  await button(dialog, "Check a turning point").click()
  await dialog.locator(".search-field__input").fill("Her own handwriting")
  await dialog.getByRole("button", { name: /Trust in the caller · Her own handwriting/ }).click()
  await expect(dialog.locator(".turn-entry").first()).toContainText("Visit 3")
  await button(dialog, "Save test").click()
  await button(dialog, "View test").click()
  await button(page, "Run test").click()
  await expect(page.locator(".qt-turn-list")).toContainText("Passed · 2")
  const [test] = await cases(page, saved)
  expect(test.turns!.map((t) => [t.step, t.arrival, t.after])).toEqual([
    [2, 4, 1],
    [3, 1, -4],
  ])
})

test("a player can check a middle visit on a loop without trimming the rest of the route", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.scenes[1].choices[0].target = "watch"
  p.scenes[1].choices[0].label = "Call again"
  const saved = await enter(page, p)
  await button(page, "Play").click()
  for (const label of ["Answer the call", "Call again", "Check the logbook"])
    await button(page.locator(".player"), label).click()
  await button(page, "Save as test").click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("textbox", { name: "Test name" }).fill("Second watch")
  await page.setViewportSize({ width: 390, height: 780 })
  await button(dialog, "Check a turning point").click()
  await dialog.locator(".search-field__input").fill("A familiar voice")
  await dialog.getByRole("button", { name: /Trust in the caller · A familiar voice/ }).click()
  await expect(button(dialog, "Visit 1 · -2 → +1")).toBeVisible()
  await button(dialog, "Visit 3 · +4 → +1").click()
  await expect(dialog.locator(".capture-turn")).toContainText("Visit 3")
  await button(dialog, "Save test").click()
  await button(dialog, "View test").click()
  await button(page, "Run test").click()
  await expect(page.locator(".qt-outcome")).toContainText("Passed")
  await expect(page.locator(".qt-levels b")).toHaveText(["+4", "+1", "+4", "+1"])
  const [item] = await cases(page, saved)
  expect(item.scenes).toEqual(["watch", "answer", "watch", "log"])
  expect(item.turn).toMatchObject({ step: 2, arrival: 4, after: 1 })
})
test("capture a run, replay its choices and generate an untested branch from coverage", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  await button(page, "Play").click()
  for (const label of ["Answer the call", "Continue", "Ask Eli about the light", "Cut the power"])
    await button(page.locator(".player"), label).click()
  await expect(page.locator(".player")).toContainText("End of story")
  await capture(page, "Follow the distress call")
  const [saved] = await cases(page, project)
  expect(saved.route.start).toBe("")
  expect(saved.scenes).toEqual(["watch", "answer", "stairs", "reef", "dark"])
  await button(page, "Run all").click()
  await expect(page.locator(".qt-outcome")).toContainText("Passed")
  await button(page, "Play recorded path").click()
  const player = page.locator(".player")
  await expect(player).toContainText("End of story")
  await button(player, "Back").click()
  await button(player, "Next recorded step").click()
  await expect(player).toContainText("End of story")
  await button(player, "Back to tests").click()
  await tab(page, "Coverage").click()
  await expect(page.locator(".qt-hit").filter({ hasText: "Check the logbook" })).toHaveCount(1)
  await shot(page, "coverage")
  await button(page, "Find playable path · Show Ida the page").click()
  await expect(player.locator("h1")).toHaveText(project.scenes[5].title)
  await capture(page, "Check the passenger list")
  await button(page, "Run all").click()
  await expect(page.locator(".qt-summary")).toContainText("2 / 2")
  await tab(page, "Coverage").click()
  await expect(page.locator(".qt-hit").filter({ hasText: "Show Ida the page" })).toHaveCount(0)
  await button(page, "Seen both ways").click()
  await expect(page.locator(".qt-hits")).toContainText("Show Ida the page")
  await shot(page, "outcomes")
})
test("locate a changed effect before a locked choice and require a complete replay to accept it", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  const path = [p.scenes[0].choices[0].id, p.scenes[1].choices[0].id]
  const short = await record(page, p, "Call the Meridian", path)
  await record(page, p, "Ask Eli about the light", [...path, p.scenes[3].choices[0].id])
  await record(page, p, "Open the logbook", [p.scenes[0].choices[1].id])
  await record(page, p, "Verify the channel", [])
  p.scenes[0].choices[0].logic!.effects[0].value = 1
  const next = await invoke(page, "save", { project: p })
  await open(page, next)
  await button(page, "Run all").click()
  await expect(page.locator(".qt-summary")).toContainText("Failed 2")
  await button(page.locator(".qt-list"), "Ask Eli about the light").click()
  await expect(page.locator(".qt-outcome")).toContainText("First difference")
  await expect(page.locator(".qt-outcome")).toContainText("Trust")
  await expect(page.locator(".qt-outcome")).toContainText("Step 1")
  await expect(page.locator(".qt-values bdi")).toHaveText(["2", "1"])
  await expect(button(page, "Accept new result")).toHaveCount(0)
  await shot(page, "difference")
  await button(page, "Replay to this step").click()
  await expect(page.locator(".player h1")).toHaveText("A Familiar Voice")
  await button(page, "Back to tests").click()
  await button(page, "Last playable step").click()
  await expect(page.locator(".player h1")).toHaveText("Footsteps Below")
  await button(page, "Back to tests").click()
  await button(page.locator(".qt-list"), short.name).click()
  await button(page, "Accept new result").click()
  await button(page.getByRole("dialog"), "Accept new result").click()
  await expect(page.locator(".qt-baseline")).toContainText("Revision 2")
  await button(page, "Run test").click()
  await expect(page.locator(".qt-outcome")).toContainText("Passed")
  const all = await cases(page, next)
  expect(all.find((row) => row.testId === short.testId)).toMatchObject({ revision: 2, version: 2 })
  expect(all.filter((row) => row.revision === 1)).toHaveLength(3)
})
test("select a suite, export only the intended test, edit metadata and remove a shared test", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  const one = await record(page, p, "Verify dawn", [], "dawn")
  await record(page, p, "Open on watch", [])
  await tab(page, "Story tests").click()
  await page.getByRole("checkbox", { name: "Select test · Verify dawn" }).check({ force: true })
  await button(page, "Run selected").click()
  await expect(page.locator(".qt-summary")).toContainText("1 / 2")
  await button(page, "Export suite").click()
  const file = await download(page, "Export")
  expect(file.toString()).not.toContain("Editorial context")
  const suite = JSON.parse(file.toString())
  expect(suite.format).toBe("plotema-tests-1")
  expect(suite.tests).toHaveLength(1)
  expect(suite.tests[0].testId).toBe(one.testId)
  await button(page.locator(".qt-body"), "More actions").click()
  await page.getByRole("menuitem", { name: "Edit test" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("textbox", { name: "Test name" }).fill("First light")
  await button(dialog, "Save").click()
  await expect(page.locator(".qt-heading h2")).toHaveText("First light")
  await button(page.locator(".qt-body"), "More actions").click()
  await page.getByRole("menuitem", { name: "Delete test" }).click()
  await button(dialog, "Delete test").click()
  await expect(page.locator(".qt-item")).toHaveCount(1)
  expect((await cases(page, p)).map((o) => o.name)).toEqual(["Open on watch"])
})
test("coverage distinguishes an unreachable choice from an untested branch and keeps filtered selection scoped", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const sample = example()
  sample.scenes[0].choices[0].condition = "absent"
  const project = await enter(page, sample)
  const a = await record(page, project, "Night watch", [])
  await record(page, project, "Dawn", [], "dawn")
  await button(page, "Playback").click()
  await page.getByRole("menuitem", { name: "Story tests" }).click()
  const search = page.getByRole("textbox", { name: "Search tests" })
  await search.fill("night watch")
  await expect(page.locator(".qt-item")).toHaveCount(1)
  await page.getByRole("checkbox", { name: "Select test", exact: true }).check({ force: true })
  await search.fill("")
  await expect(page.locator(".qt-item")).toHaveCount(2)
  await button(page, "Run selected").click()
  await expect(page.locator(".qt-summary")).toContainText("1 / 2")
  await tab(page, "Coverage").click()
  await button(page, "Find playable path · Answer the call").click()
  await expect(page.getByRole("dialog")).toContainText("No path reaches this target")
  await page.keyboard.press("Escape")
  await button(page.locator(".qt-metrics"), "Visited").click()
  await expect(page.locator(".qt-hit")).toHaveCount(1)
  await expect(page.locator(".qt-hit")).toContainText("The Night Watch")
  await button(page, "Export suite").click()
  await expect(page.locator(".qt-export-list")).toHaveText(a.name + "Revision 1")
  await button(page.getByRole("dialog"), "Cancel").click()
})

async function compareTests(page: Page) {
  const form = page.getByRole("dialog", { name: "Compare paths", exact: true })
  for (const name of ["Radio", "Ledger"]) {
    await page.getByRole("checkbox", { name: "Select test · " + name, exact: true }).check({ force: true })
  }
  await button(page, "Compare paths").click()
  await expect(form.locator(".pd-heading strong")).toHaveText(["Radio", "Ledger"])
  return form
}
async function twoJourneys(page: Page) {
  const p = await enter(page, example())
  await saveJourneys(page, p)
  return p
}
async function saveJourneys(page: Page, p: Project, loop?: string) {
  const s = p.scenes
  const radio = await record(page, p, "Radio", [
    s[0].choices[0].id,
    s[1].choices[0].id,
    ...(loop ? [loop] : []),
    s[3].choices[0].id,
    s[4].choices[0].id,
  ])
  const ledger = await record(page, p, "Ledger", [
    s[0].choices[1].id,
    s[2].choices[0].id,
    s[3].choices[1].id,
    s[5].choices[1].id,
  ])
  return [radio, ledger]
}

test("compare an object's custody and open the failing line on the route that skipped the pickup", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example(),
    s = p.scenes
  p.worldTracks = [
    {
      id: "coins",
      entryId: "bus-fare",
      title: "Custody",
      notes: "",
      initial: "drawer",
      states: [
        { id: "drawer", label: "At the desk" },
        { id: "pocket", label: "In the coat" },
        { id: "returned", label: "With Ida" },
      ],
      events: [
        {
          id: "hand",
          blockId: s[3].blocks[2].id,
          expected: "pocket",
          next: "returned",
          note: "Keep the prop notes private",
        },
        { id: "take", blockId: s[1].blocks[1].id, next: "pocket", note: "" },
      ],
    },
  ]
  const story = await enter(page, p)
  await record(page, story, "Radio", [s[0].choices[0].id, s[1].choices[0].id])
  await record(page, story, "Ledger", [s[0].choices[1].id, s[2].choices[0].id])
  await tab(page, "Story tests").click()
  const form = await compareTests(page)
  await button(form, "Continuity").click()
  const object = form.getByRole("region", { name: "World continuity" })
  await expect(object.locator(".pd-before")).toHaveText(["In the coat", "At the desk"])
  await expect(object.locator(".pd-effect")).toHaveCount(2)
  await expect(object.locator(".pd-issue")).toContainText("Line 3 · Expected In the coat")
  await expect(object.locator(".pd-issue")).toContainText("Actual value At the desk")
  await expect(object).not.toContainText("Keep the prop notes private")
  await button(form, "Needs review · 2").click()
  await expect(form.locator(".pd-continuity .pd-row")).toHaveCount(2)
  await shot(page, "continuity-track")
  await object.locator(".pd-issue .pd-edit").click()
  await expect(page.locator(".flow-index")).toHaveText("3 / 3")
  await expect(page.locator("#b-" + story.scenes[3].blocks[2].id)).toBeFocused()
  await expect(page.locator(".flow-bar")).toContainText("Ledger")
})

test("compare continuity on two paths and trace a disclosure back to the correct visit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = await twoJourneys(page)
  const saved = await cases(page, story)
  await tab(page, "Story tests").click()
  const form = await compareTests(page)
  await button(form, "Continuity").click()
  const table = form.locator(".pd-continuity")
  const trust = table.locator(".pd-row").filter({ hasText: "Trust in the caller" })
  await expect(trust.locator(".pd-before")).toHaveText(["+4", "-4"])
  await expect(trust.locator(".pd-turn")).toHaveText(["→ +2", "→ +2"])
  await expect(trust.locator(".pd-issue")).toContainText("Expected +4")
  await expect(table).toContainText("Believes him")
  await expect(table).toContainText("Suspects a trap")
  await shot(page, "continuity")
  const knowledge = table.locator(".pd-row").filter({ hasText: "The caller remembers the bus fare" })
  await expect(knowledge.locator(".pd-value span:last-child")).toHaveText(["Knows", "Unaware"])
  await button(form, "Needs review · 1").click()
  await expect(table.locator(".pd-row")).toHaveCount(1)
  await expect(trust).toBeVisible()
  await button(form, "Needs review · 1").click()
  const filter = form.getByRole("textbox", { name: "Find a character, fact or object" })
  await filter.fill("bus fare")
  await expect(table.locator(".pd-row")).toHaveCount(2)
  await filter.fill("caller remembers")
  await expect(table.locator(".pd-row")).toHaveCount(1)
  await button(form, "Choices and values").click()
  await expect(form.locator(".pd-results")).toContainText("Ask Eli about the light")
  await button(form, "Continuity").click()
  await expect(filter).toHaveValue("caller remembers")
  await knowledge.locator(".pd-source").click()
  await expect(form.locator(".pd-side h2")).toHaveText(["A Familiar Voice", "Footsteps Below"])
  await expect(knowledge.locator(".pd-effect")).toContainText("Line 2")
  await button(form, "Go back").click()
  await expect(form.locator(".pd-side h2")).toHaveText(["Footsteps Below", "Footsteps Below"])
  await expect(filter).toHaveValue("caller remembers")
  await filter.fill("")
  await page.setViewportSize({ width: 390, height: 844 })
  await shot(page, "continuity-small")
  await expect
    .poll(() =>
      form.evaluate((node) =>
        Math.max(
          ...[
            node,
            ...node.querySelectorAll(
              ".pd-main,.pd-filters,.pd-switch,.pd-row,.pd-cell,.pd-rail,.world-search",
            ),
          ].map((el) => el.scrollWidth - el.clientWidth),
        ),
      ),
    )
    .toBeLessThanOrEqual(1)
  await knowledge.locator(".pd-edit").click()
  await expect(page.locator(".flow-index")).toHaveText("2 / 5")
  await expect(page.locator("#b-" + story.scenes[1].blocks[1].id)).toBeFocused()
  expect(await cases(page, story)).toEqual(saved)
  expect(await invoke(page, "get", { id: story.id })).toEqual(story)
})

test("compare paths on arrival, trace the decision responsible, preserve filters and enter either script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = await twoJourneys(page)
  const saved = await cases(page, story)
  await tab(page, "Story tests").click()
  const form = await compareTests(page)
  const headings = form.locator(".pd-side h2")
  const table = form.locator(".pd-results")
  await expect(headings).toHaveText(["Footsteps Below", "Footsteps Below"])
  const light = table.locator(".pd-row").filter({ hasText: "Ask Eli about the light" }).first()
  await expect(light.locator(".pd-cell").nth(0)).toContainText("Taken")
  await expect(light.locator(".pd-cell").nth(1)).toContainText("Requires contact")
  const filter = form.getByRole("textbox", { name: "Filter choices and values" })
  await button(form, "Differences only").click()
  await filter.fill("Trust")
  await button(form, "A · Trust · Last change · 01 · Answer the call").click()
  await expect(headings).toHaveText(["The Night Watch", "Footsteps Below"])
  await expect(filter).toHaveValue("Trust")
  await expect(button(form, "Differences only")).toHaveAttribute("aria-pressed", "false")
  await button(form, "Go back").click()
  await expect(headings).toHaveText(["Footsteps Below", "Footsteps Below"])
  await filter.fill("")
  await button(form, "First split").click()
  await expect(headings).toHaveText(["The Night Watch", "The Night Watch"])
  await button(form, "Last visits").click()
  await expect(headings).toHaveText(["Black Water", "First Light"])
  await button(form, "B · Scene visits").click()
  await form.getByRole("textbox", { name: "Find a scene or decision" }).fill("Show Ida")
  await button(form, "B · 03 · Footsteps Below").click()
  await expect(headings).toHaveText(["Black Water", "Footsteps Below"])
  await button(form, "B · Edit path in script").click()
  await expect(page.locator(".flow-index")).toHaveText("3 / 5")
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Footsteps Below")
  await button(page.locator(".flow-bar"), "Play to here").click()
  await expect(button(page.locator(".player"), "Show Ida the page")).toBeVisible()
  expect(await cases(page, story)).toEqual(saved)
  expect(await invoke(page, "get", { id: story.id })).toEqual(story)
})

test("compare paths without showing a stale result after a locked choice", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await twoJourneys(page)
  p.scenes[0].choices[0].logic!.effects[0].value = 1
  const next = await invoke(page, "save", { project: p })
  await open(page, next)
  const form = await compareTests(page)
  await expect(form.getByRole("alert")).toContainText("Choice locked")
  await button(form, "Last visits").click()
  await expect(form).toContainText("Outside the playable path")
  await expect(button(form, "A · Play to here")).toBeDisabled()
  await expect(button(form, "B · Play to here")).toBeEnabled()
  await expect(form.locator(".pd-row")).toHaveCount(0)
  await button(form, "Last playable step").click()
  await expect(form.locator(".pd-side h2")).toHaveText(["Footsteps Below", "First Light"])
  await expect(form.locator(".pd-results")).toContainText("Actual value 1")
  await button(form, "Continuity").click()
  await expect(form.locator(".pd-continuity")).toBeVisible()
  await button(form, "Last visits").click()
  await expect(form).toContainText("Outside the playable path")
  await expect(form.locator(".pd-continuity")).toHaveCount(0)
  await button(form, "Last playable step").click()
  await expect(form.locator(".pd-continuity")).toBeVisible()
  await button(form, "A · Play to here").click()
  await expect(page.locator(".player h1")).toHaveText("Footsteps Below")
  await expect(button(page.locator(".player"), "Ask Eli about the light")).toHaveCount(0)
})

test.describe("paged saved path comparison", () => {
  async function compare(page: Page, brokenLoop = false) {
    const project = example()
    const stairs = project.scenes[3]
    const loop = brokenLoop ? makeChoice(stairs.id, "Listen again") : undefined
    if (loop) stairs.choices.push(loop)
    const { id, revision } = await invoke(page, "createPagedScript", { project })
    const story = { ...project, id, revision }
    const tests = await saveJourneys(page, story, loop?.id)
    if (brokenLoop) {
      // The repeat is still playable. Only the next decision needs more trust.
      const watch = story.scenes[0]
      const { id: choiceId, ...fields } = watch.choices[0]
      fields.logic!.effects[0].value = 1
      const saved = await invoke(page, "saveScriptChoice", {
        id,
        revision,
        position: 0,
        sceneId: watch.id,
        change: { kind: "update", id: choiceId, index: 0, fields },
      })
      story.revision = saved.revision
    }
    await button(page, "Refresh projects").click()
    await button(page, story.title).click()
    await button(page, "Play from here").click()
    await button(page.locator(".script-playback"), "Story tests").click()
    const form = await compareTests(page)
    return { form, story, tests }
  }

  test("finds the split, compares the reunion and opens the line that revealed the fare", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const { form, story } = await compare(page)
    const headings = form.locator(".pd-side h2")
    await button(form, "First split").click()
    await expect(headings).toHaveText(["The Night Watch", "The Night Watch"])
    await expect(form.locator(".pd-side > p")).toHaveText(["Answer the call", "Check the logbook"])
    await button(form, "Footsteps Below").click()
    await expect(headings).toHaveText(["Footsteps Below", "Footsteps Below"])
    const trust = form.locator(".pd-results .pd-row").filter({ has: page.getByText("Trust", { exact: true }) })
    await expect(trust.locator(".pd-value span:last-child")).toHaveText(["2", "0"])
    await expect(button(trust, "A · Trust · Last change · 01 · Answer the call")).toBeEnabled()
    await button(form, "Continuity").click()
    const knowledge = form
      .locator(".pd-continuity .pd-row")
      .filter({ hasText: "The caller remembers the bus fare" })
    await expect(knowledge.locator(".pd-before")).toHaveText(["Knows", "Unaware"])
    await shot(page, "paged-continuity")
    await knowledge.locator(".pd-source").click()
    await expect(headings).toHaveText(["A Familiar Voice", "Footsteps Below"])
    await expect(knowledge.locator(".pd-effect")).toContainText("Line 2")
    await button(form, "Go back").click()
    await knowledge.locator(".pd-edit").click()
    await expect(page.locator(".script-playback")).toHaveCount(0)
    await expect(page.locator(".pg-scroll [data-current-line]")).toContainText(story.scenes[1].blocks[1].text)
  })

  test("a change to B invalidates both sides even when only A moves", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const { form, story, tests } = await compare(page)
    await expect(button(form, "A · Play to here")).toBeEnabled()
    const { testId, version } = tests[1]
    await invoke(page, "storyTestUpdate", {
      ...reference(story),
      testId,
      version,
      name: "Revised ledger",
      notes: "",
      recapture: false,
    })
    await button(form, "A · Scene visits").click()
    await button(form, "A · 02 · A Familiar Voice").click()
    await expect(form.getByRole("alert")).toContainText("project or its tests changed")
    await expect(form.locator(".pd-row")).toHaveCount(0)
    await expect(button(form, "B · Play to here")).toBeDisabled()
    await button(form, "Run all").click()
    await expect(form).toHaveCount(0)
    const suite = page.locator(".script-tests")
    await expect(suite.getByRole("checkbox", { name: "Select test · Revised ledger" })).not.toBeChecked()
    await expect(button(suite, "Compare paths")).toHaveCount(0)
    await expect(suite).toContainText("Revised ledger")
  })

  test("plays the second arrival on the loop but blocks the unreachable ending", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const calls: string[] = []
    const checks: object[] = []
    page.on("request", (req) => {
      if (!req.url().endsWith("/api/call")) return
      const { action, payload } = req.postDataJSON()
      calls.push(action)
      if (action === "scriptComparePaths") checks.push(payload)
    })
    const { form, story, tests } = await compare(page, true)
    await expect(form.getByRole("alert")).toContainText("Choice locked")
    await button(form, "Last visits").click()
    await expect(form).toContainText("Outside the playable path")
    await expect(button(form, "A · Play to here")).toBeDisabled()
    await expect(button(form, "B · Play to here")).toBeEnabled()
    await expect(form.locator(".pd-row")).toHaveCount(0)
    await button(form, "A · Scene visits").click()
    await button(form, "A · 04 · Footsteps Below").click()
    await expect(form.locator(".pd-side .pd-controls")).toHaveText(["Visit 4 / 6", "Visit 5 / 5"])
    await button(form, "A · Play to here").click()
    const play = page.locator(".script-playback")
    await expect(play.locator(".play-trace .trace-step > span")).toHaveText([
      "The Night Watch",
      "A Familiar Voice",
      "Footsteps Below",
      "Footsteps Below",
    ])
    await expect(play.locator(".play-trace .trace-step").last()).toContainText("Listen again")
    expect(checks).toContainEqual({
      ...reference(story),
      tests: tests.map(({ testId, version }) => ({ testId, version })),
      side: 0,
      visit: 3,
    })
    const forbidden = ["scriptPath", "get", "save", "compactScript", "storyTestSave"]
    expect(calls.filter((action) => forbidden.includes(action))).toEqual([])
  })
})

async function importExample(page: Page) {
  const source = await invoke(page, "save", { project: example() })
  const choices = source.scenes[0].choices
  const recorded = await Promise.all([
    record(page, source, "Board the Meridian", [choices[0].id, source.scenes[1].choices[0].id]),
    record(page, source, "Read the passenger list", [choices[1].id]),
    record(page, source, "Hold the watch", []),
    record(page, source, "Return at dawn", [], "dawn"),
  ])
  const suite = await invoke<string>(page, "storyTestExport", {
    ...reference(source),
    tests: recorded.map(({ testId, version }) => ({ testId, version })),
  })
  const copy = await invoke(page, "import", { format: "json", text: JSON.stringify(source) })
  copy.title = "North Point · Second draft"
  copy.scenes[0].choices[0].logic!.effects[0].value = 1
  const project = await enter(page, copy)
  return { suite, project, recorded }
}
const suiteModal = (page: Page) => page.getByRole("dialog", { name: "Import test suite" })
async function upload(page: Page, content: string | Buffer) {
  const modal = suiteModal(page)
  const chooser = page.waitForEvent("filechooser")
  await button(modal, "Choose file").click()
  await (
    await chooser
  ).setFiles({
    name: "North Point.tests.json",
    mimeType: "application/json",
    buffer: typeof content === "string" ? Buffer.from(content) : content,
  })
}
async function allowCopy(page: Page) {
  const consent = suiteModal(page).getByRole("checkbox", { name: /The project IDs differ/ })
  await consent.press("Space")
  await expect(consent).toBeChecked()
}

test("import a suite from a portable copy, inspect a difference and reuse the test in pacing", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { suite, project, recorded } = await importExample(page)
  const existing = await record(page, project, "Hold the watch", [])
  await record(page, project, "Read the passenger list", [], "stairs")
  await tab(page, "Story tests").click()
  await button(page, "Import test suite").click()
  const modal = suiteModal(page)
  await upload(page, suite)
  await expect(modal.locator(".qs-row")).toHaveCount(4)
  const first = modal.locator(".qs-row").first()
  await expect(first).toContainText("Trust")
  await expect(first.locator(".qs-diff")).toContainText("Expected 2 → Actual 1")
  await expect(modal).toContainText("Already saved")
  await expect(modal).toContainText("Read the passenger list (2)")
  await expect(button(modal, "Import · 2")).toBeDisabled()
  await expect(first.getByRole("checkbox")).not.toBeChecked()
  await first.getByRole("checkbox").press("Space")
  await expect(modal).toContainText("Failed tests will keep")
  await allowCopy(page)
  await expect(button(modal, "Import · 3")).toBeEnabled()
  await shot(page, "transfer")
  const search = modal.getByRole("textbox", { name: "Search tests" })
  await search.fill("dawn")
  await expect(modal.locator(".qs-row")).toHaveCount(1)
  await modal.getByRole("checkbox", { name: "Select all matching tests" }).press("Space")
  await search.fill("")
  await button(modal, "Import · 2").click()
  await expect(modal).toHaveCount(0)
  await expect(page.locator(".qt-summary")).toContainText("2 / 4")
  await expect(page.locator(".qt-heading h2")).toHaveText("Board the Meridian")
  await expect(page.locator(".qt-baseline")).toContainText("Source revision 1")
  await expect(page.locator(".qt-values bdi")).toHaveText(["2", "1"])
  const saved = await cases(page, project)
  expect(saved).toContainEqual(existing)
  const added = saved.find((item) => item.name === "Board the Meridian")!
  expect(added).toMatchObject({ author: users.editor.displayName, notes: "", sourceRevision: 1 })
  expect(added.testId).not.toEqual(recorded[0].testId)
  expect(await invoke(page, "get", { id: project.id })).toEqual(project)
  await tab(page, "Storylines").click()
  await button(page, "Pacing").click()
  await button(page, "Pacing source").click()
  await page.getByRole("menuitem", { name: "Read the passenger list (2)", exact: true }).click()
  await expect(page.locator(".pc-inspect")).toContainText("Visit 1 / 2")
  await tab(page, "Story tests").click()
  await button(page, "Import test suite").click()
  await upload(page, suite)
  await expect(modal.locator("[data-state=qsSkip]")).toHaveCount(3)
  await expect(button(modal, "Import · 1")).toBeDisabled()
  await button(modal, "Cancel").click()
  expect(await cases(page, project)).toEqual(saved)
})

test("import a suite after another editor saves a test requires a fresh selection", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { suite, project } = await importExample(page)
  await tab(page, "Story tests").click()
  await button(page, "Import saved tests").click()
  await upload(page, suite)
  const modal = suiteModal(page)
  await allowCopy(page)
  const added = await record(page, project, "Another name", [])
  await button(modal, "Import · 3").click()
  await expect(modal.getByRole("alert")).toContainText("Refresh the preview")
  expect(await cases(page, project)).toEqual([added])
  await button(modal, "Refresh tests").click()
  await expect(modal).toContainText("Already saved")
  await expect(button(modal, "Import · 2")).toBeDisabled()
  await allowCopy(page)
  await button(modal, "Import · 2").click()
  await expect(modal).toHaveCount(0)
  expect(await cases(page, project)).toHaveLength(3)
})

test("import a suite with invalid bytes then recover at narrow widths", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { suite, project } = await importExample(page)
  await tab(page, "Story tests").click()
  await button(page, "Import test suite").click()
  const modal = suiteModal(page)
  await upload(page, Buffer.from([255, 254, 5]))
  await expect(modal.getByRole("alert")).toContainText("UTF-8")
  await upload(page, suite)
  await expect(modal.locator(".qs-row")).toHaveCount(4)
  for (const width of [855, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 760 })
    await expect
      .poll(() =>
        modal.evaluate((m) =>
          [m, ...m.querySelectorAll(".qs-row,.qs-tools,.qs-route,.modal__footer,.modal__body")].every(
            (n) => n.scrollWidth <= n.clientWidth + 1,
          ),
        ),
      )
      .toBe(true)
    if (width === 390) await shot(page, "transfer-small")
  }
  await allowCopy(page)
  await button(modal, "Import · 3").click()
  await expect(modal).toHaveCount(0)
  expect(await cases(page, project)).toHaveLength(3)
  await expect
    .poll(() => page.locator(".qt-desk > .bar").evaluate((n) => n.scrollWidth - n.clientWidth))
    .toBeLessThanOrEqual(1)
})

test("import a suite across pages and respect remaining capacity", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { suite, project } = await importExample(page)
  const paths = JSON.parse(suite)
  const seed = paths.tests[2]
  paths.tests = Array.from({ length: 128 }, (_, i) => {
    const item = structuredClone(seed)
    item.testId = "path" + i
    item.name = "Fog signal " + String(i + 1).padStart(3, "0")
    item.baseline.route.initial = ["weather_" + i]
    return item
  })
  const existing = await record(page, project, "Keep the original", [])
  await button(page, "Settings").click()
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Dark / })
    .click()
  await page.getByRole("option", { name: "Light", exact: true }).click()
  await button(page.getByRole("dialog"), "Close").click()
  await tab(page, "Story tests").click()
  await button(page, "Import test suite").click()
  const modal = suiteModal(page)
  await upload(page, JSON.stringify(paths))
  await expect(modal.locator(".qs-row")).toHaveCount(8)
  await expect(button(modal, "Import · 0")).toBeDisabled()
  await allowCopy(page)
  await modal.getByRole("checkbox", { name: "Select all matching tests" }).press("Space")
  await expect(button(modal, "Import · 128")).toBeDisabled()
  await expect(modal.getByRole("alert")).toContainText("Select fewer tests")
  await modal.locator(".pagination button").last().click()
  await modal.getByRole("checkbox", { name: "Fog signal 009" }).press("Space")
  await expect(modal.getByRole("alert")).toHaveCount(0)
  await shot(page, "transfer-large")
  await button(modal, "Import · 127").click()
  await expect(modal).toHaveCount(0)
  const saved = await cases(page, project)
  expect(saved).toHaveLength(128)
  expect(saved).toContainEqual(existing)
  expect(saved.map((r) => r.name)).not.toContain("Fog signal 009")
  await expect(page.locator(".qt-summary")).toContainText("127 / 128")
})

test("plan tests across shared branches, inspect a locked choice and save only the selected paths", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  const saved = await record(
    page,
    p,
    "Follow the distress call",
    [0, 1, 3, 4].map((i) => p.scenes[i].choices[0].id),
  )
  await tab(page, "Story tests").click()
  await button(page, "Plan tests").click()
  const sheet = page.getByRole("dialog", { name: "Plan tests" })
  const paths = sheet.locator(".tcv-row")
  const score = sheet.locator(".tcv-score strong")
  const mark = async (i: number) => paths.nth(i).locator(".checkbox__control").click()
  await expect(paths).toHaveCount(4)
  await expect(score).toHaveText("4 / 11")
  await mark(0)
  await expect(score).toHaveText("8 / 11")
  const title = sheet.getByRole("textbox", { name: "Test name" })
  await title.fill("Follow the passenger list")
  await mark(3)
  await expect(score).toHaveText("9 / 11")
  await sheet.locator(".tcv-caption .checkbox__control").click()
  await expect(score).toHaveText("11 / 11")
  await mark(1)
  await mark(2)
  await expect(score).toHaveText("9 / 11")
  const mode = (name: string) => sheet.getByRole("tab", { name, exact: true }).click()
  await mode("Scenes")
  await expect(score).toHaveText("5 / 8")
  await mode("Endings")
  await expect(score).toHaveText("1 / 2")
  await mode("Choice availability")
  await expect(score).toHaveText("3 / 6")
  await mark(0)
  await expect(score).toHaveText("6 / 6")
  const goals = sheet.locator(".tcv-target")
  await button(sheet, "Unreachable").click()
  await expect(goals).toHaveCount(2)
  await button(sheet, "Unreachable").click()
  const search = sheet.locator(".world-search")
  await search.locator("svg").first().click()
  await expect(search.getByRole("textbox")).toBeFocused()
  await page.keyboard.type("Ask Eli")
  await expect(goals).toHaveCount(2)
  await button(goals.filter({ hasText: "Locked" }), "Path 1 · Ask Eli about the light").click()
  const visit = sheet.locator('.tcv-visit[data-focus="true"]')
  await expect(visit.locator("h3")).toHaveText("Footsteps Below")
  await expect(visit.locator('[data-match="true"]')).toContainText("Ask Eli about the light")
  await expect(visit.locator('[data-kind="allowed"]')).toContainText("Show Ida the page")
  await visit.getByRole("button", { name: /Replay to this step/ }).click()
  await expect(page.locator(".player h1")).toHaveText("Footsteps Below")
  await button(page, "Back to tests").click()
  await expect(score).toHaveText("6 / 6")
  expect(await cases(page, p)).toEqual([saved])
  await mode("Choices")
  await expect(score).toHaveText("9 / 11")
  await button(sheet, "Path 1").click()
  await expect(title).toHaveValue("Follow the passenger list")
  await title.fill(" ")
  await expect(button(sheet, "Add tests")).toBeDisabled()
  await title.fill("Follow the passenger list")
  await button(sheet, "Add tests").click()
  await expect(page.locator(".qt-summary")).toContainText("3 / 3")
  const updated = await cases(page, p)
  expect(updated).toHaveLength(3)
  expect(updated).toContainEqual(saved)
  expect(updated.map((test) => test.name)).toContain("Follow the passenger list")
  expect(await invoke(page, "get", { id: p.id })).toEqual(p)
  await open(page, p)
  await button(page, "Plan tests").click()
  await expect(score).toHaveText("9 / 11")
  await expect(paths).toHaveCount(2)
})
test("plan tests from an empty suite and refuse an outdated selection after a concurrent save", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  await tab(page, "Story tests").click()
  await button(page, "Plan tests").click()
  const sheet = page.getByRole("dialog", { name: "Plan tests" })
  await expect(sheet.locator(".tcv-score strong")).toHaveText("0 / 11")
  await sheet.locator(".tcv-caption .checkbox__control").click()
  const added = await record(page, p, "First step", [p.scenes[0].choices[0].id])
  await button(sheet, "Add tests").click()
  await expect(sheet.locator(".tcv-warning")).toBeVisible()
  await expect(button(sheet, "Add tests")).toBeDisabled()
  expect(await cases(page, p)).toEqual([added])
  await button(sheet, "Refresh tests").click()
  await expect(sheet.locator(".tcv-score strong")).toHaveText("1 / 11")
  await expect(button(sheet, "Add tests")).toBeDisabled()
  await sheet.locator(".tcv-caption .checkbox__control").click()
  await button(sheet, "Add tests").click()
  await expect(sheet).toHaveCount(0)
  await expect(page.locator(".qt-summary")).toContainText("11 / 11")
  await button(page, "Plan tests").click()
  await expect(sheet.locator(".tcv-empty h2")).toHaveText("No additional paths found")
  expect(await cases(page, p)).toContainEqual(added)
  expect(await invoke(page, "get", { id: p.id })).toEqual(p)
})

test("audit saved paths independently of passing baselines and compare the two arrivals", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = await twoJourneys(page)
  await tab(page, "Story tests").click()
  await button(page, "Run all").click()
  await expect(page.locator(".qt-summary")).toContainText("Passed 2")
  await page
    .locator(".qt-summary")
    .getByRole("button", { name: /Continuity/ })
    .click()
  const detail = page.locator(".ac-detail")
  await expect(page.locator(".qt-summary")).toContainText("Failed checks 2")
  await expect(detail.locator("h2")).toHaveText("Trust in the caller")
  await expect(detail.locator(".ac-overview strong")).toHaveText(["+4", "1", "1"])
  await expect(detail.locator(".ac-reading strong")).toHaveText(["-4", "+4"])
  await expect(detail.locator(".ac-example bdi")).toHaveText(["Ledger", "Radio"])
  await shot(page, "rule-review")
  await button(page, "Compare paths").click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.locator(".pd-side h2")).toHaveText(["Footsteps Below", "Footsteps Below"])
  await expect(dialog.locator(".pd-heading strong")).toHaveText(["Ledger", "Radio"])
  await expect(dialog.locator(".pd-continuity .pd-before")).toHaveText(["-4", "+4"])
  await button(dialog, "Close").click()
  const search = page.getByRole("textbox", { name: "Find a character, fact or object" })
  await search.fill("the Logbook")
  await button(page.locator(".ac-filter"), "Filter").click()
  await page.getByRole("menuitem", { name: /Seen both ways/ }).click()
  await expect(page.locator(".qt-item")).toHaveCount(1)
  const request = page.waitForEvent("download")
  await button(page, "Export filtered results (CSV)").click()
  const csv = await readFile(await (await request).path(), "utf8")
  expect(csv.trim().split("\r\n")).toHaveLength(2)
  expect(csv).toContain("Ledger")
  expect(csv).toContain("Radio")
  expect(csv).not.toContain("Editorial context")
  await detail.getByRole("button", { name: /The Logbook/ }).click()
  await expect(page.locator(".flow-index")).toHaveText("2 / 5")
  await expect(page.locator(".flow-bar")).toContainText("Ledger")
  await expect(page.getByRole("article", { name: story.scenes[2].title }).locator(".scene-title")).toHaveText(
    "The Logbook",
  )
  await expect(page.locator(".cast-context")).toContainText("+1 → -4")
})

test("audit a selected test at phone width and open a failed knowledge check on its exact line", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example(),
    s = p.scenes
  p.facts![0].events.push({ id: "at-stairs", kind: "knows", characterId: "mara", blockId: s[3].blocks[1].id })
  const story = await enter(page, p)
  await record(page, story, "Radio", [s[0].choices[0].id, s[1].choices[0].id])
  await record(page, story, "Ledger", [s[0].choices[1].id, s[2].choices[0].id])
  await tab(page, "Story tests").click()
  const row = page.locator(".qt-item").filter({ hasText: "Ledger" })
  await row.getByRole("checkbox").check({ force: true })
  await tab(page, "Continuity").click()
  await page.locator(".qt-blank").getByRole("button", { name: "Run selected" }).click()
  const item = page.locator(".qt-item").filter({ hasText: /The caller remembers.*Footsteps Below/ })
  await expect(item).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 850 })
  await item.getByRole("button").click()
  const detail = page.locator(".ac-detail")
  await expect(detail.locator(".ac-reading strong")).toHaveText(["Unaware"])
  await expect(detail.locator(".ac-example bdi")).toHaveText(["Ledger"])
  await shot(page, "rule-narrow")
  await expect.poll(() => detail.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await button(detail, "Open source line").click()
  await expect(page.locator("#b-" + s[3].blocks[1].id)).toBeFocused()
})

test("audit incomplete routes without exporting a partial report and return to the interrupted test", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await twoJourneys(page)
  p.scenes[0].choices[0].logic!.effects[0].value = 1
  await open(page, await invoke(page, "save", { project: p }))
  await button(page, "Run all").click()
  await expect(page.locator(".qt-summary")).toContainText("Failed 1")
  await tab(page, "Continuity").click()
  const warning = page.locator(".ac-warning")
  await expect(warning).toContainText("Some paths changed")
  await expect(button(page, "Export filtered results (CSV)")).toBeDisabled()
  await button(warning, "View test").click()
  await expect(page.locator(".qt-heading h2")).toHaveText("Radio")
})

test("plan a missing continuity outcome, preview the failing visit and save the reviewed route", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page, example())
  const saved = await record(page, p, "Radio", [p.scenes[0].choices[0].id, p.scenes[1].choices[0].id])
  await tab(page, "Story tests").click()
  await button(page, "Run all").click()
  await expect(page.locator(".qt-summary")).toContainText("Passed 1")
  await tab(page, "Continuity").click()
  const item = page.locator(".qt-item").filter({ hasText: /Trust in the caller.*Footsteps Below/ })
  await item.getByRole("button").click()
  await button(page, "Plan paths for this rule").click()
  const sheet = page.getByRole("dialog", { name: "Plan tests" })
  const targets = sheet.locator(".tcv-target")
  await expect(targets).toHaveCount(2)
  await expect(targets.locator(".tcv-outcome")).toHaveText(["Rule met", "Mismatch"])
  const visit = sheet.locator('.tcv-visit[data-focus="true"]')
  await expect(visit.locator("h3")).toHaveText("Footsteps Below")
  await expect(visit.locator('[data-match="true"]')).toContainText("Trust in the caller")
  await expect(visit.locator('[data-match="true"]')).toContainText("Mismatch")
  await expect(button(sheet, "Add tests")).toBeDisabled()
  await expect(visit.locator('[data-match="true"]')).toContainText("Actual -4")
  await expect(visit.locator(".tcv-source").filter({ hasText: "The Logbook" })).toHaveCount(1)
  await shot(page, "plan-focus")
  await visit.locator(".tcv-source").filter({ hasText: "The Logbook" }).click()
  await expect(page.locator(".player h1")).toHaveText("The Logbook")
  await button(page, "Back to tests").click()
  const active = sheet.locator(".tcv-row").filter({ has: page.locator('[aria-current="true"]') })
  await active.locator(".checkbox__control").click()
  await sheet.getByRole("textbox", { name: "Test name" }).fill("Trust after reading the logbook")
  await expect(targets.locator('[aria-label="New coverage"]')).toHaveCount(1)
  await visit.getByRole("button", { name: /Replay to this step/ }).click()
  await expect(page.locator(".player h1")).toHaveText("Footsteps Below")
  await button(page, "Back to tests").click()
  await expect(sheet.getByRole("textbox", { name: "Test name" })).toHaveValue(
    "Trust after reading the logbook",
  )
  await button(sheet, "Add tests").click()
  await expect(sheet).toHaveCount(0)
  await expect(page.locator(".qt-summary")).toContainText("2 / 2")
  await expect(page.locator(".ac-overview strong")).toHaveText(["+4", "1", "1"])
  await expect(page.locator(".ac-example bdi")).toHaveText(["Trust after reading the logbook", "Radio"])
  const updated = await cases(page, p)
  expect(updated).toHaveLength(2)
  expect(updated).toContainEqual(saved)
  expect(await invoke(page, "get", { id: p.id })).toEqual(p)
})

test("plan continuity from an empty suite and inspect world checks on a narrow screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  const s = p.scenes
  p.worldTracks = [
    {
      id: "coins",
      entryId: "bus-fare",
      title: "Custody",
      initial: "desk",
      notes: "",
      states: [
        { id: "desk", label: "In the drawer" },
        { id: "coat", label: "In Mara’s coat" },
      ],
      events: [
        { id: "take", blockId: s[1].blocks[1].id, next: "coat", note: "" },
        { id: "handoff", blockId: s[3].blocks[1].id, expected: "coat", note: "Private prop notes" },
        { id: "later", expected: "desk", note: "" },
      ],
    },
  ]
  const story = await enter(page, p)
  await tab(page, "Story tests").click()
  await button(page, "Plan tests").click()
  const sheet = page.getByRole("dialog", { name: "Plan tests" })
  await sheet.getByRole("tab", { name: "Continuity", exact: true }).click()
  const find = sheet.getByRole("textbox", { name: "Find a character, fact or object" })
  await find.fill("In Mara’s coat")
  await expect(sheet.locator(".tcv-target")).toHaveCount(2)
  await expect(sheet).not.toContainText("Private prop notes")
  await sheet.locator(".tcv-target").filter({ hasText: "Mismatch" }).getByRole("button").first().click()
  const visit = sheet.locator('.tcv-visit[data-focus="true"]')
  await expect(visit.locator('[data-match="true"]')).toContainText("Line 2")
  await expect(visit.locator('[data-match="true"]')).toContainText("In Mara’s coat")
  await expect(visit.locator('[data-match="true"]')).toContainText("Actual In the drawer")
  await find.clear()
  await shot(page, "plan-all")
  await page.setViewportSize({ width: 390, height: 850 })
  await find.scrollIntoViewIfNeeded()
  await sheet.locator(".world-search label svg").first().click()
  await expect(find).toBeFocused()
  await find.fill("later")
  await expect(sheet.locator(".tcv-target")).toContainText("Unplaced")
  await expect
    .poll(() => sheet.locator(".tcv-layout").evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1)
  await button(sheet, "Close").click()
  expect(await cases(page, story)).toHaveLength(0)
})
