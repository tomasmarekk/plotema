import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import type { Project } from "../src/model"
import { example } from "../src/example"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})

async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}
const title = "Setups and payoffs"
const gift = "A parting gift · A debt between siblings"
const fare = "The bus fare · A debt between siblings"
const panel = (page: Page) => page.locator(".ct-detail")
const edit = (page: Page) => page.getByRole("dialog", { name: "Setups and payoff", exact: true })

async function paged(page: Page, project = example(), czech = false) {
  const { id } = await request(page, "createPagedScript", { project })
  if (czech)
    await page.evaluate(() =>
      localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })),
    )
  await page.reload()
  await button(page, project.title).click()
  await button(page, czech ? "Dějové linky" : "Storylines").click()
  const planner = page.locator(".psl-dialog")
  await planner.locator(".psl-track").filter({ hasText: "A debt between siblings" }).click()
  const read = async (revision: number) => {
    const sheet = await request<{ beats: { beat: { id: string; payoff?: object } }[] }>(
      page,
      "scriptStorylines",
      {
        id,
        revision,
        storylineId: "fare",
        sceneId: "watch",
      },
    )
    return sheet.beats.find(({ beat }) => beat.id === "fare-d")!.beat.payoff
  }
  return { planner, read, id }
}

test("paged setups cover both routes to the coins, reject cycles and restore each revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { planner, read } = await paged(page)
  const original = await read(1)
  const dialog = edit(page)
  const check = dialog.locator(".pe-preview")
  const rule = button(planner, "Edit setups · A parting gift")
  await rule.press("Enter")
  await expect(check).toContainText("Missing setups · The bus fare")
  await expect(check).toContainText("Black Water")
  await button(check, "Check result").click()
  await page.getByRole("menuitem", { name: "Script order" }).click()
  await expect(check).toContainText("The payoff follows its setups in the script.")
  await button(check, "Check result").click()
  await page.getByRole("menuitem", { name: "Playable paths" }).click()
  const search = dialog.getByRole("textbox", { name: "Filter beats" })
  await search.fill("missing name")
  await expect(dialog.locator(".pe-row")).toHaveCount(3)
  await search.press("ArrowDown")
  const ink = dialog.getByRole("checkbox", { name: "A warning in ink · The missing name" })
  await expect(ink).toBeFocused()
  await ink.press("Space")
  await button(dialog, "Selected").click()
  await expect(dialog.locator(".pe-row")).toHaveCount(2)
  await dialog.getByText("Any setup", { exact: true }).click()
  await dialog.getByText("Require payoff before the ending").click()
  await expect(check).toContainText("Every path that reaches this payoff has enough setup.")
  expect(await read(1)).toEqual(original)
  const writes: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScriptStoryline") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort()
      }
    }
    await route.continue()
  })
  await search.press("Control+Enter")
  await expect(planner.locator(".psl-revision")).toHaveText("Revision 2")
  await expect(rule).toBeFocused()
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  const expected = {
    mode: "any",
    required: false,
    setups: ["fare-b", "manifest-a"],
    origins: { "manifest-a": "manifest" },
  }
  expect(await read(2)).toEqual(expected)
  await button(planner, "Add setups · The bus fare").click()
  await expect(dialog.getByRole("checkbox", { name: "A parting gift" })).toBeDisabled()
  await expect(dialog.locator(".pe-row").filter({ hasText: "A parting gift" })).toContainText(
    "Depends on this payoff",
  )
  await button(dialog, "Cancel").click()
  await button(planner, "Undo").click()
  await expect(button(planner, "Redo")).toBeEnabled()
  expect(await read(3)).toEqual(original)
  await button(planner, "Redo").click()
  await expect(rule).toBeEnabled()
  expect(await read(4)).toEqual(expected)
  await rule.click()
  await expect(ink).toBeChecked()
  await button(dialog, "Remove rule").click()
  const add = button(planner, "Add setups · A parting gift")
  await expect(add).toBeVisible()
  expect(await read(5)).toBeUndefined()
  await add.click()
  await dialog.getByText("The bus fare", { exact: true }).click()
  await button(dialog, "Save").click()
  await expect(rule).toBeVisible()
  expect(await read(6)).toEqual(original)
  await page.reload()
  await button(page, example().title).click()
  await button(page, "Storylines").click()
  await planner.locator(".psl-track").filter({ hasText: "A debt between siblings" }).click()
  await rule.click()
  await expect(dialog.getByRole("checkbox", { name: "The bus fare" })).toBeChecked()
  await expect(check).toContainText("Missing setups · The bus fare")
})

test("paged setups check only the latest draft after a slow failed preview", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { planner } = await paged(page)
  const release = Promise.withResolvers<void>()
  const checks: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptContinuityCheck" && payload.kind === "continuity") {
      checks.push(payload.query.payoff)
      if (checks.length === 1) {
        await release.promise
        return route.fulfill({ status: 409, json: { code: "conflict" } })
      }
    }
    await route.continue()
  })
  const dialog = edit(page)
  const preview = dialog.locator(".pe-preview")
  const recognition = dialog.getByText("Recognition", { exact: true })
  try {
    await button(planner, "Edit setups · A parting gift").click()
    await expect.poll(() => checks.length).toBe(1)
    // Let each change outlast the 250 ms debounce while the first check is still pending.
    await recognition.click()
    await page.waitForTimeout(320)
    await recognition.click()
    await dialog.getByText("The bus fare", { exact: true }).click()
    await expect(preview).toHaveCount(0)
    await recognition.click()
    await page.waitForTimeout(320)
    await dialog.getByText("Require payoff before the ending").click()
    await page.waitForTimeout(320)
    expect(checks).toHaveLength(1)
  } finally {
    release.resolve()
  }
  await expect(preview).toContainText("Every path that reaches this payoff has enough setup.")
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  expect(checks).toEqual([
    { setups: ["fare-b"], mode: "all", required: true },
    { setups: ["fare-a"], mode: "all", required: false },
  ])
})

test("paged setups keep a keyboard selection across pages and discard it in compact Czech", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const long = "Poslední vzpomínka na starou převozní loď ".repeat(4).trim()
  project.storylines![1].beats.push(
    ...Array.from({ length: 60 }, (_, i) => ({
      id: "hint-" + i,
      title: i === 59 ? long : "Stopa " + i,
      description: "",
      status: "draft" as const,
    })),
  )
  const { planner, read } = await paged(page, project, true)
  await page.setViewportSize({ width: 390, height: 760 })
  await button(planner, "Upravit náznaky · A parting gift").press("Enter")
  const dialog = page.locator(".pe-editor")
  await button(dialog, "Další stránka výskytů").press("Enter")
  const last = dialog.getByRole("checkbox", { name: long })
  await expect(last).toBeEnabled()
  await expect(dialog.getByRole("textbox")).toBeFocused()
  await dialog.getByRole("textbox").press("ArrowUp")
  await expect(last).toBeFocused()
  await last.press("Space")
  await button(dialog, "Vybrané").click()
  await expect(dialog.locator(".pe-row")).toHaveCount(2)
  await expect(last).toBeChecked()
  await expect(dialog.getByRole("checkbox", { name: "The bus fare" })).toBeChecked()
  expect(
    await dialog.evaluate((el) =>
      [el, ...el.querySelectorAll(".pe-list,.pe-body,.pe-footer")].every(
        (x) => x.scrollWidth <= x.clientWidth + 1,
      ),
    ),
  ).toBe(true)
  await button(dialog, "Zrušit").click()
  await button(page.getByRole("dialog", { name: "Neuložené změny" }), "Zahodit").click()
  await expect(dialog).toHaveCount(0)
  expect(await read(1)).toEqual(project.storylines![2].beats[3].payoff)
})

test("paged setups export the pending rule after a colleague's revision", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { planner, read, id } = await paged(page)
  const original = await read(1)
  await button(planner, "Edit setups · A parting gift").click()
  const dialog = edit(page)
  await dialog.getByText("Recognition", { exact: true }).click()
  await expect(dialog.locator('.pe-preview [role="status"]')).toHaveAttribute("aria-busy", "false")
  await request(page, "saveScriptStoryline", {
    id,
    revision: 1,
    storylineId: "fare",
    change: { kind: "moveBeat", beatId: "fare-c", index: 0 },
  })
  await button(dialog, "Save").click()
  await expect(dialog.getByRole("alert")).toContainText("The script changed")
  await expect(button(dialog, "Save")).toBeDisabled()
  await expect(dialog.getByRole("checkbox", { name: "Recognition" })).toBeChecked()
  const file = page.waitForEvent("download")
  await button(dialog, "Export").click()
  const backup = JSON.parse(await readFile(await (await file).path(), "utf8"))
  expect(backup).toMatchObject({
    id,
    revision: 1,
    storylineId: "fare",
    change: { kind: "payoff", beatId: "fare-d", payoff: { setups: ["fare-b", "fare-a"] } },
  })
  await button(dialog, "Load latest").click()
  await button(page.getByRole("dialog", { name: "Unsaved changes" }), "Discard").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  expect(await read(2)).toEqual(original)
})

async function enter(page: Page, project = example()) {
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Storylines", exact: true }).click()
  await button(page, title).click()
  await expect(panel(page)).toBeVisible()
  return saved
}

test("compare a broken and a working arc across guarded choices and replay either side", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page)
  const detail = panel(page)
  await button(page, "Needs attention").click()
  await expect(page.locator(".ct-row")).toHaveCount(1)
  await button(page, gift).click()
  await expect(detail).toContainText("Missing setups · The bus fare")
  await button(detail, "Compare paths").click()
  const routes = detail.locator(".ct-route")
  await expect(routes).toHaveCount(2)
  await expect(routes.first().locator("[data-split]")).toContainText("Check the logbook")
  await expect(routes.last().locator("[data-split]")).toContainText("Answer the call")
  const positions = await routes.evaluateAll((panes) =>
    panes.map((pane) =>
      Array.from(pane.querySelectorAll(".ct-step"), (e) => Math.round(e.getBoundingClientRect().top)),
    ),
  )
  expect(positions[0]).toHaveLength(4)
  expect(positions[0]).toEqual([...positions[0]].sort((a, b) => a - b))
  expect(positions[1]).toEqual(positions[0])
  for (const path of [routes.first(), routes.last()]) {
    await button(path, "Replay path").click()
    const player = page.locator(".player")
    await expect(player.locator(".manuscript")).toContainText("two coins, still warm")
    await expect(button(player, "Save as test")).toBeEnabled()
    await button(player, "Back").click()
    await expect(player.locator(".manuscript")).toContainText("Every year.")
    await button(player, "Replay this path").click()
    await expect(player.locator(".manuscript")).toContainText("two coins, still warm")
    await button(player, "Back to setups and payoffs").click()
    await expect(routes).toHaveCount(2)
  }
  await button(detail, "Ending without payoff").click()
  await expect(routes.first()).toContainText("Cut the power")
  await button(routes.first(), "Replay path").click()
  await expect(page.locator(".player .manuscript")).toContainText("There you are.")
  await button(page, "Back to setups and payoffs").click()
  await button(page, "Payoffs").click()
  await button(page, "Script order").click()
  await expect(detail).toContainText("The payoff follows its setups in the script.")
  await expect(routes).toHaveCount(0)
  expect(await request(page, "get", { id: original.id })).toEqual(original)
})

test("change an obligation into alternative setups, save, reject a cycle and undo the edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const detail = panel(page)
  await button(page, gift).click()
  await button(detail, "Edit setups").click()
  const dialog = edit(page)
  const search = dialog.getByRole("textbox", { name: "Find a beat or scene" })
  await search.fill("The Night Watch")
  await search.press("ArrowDown")
  const setup = dialog.getByRole("checkbox", { name: "Recognition", exact: true })
  await expect(setup).toBeFocused()
  await setup.press("Space")
  await expect(setup).toBeChecked()
  await dialog.getByText("Any setup", { exact: true }).click()
  await dialog.getByText("Require payoff before the ending", { exact: true }).click()
  await button(dialog, "Save").click()
  await expect(detail).toContainText("Every path that reaches this payoff has enough setup.")
  await expect(detail).not.toContainText("Ending without payoff")
  await page.keyboard.press("Control+s")
  const get = () => request(page, "get", { id: p.id })
  const rule = async () => (await get()).storylines![2].beats[3].payoff
  await expect.poll(rule).toEqual({ mode: "any", required: false, setups: ["fare-a", "fare-b"] })
  await button(detail, "The bus fare").click()
  await expect(button(page, fare)).toHaveAttribute("aria-pressed", "true")
  await button(panel(page), "Add setups").click()
  await expect(dialog.getByRole("checkbox", { name: "A parting gift", exact: true })).toBeDisabled()
  await button(dialog, "Cancel").click()
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(rule).toEqual(p.storylines![2].beats[3].payoff)
  expect((await get()).scenes).toEqual(p.scenes)
})

test("alternate storylines cover different paths and disclose the cost of deleting a setup", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page)
  const detail = panel(page)
  await button(page, gift).click()
  await button(detail, "Edit setups").click()
  const dialog = edit(page)
  const foreign = "A warning in ink · The missing name"
  await button(dialog, "Filter beats").click()
  await page.getByRole("menuitem", { name: "The missing name", exact: true }).click()
  await expect(dialog.locator(".pe-row")).toHaveCount(3)
  const setup = dialog.getByRole("checkbox", { name: foreign, exact: true })
  const search = dialog.getByRole("textbox", { name: "Find a beat or scene" })
  await search.fill("missing name")
  await search.press("ArrowDown")
  await expect(setup).toBeFocused()
  await setup.press("Space")
  await button(dialog, "Selected").click()
  await expect(dialog.locator(".pe-row")).toHaveCount(2)
  await expect(dialog.getByRole("checkbox", { name: "The bus fare", exact: true })).toBeChecked()
  await dialog.getByText("Any setup", { exact: true }).click()
  await dialog.getByText("Require payoff before the ending", { exact: true }).click()
  await button(dialog, "Save").click()
  await expect(detail).toContainText("Every path that reaches this payoff has enough setup.")
  await expect(detail.locator(".ct-origin")).toHaveText("The missing name")
  await page.keyboard.press("Control+s")
  const get = () => request(page, "get", { id: original.id })
  const rule = async () => (await get()).storylines![2].beats[3].payoff
  const expected = {
    mode: "any",
    required: false,
    setups: ["fare-b", "manifest-a"],
    origins: { "manifest-a": "manifest" },
  }
  await expect.poll(rule).toEqual(expected)
  await button(detail, "A warning in ink").click()
  await expect(button(page, foreign)).toHaveAttribute("aria-pressed", "true")
  await button(detail, "Add setups").click()
  await expect(dialog.getByRole("checkbox", { name: gift, exact: true })).toBeDisabled()
  await button(dialog, "Cancel").click()
  await detail
    .locator(".ct-outgoing")
    .getByRole("button", { name: /A parting gift/ })
    .click()
  await button(detail, "Edit beat · A warning in ink").click()
  const deletion = page.getByRole("dialog")
  await button(deletion, "Delete").click()
  await expect(deletion).toContainText(gift)
  await button(deletion, "Delete").click()
  await expect(deletion).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect.poll(rule).toEqual({ mode: "any", required: false, setups: ["fare-b"] })
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(rule).toEqual(expected)
  expect((await get()).scenes).toEqual(original.scenes)
})

test("the draft check ignores delayed results, switches readings and cancels without a revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page)
  await button(page, gift).click()
  await expect(panel(page)).toContainText("Missing setups")
  let release!: () => void
  const gate = new Promise<void>((ready) => {
    release = ready
  })
  const focused = (body: { action: string; payload?: { beatId?: string; mode?: string } }) =>
    body.action === "continuity" && body.payload?.beatId === "fare-d" && body.payload.mode === "paths"
  let held = false
  await page.route("**/api/call", async (route) => {
    if (held || !focused(route.request().postDataJSON())) return route.continue()
    held = true
    const response = await route.fetch()
    await gate
    await route.fulfill({ response })
  })
  await button(panel(page), "Edit setups").click()
  const dialog = edit(page)
  const check = dialog.locator(".pe-preview")
  try {
    await expect.poll(() => held).toBe(true)
    await button(check, "Check result").click()
    await page.getByRole("menuitem", { name: "Script order", exact: true }).click()
    await expect(check).toContainText("The payoff follows its setups in the script.")
    const late = page.waitForResponse(
      (response) => response.url().endsWith("/api/call") && focused(response.request().postDataJSON()),
    )
    release()
    await (await late).finished()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    await expect(check).toContainText("The payoff follows its setups in the script.")
    await expect(check).not.toContainText("Missing setups")
    await button(check, "Check result").click()
    await page.getByRole("menuitem", { name: "Playable paths", exact: true }).click()
    await expect(check).toContainText("Missing setups · The bus fare")
    await dialog.getByText("A warning in ink", { exact: true }).click()
    await dialog.getByText("Any setup", { exact: true }).click()
    await dialog.getByText("Require payoff before the ending", { exact: true }).click()
    await expect(check).toContainText("Every path that reaches this payoff has enough setup.")
    await button(dialog, "Cancel").click()
    await expect(panel(page)).toContainText("Missing setups · The bus fare")
    expect(await request(page, "get", { id: original.id })).toEqual(original)
  } finally {
    release()
  }
})

test("removing a setup discloses the affected payoff, preserves manuscript and is reversible", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await button(page, gift).click()
  await button(panel(page), "Edit beat · The bus fare").click()
  const dialog = page.getByRole("dialog")
  await button(dialog, "Delete").click()
  await expect(dialog).toContainText("Deleting this beat also removes it")
  await expect(dialog).toContainText("A parting gift")
  await button(dialog, "Delete").click()
  await expect(dialog).toHaveCount(0)
  await page.keyboard.press("Control+s")
  const get = () => request(page, "get", { id: p.id })
  await expect.poll(async () => (await get()).storylines![2].beats.length).toBe(3)
  const saved = await get()
  expect(saved.storylines![2].beats[2].payoff).toBeUndefined()
  expect(saved.scenes).toEqual(p.scenes)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get()).storylines).toEqual(p.storylines)
})

test("create and remove a rule on a narrow screen, then inspect an unplaced setup from beat order", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = example()
  const story = data.storylines![2]
  delete story.beats[3].payoff
  delete story.beats[1].sceneId
  const original = await enter(page, data)
  await page.setViewportSize({ width: 390, height: 790 })
  await button(page, "All beats").click()
  await button(page, gift).click()
  await button(panel(page), "Add setups").click()
  const dialog = edit(page)
  await dialog.getByText("The bus fare", { exact: true }).click()
  await button(dialog, "Save").click()
  await expect(panel(page)).toContainText("Place the beats in scenes")
  await expect(panel(page)).toContainText("No scene")
  await button(page, "Beat order").click()
  await button(page, "Show the setups and payoffs for this beat · A parting gift").click()
  await expect(panel(page)).toContainText("Place the beats in scenes")
  await button(panel(page), "Edit setups").click()
  await button(dialog, "Remove rule").click()
  await expect(button(panel(page), "Add setups")).toBeVisible()
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await request(page, "get", { id: original.id })).storylines)
    .toEqual(original.storylines)
})

test("select a branch or a line as setup, compare the actual departures and follow the saved link", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = example()
  data.storylines![2].beats[3].payoff = { setups: ["fare-a"], mode: "all", required: false }
  const p = await enter(page, data)
  const opening = p.scenes.find((s) => s.id === "watch")!
  const chosen = opening.choices[0].id
  const get = () => request(page, "get", { id: p.id })
  const saved = async () => (await get()).storylines![2].beats[0].anchor
  const detail = panel(page)
  await button(page, gift).click()
  await expect(detail).toContainText("Every path that reaches this payoff has enough setup.")
  const dialog = page.getByRole("dialog")
  const when = dialog.getByRole("combobox", { name: "When this beat happens", exact: true })
  let checks = 0
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call") && req.postDataJSON()?.action === "continuity") checks++
  })
  const editMoment = button(detail, "Edit beat · Recognition")
  await editMoment.click()
  await when.fill("Answer the call")
  await expect(page.getByRole("option")).toHaveCount(1)
  await page.getByRole("option", { name: /Answer the call/ }).click()
  await expect(dialog).toContainText("Only counts when the reader takes this choice.")
  await button(dialog, "Save").click()
  await expect(detail.locator(".ct-quote")).toContainText("Choice 1 · Answer the call")
  await expect(detail).toContainText("Missing setups · Recognition")
  await page.keyboard.press("Control+s")
  await expect.poll(saved).toEqual({ kind: "choice", id: chosen })
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await button(detail, "Compare paths").click()
  const routes = detail.locator(".ct-route")
  await expect(routes).toHaveCount(2)
  await expect(routes.first()).toContainText("Check the logbook")
  await expect(routes.first().locator(".ct-marker")).toHaveText(["A parting gift"])
  await expect(routes.last().locator(".ct-marker")).toHaveText(["Recognition", "A parting gift"])
  expect(checks).toBe(1)
  await button(detail, "Compare paths").click()
  await button(page, "Script order").click()
  await expect(detail).toContainText("Switch to Playable paths")
  await editMoment.click()
  await when.fill("Eli?")
  await expect(page.getByRole("option")).toHaveCount(1)
  await when.press("ArrowDown")
  await when.press("Enter")
  await expect(dialog).toContainText("Linked paragraphs use script order.")
  await button(dialog, "Save").click()
  await expect(detail).toContainText("The payoff follows its setups in the script.")
  await expect(detail.locator(".ct-quote")).toContainText("Line 5 · Mara Vale · Eli?")
  const line = opening.blocks[4].id
  await page.keyboard.press("Control+s")
  await expect.poll(saved).toEqual({ kind: "line", id: line })
  await button(detail, "Open scene · The Night Watch").click()
  await expect(page.locator("#b-" + line)).toBeFocused()
  expect((await get()).scenes).toEqual(p.scenes)
})

test("replay includes the departure that triggers the payoff, then focus its source choice", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = example()
  const choice = data.scenes.find((s) => s.id === "watch")!.choices[0]
  Object.assign(data.storylines![2].beats[3], {
    sceneId: "watch",
    anchor: { kind: "choice", id: choice.id },
    payoff: { setups: ["fare-a"], mode: "all", required: true },
  })
  const original = await enter(page, data)
  await button(page, gift).click()
  const detail = panel(page)
  await button(detail, "Ending without payoff").click()
  await expect(detail.locator(".ct-route")).toContainText("Check the logbook")
  await button(detail, "Payoff after setup").click()
  await expect(detail.locator(".ct-step")).toHaveCount(2)
  await expect(detail.locator(".ct-step").first()).toContainText("A parting gift")
  await expect(detail.locator(".ct-step").last()).toContainText("Answer the call")
  await button(detail, "Replay path").click()
  await expect(page.locator(".player .manuscript")).toContainText("The bus fare home")
  await button(page, "Back to setups and payoffs").click()
  await detail
    .locator(".ct-moment")
    .filter({ hasText: "Answer the call" })
    .getByRole("button", { name: "Open scene · The Night Watch" })
    .click()
  await expect(button(page, "Edit branch in place · Answer the call")).toBeFocused()
  const get = () => request(page, "get", { id: original.id })
  expect(await get()).toEqual(original)
  await button(page.locator(".branch-list"), "Edit choice · Answer the call").click()
  const dialog = page.getByRole("dialog", { name: "Edit choice", exact: true })
  await expect(dialog).toContainText("Deleting this will leave linked beats unplaced.")
  await expect(dialog).toContainText(gift)
  await button(dialog, "Delete").click()
  await page.keyboard.press("Control+s")
  const payoff = async () => (await get()).storylines![2].beats[3]
  await expect.poll(async () => (await payoff()).anchor).toBeUndefined()
  const detached = await payoff()
  expect(detached.sceneId).toBeUndefined()
  expect(detached.payoff).toEqual(original.storylines![2].beats[3].payoff)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(payoff).toEqual(original.storylines![2].beats[3])
})
