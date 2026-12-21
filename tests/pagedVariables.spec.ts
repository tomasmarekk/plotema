import { expect, type Page } from "@playwright/test"
import { makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { blankEntry } from "../src/worldModel"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

function script() {
  const p = makeProject("Night ferry", "First call")
  p.variables = [
    { id: "depth", name: "Depth", description: "Sounding", kind: "number", min: 0, max: 10, initial: 1 },
    { id: "storm", name: "Storm", description: "", kind: "switch", initial: 0 },
  ]
  const compass = blankEntry("compass", "prop", "Glass compass")
  compass.description = "Do not replace this entry with its projected title."
  compass.links = [{ kind: "scene", target: p.scenes[0].id, label: "Carried on deck" }]
  p.world = { templates: [{ id: "prop", name: "Prop", fields: [], color: "#445566" }], entries: [compass] }
  for (let i = 1; i < 526; i++) p.scenes.push(makeScene("Quay " + i))
  const last = p.scenes.at(-1)!
  last.choices = [
    {
      ...makeChoice(p.scenes[0].id, "Launch"),
      translations: { fr: { text: "Lancer", status: "final" } },
      logic: {
        mode: "all",
        tests: [{ variable: "depth", op: "ge", value: 4 }],
        effects: [{ variable: "depth", op: "add", value: 2 }],
      },
    },
  ]
  p.responses = [
    {
      id: "waves",
      key: "HighWater",
      description: "Crew notes",
      policy: "ordered",
      cooldownMs: 0,
      variants: [
        {
          id: "alarm",
          lineIds: [last.blocks[0].id],
          priority: 0,
          once: false,
          cooldownMs: 0,
          logic: { mode: "all", tests: [{ variable: "storm", op: "eq", value: 1 }], effects: [] },
        },
      ],
    },
  ]
  return p
}

async function start(page: Page, p: Project) {
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await button(page.locator(".pg-head"), "Variables").click()
  const desk = page.locator(".script-world")
  const table = desk.locator(".variable-table")
  const bar = desk.locator("header").first()
  const side = desk.locator(".variable-inspector")
  const modal = page.getByRole("dialog").last()
  await button(table, "Depth").click()
  return { desk, table, bar, side, modal }
}

test("variables follow a distant choice through growth, a lost reply and compaction", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(95000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await signIn(page, "editor")
  const project = script()
  const saved = await call(page, "save", { project })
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
  const writes: object[] = []
  const offsets: number[] = []
  const reads: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    reads.push(action)
    if (action === "scriptWorld" && payload.variables) offsets.push(payload.offset)
    if (action === "saveScriptWorld") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { bar, table, side, modal } = await start(page, project)
  expect(offsets).toEqual([0, 512])
  await expect(side).toContainText("Quay 525")
  await expect(side).toContainText("Depth ≥ 4")
  await expect(side).toContainText("Depth + 2")
  await button(side, "Edit variable").click()
  await modal.getByLabel("Maximum").fill("3")
  await expect(button(modal, "Save")).toBeDisabled()
  await modal.getByLabel("Maximum").fill("10")
  await modal.getByLabel("Initial value").fill("2")
  await modal.getByLabel("Name", { exact: true }).fill("Water level")
  await button(modal, "Save").click()
  await expect(side).toContainText("Water level ≥ 4")
  await button(bar, "Undo").click()
  await expect(button(table, "Depth")).toBeVisible()
  await button(bar, "Redo").click()
  await button(table, "Water level").click()
  await button(side, "Link entry").click()
  await modal.locator(".world-candidate").filter({ hasText: "Glass compass" }).click()
  await modal.getByLabel("Relationship").fill("Measured by")
  await button(modal, "Attach").click()
  await expect(side).toContainText("Measured by")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/variables-" + browserName + ".png",
      animations: "disabled",
    })
  await button(table, "Storm").click()
  await expect(side).toContainText("HighWater")
  await button(side, "Delete").click()
  await expect(modal).toContainText("Remove its conditions and effects")
  await page.keyboard.press("Escape")
  await button(table, "Water level").click()
  await button(side, "Edit choice · Launch").click()
  await button(modal, "Save").click()
  const editor = page.locator(".pc-dialog")
  await expect(editor.locator("textarea").first()).toHaveValue("Launch")
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).toMatchObject({
    revision: 2,
    entries: [],
    variables: {
      changed: [{ id: "depth", name: "Water level", initial: 2 }],
      removed: [],
      entries: [{ id: "compass", links: [{ kind: "variable", target: "depth", label: "Measured by" }] }],
    },
  })
  expect(reads).not.toContain("get")
  expect(reads).not.toContain("openProject")
  await button(editor, "Cancel").click()
  await expect(page.locator('[data-selected-choice="true"]')).toContainText("Launch")
  await call(page, "saveScriptCards", { id, revision: 3, notes })
  const full = await call(page, "compactScript", { id, revision: 4 })
  expect(full.id).toBe(id)
  expect(full.variables![0]).toEqual({ ...project.variables![0], name: "Water level", initial: 2 })
  expect(full.scenes).toEqual(project.scenes)
  expect(full.responses).toEqual(project.responses)
  project.world!.entries[0].links.push({ kind: "variable", target: "depth", label: "Measured by" })
  expect(full.world).toEqual(project.world)
  await page.reload()
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Variables", exact: true }).click()
  await button(page.locator(".variable-table"), "Water level").click()
  const inspector = page.locator(".variable-inspector")
  await expect(inspector).toContainText("Water level ≥ 4")
  await expect(inspector).toContainText("Measured by")
  expect(errors).toEqual([])
})

test("a full catalog supports a new definition after deletion and recovers conflicting drafts", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(80000)
  await signIn(page, "editor")
  const project = script()
  for (let n = 1; n <= 998; n++)
    project.variables!.push({
      id: "signal" + n,
      name: "Signal " + n,
      description: "",
      kind: "switch",
      initial: 0,
    })
  const { id } = await call(page, "createPagedScript", { project })
  const { desk, side, bar, modal, table } = await start(page, project)
  const find = desk.getByLabel("Find a variable", { exact: true })
  await button(side, "Duplicate").click()
  await expect(modal).toContainText("This project has reached 1,000 variables")
  await page.keyboard.press("Escape")
  await find.fill("Signal 998")
  await button(table, "Signal 998").click()
  await button(side, "Delete").click()
  await button(modal, "Delete").click()
  await button(desk, "New variable").click()
  await modal.getByLabel("Name", { exact: true }).fill("Signal 997")
  await expect(button(modal, "Create")).toBeDisabled()
  await modal.getByLabel("Name", { exact: true }).fill("Water gauge")
  await button(modal, "Create").click()
  await expect(side.locator("h2")).toHaveText("Water gauge")
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 2")
  await page.setViewportSize({ width: 720, height: 760 })
  await expect(side).toBeVisible()
  await button(side, "Close").click()
  await find.fill("Water gauge")
  await button(table, "Water gauge").click()
  await expect(side).toBeVisible()
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/variables-compact-" + browserName + ".png",
      animations: "disabled",
    })
  await button(side, "Edit variable").click()
  await modal.getByLabel("Name", { exact: true }).fill("Local gauge")
  await button(modal, "Save").click()
  await call(page, "saveScriptWorld", {
    id,
    revision: 2,
    entries: [],
    removeEntries: [],
    templates: [],
    removeTemplates: [],
    assets: [],
    variables: { removed: [], entries: [], changed: [{ ...project.variables![0], name: "Other writer" }] },
  })
  await button(bar, "Save").click()
  await button(desk, "Copy changes").click()
  const draft = JSON.parse(await modal.locator("textarea").inputValue())
  expect(draft).toMatchObject({
    id,
    revision: 2,
    entries: [],
    variables: { changed: [{ name: "Local gauge" }], removed: [], entries: [] },
  })
  expect(draft.variables.changed).toHaveLength(1)
  await button(modal, "Close").click()
  await button(desk, "Load latest").click()
  await button(modal, "Discard draft").click()
  const full = await call(page, "compactScript", { id, revision: 3 })
  expect(full.variables).toHaveLength(1000)
  expect(full.variables!.at(-1)?.name).toBe("Water gauge")
  expect(full.variables![0].name).toBe("Other writer")
  expect(full.variables!.some((v) => v.id === "signal998")).toBe(false)
})

test("opening a variable from World preserves other links when its last reference is removed", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = script()
  project.variables!.push({
    id: "weather",
    name: "Weather vane",
    kind: "enum",
    options: ["Calm", "Windy"],
    initial: 0,
    description: "",
  })
  const compass = project.world!.entries[0]
  compass.links.push({ kind: "variable", target: "weather", label: "Indicator" })
  const { id } = await call(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "World").click()
  const desk = page.locator(".script-world")
  const world = desk.locator(".world-panel")
  await world.getByRole("tab", { name: "Links" }).click()
  await button(world, "Open · Weather vane").click()
  const side = desk.locator(".variable-inspector")
  await expect(side.locator("h2")).toHaveText("Weather vane")
  await expect(side).toContainText("Indicator")
  await button(side, "Open · Glass compass").click()
  await expect(world.locator("h2")).toHaveText("Glass compass")
  await world.getByRole("tab", { name: "Links" }).click()
  await button(world, "Open · Weather vane").click()
  await button(side, "Duplicate").click()
  const modal = page.getByRole("dialog").last()
  await modal.getByLabel("Name", { exact: true }).fill("Wind meter")
  await button(modal, "Create").click()
  await expect(side.locator("h2")).toHaveText("Wind meter")
  await expect(side).toContainText("Unused")
  await button(desk.locator(".variable-table"), "Weather vane").click()
  await button(side, "Delete").click()
  await expect(modal).toContainText("World · Links (1)")
  await button(modal, "Delete").click()
  const bar = desk.locator("header").first()
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 2")
  const full = await call(page, "compactScript", { id, revision: 2 })
  expect(full.variables).toHaveLength(3)
  expect(full.variables!.at(-1)).toMatchObject({
    name: "Wind meter",
    kind: "enum",
    options: ["Calm", "Windy"],
  })
  expect(full.variables!.at(-1)!.id).not.toBe("weather")
  compass.links.pop()
  expect(full.world).toEqual(project.world)
})
