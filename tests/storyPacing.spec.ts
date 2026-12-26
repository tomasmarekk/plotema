import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1490, height: 930 },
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

const panel = (page: Page) => page.locator(".pc")
const inspect = (page: Page) => panel(page).locator(".pc-inspect")
const title = (page: Page) => inspect(page).locator(".pc-name strong")
const chart = (page: Page) => panel(page).locator(".pc-lane")
const source = (page: Page) => button(panel(page), "Pacing source")
const openPacing = async (page: Page) => {
  await page.getByRole("tab", { name: "Storylines", exact: true }).click()
  await button(page, "Pacing").click()
  await expect(title(page)).toBeVisible()
}

async function shot(page: Page, file: string) {
  if (!process.env.PLOTEMA_PACING_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/pacing-" + file + ".png", animations: "disabled" })
}

function story() {
  const p = makeProject("Soundings", "")
  const names = [
    "The last broadcast",
    "Port authority",
    "Missing pages",
    "Kestrel",
    "An empty berth",
    "The second key",
    "A signal in the ice",
    "Evidence",
    "A promise",
    "Run aground",
    "Breakwater",
    "Harbour lights",
    "First watch",
    "Southbound",
    "A name in chalk",
    "The night ferry",
    "Headland",
    "Landfall",
  ]
  p.scenes = names.map((name, i) => ({
    ...makeScene(name),
    id: "s" + i,
    heading: i < 6 ? "EXT. HARBOUR – DUSK" : "INT. CABIN – NIGHT",
    synopsis:
      i === 2
        ? "Jo finds the ship’s ledger open on the desk. Someone has removed the entries from the last crossing."
        : "",
    blocks: [
      {
        ...makeBlock("action", i === 2 ? "Jo holds the ledger against the lamp." : "A bell rings."),
        timing: { durationMs: (i === 2 ? 120 : 10 + i * 3) * 1000 },
      },
    ],
    choices: i < 17 ? [{ ...makeChoice("s" + (i + 1), "Continue"), id: "go" + i }] : [],
  }))
  p.scenes[1].choices.push({ ...makeChoice("s3", "Leave now"), id: "exit" })
  p.scenes[2].choices.push({ ...makeChoice("s1", "Return"), id: "back" })
  p.scenes[1].storylineIds = ["track0"]
  const links = [
    [0, 5, 7, 9, 13, 16, 17],
    [0, 2, 3, 7, 8, 11, 14, 17],
    [1, 4, 9, 10, 12, 16],
    [2, 4, 5, 7, 11, 12, 15],
    [0, 5, 9, 11, 13, 16],
  ]
  p.storylines = ["The crossing", "Lost records", "Jo & Ellis", "The signal", "The return"].map(
    (name, i) => ({
      id: "track" + i,
      title: name,
      summary: "",
      status: "draft" as const,
      color: ["#a8b9ff", "#e2ad78", "#c797ed", "#69c9b0", "#e7849b"][i],
      beats: links[i].map((index) => ({
        id: "beat" + i + "_" + index,
        title: names[index],
        description: "",
        sceneId: "s" + index,
        status: "draft" as const,
      })),
    }),
  )
  return p
}

async function savePortRoute(page: Page, { id, revision }: Pick<Project, "id" | "revision">) {
  await invoke(page, "storyTestSave", {
    id,
    revision,
    name: "Return to port",
    notes: "",
    route: { start: "", initial: [], initialValues: {}, path: ["go0", "go1", "back", "exit"] },
  })
}

async function enter(page: Page, mode?: "break" | "light" | "many" | "short") {
  let p = story()
  if (mode === "short") for (const scene of p.scenes) scene.blocks[0].timing = { durationMs: 100 }
  if (mode === "many")
    for (let i = 5; i < 10; i++)
      p.storylines!.push({ ...p.storylines![0], title: "Thread " + i, id: "track" + i, beats: [] })
  let saved = await invoke(page, "save", { project: p })
  await savePortRoute(page, saved)
  if (mode === "break") {
    saved.scenes[2].choices[1].target = "s4"
    saved = await invoke(page, "save", { project: saved })
  }
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  if (mode === "light") {
    await button(page, "Settings").click()
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /^Dark / })
      .click()
    await page.getByRole("option", { name: "Light", exact: true }).click()
    await button(page.getByRole("dialog", { name: "Settings" }), "Close").click()
  }
  await openPacing(page)
  return { saved, head: () => invoke(page, "get", { id: saved.id }) }
}
async function route(page: Page) {
  await source(page).click()
  await page.getByRole("menuitem", { name: "Return to port", exact: true }).click()
}

test("weigh gaps by time, add a beat at that scene and undo the placement", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { saved, head } = await enter(page)
  await expect(chart(page)).toHaveCount(5)
  await expect(chart(page).first().locator(".pc-percent")).toHaveText("44.4%")
  await expect(panel(page).locator(".pc-gap").first()).toContainText("3–5")
  await button(panel(page), "Duration").click()
  await panel(page).locator(".pc-gap").first().click()
  await expect(title(page)).toHaveText("Missing pages")
  await expect(panel(page).locator(".pc-gap").first()).toContainText("02:41")
  await expect(panel(page).locator(".pc-gap").first()).toContainText("Missing pages → An empty berth")
  await shot(page, "overview")
  await button(inspect(page), "Lost records").click()
  await expect(panel(page).locator(".pc-focus")).toContainText("Lost records")
  await button(panel(page).locator(".pc-chart"), "The crossing").click()
  await button(inspect(page), "Add beat here").click()
  const modal = page.getByRole("dialog")
  await modal.getByLabel("Title", { exact: true }).fill("Notice the missing page")
  await button(modal, "Create").click()
  await expect(inspect(page)).toContainText("Notice the missing page")
  await expect.poll(async () => (await head()).storylines![0].beats.at(-1)?.sceneId).toBe("s2")
  await page.keyboard.press("Control+z")
  await expect.poll(async () => (await head()).storylines).toEqual(saved.storylines)
  await expect(title(page)).toHaveText("Missing pages")
  await button(inspect(page), "Open in script").click()
  await expect(page.locator(".scene-title")).toHaveText("Missing pages")
})

test("repeated visits retain their positions across CSV and script navigation", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { saved, head } = await enter(page)
  await route(page)
  await expect(chart(page).first().locator(".pc-percent")).toHaveText("60%")
  const lane = chart(page).first().locator(".pc-strip")
  const box = (await lane.boundingBox())!
  await lane.hover({ position: { x: box.width * 0.9, y: box.height / 2 } })
  await expect(panel(page).locator(".pc-hover")).toContainText("Kestrel")
  await expect(title(page)).toHaveText("The last broadcast")
  await lane.click({ position: { x: box.width * 0.7, y: box.height / 2 } })
  await expect(title(page)).toHaveText("Port authority")
  await expect(inspect(page)).toContainText("Visit 2 / 2")
  await lane.press("ArrowRight")
  await expect(title(page)).toHaveText("Kestrel")
  await button(inspect(page), "Previous appearance").click()
  await expect(inspect(page)).toContainText("Visit 4 / 5")
  const download = page.waitForEvent("download")
  await button(panel(page), "Export storyline pacing as CSV").click()
  const csv = await readFile(await (await download).path(), "utf8")
  const rows = csv.trim().split("\r\n")
  expect(rows).toHaveLength(6)
  expect(rows[4]).toContain('"4","2","s1","Port authority"')
  expect(csv).not.toContain("Someone has removed")
  await button(inspect(page), "Edit path in script").click()
  await expect(page.locator(".flow-bar .flow-index")).toHaveText("4 / 5")
  await openPacing(page)
  await source(page).click()
  await page.getByRole("menuitem", { name: /Script path · Return to port/ }).click()
  await expect(chart(page).first().locator(".pc-percent")).toHaveText("60%")
  await expect(inspect(page)).toContainText("Visit 4 / 5")
  expect(await head()).toEqual(saved)
})

test("a stale test measures only the verified prefix and refuses to export", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await enter(page, "break")
  await route(page)
  await expect(panel(page).getByRole("alert")).toContainText("3 / 5")
  await expect(button(panel(page), "Export storyline pacing as CSV")).toBeDisabled()
  await button(inspect(page), "Edit path in script").click()
  await expect(page.locator(".flow-bar .flow-index")).toHaveText("1 / 3")
})

test("select a different lane and find a scene at narrow widths", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await enter(page, "light")
  await button(panel(page).locator(".pc-chart"), "Lost records").click()
  await button(panel(page), "Words").click()
  await shot(page, "light")
  for (const width of [1050, 760, 480, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect
      .poll(() =>
        panel(page).evaluate(
          (node) =>
            node.scrollWidth <= node.clientWidth + 1 &&
            Array.from(node.querySelectorAll(".pc-tools,.pc-lane,.pc-actions,.pc-inspect,.pc-body")).every(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
        ),
      )
      .toBe(true)
    if (width === 390) await shot(page, "narrow")
  }
  await button(panel(page), "Jump to scene").click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("textbox").fill("Landfall")
  await modal.getByRole("button", { name: /Landfall/ }).click()
  await expect(title(page)).toHaveText("Landfall")
  await expect(panel(page).locator(".pc-focus")).toContainText("Lost records")
  await button(inspect(page), "Open in script").click()
  await expect(page.locator(".scene-title")).toHaveText("Landfall")
})

test("short timelines have distinct ticks and keep their selection on language change", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await enter(page, "short")
  await button(panel(page), "Duration").click()
  await page.mouse.move(1, 1)
  await expect(panel(page).locator(".pc-ticks span")).toHaveText(["0%", "25%", "50%", "75%", "100%"])
  await button(panel(page), "Reading the pacing chart").click()
  await expect(page.getByRole("dialog")).toContainText("saved story test")
  await page.keyboard.press("Escape")
  await button(page, "Settings").click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("button", { name: /^English / }).click()
  await page.getByRole("option", { name: "Deutsch" }).click()
  await expect(panel(page)).toHaveAttribute("aria-label", "Erzähltempo")
  await button(modal, "Schließen").and(modal.locator('[slot="close"]')).click()
  await expect(modal).toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 800 })
  await expect(title(page)).toHaveText("The last broadcast")
  await expect(panel(page).locator('.pc-switch [aria-pressed="true"]')).toHaveText("Dauer")
  await expect.poll(() => panel(page).evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1)
})

test("a track with no appearances stays reachable across lane pages", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await enter(page, "many")
  await panel(page).locator(".pc-chart .pagination button").last().click()
  await button(panel(page), "Thread 9").click()
  await expect(panel(page).locator(".pc-gap")).toContainText("Absent throughout")
  await button(inspect(page), "Assign storylines").click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("checkbox", { name: "Thread 9" }).press("Space")
  await button(modal, "Save").click()
  await expect(panel(page).locator(".pc-gap")).toContainText("After last appearance")
  await expect(chart(page).last().locator(".pc-percent")).toHaveText("5.6%")
})

test.describe("paged pacing", () => {
  const pacing = (page: Page) => page.locator(".psl-pacing")

  async function open(page: Page, project: Project, czech = false) {
    if (czech)
      await page.evaluate(() =>
        localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })),
      )
    await page.reload()
    await button(page, project.title).click()
    await button(page, czech ? "Dějové linky" : "Storylines").click()
    const desk = page.locator(".psl-dialog")
    await expect(desk.locator(".psl-title")).toContainText("The crossing")
    await button(desk, czech ? "Tempo" : "Pacing").press("Enter")
    const dialog = pacing(page)
    await expect(dialog).toHaveAccessibleName(czech ? "Tempo" : "Pacing")
    return dialog
  }

  async function port(page: Page, redirect = false) {
    const project = story()
    project.storylines![0].beats.push({
      id: "departure",
      title: "Cast off",
      sceneId: "s1",
      anchor: { kind: "choice", id: "exit" },
      description: "",
      status: "draft",
    })
    const { id, revision } = await invoke(page, "createPagedScript", { project })
    await savePortRoute(page, { id, revision })
    if (redirect) {
      const { id: choiceId, ...fields } = project.scenes[2].choices[1]
      await invoke(page, "saveScriptChoice", {
        id,
        revision,
        sceneId: "s2",
        position: 2,
        change: { kind: "update", id: choiceId, index: 1, fields: { ...fields, target: "s4" } },
      })
    }
    const dialog = await open(page, project)
    await dialog.getByRole("button", { name: /Pacing source/ }).click()
    await page.getByRole("option", { name: "Return to port", exact: true }).click()
    return dialog
  }

  test("counts both visits but opens the choice beat only on the second departure", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const calls: string[] = []
    page.on("request", (req) => {
      if (req.url().endsWith("/api/call")) calls.push(req.postDataJSON().action)
    })
    const dialog = await port(page)
    const visits = dialog.locator(".psl-visit")
    await expect(visits).toHaveCount(5)
    await expect(visits).toContainText([
      "The last broadcast",
      "Port authority",
      "Missing pages",
      "Port authority",
      "Kestrel",
    ])
    const total = dialog.locator(".psl-total")
    await expect(total).toContainText("Visits 5 · Words 19")
    await expect(total).toContainText("02:55")
    const track = dialog.locator(".psl-track-total")
    await expect(track).toContainText("Scenes 2 · Beats 2 · Words 9")
    await expect(track).toContainText("00:36")
    await expect(track).toContainText("Visits 3")
    const strip = dialog.locator(".pc-strip")
    await expect(strip).toHaveAccessibleName(/60%/)
    await button(dialog, "Duration").press("Enter")
    await expect(strip).toHaveAccessibleName(/20\.6%/)
    await strip.press("End")
    await expect(visits.last()).toHaveAttribute("aria-pressed", "true")
    await strip.press("ArrowLeft")
    await expect(visits.nth(3)).toHaveAttribute("aria-pressed", "true")
    await button(dialog, "Visits").press("Enter")
    await visits.nth(1).press("Enter")
    const detail = dialog.locator(".psl-moments")
    await expect(detail).toContainText("Linked to this storyline without a beat.")
    await expect(button(detail, "Cast off")).toHaveCount(0)
    await visits.nth(3).press("Enter")
    await expect(button(detail, "Open scene · Port authority")).toBeEnabled()
    await expect(button(detail, "Cast off")).toBeEnabled()
    await shot(page, "paged-loop")
    await button(detail, "Cast off").press("Enter")
    await expect(dialog).toHaveCount(0)
    await expect(page.locator(".read-chapter")).toHaveAccessibleName("Port authority")
    await expect(page.locator('[data-selected-choice="true"]')).toContainText("Leave now")
    expect(calls).toContain("scriptStoryPacing")
    const forbidden = ["openProject", "get", "storyPacing", "save", "compactScript"]
    expect(calls.filter((action) => forbidden.includes(action))).toEqual([])
  })

  test("refresh keeps the chosen version until the writer selects the revised test", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const project = story()
    const { id, revision } = await invoke(page, "createPagedScript", { project })
    await savePortRoute(page, { id, revision })
    const dialog = await open(page, project)
    const source = dialog.getByRole("button", { name: /Pacing source/ })
    await source.click()
    await page.getByRole("option", { name: "Return to port", exact: true }).click()
    await expect(dialog.locator(".psl-total")).toContainText("Visits 5")
    const [{ testId, version }] = await invoke<{ testId: string; version: number }[]>(page, "storyTestList", {
      id,
      revision,
    })
    await invoke(page, "storyTestUpdate", {
      id,
      revision,
      testId,
      version,
      name: "A revised return",
      notes: "",
      recapture: false,
    })
    await button(dialog, "Refresh tests").click()
    await expect(dialog.getByRole("alert")).toContainText("script or tests changed")
    await expect(dialog.locator(".psl-total")).toHaveCount(0)
    await expect(source).toContainText("Return to port")
    await source.click()
    await page.getByRole("option", { name: "A revised return", exact: true }).click()
    await expect(dialog.locator(".psl-total")).toContainText("Visits 5")
    await expect(dialog.getByRole("alert")).toHaveCount(0)
  })

  test("limits a redirected saved route to its verified prefix", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const dialog = await port(page, true)
    const warning = dialog.getByRole("alert")
    await expect(warning).toContainText("Verified visits only")
    await expect(warning).toContainText("3 / 5")
    const visits = dialog.locator(".psl-visit")
    await expect(visits).toHaveCount(3)
    await expect(visits).toContainText(["The last broadcast", "Port authority", "Missing pages"])
    await expect(dialog.locator(".psl-total")).toContainText("Visits 3 · Words 13")
    await expect(dialog.locator(".psl-total")).toContainText("02:23")
    await expect(dialog.locator(".psl-track-total")).toContainText("00:23")
    await visits.last().click()
    await button(dialog.locator(".psl-moments"), "Open scene · Missing pages").click()
    await expect(page.locator(".read-chapter")).toHaveAccessibleName("Missing pages")
  })

  test("stops showing stale beat details when another editor changes the script", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const project = story()
    const { id, revision } = await invoke(page, "createPagedScript", { project })
    const dialog = await open(page, project)
    await expect(button(dialog.locator(".psl-moments"), "The last broadcast")).toBeEnabled()
    const { id: choiceId, ...fields } = project.scenes[2].choices[1]
    await invoke(page, "saveScriptChoice", {
      id,
      revision,
      sceneId: "s2",
      position: 2,
      change: { kind: "update", id: choiceId, index: 1, fields: { ...fields, target: "s4" } },
    })
    await dialog.locator(".psl-visit").nth(5).press("Enter")
    await expect(dialog.getByRole("alert")).toContainText("The script changed")
    await expect(dialog.locator(".psl-moments")).toHaveCount(0)
    await button(dialog, "Load latest").press("Enter")
    await expect(page.locator(".psl-dialog")).toHaveCount(0)
    await button(page, "Storylines").click()
    await expect(page.locator(".psl-revision")).toContainText(String(revision + 1))
    await button(page.locator(".psl-dialog"), "Pacing").click()
    await expect(dialog.locator(".psl-visit")).toHaveCount(project.scenes.length)
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(button(page.locator(".psl-dialog"), "Pacing")).toBeFocused()
  })

  test("skips omissions and opens the next page by keyboard in narrow Czech", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const project = story()
    project.scenes[4].omitted = true
    project.scenes[4].productionNumber = "5"
    const title = "Poslední plavba z přístavu za ranní mlhy ".repeat(4).trim()
    while (project.scenes.length < 41) project.scenes.push(makeScene("Příliv " + project.scenes.length))
    const last = makeScene(title)
    last.blocks[0].text = "Zvon odbíjí půlnoc."
    project.scenes.push(last)
    await invoke(page, "createPagedScript", { project })
    const dialog = await open(page, project, true)
    const visits = dialog.locator(".psl-visit")
    await expect(visits).toHaveCount(40)
    await expect(visits.filter({ hasText: "An empty berth" })).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 760 })
    await button(dialog, "Další stránka výskytů").press("Enter")
    await expect(visits).toHaveCount(1)
    await expect(visits).toContainText(title)
    await visits.press("Enter")
    const jump = button(dialog.locator(".psl-moments"), "Otevřít scénu · " + title)
    await expect(jump).toBeEnabled()
    await shot(page, "paged-narrow-cs")
    await page.setViewportSize({ width: 320, height: 740 })
    await expect
      .poll(() =>
        dialog.evaluate((el) =>
          [el, ...el.querySelectorAll(".psl-visit,.psl-moments,.psl-total,.psl-track-total")].every(
            (node) => node.scrollWidth <= node.clientWidth + 1,
          ),
        ),
      )
      .toBe(true)
    await jump.press("Enter")
    await expect(page.locator(".read-chapter")).toContainText("Zvon odbíjí půlnoc.")
  })
})
