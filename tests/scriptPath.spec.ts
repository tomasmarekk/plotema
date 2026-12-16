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

async function invoke<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}

const desk = (p: Page) => p.getByRole("dialog", { name: "Script path", exact: true })
const bar = (p: Page) => p.locator(".flow-bar")
const player = (p: Page) => p.locator(".player")
async function enter(page: Page, saveTest = false) {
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
