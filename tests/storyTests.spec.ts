import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import type { StoryTest } from "../src/storyTests"
import { example } from "../src/example"
import type { Project } from "../src/model"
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
