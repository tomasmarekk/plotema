import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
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
  await page.screenshot({ path: "target/obj-" + name + ".png", animations: "disabled" })
}

async function choose(page: Page, name: string, value: string) {
  const field = page.getByRole("combobox", { name, exact: true })
  await field.fill(value)
  await page.getByRole("option").filter({ hasText: value }).first().click()
}
test("trace the shortest playable route, inspect prior progress, rewind and keep private notes out of the player", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page, example())
  await tab(page, "Objectives").click()
  const desk = page.locator(".obj-desk")
  await expect(desk.locator(".obj-stage")).toHaveCount(6)
  await button(page, "Stage 4 · Meet Ida on the stairs").click()
  await expect(desk.locator(".obj-details")).toContainText("Any of")
  await expect(button(page, "Move stage up")).toBeDisabled()
  await shot(page, "plan")
  await button(page, "Stage 5 · Guide the ferry through").click()
  await button(page, "Test this stage").click()
  const debug = page.locator(".debug-pane .obj-journal")
  await expect(page.locator(".player h1")).toHaveText("Black Water")
  await expect(page.locator(".player .obj-journal")).toHaveCount(1)
  await expect(debug).toContainText("Completed")
  await button(debug, "Journal history").click()
  await expect(debug.locator(".obj-update")).toHaveCount(4)
  await expect(debug).not.toContainText("Keep each route open")
  await shot(page, "path")
  await button(debug, "Reached · 1").click()
  await expect(page.locator(".player h1")).toHaveText("The Night Watch")
  await expect(debug.locator(".obj-update")).toHaveCount(1)
  await button(page, "Back to objectives").click()
  await expect(button(page, "Stage 5 · Guide the ferry through")).toHaveAttribute("aria-pressed", "true")
  await button(page, "Move stage down").click()
  await expect(button(page, "Stage 6 · Guide the ferry through")).toHaveAttribute("aria-pressed", "true")
  await button(page, "Duplicate objective").click()
  await expect(desk.locator(".obj-sheet > header > h2")).toHaveText(/· Copy/)
  const output = page.waitForEvent("download")
  await button(page, "Export all objectives (CSV)").click()
  const csv = await readFile(await (await output).path(), "utf8")
  expect(csv).toContain("Answer the call")
  expect(csv).toContain("Establish contact")
  await expect.poll(async () => (await invoke(page, "get", { id: original.id })).objectives?.length).toBe(3)
  const { objectives } = await invoke(page, "get", { id: original.id })
  expect(objectives![0].stages[5].outcome).toBe("completed")
  expect(objectives![2].stages[1].requires[0]).toBe(objectives![2].stages[0].id)
})

test("write a linked objective and choose an explicit stage trigger in a fresh project", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  delete p.objectives
  const saved = await enter(page, p)
  await tab(page, "Objectives").click()
  await button(page.locator(".obj-plan"), "New objective").click()
  const dialog = page.locator(".oe-editor")
  await page.getByRole("textbox", { name: "Objective title" }).fill("Talk to Eli")
  await page.getByRole("radio", { name: "Player journal", exact: true }).click()
  await choose(page, "Character", "Mara Vale")
  await button(dialog, "Save").click()
  await button(page, "Add stage").click()
  await page.getByRole("textbox", { name: "Stage name" }).fill("Switch on the radio")
  await page.getByRole("textbox", { name: "Journal entry" }).fill("There is someone on the line.")
  await page.getByRole("radio", { name: "Take choice", exact: true }).click()
  await choose(page, "Choice", "Answer the call")
  await page.getByRole("radio", { name: "Completed", exact: true }).click()
  await shot(page, "stage")
  await button(dialog, "Save").click()
  await button(page, "Test this stage").click()
  await expect(page.locator(".player .obj-journal")).toHaveCount(2)
  await button(page, "Back to objectives").click()
  const actual = await invoke(page, "get", { id: saved.id })
  expect(actual.objectives?.[0]).toMatchObject({
    title: "Talk to Eli",
    published: true,
    characterId: "mara",
    stages: [{ trigger: { kind: "choice", target: p.scenes[0].choices[0].id }, outcome: "completed" }],
  })
  await button(page, "Mara Vale").click()
  await button(page, "Objectives · 1").first().click()
  await expect(page.locator(".obj-sheet > header > h2")).toHaveText("Talk to Eli")
})

test("fix delivery translations, preview journal content and exclude all editorial context", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example(),
    o = p.objectives![0],
    s = o.stages[0]
  o.published = true
  o.translations = { FR: { text: "Ramener le Meridian", status: "final" } }
  s.translations = { FR: { text: "Un appel", status: "review" } }
  const saved = await enter(page, p)
  await tab(page, "Delivery").click()
  await button(page.locator(".dl-tags"), "FR").click()
  const issue = page.locator(".dl-issue").filter({ hasText: s.title })
  await expect(issue).toContainText("Translation needs approval")
  await button(issue, "Translate journal").click()
  const dialog = page.getByRole("dialog", { name: "Translate journal" })
  const translation = dialog.getByRole("textbox", { name: "Journal translation" })
  await expect(translation).toHaveValue("Un appel")
  await translation.fill("Un appel de mon frère.")
  await dialog.getByRole("button", { name: /Journal status/ }).click()
  await page.getByRole("option", { name: "Final", exact: true }).click()
  await shot(page, "translation")
  await button(dialog, "Close").last().click()
  await tab(page, "Delivery").click()
  await expect(page.locator(".dl-coverage")).toContainText("fr")
  await expect(issue).toHaveCount(0)
  await page.getByTitle("Fall back to source text").click()
  const output = page.waitForEvent("download")
  await button(page, "Download JSON").click()
  const raw = await readFile(await (await output).path(), "utf8")
  expect(raw).toContain("Un appel de mon frère.")
  for (const privateText of [o.notes, s.title, p.objectives![1].title, o.stages[3].notes])
    expect(raw).not.toContain(privateText)
  const actual = await invoke(page, "get", { id: saved.id })
  expect(actual.objectives![0].stages[0].translations).toEqual({
    FR: { text: "Un appel de mon frère.", status: "final" },
  })
  await button(page, "Run test").click()
  const log = page.locator(".dl-debug .obj-journal")
  await expect(log).toContainText("Ramener le Meridian")
  await expect(log).toContainText("Un appel de mon frère.")
  await button(page, "Answer the call").click()
  await expect(log).toContainText(o.stages[1].text)
  await button(page, "Restart test").click()
  await expect(log).toContainText("Un appel de mon frère.")
  await shot(page, "runtime")
})

test("explain impossible prerequisites, repair a draft and follow the plan on a narrow screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example(),
    o = p.objectives![0]
  o.stages[3].mode = "all"
  o.published = true
  delete o.stages[4].trigger
  await enter(page, p)
  await tab(page, "Delivery").click()
  const row = page.locator(".dl-issue").filter({ hasText: o.stages[4].title })
  await expect(row).toContainText("Assign a trigger")
  await button(row, "Edit").click()
  await expect(page.locator(".obj-details")).toContainText(o.stages[4].title)
  await button(page, "Edit stage").click()
  await page.getByRole("radio", { name: "Enter scene", exact: true }).click()
  await choose(page, "Scene", "Black Water")
  await button(page.locator(".oe-editor"), "Save").click()
  await button(page, "Test this stage").click()
  await expect(page.locator(".obj-warn")).toContainText("No playable path")
  await page.setViewportSize({ width: 390, height: 770 })
  await button(page, "Stage 2 · Establish contact").click()
  await expect(page.locator(".obj-details")).toBeVisible()
  await shot(page, "mobile")
  await button(page, "Stage plan").click()
  await expect(page.locator(".obj-plan")).toBeVisible()
  await button(page, "Show objective list").click()
  await button(page, "Open objective · Read the last name").click()
  await expect(page.locator(".obj-sheet > header > h2")).toHaveText("Read the last name")
})

test("review a concurrent publication before newly written private text can enter an export", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page, example())
  await tab(page, "Objectives").click()
  await button(page, "Edit objective").click()
  const form = page.locator(".oe-editor")
  await page.getByRole("radio", { name: "Player journal", exact: true }).click()
  await form.getByRole("textbox", { name: "Author notes" }).fill("Check this with the cast")
  original.objectives![0].stages[1].text = "Still under editorial review"
  const remote = await invoke(page, "save", { project: original })
  await button(form, "Save").click()
  await button(page, "Review changes").click()
  const dialog = page.getByRole("dialog", { name: "Merge changes" })
  await expect(dialog).toContainText("Publication decision")
  await expect(button(dialog, "Review result")).toBeDisabled()
  await expect(dialog).toContainText("Still under editorial review")
  await shot(page, "merge")
  await button(dialog, "Keep latest").click()
  await button(dialog, "Review result").click()
  await button(dialog, "Save merge").click()
  await expect(dialog).toHaveCount(0)
  const final = await invoke(page, "get", { id: original.id })
  expect(final.revision).toBe(remote.revision + 1)
  expect(final.objectives![0].notes).toBe("Check this with the cast")
  expect(final.objectives![0].published).toBe(false)
  expect(final.objectives![0].stages[1].text).toBe("Still under editorial review")
})

test("focus a tested stage among simultaneous updates, including an earlier entry in the same objective", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const goal = project.objectives![0]
  const original = goal.stages[0]
  goal.stages.push({
    ...original,
    id: "again",
    title: "Another entry",
    text: "A later thought.",
    requires: [original.id],
  })
  for (let i = 0; i < 13; i++)
    project.objectives!.push({
      ...goal,
      id: "extra-" + i,
      title: "Goal " + i,
      stages: [{ ...original, id: "entry-" + i, title: "Draft " + i, text: "At the same time " + i }],
    })
  await enter(page, project)
  await tab(page, "Objectives").click()
  await button(page, "Test this stage").click()
  const pane = page.locator(".debug-pane .obj-journal")
  await expect(pane.locator('[aria-current="step"]')).toContainText(original.text)
  await expect(button(pane, "Journal history")).toHaveAttribute("aria-pressed", "true")
  const search = pane.getByRole("textbox")
  await search.fill("Draft 12")
  await expect(pane.locator(".obj-update")).toHaveCount(1)
  await expect(pane).toContainText("At the same time 12")
  await search.fill("Another entry")
  await expect(pane).toContainText("A later thought.")
  await search.fill("")
  await expect(pane.locator('[aria-current="step"]')).toContainText(original.text)
  await button(pane, "Journal history").click()
  await expect(pane.locator('[aria-current="step"]')).toHaveCount(0)
  await button(page, "Back to objectives").click()
  await button(page, "Open objective · Goal 1").click()
  await button(page, "Test this stage").click()
  await expect(pane.locator('[aria-current="step"]')).toContainText("Goal 1")
  await expect(button(pane, "Journal history")).toHaveAttribute("aria-pressed", "false")
})
