import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { makeChoice, makeScene, type Project } from "../src/model"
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
  await page.screenshot({ path: "target/cards-" + name + ".png", animations: "disabled" })
}

const desk = (page: Page) => page.locator(".cb-desk")
const trial = (page: Page) => page.locator(".cb-trial")
const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true })
async function start(page: Page, p = example()) {
  const saved = await enter(page, p)
  await tab(page, "Scene cards").click()
  await expect(desk(page).locator(".cb-card").first()).toBeVisible()
  return saved
}
const load = (page: Page, id: string) => invoke(page, "get", { id })
async function choose(page: Page, label: string, word: string) {
  const input = page.getByRole("combobox", { name: label, exact: true })
  await input.fill(word)
  await page.getByRole("option").filter({ hasText: word }).first().click()
}

test("try a bundle across acts, save an order, publish it once and undo without changing playable paths", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await start(page)
  const order = (p: Project) => p.scenes.map((s) => s.id)
  const snapshot = () => load(page, original.id)
  const expected = ["log", "reef", ...order(original).filter((id) => id !== "log" && id !== "reef")]
  await expect(desk(page).locator(".cb-card")).toHaveCount(8)
  await shot(page, "overview")
  await button(desk(page), "Try another order").click()
  const board = trial(page)
  await board.getByRole("checkbox", { name: /Select scene .*The Reef/ }).check({ force: true })
  await board.getByRole("checkbox", { name: /Select scene .*The Logbook/ }).check({ force: true })
  await board.getByRole("button", { name: /Move selection/ }).click()
  await button(page, "Move here").click()
  const names = board.locator(".cb-title")
  await expect(names.first()).toHaveText("The Logbook")
  await expect(names.nth(1)).toHaveText(/Reef/)
  await button(board, "Undo move").click()
  await expect(names.first()).toHaveText("The Night Watch")
  await button(board, "Redo move").click()
  await expect(names.first()).toHaveText("The Logbook")
  await shot(page, "trial")
  await button(board, "Save order").click()
  await page.getByRole("dialog", { name: "Save order" }).getByLabel("Name").fill("Overture")
  await button(page.getByRole("dialog", { name: "Save order" }), "Save").click()
  await expect(board.locator(".cb-heading")).toContainText("Overture")
  await button(board, "Close").click()
  await expect(board).toHaveCount(0)
  expect(await snapshot()).toEqual(original)
  await button(desk(page), "Saved orders").click()
  await button(page, "Try this order · Overture").click()
  await expect(names.first()).toHaveText("The Logbook")
  await board.getByRole("button", { name: /Review order/ }).click()
  await expect(page.locator(".cb-delta")).toContainText("Start · The Night Watch")
  await shot(page, "review")
  await button(page, "Apply to script").click()
  await expect(board).toHaveCount(0)
  await expect.poll(async () => order(await snapshot())).toEqual(expected)
  const next = await snapshot()
  expect(next.revision).toBe(original.revision + 1)
  expect(next.startSceneId).toBe("watch")
  for (const s of next.scenes) expect(s.choices).toEqual(original.scenes.find((v) => v.id === s.id)!.choices)
  await page.keyboard.press("Control+z")
  await expect.poll(async () => order(await snapshot())).toEqual(order(original))
  await page.keyboard.press("Control+Shift+z")
  await expect.poll(async () => order(await snapshot())).toEqual(expected)
  await button(desk(page), "Saved orders").click()
  await button(page, "Delete saved order · Overture").click()
  await button(page, "Delete").click()
  await expect(page.getByText("No saved orders")).toBeVisible()
})

test("develop a loose beat into a new scene, edit the synopsis and follow the same scene into the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.storylines![0].beats.push({
    id: "bridge",
    title: "A false light",
    description: "A cliff appears.",
    status: "draft",
  })
  const saved = await start(page, p)
  const board = desk(page)
  await button(board, "Add a scene").click()
  await choose(page, "Start from a story beat", "A false light")
  const form = page.getByRole("dialog")
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue("A false light")
  await expect(form.getByLabel("Synopsis")).toHaveValue("A cliff appears.")
  await form.getByLabel("Heading").fill("EXT. SEA - NIGHT")
  await button(form, "Create scene").click()
  await expect(board.locator("h2")).toHaveText("A false light")
  await board.getByLabel("Synopsis", { exact: true }).fill("The beam lands on a distant cliff.")
  await expect(board.locator(".cb-copy").nth(1)).toHaveText("The beam lands on a distant cliff.")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const draft = await load(page, saved.id)
  expect(draft.scenes[1].title).toBe("A false light")
  expect(draft.storylines![0].beats.at(-1)?.sceneId).toBe(draft.scenes[1].id)
  expect(draft.scenes[0].choices).toEqual(saved.scenes[0].choices)
  await button(board, "Card content · Synopses").click()
  await page.getByRole("menuitem", { name: "Story beats" }).click()
  await expect(button(board, "Card content · Story beats")).toBeFocused()
  await expect(board.locator(".cb-beats").nth(1)).toHaveText("A false light")
  await shot(page, "beats")
  await button(board, "Open in script").click()
  await expect(page.locator(".scene-title")).toHaveText("A false light")
})

test("filter by cast, edit exactly the marked scenes, export a restricted treatment and clear hidden selections", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.scenes[0].notes = "Withhold until table read"
  const original = await start(page, p)
  const board = desk(page)
  await button(board, "Filter cards").click()
  const character = page.getByRole("combobox", { name: "Character", exact: true })
  await character.click()
  await character.pressSequentially("Eli Ward")
  await expect(character).toHaveValue("Eli Ward")
  await page.getByRole("option", { name: "Eli Ward", exact: true }).click()
  await button(page, "Confirm").click()
  await expect(board.locator(".cb-card").first()).toBeVisible()
  const checked = board.getByRole("checkbox", { name: /Select scene .*The Night Watch/ })
  await checked.check({ force: true })
  await board.getByRole("textbox", { name: /Filter by title/ }).fill("familiar")
  await expect(board.locator(".cb-card")).toHaveCount(1)
  await expect(board.locator(".cb-actions")).toContainText("hidden by filters")
  await board.getByRole("checkbox", { name: /Select scene .*Familiar/ }).check({ force: true })
  await button(board, "Show selection only").click()
  await expect(board.locator(".cb-card")).toHaveCount(2)
  await button(board, "Edit selected scenes").click()
  await button(page, "No change Status").click()
  await page.getByRole("option", { name: "Final" }).click()
  await button(page.getByRole("dialog"), "Save").click()
  await expect(page.locator(".save-state")).toHaveText("Saved")
  expect((await load(page, original.id)).scenes.map((s) => s.status)).toEqual(
    original.scenes.map((s, i) => (i < 2 ? "final" : s.status)),
  )
  await button(board, "Export scene cards").click()
  const out = page.waitForEvent("download")
  await button(page.getByRole("dialog"), "Export · 2").click()
  const doc = await readFile(await (await out).path(), "utf8")
  expect(doc).toContain("The Night Watch")
  expect(doc).toContain("A Familiar Voice")
  expect(doc).not.toContain("Withhold until table read")
  expect(doc).not.toContain("Footsteps Below")
  await button(board, "Clear selection").click()
  await expect(board.locator(".cb-card")).toHaveCount(8)
})

test("drag a scene into a trial, discard it safely and navigate the same wall in a narrow window", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await start(page)
  const board = desk(page)
  const first = board.locator(".cb-card").first()
  await board
    .locator(".cb-grip")
    .nth(2)
    .dragTo(first, { targetPosition: { x: 10, y: 22 } })
  await expect(trial(page).locator(".cb-title").first()).toHaveText("The Logbook")
  await button(trial(page), "Close").click()
  await expect(page.getByText("Discard this order?")).toBeVisible()
  await button(page, "Confirm").click()
  await expect(trial(page)).toHaveCount(0)
  expect(await load(page, p.id)).toEqual(p)
  await page.setViewportSize({ width: 390, height: 778 })
  await button(board, "Hide details").last().click()
  await shot(page, "phone")
  await button(board, "04 · Footsteps Below").click()
  await button(board, "Show details").click()
  await expect(board.locator(".cb-inspector h2")).toHaveText("Footsteps Below")
  await shot(page, "phone-details")
  await button(board, "Open in script").click()
  await expect(page.locator(".scene-title")).toHaveText("Footsteps Below")
})

test("scroll and cancel a card drag, then move a bundle and undo on the first click", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  for (let n = 1; n <= 20; n++) {
    const id = "extra-" + n
    p.scenes.push({ ...makeScene("Sequence " + n), id })
    p.outline!.push({ type: "scene", id })
  }
  const original = await start(page, p)
  await button(desk(page), "Try another order").click()
  const board = trial(page)
  const wall = board.locator(".cb-scroll")
  const cards = wall.locator(".cb-card")
  const titles = wall.locator(".cb-title")
  await expect(cards).toHaveCount(p.scenes.length)
  const initial = await titles.allTextContents()
  const box = await wall.boundingBox()
  if (!box) throw new Error("Missing card wall")
  await cards.first().locator(".cb-grip").hover()
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + box.height - 20, { steps: 4 })
  await expect.poll(() => wall.evaluate((el) => el.scrollTop)).toBeGreaterThan(45)
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await expect(wall.locator("[data-drag=true], [data-drop]")).toHaveCount(0)
  await expect(titles).toHaveText(initial)
  await expect(button(board, "Undo move")).toBeDisabled()

  await cards.nth(0).getByRole("checkbox").check({ force: true })
  await cards.nth(1).getByRole("checkbox").check({ force: true })
  const target = cards.nth(2)
  await target.scrollIntoViewIfNeeded()
  const width = await target.evaluate((el) => el.clientWidth)
  await cards
    .first()
    .locator(".cb-main")
    .dragTo(target, { targetPosition: { x: width - 20, y: 35 } })
  await expect(titles).toHaveText([initial[2], initial[0], initial[1], ...initial.slice(3)])
  await button(board, "Undo move").click()
  await expect(titles).toHaveText(initial)
  expect(await load(page, original.id)).toEqual(original)
})

test("navigate across pages and move a selection to an exact group without changing the saved script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  for (let n = 1; n <= 51; n++) {
    const id = "extra-" + n
    p.scenes.push({ ...makeScene("Sequence " + n), id })
    p.outline!.push({ type: "scene", id })
  }
  const original = await start(page, p),
    board = desk(page)
  const first = board.locator(".cb-main").first()
  const last = board.locator(".cb-main").last()
  await first.press("End")
  await expect(last).toBeFocused()
  await expect(last).toHaveAttribute("aria-label", "59 · Sequence 51")
  await expect(last).toBeInViewport()
  await last.press("Space")
  await expect(board.locator(".cb-actions")).toContainText("Selected scenes · 1")
  await last.press("Home")
  await expect(first).toBeFocused()
  await expect(first).toBeInViewport()
  await first.press("Space")
  await expect(board.locator(".cb-actions")).toContainText("Selected scenes · 2")
  await button(board, "Move selection").click()
  const form = page.getByRole("dialog", { name: /^Move selection/ })
  await expect(form).toBeVisible()
  await form.locator(".select__trigger").click()
  await page.getByRole("option", { name: "End of group" }).click()
  await choose(page, "Destination", "Aftermath")
  await button(form, "Move here").click()
  const proposal = trial(page)
  await expect(proposal.locator(".cb-title").first()).toHaveText("A Familiar Voice")
  await expect(proposal.locator(".cb-title").nth(7)).toHaveText("The Night Watch")
  await expect(proposal.locator(".cb-title").nth(8)).toHaveText("Sequence 51")
  await button(proposal, "Export scene cards").click()
  const file = page.waitForEvent("download")
  await button(page, "Export · 2").click()
  const doc = await readFile(await (await file).path(), "utf8")
  expect(doc).toContain("Sequence 51")
  expect(doc).toContain("Aftermath")
  expect(doc).not.toContain("Footsteps Below")
  await expect(page.getByRole("dialog", { name: "Export scene cards" })).toHaveCount(0)
  // Focus the wall, so Escape operates on the trial and not the export button's tooltip.
  await proposal.locator(".cb-main").first().click()
  await proposal.locator(".cb-main").first().press("Escape")
  await expect(page.getByText("Discard this order?")).toBeVisible()
  await button(page, "Confirm").click()
  await expect(proposal).toHaveCount(0)
  expect(await load(page, original.id)).toEqual(original)
})

test("block a stale apply after another editor changes scene wording", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const saved = await start(page)
  const board = desk(page)
  await board.locator(".cb-main").first().press("Alt+ArrowRight")
  await expect(trial(page).locator(".cb-title").first()).toHaveText("A Familiar Voice")
  const changed = structuredClone(saved)
  changed.scenes[0].synopsis = "An earlier storm arrives."
  const latest = await invoke(page, "save", { project: changed })
  await trial(page)
    .getByRole("button", { name: /Review order/ })
    .click()
  await button(page, "Apply to script").click()
  await expect(page.getByRole("dialog", { name: "Review order" }).getByRole("alert")).toContainText(
    "A newer revision exists",
  )
  expect(await load(page, saved.id)).toEqual(latest)
})

test("paginate a shared scene's incoming links from both the script and the wall", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  for (let n = 1; n <= 95; n++) {
    const scene = {
      ...makeScene("Entrance " + n),
      id: "entrance-" + n,
      choices: [makeChoice("watch", "Return")],
    }
    p.scenes.push(scene)
    p.outline!.push({ type: "scene", id: scene.id })
  }
  await enter(page, p)
  const incoming = page.locator(".inspector .incoming")
  await expect(incoming.locator(":scope > button")).toHaveCount(20)
  await button(incoming, "Incoming · 21–40").click()
  await expect(button(incoming, "Entrance 21")).toBeVisible()
  await tab(page, "Scene cards").click()
  const section = desk(page).locator(".cb-section").filter({ hasText: "Incoming choices" })
  await expect(section.locator(":scope > button")).toHaveCount(15)
  await button(section, "Incoming choices · 16–30").click()
  await section.getByRole("button", { name: /Entrance 26$/ }).click()
  await expect(desk(page).locator(".cb-inspector h2")).toHaveText("Entrance 26")
})
test("reject a stored order once its scene membership is out of date", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const original = await start(page)
  const board = desk(page)
  await button(board, "Try another order").click()
  await button(trial(page), "Save order").click()
  const form = page.getByRole("dialog", { name: "Save order" })
  await form.getByLabel("Name").fill("Baseline")
  await button(form, "Save").click()
  await expect(trial(page).locator(".cb-heading")).toContainText("Baseline")
  await button(trial(page), "Close").click()
  await button(board, "Add a scene").click()
  await page.getByRole("dialog").getByLabel("Title").fill("After the storm")
  await button(page, "Create scene").click()
  await expect.poll(async () => (await load(page, original.id)).scenes.length).toBe(9)
  await button(board, "Saved orders").click()
  await button(page, "Try this order · Baseline").click()
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Scenes or groups have changed")
  await expect(trial(page)).toHaveCount(0)
  expect((await load(page, original.id)).scenes[1].title).toBe("After the storm")
})
