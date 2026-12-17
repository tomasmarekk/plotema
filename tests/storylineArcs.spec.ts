import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import { makeScene, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1500, height: 936 },
})
const desk = (p: Page) => p.locator(".sag")
const side = (p: Page) => desk(p).locator(".sag-inspector")
const cell = (p: Page, name: RegExp) => desk(p).locator("tbody").getByRole("button", { name })
async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const r = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(r.status(), r.ok() ? action : await r.text()).toBe(200)
  return r.json()
}
async function enter(page: Page, p = example(), record = false) {
  const saved = await call(page, "save", { project: p })
  if (record) {
    await call(page, "storyTestSave", {
      id: saved.id,
      revision: saved.revision,
      name: "Logbook route",
      notes: "",
      route: {
        start: "",
        initial: [],
        initialValues: {},
        path: [p.scenes[0].choices[1].id, p.scenes[2].choices[0].id],
      },
    })
  }
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await page.getByRole("tab", { name: "Storylines", exact: true }).click()
  await button(page.locator(".arc-toolbar"), "Character arcs").click()
  await expect(side(page)).toBeVisible()
  return saved
}
async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_ARC_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/storyline-arcs-" + name + ".png", animations: "disabled" })
}

test("read both linked arcs across hidden scenes and follow a specific path with the character pinned", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await enter(page, example(), true)
  const table = desk(page)
  await expect(table.locator("thead")).toContainText("Mara Vale")
  await expect(table.locator("thead")).toContainText("Ida Finch")
  await expect(table.locator("thead")).not.toContainText("Duty to the living")
  await cell(page, /Trust in the caller · 04 · Footsteps Below/).click()
  await expect(side(page).locator(".sag-levels b")).toHaveText(["-4", "+4", "+2"])
  await shot(page, "script")
  await button(table, "Unexpected arrival · 2").click()
  await expect(table.locator("tbody tr")).toHaveCount(2)
  await button(table, "Comparison source").click()
  await page.getByRole("menuitem", { name: "Logbook route" }).click()
  await expect(table.locator("tbody tr")).toHaveCount(3)
  await cell(page, /Ida has heard him too/).click()
  await expect(side(page)).toContainText("Last change · Step 1 · The Logbook")
  await shot(page, "path")
  await button(table, "Unexpected arrival · 1").click()
  await expect(table.locator("tbody tr")).toHaveCount(1)
  const downloading = page.waitForEvent("download")
  await button(table, "Export filtered results (CSV)").click()
  const text = await readFile(await (await downloading).path(), "utf8")
  expect(text.trim().split("\r\n")).toHaveLength(2)
  expect(text).toContain('"stairs"')
  expect(text).toContain('"silence"')
  expect(text).not.toContain("Her own handwriting")
  await button(side(page), "Last change · Step 1 · The Logbook").click()
  await expect(table.locator("tbody tr")).toHaveCount(3)
  await expect(side(page)).toContainText("Her own handwriting")
  await button(side(page), "Edit path in script").click()
  await expect(page.locator(".flow-index")).toHaveText("2 / 3")
  await expect(page.locator(".cast-context")).toContainText("+1 → -4")
})

test("compare another arc, change a turning point and undo without reassigning its storyline", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const saved = await enter(page)
  const table = desk(page),
    dialog = page.getByRole("dialog")
  await button(table, "Compare arcs · 2").click()
  await dialog.getByRole("searchbox").fill("Duty")
  await dialog.getByRole("checkbox", { name: /Duty to the living/ }).press("Space")
  await button(dialog, "Show columns").click()
  await cell(page, /Duty to the living · 04 · Footsteps Below/).click()
  await expect(side(page)).toContainText("Who needs saving?")
  await button(side(page), "Edit turning point").click()
  await dialog.getByLabel("Title", { exact: true }).fill("The last chance")
  await dialog.getByRole("slider").first().press("End")
  await button(dialog, "Save").click()
  await expect(side(page)).toContainText("The last chance")
  await page.keyboard.press("Control+s")
  const duty = async () =>
    (await call(page, "get", { id: saved.id })).characterArcs!.find((a) => a.id === "duty")!
  await expect
    .poll(async () => (await duty()).points.find((p) => p.id === "doubt"))
    .toMatchObject({ title: "The last chance", value: 5 })
  expect((await duty()).storylineId).toBe("fare")
  await page.keyboard.press("Control+z")
  await expect(side(page)).toContainText("Who needs saving?")
  await expect(table.locator("thead")).toContainText("Duty to the living")
  await button(table, "Compare arcs · 3").click()
  await button(dialog, "Use linked arcs").click()
  await expect(table.locator("thead")).not.toContainText("Duty to the living")
})

test("create a linked arc and a late turn from a storyline with no existing arc", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  for (let i = 0; i < 46; i++) {
    const scene = makeScene("Chase " + i)
    p.scenes.push(scene)
    p.outline!.push({ type: "scene", id: scene.id })
  }
  const saved = await enter(page, p)
  const table = desk(page),
    dialog = page.getByRole("dialog")
  await button(table, "Storyline").click()
  await page.getByRole("menuitem", { name: "The missing name" }).click()
  await expect(table).toContainText("Create a character arc for this storyline")
  await button(table, "New character arc").click()
  await dialog.getByLabel("Arc name").fill("Resolve")
  await dialog.getByRole("slider").press("Home")
  await button(dialog, "Create").click()
  await expect(table.locator("thead")).toContainText("Resolve")
  await button(table.locator(".table__footer"), "Continue").click()
  await cell(page, /Resolve · 54 · Chase 45/).click()
  await button(side(page), "Add turning point").click()
  await dialog.getByLabel("Title", { exact: true }).fill("A last attempt")
  await dialog.getByRole("slider").press("End")
  await dialog.getByRole("checkbox", { name: "Check the level on arrival" }).press("Space")
  await button(dialog, "Create").click()
  await expect(side(page).locator(".sag-levels b")).toHaveText(["-5", "-5", "+5"])
  await expect(side(page)).toContainText("A last attempt")
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () =>
      (await call(page, "get", { id: saved.id })).characterArcs!.find((a) => a.title === "Resolve"),
    )
    .toMatchObject({
      storylineId: "manifest",
      points: [{ sceneId: p.scenes[53].id, title: "A last attempt", expected: -5, value: 5 }],
    })
  await table.getByRole("searchbox").fill("last attempt")
  await expect(table.locator("tbody tr")).toHaveCount(1)
  await button(side(page), "Add beat here").click()
  await dialog.getByLabel("Title", { exact: true }).fill("The last key")
  await button(dialog, "Create").click()
  await expect(table.locator("tbody")).toContainText("The last key")
})

test("a redirected exit hides its beat and keeps only the verified visits when changing views", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  const choice = p.scenes[2].choices[0]
  const beat = p.storylines![0].beats[1]
  beat.sceneId = "log"
  beat.anchor = { kind: "choice", id: choice.id }
  const saved = await enter(page, p, true)
  const table = desk(page)
  await button(table, "Comparison source").click()
  await page.getByRole("menuitem", { name: "Logbook route" }).click()
  await expect(table.locator("tbody tr")).toHaveCount(3)
  await expect(table.locator("tbody")).toContainText(beat.title)
  saved.scenes[2].choices[0].target = "dark"
  await call(page, "save", { project: saved })
  await page.reload()
  await button(page, saved.title).click()
  await page.getByRole("tab", { name: "Storylines", exact: true }).click()
  await button(page.locator(".arc-toolbar"), "Pacing").click()
  await button(page, "Pacing source").click()
  await page.getByRole("menuitem", { name: "Logbook route" }).click()
  await button(page.locator(".arc-toolbar"), "Character arcs").click()
  await expect(table.getByRole("alert")).toContainText("Verified visits only · 2 / 3")
  await expect(table.locator("tbody tr")).toHaveCount(2)
  await expect(table.locator("tbody")).not.toContainText(beat.title)
  await expect(button(table, "Export filtered results (CSV)")).toBeDisabled()
  await cell(page, /Her own handwriting/).click()
  await button(side(page), "Edit path in script").click()
  await expect(page.locator(".flow-index")).toHaveText("2 / 2")
})

test("the selected visit stays visible beside the pinned scene on compact and wide screens", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await enter(page)
  const table = desk(page)
  await cell(page, /Ida has heard him too/).click()
  for (const width of [1280, 715, 390, 320, 1210]) {
    await page.setViewportSize({ width, height: 780 })
    await expect
      .poll(() =>
        table.evaluate((root) => {
          const rect = (q: string) => root.querySelector(q)!.getBoundingClientRect()
          const active = rect('[data-picked="true"]'),
            header = rect("thead th"),
            panel = rect(".table__scroll-container")
          const search = rect(".search-field__input"),
            icon = rect(".search-field__group svg")
          return (
            active.left >= header.right - 2 &&
            active.right <= panel.right + 2 &&
            active.top >= header.bottom - 2 &&
            active.bottom <= panel.bottom + 2 &&
            rect(".sag-story .ellipsis").width >= 55 &&
            rect(".scx-source strong").width >= 55 &&
            search.width >= 130 &&
            search.left >= icon.right &&
            root.scrollWidth <= root.clientWidth + 2
          )
        }),
      )
      .toBe(true)
  }
  await expect(side(page)).toContainText("Ida has heard him too")
})
