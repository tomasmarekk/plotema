import messages from "../src/messages.json" with { type: "json" }
import { expect, type Page } from "@playwright/test"
import type { StoryTest } from "../src/storyTests"
import { makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1540, height: 1010 },
})

async function invoke<T = Project>(
  page: Page,
  action: string,
  payload: object,
  username = users.editor.username,
): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}

const desk = (p: Page) => p.getByRole("dialog", { name: "Script path", exact: true })
const bar = (p: Page) => p.locator(".flow-bar")
const player = (p: Page) => p.locator(".player")
function train() {
  const story = makeProject("Overnight service", "Lobby")
  const lobby = story.scenes[0]
  lobby.blocks[0].text = "The station is closed."
  const end = makeScene("Departure")
  const ticket = makeScene("Ticket office")
  ticket.blocks[0].text = "The clerk waves."
  lobby.choices = [
    { ...makeChoice(ticket.id, "Ask the clerk", "paid"), id: "ask", once: true },
    { ...makeChoice(end.id, "Board now", "", "paid"), id: "board" },
    { ...makeChoice(end.id, "Wait"), id: "wait" },
  ]
  ticket.choices = [{ ...makeChoice(lobby.id, "Return"), id: "back" }]
  story.scenes.push(end, ticket)
  return story
}
async function enter(page: Page, saveTest = false, setup?: (story: Project) => void) {
  const story = train()
  const ticket = story.scenes[2]
  setup?.(story)
  const saved = await invoke(page, "save", { project: story })
  const ref = { id: saved.id, revision: saved.revision }
  const baseline = saveTest
    ? await invoke<StoryTest>(page, "storyTestSave", {
        ...ref,
        name: "Late train",
        notes: "",
        route: { start: ticket.id, initial: ["paid"], initialValues: {}, path: ["back", "board"] },
      })
    : undefined
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(page.locator(".scene-title")).toHaveText("Lobby")
  return {
    saved,
    baseline,
    current: () => invoke(page, "get", { id: saved.id }),
    cases: () => invoke<StoryTest[]>(page, "storyTestList", ref),
  }
}
async function loop(page: Page) {
  await button(page, "Play").click()
  for (const name of ["Ask the clerk", "Return"]) await button(player(page), name).click()
  await expect(button(player(page), "Board now")).toBeVisible()
  await button(player(page), "Edit path in script").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("3 / 3")
}

test("edit both visits without duplicate field IDs, undo once, and move in path order", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved } = await enter(page)
  await loop(page)
  const id = saved.scenes[0].blocks[0].id
  const current = page.locator('[id="b-' + id + '"]')
  const requests: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.postDataJSON()?.action === "scriptPath") requests.push(r.url())
  })
  await expect(button(bar(page), "Play to here")).toBeEnabled()
  await expect(current).toHaveCount(1)
  await current.fill("Snow on the clock.")
  await current.press("Alt+PageUp")
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Ticket office")
  await expect(bar(page).locator(".flow-index")).toHaveText("2 / 3")
  const visits = page.locator('article[data-scene="' + saved.scenes[0].id + '"] .paragraph textarea')
  await expect(visits).toHaveCount(2)
  await expect(visits.first()).toHaveValue("Snow on the clock.")
  await visits.first().click()
  await expect(bar(page).locator(".flow-index")).toHaveText("1 / 3")
  await expect(current).toBeFocused()
  await expect(current).toHaveCount(1)
  await page.keyboard.press("Control+z")
  await expect(current).toHaveValue("The station is closed.")
  expect(requests).toEqual([])
  await button(bar(page), "Leave path").click()
  await expect(bar(page)).toHaveCount(0)
})

test("inspect history at an exact visit, change the route, replay, trim and restore without altering the project", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await enter(page)
  await loop(page)
  const form = desk(page)
  await button(bar(page), "Script path").click()
  await expect(form.locator(".rp-option").first()).toContainText("Already used")
  await expect(form).toContainText("Edits apply to every visit")
  await button(form, "01 · Lobby").click()
  await expect(form.locator(".rp-option").nth(1)).toContainText("Requires paid")
  await button(form, "Follow · Wait").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("2 / 2")
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Departure")
  await button(bar(page), "Script path").click()
  await button(form, "Restore original path").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("1 / 3")
  await button(bar(page), "Script path").click()
  await button(form, "03 · Lobby").click()
  await button(form, "Follow · Board now").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("4 / 4")
  await button(bar(page), "Play to here").click()
  await expect(player(page).locator("h1")).toHaveText("Departure")
  await button(player(page), "Back").click()
  await expect(button(player(page), "Board now")).toBeVisible()
  await button(player(page), "Back to script").click()
  await button(bar(page), "Script path").click()
  await button(form, "02 · Ticket office").click()
  await button(form, "End path here").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("2 / 2")
  expect(await current()).toEqual(saved)
})

test("writing from a saved test retains a custom start and initial flags, even on a narrow screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { baseline, cases } = await enter(page, true)
  await page.getByRole("tab", { name: "Story tests", exact: true }).click()
  await button(page.locator(".qt-heading"), "Edit path in script").click()
  await expect(bar(page)).toContainText("Late train")
  await button(bar(page), "Script path").click()
  const form = desk(page)
  await button(form, "02 · Lobby").click()
  await expect(form).toContainText("Custom start")
  await expect(button(form, "Next scene · Board now")).toBeEnabled()
  for (const width of [1440, 840, 740, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect
      .poll(() =>
        form.evaluate((el) =>
          Math.max(
            ...[
              el,
              ...el.querySelectorAll(".modal__footer,.rp-list,.rp-steps,.rp-detail,.rp-option,.rp-visit"),
            ].map((n) => n.scrollWidth - n.clientWidth),
          ),
        ),
      )
      .toBeLessThanOrEqual(1)
  }
  await button(form, "Play to here").click()
  await expect(button(player(page), "Board now")).toBeVisible()
  await button(player(page), "Back to script").click()
  expect(await cases()).toEqual([baseline])
})

test("a broken decision keeps later visits for editing, disables playback there and recovers after undo", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await enter(page)
  await loop(page)
  await button(bar(page), "Script path").click()
  const form = desk(page)
  await button(form, "01 · Lobby").click()
  await button(form, "Edit choice · Ask the clerk").click()
  const edit = page.getByRole("dialog", { name: "Edit choice", exact: true })
  await edit.getByLabel("Requires", { exact: true }).fill("never")
  await button(edit, "Save").click()
  await expect(bar(page)).toContainText("Choice locked")
  await button(bar(page), "Script path").click()
  await expect(form.getByRole("alert")).toContainText("Choice locked")
  await button(form, "02 · Ticket office").click()
  await expect(button(form, "Play to here")).toBeDisabled()
  await button(form, "Edit this scene").click()
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Ticket office")
  await expect(button(bar(page), "Play to here")).toBeDisabled()
  await page.keyboard.press("Control+z")
  await expect(button(bar(page), "Play to here")).toBeEnabled()
  await expect(bar(page)).not.toContainText("Choice locked")
})

test("start from the current scene and add a new destination without rewriting the path on an outside jump", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await enter(page)
  await button(page, "Script view").click()
  await page.getByRole("menuitem", { name: "Write a path from here" }).click()
  await button(bar(page), "Script path").click()
  await button(desk(page), "Add choice").click()
  const edit = page.getByRole("dialog", { name: "Add choice", exact: true })
  await edit.getByLabel("Choice text", { exact: true }).fill("Ask for directions")
  await edit.locator(".choice-destination button.button").last().click()
  await edit.getByLabel("Title", { exact: true }).fill("Cloakroom")
  await button(edit, "Save").click()
  await button(bar(page), "Script path").click()
  await button(desk(page), "Follow · Ask for directions").click()
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Cloakroom")
  await page.locator(".scene-link").filter({ hasText: "Ticket office" }).click()
  await expect(bar(page)).toHaveCount(0)
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Ticket office")
})

test("playback and reading remain distinct and the path action fits beside translated controls", async ({
  page,
  signIn,
}) => {
  const { ui } = messages
  for (const locale of Object.keys(ui.play) as (keyof typeof ui.play)[]) {
    expect(new Set([ui.play[locale], ui.playback[locale], ui.read[locale]]).size, locale).toBe(3)
  }
  await signIn(page, "editor")
  await enter(page)
  await page.evaluate(() =>
    localStorage.setItem("preferences", JSON.stringify({ language: "fr", theme: "light" })),
  )
  await page.reload()
  const reopen = button(page, "Overnight service")
  await expect(reopen.or(page.locator(".workbench-bar"))).toBeVisible()
  if (await reopen.isVisible()) await reopen.click()
  await button(page, ui.play.fr).click()
  await expect(button(player(page), ui.rpEdit.fr)).toBeEnabled()
  for (const width of [1340, 1200, 1090, 1050, 1031, 1024, 790, 480, 320]) {
    await page.setViewportSize({ width, height: 840 })
    await expect
      .poll(() =>
        player(page)
          .locator(".player-tools")
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBeLessThanOrEqual(1)
  }
})

test("open the disclosure on the original route while comparing a temporary detour", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await enter(page, false, (story) => {
    story.characters = [{ id: "traveler", name: "Mira", description: "", color: "#445566" }]
    story.facts = [
      {
        id: "train",
        title: "The train is delayed",
        initial: [],
        notes: "",
        events: [
          { id: "delay", blockId: story.scenes[2].blocks[0].id, kind: "learn", characterId: "traveler" },
        ],
      },
    ]
  })
  await loop(page)
  await button(bar(page), "Script path").click()
  await button(desk(page), "01 · Lobby").click()
  await button(desk(page), "Follow · Wait").click()
  await button(bar(page), "Script path").click()
  await button(desk(page), "Compare paths").click()
  const form = page.getByRole("dialog", { name: "Compare paths", exact: true })
  await button(form, "Continuity").click()
  await expect(form.locator(".pd-before")).toHaveText(["Knows", "Unaware"])
  await form.locator(".pd-origin .pd-edit").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("2 / 3")
  await expect(page.locator("#b-" + saved.scenes[2].blocks[0].id)).toBeFocused()
  expect(await current()).toEqual(saved)
})

test("compare paths from a temporary branch with repeated visits and restore the original", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await enter(page)
  await loop(page)
  await button(bar(page), "Script path").click()
  await button(desk(page), "01 · Lobby").click()
  await button(desk(page), "Follow · Wait").click()
  await button(bar(page), "Script path").click()
  await button(desk(page), "Compare paths").click()
  const form = page.getByRole("dialog", { name: "Compare paths", exact: true })
  await expect(form.locator(".pd-side h2")).toHaveText(["Lobby", "Departure"])
  await expect(form.locator(".pd-results")).toContainText("Already used")
  await button(form, "First split").click()
  await expect(form.locator(".pd-side h2")).toHaveText(["Lobby", "Lobby"])
  await button(form, "A · Scene visits").click()
  await button(form, "A · 03 · Lobby").click()
  await expect(form.locator(".pd-results")).toContainText("Requires paid")
  await expect(form.locator(".pd-side .pd-controls")).toHaveText(["Visit 3 / 3", "Visit 1 / 2"])
  for (const width of [1440, 970, 751, 580, 390, 320]) {
    await page.setViewportSize({ width, height: 790 })
    await expect
      .poll(() =>
        form.evaluate((el) =>
          [
            el,
            ...el.querySelectorAll(
              ".modal__body,.pd-rail,.pd-side,.pd-main,.pd-controls,.pd-row,.pd-cell,.world-search",
            ),
          ].every((e) => e.scrollWidth <= e.clientWidth + 1),
        ),
      )
      .toBe(true)
  }
  await page.setViewportSize({ width: 1400, height: 940 })
  await page.keyboard.press("Escape")
  await expect(desk(page)).toBeVisible()
  await button(desk(page), "Compare paths").click()
  await button(form, "A · Edit path in script").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("3 / 3")
  expect(await current()).toEqual(saved)
})

const planner = (page: Page) => page.getByRole("dialog", { name: "Plan a path", exact: true })

async function planPath(page: Page) {
  await button(page, "Script view").click()
  await page.getByRole("menuitem", { name: "Plan a path" }).click()
  const plan = planner(page)
  await expect(plan).toContainText("Shortest playable path")
  return plan
}

async function stopAt(page: Page, term: string, avoid = false) {
  const plan = planner(page)
  const field = plan.getByRole("combobox", { name: avoid ? "Exclude from path" : "Add a stop" })
  await field.click()
  await field.press("ControlOrMeta+a")
  await page.keyboard.insertText(term)
  const candidates = page
    .getByRole("option")
    .filter({ has: page.locator(".ke-item > span").filter({ hasText: term }) })
  await candidates.first().click()
  await expect(plan.locator(".pl-requirement").filter({ hasText: term }).first()).toBeVisible()
  await expect(plan.locator(".pl-preview")).toHaveAttribute("aria-busy", "false")
}

test("planning via a decision finds its prerequisite and recovers when the exclusion is removed", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current, cases } = await enter(page)
  const plan = await planPath(page)
  await expect(plan.locator(".pl-node")).toHaveCount(2)
  await stopAt(page, "Board now")
  await expect(plan.locator(".pl-node strong")).toHaveText([
    "01 · Lobby",
    "03 · Ticket office",
    "01 · Lobby",
    "02 · Departure",
  ])
  await expect(plan.locator(".pl-node").first()).toContainText("Ask the clerk")
  await expect(plan.locator(".pl-node").first()).toContainText("Sets paid")
  await expect(plan.locator(".pl-node").nth(2)).toContainText("Requires paid")
  await button(plan, "Exclude from path · 01 · Ask the clerk").click()
  await expect(plan).toContainText("No path meets these requirements")
  await expect(button(plan, "Edit path in script")).toBeDisabled()
  await expect(button(plan, "Play")).toBeDisabled()
  await button(plan, "Remove · 01 · Ask the clerk").click()
  await expect(plan.locator(".pl-node")).toHaveCount(4)
  await button(plan, "Edit path in script").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("4 / 4")
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Departure")
  await button(bar(page), "Play to here").click()
  await expect(player(page).locator("h1")).toHaveText("Departure")
  expect(await current()).toEqual(saved)
  expect(await cases()).toEqual([])
})

test("planning an impossible order previews only its playable portion and reordering repairs it", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await enter(page)
  const plan = await planPath(page)
  await stopAt(page, "Departure")
  await stopAt(page, "Ticket office")
  await expect(plan).toContainText("No path meets these requirements")
  await expect(plan.locator(".pl-problem")).toContainText("Ticket office")
  await expect(button(plan, "Edit path in script")).toBeDisabled()
  await expect(button(plan, "Play partial path")).toBeEnabled()
  await button(plan, "Move up · 02 · 03 · Ticket office").click()
  await expect(plan).toContainText("Shortest playable path")
  await stopAt(page, "Board now", true)
  await expect(plan.locator(".pl-node").nth(2)).toContainText("Wait")
  for (const width of [1450, 805, 761, 740, 410, 320]) {
    await page.setViewportSize({ width, height: 760 })
    await expect
      .poll(() =>
        plan.evaluate((el) =>
          Math.max(
            ...[
              el,
              ...el.querySelectorAll(
                ".modal__body,.modal__header,.modal__footer,.pl-node,.pl-choices,.pl-scroll,.pl-plan,.pl-requirement,.pl-summary,.pl-inputs",
              ),
            ].map((node) => node.scrollWidth - node.clientWidth),
          ),
        ),
      )
      .toBeLessThanOrEqual(1)
  }
  await page.setViewportSize({ width: 1060, height: 882 })
  await button(plan, "Play to here · 02 · Ticket office").click()
  await expect(player(page).locator("h1")).toHaveText("Ticket office")
  await button(player(page), "Back to script").click()
  await expect(bar(page)).toHaveCount(0)
  expect(await current()).toEqual(saved)
})

test("planning from a particular visit preserves selected test overrides and allows restoring the previous route", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current, baseline, cases } = await enter(page, true)
  await page.getByRole("tab", { name: "Story tests", exact: true }).click()
  await button(page.locator(".qt-heading"), "Edit path in script").click()
  await button(bar(page), "Script path").click()
  const form = desk(page)
  await button(form, "02 · Lobby").click()
  await button(form, "Plan from this visit").click()
  const plan = planner(page)
  await expect(plan.locator(".pl-from")).toContainText("Visit 2 · Custom start")
  await expect(plan.locator(".pl-node").first()).toContainText("Board now")
  await button(plan, "Cancel").click()
  await expect(button(form, "Next scene · Board now")).toBeEnabled()
  await button(form, "Plan from this visit").click()
  await stopAt(page, "Wait")
  await expect(plan.locator(".pl-node").first()).toContainText("Wait")
  await expect(plan.locator(".pl-node .pl-number")).toHaveText(["02", "03"])
  await button(plan, "Edit path in script").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("3 / 3")
  await button(bar(page), "Script path").click()
  await button(form, "02 · Lobby").click()
  await expect(button(form, "Next scene · Wait")).toBeEnabled()
  await button(form, "Restore original path").click()
  await button(bar(page), "Script path").click()
  await button(form, "02 · Lobby").click()
  await expect(button(form, "Next scene · Board now")).toBeEnabled()
  expect(await current()).toEqual(saved)
  expect(await cases()).toEqual([baseline])
})

test("planning to the selected scene jumps to later pages and plays the exact visit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = makeProject("The observatory", "Station 1")
  while (p.scenes.length < 23) {
    const from = p.scenes.at(-1)!
    const to = makeScene("Station " + (p.scenes.length + 1))
    from.choices = [makeChoice(to.id, "Go to " + to.title)]
    p.scenes.push(to)
  }
  const saved = await invoke(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(page.locator(".scene-title")).toHaveText("Station 1")
  await page.locator(".outline").getByText("Station 22", { exact: true }).first().click()
  await expect(page.locator(".scene-title")).toHaveText("Station 22")
  const plan = await planPath(page)
  await expect(plan.locator(".pl-requirement")).toHaveCount(1)
  await expect(plan.locator(".pl-requirement")).toContainText("Station 22")
  await expect(plan.getByRole("checkbox")).not.toBeChecked()
  await expect(plan.locator(".pl-node")).toHaveCount(10)
  await button(plan, "Visit 22 · 01 · 22 · Station 22").click()
  await expect(plan.locator(".pl-node .pl-number")).toHaveText(["21", "22"])
  await expect(plan.locator(".pl-node[data-active=true]")).toContainText("Station 22")
  await button(plan, "Play").click()
  await expect(player(page).locator("h1")).toHaveText("Station 22")
  await button(player(page), "Back").click()
  await expect(player(page).locator("h1")).toHaveText("Station 21")
  expect(await invoke(page, "get", { id: saved.id })).toEqual(saved)
})

test("planning with a single reachable stop lets the author replay it without modifying the manuscript", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await enter(page)
  const plan = await planPath(page)
  await stopAt(page, "Ask the clerk")
  await stopAt(page, "Ask the clerk")
  await expect(plan.locator(".pl-requirement")).toHaveCount(2)
  await expect(plan).toContainText("No path meets these requirements")
  await button(plan, "Play partial path").click()
  await expect(player(page).locator("h1")).toHaveText("Ticket office")
  await button(player(page), "Back to script").click()
  await expect(page.locator(".scene-title")).toHaveText("Lobby")
  expect(await current()).toEqual(saved)
})

test("planning checks the proposed exceptions without silently discarding other exclusions", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await enter(page)
  const plan = await planPath(page)
  await stopAt(page, "Board now")
  await stopAt(page, "Wait", true)
  await stopAt(page, "Ticket office", true)
  await button(plan, "Check exclusions").click()
  await expect(plan.locator(".pl-fix li")).toHaveText(["03 · Ticket office"])
  await expect(plan.locator(".pl-requirement")).toHaveCount(3)
  await expect(button(plan, "Edit path in script")).toBeDisabled()
  await button(plan, "Allow in this plan").click()
  await expect(plan).toContainText("Shortest playable path")
  await expect(plan.locator(".pl-requirement strong")).toHaveText(["Board now", "Wait"])
  await expect(plan.locator(".pl-node")).toHaveCount(4)
  await stopAt(page, "Board now")
  await button(plan, "Check exclusions").click()
  await expect(plan).toContainText("No path meets the requirements even without exclusions.")
  await expect(button(plan, "Allow in this plan")).toHaveCount(0)
  await button(plan, "Cancel").click()
  expect(await current()).toEqual(saved)
})

test.describe("paged planning", () => {
  async function open(page: Page) {
    const project = train()
    const { id, revision } = await invoke(page, "createPagedScript", { project })
    await button(page, "Refresh projects").click()
    await button(page, project.title).click()
    await button(page.locator(".pg-head"), "Plan a path").click()
    const plan = planner(page)
    await expect(plan.getByRole("checkbox")).toBeChecked()
    await expect(plan.locator(".pl-node")).toHaveCount(2)
    await stopAt(page, "Board now")
    await expect(plan.locator(".pl-node strong")).toHaveText([
      "01 · Lobby",
      "03 · Ticket office",
      "01 · Lobby",
      "02 · Departure",
    ])
    return { plan, project, id, revision }
  }

  test("repairs an exclusion, plays both Lobby visits and saves the original loop as a test", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const { plan, project, id, revision } = await open(page)
    const nodes = plan.locator(".pl-node")
    await expect(nodes.first()).toContainText("Sets paid")
    await expect(nodes.nth(2)).toContainText("Requires paid")
    await button(plan, "Exclude from path · 01 · Ask the clerk").click()
    await expect(plan).toContainText("No path meets these requirements")
    await expect(button(plan, "Play")).toBeDisabled()
    await expect(button(plan, "Save as test")).toBeDisabled()
    await button(plan, "Remove · 01 · Ask the clerk").click()
    await button(plan, "Play").click()
    const play = page.locator(".script-playback")
    await expect(play.locator(".read-chapter")).toHaveAccessibleName("Departure")
    await expect(play.locator(".play-trace .trace-step > span")).toHaveText([
      "Lobby",
      "Ticket office",
      "Lobby",
      "Departure",
    ])
    await button(play, "Undo").click()
    await expect(button(play, "Board now")).toBeEnabled()
    await expect(play.locator('.play-blocked[data-choice="ask"]')).toContainText("Once per playthrough")
    await button(play, "Back").click()
    await expect(nodes).toHaveCount(4)
    await expect(button(plan, "Play")).toBeFocused()
    await button(plan, "Save as test").press("Enter")
    const form = page.getByRole("dialog", { name: "Save as test", exact: true })
    await expect(form.getByLabel("Test name")).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(button(plan, "Save as test")).toBeFocused()
    await page.keyboard.press("Enter")
    await form.getByLabel("Test name").fill("Fast route")
    await button(form, "Save test").click()
    await expect(plan.getByRole("status").filter({ hasText: "Test saved" })).toBeVisible()
    await expect(button(plan, "Save as test")).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(button(page.locator(".pg-head"), "Plan a path")).toBeFocused()
    const [lobby, end, ticket] = project.scenes
    expect(await invoke<StoryTest[]>(page, "storyTestList", { id, revision })).toMatchObject([
      {
        name: "Fast route",
        route: { path: ["ask", "back", "board"] },
        scenes: [lobby.id, ticket.id, lobby.id, end.id],
        status: "ending",
      },
    ])
  })

  test("keeps a playable prefix and reports the search limit separately from an impossible route", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const project = makeProject("Long wait", "Station")
    const [station] = project.scenes
    const end = makeScene("Departure")
    project.scenes.push(end)
    project.variables = [
      { id: "time", kind: "number", name: "Time", description: "", min: 0, max: 60000, initial: 0 },
    ]
    station.choices = [
      {
        ...makeChoice(station.id, "Another minute"),
        id: "tick",
        logic: { mode: "all", tests: [], effects: [{ variable: "time", op: "add", value: 1 }] },
      },
      {
        ...makeChoice(end.id, "Board now"),
        id: "board",
        logic: { mode: "all", tests: [{ variable: "time", op: "eq", value: 60000 }], effects: [] },
      },
    ]
    await invoke(page, "createPagedScript", { project })
    await button(page, "Refresh projects").click()
    await button(page, project.title).click()
    await button(page.locator(".pg-head"), "Plan a path").click()
    const plan = planner(page)
    await expect(plan).toContainText("Search limit reached. A path may still exist.")
    await stopAt(page, "Another minute")
    await expect(plan).toContainText("Search limit reached.")
    await expect(plan.locator(".pl-node strong")).toHaveText(["01 · Station", "01 · Station"])
    await expect(button(plan, "Save as test")).toBeDisabled()
    await expect(button(plan, "Play partial path")).toBeEnabled()
    await button(plan, "Cancel").press("Enter")
    await expect(plan).toHaveCount(0)
  })

  test("reloads changed choice rules and keeps both constraints without saving a stale path", async ({
    page,
    browser,
    signIn,
  }) => {
    await signIn(page, "editor")
    const calls: string[] = []
    page.on("request", (req) => {
      if (req.url().endsWith("/api/call")) calls.push(req.postDataJSON().action)
    })
    const { plan, project, id, revision } = await open(page)
    const lobby = project.scenes[0]
    const { id: choiceId, ...fields } = lobby.choices[1]
    const other = await browser.newPage()
    try {
      await signIn(other, "admin")
      await invoke(
        other,
        "saveScriptChoice",
        {
          id,
          revision,
          sceneId: lobby.id,
          position: 0,
          change: { kind: "update", id: choiceId, index: 1, fields: { ...fields, condition: "" } },
        },
        users.admin.username,
      )
    } finally {
      await other.close()
    }
    await stopAt(page, "Wait", true)
    const latest = button(plan, "Load latest")
    await expect(plan.getByRole("alert")).toContainText("The script changed")
    await expect(latest).toBeVisible()
    await expect(button(plan, "Play")).toBeDisabled()
    await expect(button(plan, "Save as test")).toBeDisabled()
    await latest.click()
    await expect(plan.locator(".pl-requirement strong")).toHaveText(["Board now", "Wait"])
    await expect(plan.locator(".pl-node strong")).toHaveText(["01 · Lobby", "02 · Departure"])
    await expect(plan.locator(".pl-node").first()).toContainText("Board now")
    await expect(button(plan, "Save as test")).toBeEnabled()
    expect(calls).toContain("scriptPlanPath")
    const forbidden = ["storyTestSave", "planPath", "get", "save", "compactScript"]
    expect(calls.filter((action) => forbidden.includes(action))).toEqual([])
    expect(await invoke<StoryTest[]>(page, "storyTestList", { id, revision: revision + 1 })).toEqual([])
  })
})
