import { expect, type Page } from "@playwright/test"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import type { SidesDraft, SidesPlan } from "../src/sidesModel"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.editor.username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function begin(page: Page, grow: boolean) {
  const project = makeProject("Southbound", "Platform")
  project.characters = [
    { id: "ada", name: "Ada Kent", description: "Private biography", color: "#77acbf" },
    { id: "kai", name: "Kai Reed", description: "", color: "#aaaabb" },
  ]
  const [first] = project.scenes
  first.blocks = [
    makeBlock("action", "Hidden prelude"),
    { ...makeBlock("dialogue", "First train.", "ada"), meta: { direction: "Private line note" } },
    makeBlock("dialogue", "Already?", "kai"),
  ]
  const last = makeScene("Terminus")
  last.blocks = [makeBlock("action", "Doors open."), makeBlock("dialogue", "Mind the gap.", "ada")]
  project.scenes.push(last)
  project.outline = project.scenes.map(({ id }) => ({ type: "scene", id }))
  const saved = await call(page, "save", { project })
  const { id } = saved
  const plan: SidesPlan = {
    characterId: "ada", title: "Rehearsal", role: "Conductor", recipient: "Room B",
    paper: "a4", includeHeadings: false, revealCast: false, highlight: true,
    excerpts: project.scenes.slice(0, grow ? 1 : 2).map((scene) => ({
      sceneId: scene.id, firstId: scene.blocks[1].id, lastId: scene.blocks.at(-1)!.id, direction: "Quietly.",
    })),
  }
  const key = randomUUID()
  const draft = await call<SidesDraft>(page, "sidesSave", {
    id, key, revision: 1, version: 0, name: "Table read", plan,
  })
  saved.scenes[0].blocks[1].text = "Last train."
  saved.scenes[1].blocks[1].text = "Watch the step."
  const notes = grow ? growCastProject(saved) : []
  if (grow) {
    saved.scenes.push(...saved.scenes.splice(1, 1))
    saved.outline!.push(...saved.outline!.splice(1, 1))
  }
  await call(page, "expandScript", { id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await button(page.locator(".pg-head"), "Characters").click()
  await expect(page.locator(".sk-identity .sk-name")).toContainText("Ada Kent")
  const desk = page.locator(".sd-desk")
  const open = async () => {
    await button(page, "Actor sides").click()
    await button(desk, "Drafts").click()
    await page.locator(".sd-drafts button").filter({ hasText: draft.name }).click()
  }
  const read = () => call<SidesDraft>(page, "sidesGet", { id, key })
  return { id, notes, desk, open, draft, read, last, first }
}

test("trim a late scene and keep the original sides draft through growth and return", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { id, notes, desk, open, draft, read, last } = await begin(page, true)
  const actions: string[] = []
  const scenes = new Set<string>()
  const offsets = new Set<number>()
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    actions.push(action)
    if (action === "sidesCatalog") offsets.add(payload.offset)
    if (action === "sidesScene") scenes.add(payload.sceneId)
  })
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/" + browserName + "-character.png" })
  await open()
  const columns = page.locator(".sd-pair section")
  await expect(columns.first()).toContainText("First train.")
  await expect(columns.last()).toContainText("Last train.")
  await expect(columns.first()).not.toContainText("Hidden prelude")
  if (out) await page.screenshot({ path: out + "/" + browserName + "-comparison.png" })
  await button(page, "Use current script").click()
  await expect(desk.locator(".sd-card")).toContainText("2–3")
  await desk.getByRole("textbox", { name: "Filter scenes" }).fill("watch the STEP")
  await button(desk, "519 · Terminus").click()
  await button(desk, "Excerpt · 2").click()
  await button(desk, "Add excerpt").click()
  await expect(desk.locator(".sd-card").last()).toContainText("2–2")
  await desk.getByRole("textbox", { name: "Note for the performer" }).fill("Turn around.")
  if (out) await page.screenshot({ path: out + "/" + browserName + "-selection.png" })
  await button(desk, "Save draft").click()
  await button(page.getByRole("dialog", { name: "Save draft", exact: true }), "Save draft").click()
  await expect(desk.locator(".sd-saved")).toBeVisible()
  const updated = await read()
  expect(updated).toMatchObject({
    key: draft.key, revision: 2, version: 2, name: draft.name,
    plan: { ...draft.plan, excerpts: [...draft.plan.excerpts, {
      sceneId: last.id, firstId: last.blocks[1].id, lastId: last.blocks[1].id, direction: "Turn around.",
    }] },
  })
  await button(desk, "Preview sides").click()
  await expect(desk.locator(".proof-paper")).toContainText("Last train.")
  await button(desk, "Plain text").click()
  const download = page.waitForEvent("download")
  await button(page, "Save .txt").click()
  const printed = await readFile(await (await download).path(), "utf8")
  expect(printed).toContain("Watch the step.")
  expect(printed).toContain("Turn around.")
  expect(printed).not.toMatch(/Doors open|Hidden prelude|Private|Ada Kent|Kai Reed|Table read/i)
  expect(actions).not.toContain("get")
  expect(actions).toContain("sidesSearch")
  expect(offsets.size).toBeGreaterThan(1)
  expect(scenes).toEqual(new Set(updated.plan.excerpts.map((e) => e.sceneId)))
  await call(page, "saveScriptCards", { id, revision: 2, notes })
  const compact = await call(page, "compactScript", { id, revision: 3 })
  expect(compact.id).toBe(id)
  expect(await read()).toEqual(updated)
  expect(await call(page, "sidesCompare", {
    id, revision: compact.revision, sourceRevision: 2, plan: updated.plan,
  })).toEqual({ revision: 4, changed: [false, false] })
})

test("a failed historical read cannot count as a reviewed excerpt from Character presence", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { open, read, draft, last, desk } = await begin(page, false)
  await button(page, "Character presence").click()
  let failed = false
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (!failed && action === "sidesScene" && payload.sourceRevision === 1 && payload.sceneId === last.id) {
      failed = true
      await route.fulfill({ status: 503, json: { code: "unavailable" } })
    } else await route.continue()
  })
  await open()
  const approve = button(page, "Use current script")
  await expect(page.locator(".sd-pair section").first()).toContainText("First train.")
  await expect(approve).toBeDisabled()
  await page.locator(".sd-review").getByRole("button", { name: /Review changes.*2/ }).click()
  await expect(page.locator(".sd-pair [role=alert]")).toBeVisible()
  await expect(approve).toBeDisabled()
  await button(page.locator(".sd-pair"), "Try again").click()
  await expect(page.locator(".sd-pair section").first()).toContainText("Mind the gap.")
  await expect(page.locator(".sd-pair section").last()).toContainText("Watch the step.")
  await approve.click()
  await expect(desk.locator(".sd-card")).toHaveCount(2)
  await expect(desk.locator(".sd-source")).toContainText("Last train.")
  expect(await page.evaluate(() => window.dispatchEvent(new Event("plotema:before-close", { cancelable: true })))).toBe(false)
  await button(page.getByRole("dialog").last(), "Cancel").click()
  await expect(desk.locator(".sd-card")).toHaveCount(2)
  expect(await read()).toEqual(draft)
})
