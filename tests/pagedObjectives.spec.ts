import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1540, height: 1010 },
})

async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function open(page: Page, p: Project, scene = false) {
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  if (scene) await button(page.locator(".pg-choices"), "Objectives · " + p.scenes[0].title).click()
  else await button(page.locator(".pg-head"), "Objectives").click()
  const desk = page.locator(".script-world")
  await expect(desk.locator(".obj-desk")).toBeVisible()
  return { desk, bar: desk.locator("header").first(), form: page.locator(".oe-editor") }
}

function journey() {
  const p = makeProject("Night ferry", "First call")
  for (let i = 1; i < 526; i++) p.scenes.push(makeScene("Quay " + i))
  const first = p.scenes[0],
    last = p.scenes.at(-1)!
  first.choices = [makeChoice(last.id, "Board ferry", "aboard")]
  last.choices = [
    {
      ...makeChoice(p.scenes[1].id, "Lower ramp", "", "aboard"),
      translations: { "fr-CA": { text: "Rampe", status: "final" } },
    },
  ]
  p.objectives = [
    {
      id: "ferry",
      title: "Cross the inlet",
      notes: "Crew only",
      published: false,
      stages: [
        {
          id: "board",
          title: "Depart",
          text: "On board",
          notes: "",
          requires: [],
          mode: "all",
          outcome: "active",
          trigger: { kind: "scene", target: first.id },
        },
        {
          id: "pier",
          title: "Reach the pier",
          text: "Prepare to dock",
          notes: "",
          requires: ["board"],
          mode: "all",
          outcome: "active",
          trigger: { kind: "choice", target: last.choices[0].id },
        },
        {
          id: "dock",
          title: "Dock",
          text: "On shore",
          notes: "",
          requires: ["pier"],
          mode: "all",
          outcome: "completed",
          trigger: { kind: "scene", target: p.scenes[1].id },
        },
      ],
    },
  ]
  return p
}

test("save, translate and rehearse a distant decision above the full limit, then return to the same project", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(95000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await signIn(page, "editor")
  const p = journey()
  const saved = await call(page, "save", { project: p })
  const { id } = saved
  const notes = []
  let seed = 771
  for (const scene of saved.scenes.slice(0, 480)) {
    scene.notes = Array.from({ length: 1550 }, () => {
      seed = (seed * 48271) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 港"
    }).join("")
    notes.push({ id: scene.id, before: scene.notes, after: "" })
  }
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeGreaterThan(8 * 1024 * 1024)
  await call(page, "expandScript", { id, revision: 1, project: saved })
  const reads: string[] = [],
    offsets: number[] = [],
    writes: object[] = [],
    queries: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    reads.push(action)
    if (action === "scriptWorld" && payload.objectives) offsets.push(payload.offset)
    if (action === "storyTestSuggest") queries.push(payload)
    if (action === "saveScriptWorld") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { desk, bar, form } = await open(page, p)
  expect(offsets).toEqual([0, 512])
  await button(desk, "Stage 2 · Reach the pier").click()
  await expect(desk.locator(".obj-details")).toContainText("Quay 525")
  await expect(button(desk, "Move stage up")).toBeDisabled()
  await button(desk, "Edit stage").click()
  await form.getByRole("textbox", { name: "Journal entry" }).fill("Watch the tide")
  await button(form, "Save").click()
  await button(bar, "Undo").click()
  await expect(desk.locator(".obj-details")).toContainText("Prepare to dock")
  await button(bar, "Redo").click()
  await expect(desk.locator(".obj-details")).toContainText("Watch the tide")
  await button(desk, "Translate journal").click()
  const translation = page.getByRole("dialog", { name: "Translate journal" })
  await expect(translation.locator("input").first()).toHaveValue("fr-CA")
  await translation.getByRole("textbox", { name: "Journal translation" }).fill("Marée haute")
  await button(translation, "Close").last().click()
  await button(desk, "Test this stage").click()
  const play = page.locator(".script-playback")
  const journal = play.locator(".obj-journal")
  await expect(journal.locator('[aria-current="step"]')).toContainText("Watch the tide")
  await expect(journal.locator(".obj-update")).toHaveCount(3)
  await expect(journal).toContainText("On shore")
  await expect(journal).not.toContainText("Crew only")
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).toMatchObject({
    revision: 2,
    entries: [],
    objectives: { removed: [], changed: [{ id: "ferry" }] },
  })
  expect(queries).toEqual([{ id, revision: 3, stageId: "pier" }])
  expect(reads).not.toContain("get")
  expect(reads).not.toContain("openProject")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/journal-" + browserName + ".png",
      animations: "disabled",
    })
  await button(journal, "Reached · 1").click()
  await expect(journal.locator(".obj-update")).toHaveCount(1)
  await button(play, "Back to objectives").click()
  await expect(button(desk, "Stage 2 · Reach the pier")).toHaveAttribute("aria-pressed", "true")
  const output = page.waitForEvent("download")
  await button(desk, "Export all objectives (CSV)").click()
  const csv = await readFile(await (await output).path(), "utf8")
  expect(csv).toContain("Lower ramp")
  expect(csv).toContain("Watch the tide")
  await button(desk.locator(".obj-details"), "Lower ramp").click()
  const choice = page.locator(".pc-dialog")
  await expect(choice.locator("textarea").first()).toHaveValue("Lower ramp")
  await button(choice, "Cancel").click()
  await expect(page.locator('[data-selected-choice="true"]')).toContainText("Lower ramp")
  await call(page, "saveScriptCards", { id, revision: 3, notes })
  const full = await call(page, "compactScript", { id, revision: 4 })
  expect(full.id).toBe(id)
  const stage = p.objectives![0].stages[1]
  stage.text = "Watch the tide"
  stage.translations = { "fr-CA": { text: "Marée haute", status: "draft" } }
  expect(full.objectives).toEqual(p.objectives)
  expect(full.scenes).toEqual(p.scenes)
  await page.reload()
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Objectives", exact: true }).click()
  await button(page, "Stage 2 · Reach the pier").click()
  await expect(page.locator(".obj-details")).toContainText("Watch the tide")
  expect(errors).toEqual([])
})

test("author a new objective from a scene and test its preselected trigger at the first step", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  delete p.objectives
  const { id } = await call(page, "createPagedScript", { project: p })
  const { desk, form } = await open(page, p, true)
  await button(desk.locator(".obj-plan"), "New objective").click()
  await form.getByRole("textbox", { name: "Objective title" }).fill("Talk to Eli")
  await page.getByRole("radio", { name: "Player journal", exact: true }).click()
  await page.getByRole("combobox", { name: "Character", exact: true }).fill("Mara Vale")
  await page.getByRole("option").filter({ hasText: "Mara Vale" }).first().click()
  await button(form, "Save").click()
  await button(desk, "Add stage").click()
  await form.getByRole("textbox", { name: "Stage name" }).fill("Listen")
  await form.getByRole("textbox", { name: "Journal entry" }).fill("Answer the radio")
  await button(form, "Save").click()
  await button(desk, "Test this stage").click()
  const play = page.locator(".script-playback")
  await expect(play.locator('.obj-journal [aria-current="step"]')).toContainText("Answer the radio")
  await button(play, "Back to objectives").click()
  await button(desk, "Mara Vale").click()
  await expect(page.getByRole("dialog").last()).toContainText("Mara Vale")
  await page.keyboard.press("Escape")
  const full = await call(page, "compactScript", { id, revision: 2 })
  expect(full.objectives).toMatchObject([
    {
      title: "Talk to Eli",
      published: true,
      characterId: "mara",
      stages: [{ trigger: { kind: "scene", target: p.scenes[0].id }, text: "Answer the radio" }],
    },
  ])
})

test("distinguish an impossible path from a conflicting save and keep the unsaved objective recoverable", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.objectives![0].stages[3].mode = "all"
  const { id } = await call(page, "createPagedScript", { project: p })
  const { desk, form } = await open(page, p)
  await button(desk, "Stage 5 · Guide the ferry through").click()
  await button(desk, "Test this stage").click()
  await expect(desk.locator(".obj-details .obj-warn")).toContainText("No playable path")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/desk-" + browserName + ".png",
      animations: "disabled",
    })
  await page.setViewportSize({ width: 390, height: 770 })
  await button(desk, "Stage plan").click()
  await button(desk, "Stage 2 · Establish contact").click()
  await expect(desk.locator(".obj-details")).toBeVisible()
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/compact-" + browserName + ".png",
      animations: "disabled",
    })
  await button(desk, "Edit stage").click()
  await form.getByRole("textbox", { name: "Journal entry" }).fill("Local entry")
  await button(form, "Save").click()
  await call(page, "saveScriptWorld", {
    id,
    revision: 1,
    entries: [],
    templates: [],
    removeEntries: [],
    removeTemplates: [],
    assets: [],
    objectives: { changed: [{ ...p.objectives![0], title: "Other writer" }], removed: [] },
  })
  await page.setViewportSize({ width: 1540, height: 1010 })
  const queries: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) queries.push(r.postDataJSON().action)
  })
  await button(desk, "Test this stage").click()
  await button(desk, "Copy changes").click()
  const modal = page.getByRole("dialog").last()
  const copy = JSON.parse(await modal.locator("textarea").inputValue())
  expect(copy.revision).toBe(1)
  expect(copy.objectives.changed[0].stages[1].text).toBe("Local entry")
  expect(queries).not.toContain("storyTestSuggest")
  await button(modal, "Close").click()
  await button(desk, "Load latest").click()
  await button(page.getByRole("dialog").last(), "Discard draft").click()
  const full = await call(page, "compactScript", { id, revision: 2 })
  expect(full.objectives![0].title).toBe("Other writer")
  expect(full.objectives![0].stages[1]).toEqual(p.objectives![0].stages[1])
})
