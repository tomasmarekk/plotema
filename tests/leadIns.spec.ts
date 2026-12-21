import { expect, type Page } from "@playwright/test"
import { makeProject, makeScene, makeBlock, makeChoice, type Project } from "../src/model"
import { test, users, button } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1360, height: 850 },
})
function story() {
  const p = makeProject("The towpath", "Night shift")
  p.characters = [
    { id: "k", name: "Kit Hale", color: "#d0a479", description: "Keeper" },
    { id: "a", name: "Ari West", color: "#9dc0ef", description: "Passenger" },
    { id: "r", name: "Rae Lane", color: "#71bea6", description: "Dispatcher" },
  ]
  const [start] = p.scenes
  const cabin = makeScene("Ticket office"),
    bridge = makeScene("Footbridge"),
    passage = makeScene("Service tunnel"),
    end = makeScene("Signal house")
  p.scenes.push(cabin, bridge, passage, end)
  start.blocks = [makeBlock("action", "The night train leaves the platform.")]
  start.choices = [
    makeChoice(cabin.id, "Buy a ticket"),
    makeChoice(bridge.id, "Cross the tracks"),
    makeChoice(end.id, "Use the staff entrance", "", "staff"),
  ]
  cabin.blocks = [makeBlock("dialogue", "Do you still have the key?", "a")]
  cabin.choices = [makeChoice(passage.id, "Check the tunnel"), makeChoice(end.id, "Call the signal house")]
  bridge.blocks = [makeBlock("dialogue", "Is he travelling alone?", "r")]
  bridge.choices = [makeChoice(passage.id, "Walk down the steps")]
  passage.blocks = [makeBlock("action", "Footsteps echo against the tiled walls.")]
  passage.choices = [makeChoice(end.id, "Knock twice")]
  end.heading = "INT. SIGNAL HOUSE – NIGHT"
  end.blocks = [makeBlock("action", "A lamp comes on."), makeBlock("dialogue", "I thought you knew.", "k")]
  end.blocks[1].meta = { direction: "Under his breath" }
  return p
}
const desk = (page: Page) => page.getByRole("dialog", { name: "Scene lead-ins", exact: true })
async function setup(page: Page, p = story(), paged = false) {
  page.on("pageerror", (e) => {
    throw e
  })
  const origin = new URL(page.url()).origin
  async function call(action: string, payload: object): Promise<Project> {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  if (paged) p.outline = p.scenes.map(({ id }) => ({ type: "scene", id }))
  const before = await call("save", { project: p })
  const notes = paged ? growCastProject(before) : []
  if (paged) await call("expandScript", { id: p.id, revision: 1, project: before })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  if (paged) await button(page, "Scene lead-ins").click()
  else {
    await expect(page.locator(".scene-title")).toHaveText(p.scenes[0].title)
    await button(page, "Tools").click()
    await page.getByRole("menuitem", { name: "Scene lead-ins", exact: true }).click()
  }
  const root = desk(page)
  await expect(root.locator(".li-start")).toContainText("Story opening")
  return { root, before, call, notes, read: () => call("get", { id: p.id }) }
}
async function choose(page: Page, name = "Signal house") {
  const picker = desk(page).getByRole("combobox", { name: "Destination", exact: true })
  await picker.fill(name)
  await page.locator(".ke-popup").getByRole("option", { name: new RegExp(name) }).click()
  await expect(desk(page).locator(".li-opening")).toContainText(name)
}

test("compare two cues through a silent join and write the exact selected path", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { root, before, read } = await setup(page)
  await choose(page)
  const list = root.locator(".li-option")
  await expect(list).toHaveCount(3)
  await expect(list.first()).toContainText("Call the signal house")
  await list.nth(1).click()
  await button(root, "Pin for comparison").click()
  const sides = root.locator(".li-approach")
  await expect(sides).toHaveCount(2)
  await expect(sides.first()).toContainText("Do you still have the key?")
  await expect(sides.last()).toContainText("Is he travelling alone?")
  for (const side of [sides.first(), sides.last()]) {
    await expect(side).toContainText("Footsteps echo")
    await expect(side).toContainText("Knock twice")
  }
  await expect(root.locator(".li-opening")).toContainText("Under his breath")
  await expect(root.locator(".li-hint")).toBeInViewport()
  await button(sides.last(), "View path · 3").click()
  await expect(sides.last()).toContainText("Cross the tracks")
  await expect(sides.first()).not.toContainText("Buy a ticket")
  await root.locator(".li-filter svg").first().click()
  const input = root.getByRole("textbox", { name: "Speaker, dialogue or choice" })
  await expect(input).toBeFocused()
  await input.fill("WEST")
  await expect(list).toHaveCount(2)
  await input.press("Escape")
  await expect(list).toHaveCount(3)
  await input.fill("Steps")
  await expect(list).toHaveCount(1)
  await expect(sides.last()).toContainText("Is he travelling alone?")
  await button(root, "Edit path in script").click()
  await expect(root).toBeHidden()
  await expect(page.locator(".flow-bar .flow-index")).toHaveText("4 / 4")
  await expect(page.locator("#b-" + before.scenes[4].blocks[1].id)).toBeVisible()
  await page.locator("#b-" + before.scenes[4].blocks[1].id).press("Alt+PageUp")
  await expect(page.locator(".flow-bar .flow-index")).toHaveText("3 / 4")
  await page.locator("#b-" + before.scenes[3].blocks[0].id).press("Alt+PageUp")
  await expect(page.locator(".flow-bar .flow-index")).toHaveText("2 / 4")
  await expect(page.locator("#b-" + before.scenes[2].blocks[0].id)).toHaveValue("Is he travelling alone?")
  expect(await read()).toEqual(before)
})

test("unconfirmed links never offer playback and open the choice at its source", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { root, before, read } = await setup(page)
  await choose(page)
  await root.getByRole("tab", { name: /Unconfirmed/ }).click()
  await expect(root.locator(".li-option")).toHaveCount(1)
  await expect(root.locator(".li-unconfirmed")).toContainText("Use the staff entrance")
  await expect(button(root, "Play to here")).toHaveCount(0)
  await expect(button(root, "Edit path in script")).toHaveCount(0)
  await button(root, "Edit choice").click()
  await expect(root).toBeHidden()
  await expect
    .poll(async () =>
      page
        .getByRole("dialog")
        .last()
        .locator("input,textarea")
        .evaluateAll((nodes) => nodes.map((e) => (e as HTMLInputElement).value)),
    )
    .toContain("Use the staff entrance")
  expect(await read()).toEqual(before)
})

test("a selected lead-in can create a reply variant without rerouting the other entrance", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { root, before, read } = await setup(page)
  await choose(page)
  await expect(root.locator(".li-option").first()).toHaveAttribute("aria-current", "true")
  await button(root, "Create reply variant").click()
  const form = page.getByRole("dialog", { name: "Create reply variant", exact: true })
  await expect(form.locator(".ip-incoming")).toContainText("Knock twice")
  await form.getByLabel("Title", { exact: true }).fill("Private call")
  await form.getByLabel("02 · Kit Hale", { exact: true }).fill("Keep the key.")
  await button(form, "Create variant").click()
  await expect(form).toBeHidden()
  const after = await read()
  const original = before.scenes[4]
  const next = after.scenes.find((s) => s.title === "Private call")!
  expect(next.blocks[1].text).toBe("Keep the key.")
  expect(after.scenes.find((s) => s.id === original.id)).toEqual(original)
  expect(after.scenes.find((s) => s.id === before.scenes[1].id)!.choices[1].target).toBe(next.id)
  expect(after.scenes.find((s) => s.id === before.scenes[3].id)!.choices[0].target).toBe(original.id)
  expect(after.revision).toBe(before.revision + 1)
})

test("the opening, compact scene list and a return visit play through the correct choice", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const draft = story()
  draft.scenes[4].choices.push(makeChoice(draft.scenes[0].id, "Go back"))
  const { root, before, read } = await setup(page, draft)
  await expect(root.locator(".li-option")).toHaveCount(2)
  await page.setViewportSize({ width: 320, height: 740 })
  await expect(root.locator(".li-details")).toBeHidden()
  await expect.poll(() => root.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await root.locator(".li-option").last().click()
  await expect(root.locator(".li-approach")).toContainText("Go back")
  await expect(root.locator(".li-block").first()).toContainText("I thought you knew.")
  await button(root, "Scene lead-ins").click()
  await expect(root.locator(".li-option").last()).toHaveAttribute("aria-current", "true")
  await root.locator(".li-option").last().click()
  await button(root, "Play to here").click()
  await expect(page.locator(".player h1")).toHaveText("Night shift")
  await expect(button(page.locator(".player"), "Buy a ticket")).toBeVisible()
  expect(await read()).toEqual(before)
})

test("arrow navigation and filters reach the last direct prompt in a large list", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const draft = story()
  draft.scenes[0].choices = Array.from({ length: 51 }, (_, i) =>
    makeChoice(draft.scenes[4].id, "Door " + (i + 1)),
  )
  const { root, before, read } = await setup(page, draft)
  await choose(page)
  const list = root.locator(".li-option")
  await expect(list).toHaveCount(24)
  await list.last().press("ArrowDown")
  await expect(list.first()).toBeFocused()
  await expect(list.first()).toContainText("Door 25")
  await root.locator(".li-filter input").fill("Door 51")
  await expect(list).toHaveCount(1)
  await expect(root.locator(".li-approach")).toContainText("Door 51")
  await expect(root.locator(".li-approach")).toContainText("No earlier dialogue")
  await root.locator(".li-opening .li-block").last().click()
  await expect(page.locator("#b-" + before.scenes[4].blocks[1].id)).toBeFocused()
  expect(await read()).toEqual(before)
})

test("rehearse both replies after a silent join, then apply and undo as one edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { root, before, read } = await setup(page)
  await choose(page)
  await root.locator(".li-option").nth(1).click()
  await button(root, "Pin for comparison").click()
  await expect(button(root, "Vary shared reply")).toBeVisible()
  await button(root, "Separate replies").click()
  const form = page.getByRole("dialog", { name: "Separate replies", exact: true })
  await expect(form.locator(".bf-paths")).toContainText("Walk down the steps")
  await expect(form.locator(".bf-paths")).toContainText("Check the tunnel")
  await form.getByLabel("Title", { exact: true }).fill("A passenger alone")
  await form.getByLabel("02 · Kit Hale", { exact: true }).fill("No. There are two of them.")
  await form.locator(".bf-via input").fill("Tunnel from the tracks")
  await button(form, "Preview both paths").click()
  const review = page.getByRole("dialog", { name: "Preview both paths", exact: true })
  await expect(review.locator(".bf-cue").first()).toContainText("Do you still have the key?")
  await expect(review.locator(".bf-cue").last()).toContainText("Is he travelling alone?")
  await expect(review.locator(".bf-turns").last()).toContainText("Tunnel from the tracks")
  await expect(review.locator(".bf-answer").last()).toContainText("Under his breath")
  await expect(review.locator(".bf-reads section").first()).toContainText("I thought you knew.")
  await expect(review.locator(".bf-reads section").last()).toContainText("No. There are two of them.")
  expect(await read()).toEqual(before)
  for (const [name, scene, reply] of [
    ["Play pinned path", "Signal house", "I thought you knew."],
    ["Play new path", "A passenger alone", "No. There are two of them."],
  ]) {
    await button(review, name).click()
    await expect(review.locator(".player h1")).toHaveText(scene)
    await expect(review.locator(".player")).toContainText(reply)
    await button(review, "Back to comparison").click()
  }
  await button(review, "Back").click()
  await button(form, "Create variant").click()
  await expect(form).toBeHidden()
  await expect(page.locator(".scene-title")).toHaveText("A passenger alone")
  const next = await read()
  expect(next.scenes).toHaveLength(7)
  const transition = next.scenes.find((s) => s.title === "Tunnel from the tracks")!
  const reply = next.scenes.find((s) => s.title === "A passenger alone")!
  expect(next.scenes[2].choices[0].target).toBe(transition.id)
  expect(transition.choices[0].target).toBe(reply.id)
  expect(transition.choices[0].id).not.toEqual(before.scenes[3].choices[0].id)
  expect(reply.blocks[1].text).toBe("No. There are two of them.")
  for (const i of [0, 1, 3, 4])
    expect(next.scenes.find((s) => s.id === before.scenes[i].id)).toEqual(before.scenes[i])
  expect(next.revision).toBe(before.revision + 1)
  await button(page, "Undo").click()
  await expect.poll(async () => (await read()).revision).toBe(before.revision + 2)
  expect((await read()).scenes).toEqual(before.scenes)
  await button(page, "Redo").click()
  await expect.poll(async () => (await read()).revision).toBe(before.revision + 3)
  expect((await read()).scenes).toEqual(next.scenes)
})

test("the only final choice can be split at an earlier entrance and cancelled", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const draft = story()
  draft.scenes[0].choices.pop()
  draft.scenes[1].choices.pop()
  const { root, before, read } = await setup(page, draft)
  await choose(page)
  await expect(root.locator(".li-option")).toHaveCount(2)
  await button(root, "Pin for comparison").click()
  await page.setViewportSize({ width: 390, height: 730 })
  await expect
    .poll(() =>
      root.evaluate((dialog) => {
        const top = dialog.querySelector(".li-target")!.getBoundingClientRect().top
        return dialog.querySelector(".li-close")!.getBoundingClientRect().bottom <= top
      }),
    )
    .toBe(true)
  await root.locator(".li-option").last().click()
  await expect(button(root, "Vary shared reply")).toHaveCount(0)
  await button(root, "Separate replies").click()
  const form = page.getByRole("dialog", { name: "Separate replies", exact: true })
  await expect(form.locator(".bf-via input")).toBeVisible()
  expect(await form.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await button(form, "Cancel").click()
  await expect(form).toBeHidden()
  expect(await read()).toEqual(before)
})

test("paged lead-ins load only the arrival cues and separate shared replies after growth", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(100000)
  await signIn(page, "editor")
  const draft = story()
  draft.scenes[3].choices.push(makeChoice(draft.scenes[0].id, "Run back to the station"))
  draft.scenes[3].notes = "Private tunnel location"
  draft.scenes[1].choices[1].prior = {
    mode: "all", tests: [{ choice: draft.scenes[3].choices[1].id, taken: false }],
  }
  const { root, before, call, notes } = await setup(page, draft, true)
  const { id } = before
  const actions: string[] = []
  const attempts: object[] = []
  const cues: number[][] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "scriptLeadCues") cues.push(payload.positions)
    if (action === "applyScriptRoute") {
      attempts.push(payload)
      if (attempts.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const result = page.waitForResponse((response) =>
    response.url().endsWith("/api/call") && response.request().postDataJSON().action === "scriptLeadIns")
  await choose(page)
  const labels = await (await result).text()
  expect(labels).not.toContain("Private tunnel location")
  expect(labels).not.toContain("Passing place 500")
  expect(labels).not.toContain("Is he travelling alone?")
  expect(cues).toEqual([[1, 2, 3, 4]])
  await root.locator(".li-option").nth(1).click()
  await button(root, "Pin for comparison").click()
  await expect(root.locator(".li-approach").first()).toContainText("Do you still have the key?")
  await expect(root.locator(".li-approach").last()).toContainText("Is he travelling alone?")
  await expect(root.locator(".li-opening")).toContainText("Under his breath")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-lead.png", animations:"disabled"})
  await button(root, "Separate replies").click()
  const form = page.getByRole("dialog", { name: "Separate replies", exact: true })
  await expect(form.locator(".rv-links")).toContainText("Call the signal house")
  await form.getByLabel("Title", { exact: true }).fill("A passenger alone")
  await form.getByLabel("02 · Kit Hale", { exact: true }).fill("No. There are two of them.")
  await form.locator(".bf-via input").fill("Tunnel from the tracks")
  await button(form, "Preview both paths").click()
  const review = page.getByRole("dialog", { name: "Preview both paths", exact: true })
  await expect(review.locator(".bf-cue").first()).toContainText("Do you still have the key?")
  await expect(review.locator(".bf-cue").last()).toContainText("Is he travelling alone?")
  await expect(review.locator(".bf-reads section").last()).toContainText("No. There are two of them.")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-fork.png", animations:"disabled"})
  const player = page.locator(".script-playback")
  for (const [name, scene, reply] of [
    ["Play pinned path", "Signal house", "I thought you knew."],
    ["Play new path", "A passenger alone", "No. There are two of them."],
  ]) {
    await button(review, name).click()
    await expect(player.locator("header strong")).toHaveText(scene)
    await expect(player).toContainText(reply)
    await button(player, "Back to comparison").click()
  }
  await button(review, "Back").click()
  expect(attempts).toEqual([])
  await button(form, "Create variant").click()
  await expect(form).toHaveCount(0)
  await expect(page.locator(".pg-scroll")).toContainText("No. There are two of them.")
  expect(attempts).toHaveLength(2)
  expect(attempts[0]).toEqual(attempts[1])
  const bar = page.locator(".pg-wording")
  await expect(bar).toContainText("Separate replies")
  await button(bar, "Undo").click()
  await button(bar, "Redo").click()
  await expect(button(bar, "Undo")).toBeEnabled()
  for (const action of ["get", "save", "compactScript", "copyScript", "sceneInsertApply", "sceneLeadIns"])
    expect(actions).not.toContain(action)
  await call("saveScriptCards", { id, revision: 5, notes })
  const restored = await call("compactScript", { id, revision: 6 })
  expect(restored.id).toBe(id)
  const [, cabin, bridge, tunnel, copy, reply, original] = restored.scenes
  expect(cabin).toEqual(before.scenes[1])
  expect(tunnel).toEqual(before.scenes[3])
  expect(original).toEqual(before.scenes[4])
  expect(bridge.choices[0].target).toEqual(copy.id)
  expect(copy.title).toEqual("Tunnel from the tracks")
  expect(copy.choices[0].target).toEqual(reply.id)
  expect(copy.choices[1].target).toEqual(before.scenes[0].id)
  expect(reply.blocks[1].text).toBe("No. There are two of them.")
})

test("paged lead-ins play and write the chosen visits in story order", async ({ page, signIn }) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { root } = await setup(page, story(), true)
  await choose(page)
  await root.locator(".li-option").nth(2).click()
  await button(root, "Play to here").click()
  const player = page.locator(".script-playback")
  await expect(player.locator("header strong")).toHaveText("Signal house")
  await button(player, "Undo").click()
  await expect(player.locator("header strong")).toHaveText("Service tunnel")
  await button(player, "Undo").click()
  await expect(player.locator("header strong")).toHaveText("Footbridge")
  await button(player, "Back").click()
  await button(page, "Scene lead-ins").click()
  await choose(page)
  await root.locator(".li-option").nth(1).click()
  await button(root, "Edit path in script").click()
  const writer = page.getByRole("dialog", { name: "Edit scene", exact: true })
  const bar = writer.locator(".sw-schedule")
  await expect(bar).toContainText("4 / 4")
  await expect(writer.locator(".sw-head")).toContainText("Signal house")
  await button(bar, "Previous scene").click()
  await expect(writer.locator(".sw-head")).toContainText("Service tunnel")
  await button(bar, "Previous scene").click()
  await expect(writer.locator(".sw-head")).toContainText("Ticket office")
  const line = writer.getByLabel("Dialogue 1", { exact: true })
  await line.fill("Did you bring the key?")
  await line.press("Alt+PageDown")
  await button(page.getByRole("dialog", { name: "Unsaved changes" }), "Save changes").click()
  await expect(bar).toContainText("3 / 4")
  await button(bar, "Previous scene").click()
  await expect(line).toHaveValue("Did you bring the key?")
  await button(writer, "Read script").click()
  await expect(writer).toHaveCount(0)
  await button(page, "Scene lead-ins").click()
  await choose(page)
  await expect(root.locator(".li-option").nth(1)).toContainText("Did you bring the key?")
  await root.locator(".li-option").nth(1).click()
  await root.locator(".li-approach .li-block").filter({ hasText: "Did you bring the key?" }).click()
  await expect(line).toHaveValue("Did you bring the key?")
  await expect(bar).toHaveCount(0)
})
