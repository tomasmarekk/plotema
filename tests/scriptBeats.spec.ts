import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeProject, type Project } from "../src/model"
import { example } from "../src/example"

test.use({
  managed: true,
  locale: "de-DE",
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})

async function request(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}
const recognition = "Recognition · A debt between siblings"
const fare = "The bus fare · A debt between siblings"
const ledger = (page: Page) => page.getByRole("dialog", { name: "Story beats", exact: true })
const modal = (page: Page, title: string) => page.getByRole("dialog", { name: title, exact: true })
const script = (page: Page) => page.locator(".script-pane")

async function open(page: Page, project = example()) {
  const original = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await expect(script(page)).toBeVisible()
  return { original, read: () => request(page, "get", { id: original.id }) }
}
async function at(page: Page, where: number | string) {
  const name =
    typeof where === "number" ? "More actions " + where : where ? "More actions · " + where : "Scene options"
  await button(script(page), name).click()
  await page.getByRole("menuitem", { name: "Story beats", exact: true }).click()
  await expect(ledger(page)).toBeVisible()
}
async function leave(page: Page) {
  await button(ledger(page), "Close").click()
  await expect(ledger(page)).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
}
async function undo(page: Page) {
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
}
test("the paragraph shortcut returns to the selected words after linking a beat", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await open(page)
  const block = original.scenes[0].blocks[4]
  const line = page.locator("#b-" + block.id)
  await line.focus()
  await line.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 3))
  await page.keyboard.press("Control+Shift+Enter")
  const d = ledger(page)
  await expect(d.locator(".beat-at-point")).toContainText("Line 5 · Mara Vale")
  await button(d, "Link here · " + recognition).click()
  await expect(d.locator(".beat-at-linked")).toContainText("Recognition")
  await page.keyboard.press("Escape")
  await expect(line).toBeFocused()
  expect(await line.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([
    1, 3,
  ])
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await read()).storylines![2].beats[0].anchor)
    .toEqual({ kind: "line", id: block.id })
  expect((await read()).scenes).toEqual(original.scenes)
})

test("a paragraph links to an existing beat and its setup editor without leaving the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = example()
  data.storylines![0].beats[0].anchor = { kind: "line", id: data.scenes[0].blocks[2].id }
  const { original, read } = await open(page, data)
  const d = ledger(page)
  await at(page, 5)
  await expect(d.locator(".beat-at-point")).toContainText("Line 5 · Mara Vale")
  await expect(d.locator(".beat-at-row").first()).toContainText("Recognition")
  await button(d, "Link here · " + recognition).click()
  await expect(d.locator(".beat-at-linked")).toContainText("Recognition")
  await button(d, "Add setups · " + recognition).click()
  const setup = modal(page, "Setups and payoff")
  await setup.getByText("Break the silence", { exact: true }).click()
  await expect(setup).toContainText("Every path that reaches this payoff has enough setup.")
  await button(setup, "Save").click()
  await expect(d).toContainText("Setups · The distress call · Break the silence")
  await leave(page)
  const line = original.scenes[0].blocks[4]
  const beat = async () => (await read()).storylines![2].beats[0]
  await expect.poll(beat).toMatchObject({
    anchor: { kind: "line", id: line.id },
    payoff: { setups: ["signal-a"], origins: { "signal-a": "signal" } },
  })
  await expect(script(page).locator(".paragraph").nth(4).locator(".lineno")).toHaveAttribute(
    "title",
    recognition,
  )
  await button(page.locator(".inspector"), "Show in script · " + recognition).click()
  await expect(page.locator("#b-" + line.id)).toBeFocused()
  await expect(page.getByRole("tab", { name: "Script", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await button(script(page), "Story beats · Line 5").click()
  await button(d, "Edit beat · " + recognition).click()
  const edit = modal(page, "Edit beat")
  await edit.getByRole("textbox", { name: /^Title/ }).fill("She knows the voice")
  await button(edit, "Save").click()
  await expect(d).toContainText("She knows the voice")
  await leave(page)
  await expect.poll(async () => (await beat()).title).toBe("She knows the voice")
  expect((await read()).scenes).toEqual(original.scenes)
})

test("move a setup to a choice only after confirmation, switch to the whole scene and undo each change", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await open(page)
  const d = ledger(page)
  const current = async () => (await read()).storylines![2].beats[1]
  await at(page, "Answer the call")
  await expect(d).toContainText("Only counts when the reader takes this choice.")
  await d.getByRole("textbox").fill("bus fare")
  await expect(d.locator(".beat-at-row")).toHaveCount(1)
  await button(d, "Move here · " + fare).click()
  const confirm = modal(page, "Move beat")
  await expect(confirm).toContainText("A Familiar Voice")
  await expect(confirm).toContainText("Answer the call")
  await expect(confirm).toContainText("Sets up · A parting gift")
  await button(confirm, "Cancel").click()
  expect(await read()).toEqual(original)
  await button(d, "Move here · " + fare).click()
  await button(confirm, "Move here").click()
  await expect(d.locator(".beat-at-linked")).toContainText("The bus fare")
  await leave(page)
  const placed = {
    ...original.storylines![2].beats[1],
    sceneId: "watch",
    anchor: { kind: "choice", id: original.scenes[0].choices[0].id },
  }
  await expect.poll(current).toEqual(placed)
  await button(page.locator(".inspector"), "Show in script · " + fare).click()
  await expect(button(script(page), "Edit branch in place · Answer the call")).toBeFocused()
  await at(page, "Answer the call")
  await button(d, "Use whole scene · " + fare).click()
  await button(modal(page, "Use whole scene"), "Use whole scene").click()
  await expect(button(d, "Link here · " + fare)).toBeVisible()
  await leave(page)
  await expect.poll(current).toEqual({ ...original.storylines![2].beats[1], sceneId: "watch" })
  await undo(page)
  await expect.poll(current).toEqual(placed)
  await undo(page)
  await expect.poll(async () => (await read()).storylines).toEqual(original.storylines)
  expect((await read()).scenes).toEqual(original.scenes)
})

test("create a storyline and its first beat as one undoable edit from an empty project", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = makeProject("Open water", "Harbor")
  const { original, read } = await open(page, data)
  await at(page, "")
  const d = ledger(page)
  const add = modal(page, "Add beat")
  await button(d, "Add beat").click()
  await add.getByRole("textbox", { name: /^Title/ }).fill("Arrival")
  await expect(button(add, "Create")).toBeDisabled()
  await add.getByRole("textbox", { name: /^Storyline title/ }).fill("Returning")
  await button(add, "Cancel").click()
  await expect(d).toBeVisible()
  expect(await read()).toEqual(original)
  await button(d, "Add beat").click()
  await add.getByRole("textbox", { name: /^Storyline title/ }).fill("The rendezvous")
  await add.getByRole("textbox", { name: /^Title/ }).fill("Fog at dawn")
  await button(add, "Create").click()
  await expect(d.locator(".beat-at-linked")).toContainText("Fog at dawn")
  await leave(page)
  const next = await read()
  expect(next.revision).toBe(original.revision + 1)
  expect(next.storylines).toHaveLength(1)
  expect(next.storylines![0]).toMatchObject({
    title: "The rendezvous",
    beats: [{ title: "Fog at dawn", sceneId: original.scenes[0].id }],
  })
  await undo(page)
  await expect.poll(async () => (await read()).storylines ?? []).toEqual([])
})

test("choose another storyline without losing a title and add a second beat to an exit on a narrow screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await open(page)
  const d = ledger(page)
  await page.setViewportSize({ width: 390, height: 790 })
  await at(page, "Check the logbook")
  await button(d, "Filter beats").click()
  await page.getByRole("menuitem", { name: "The missing name", exact: true }).click()
  await expect(d.locator(".beat-at-row")).toHaveCount(3)
  await button(d, "Add beat").click()
  const add = modal(page, "Add beat")
  const field = add.getByRole("textbox", { name: /^Title/ })
  const owner = add.getByRole("combobox", { name: "Storyline" })
  await expect(button(add, "Show suggestions Storyline")).toBeAttached()
  await expect(button(add, "Decrease Position")).toBeAttached()
  await expect(owner).toHaveValue("The missing name")
  await field.fill("A promise in ink")
  await owner.fill("siblings")
  await page.getByRole("option", { name: /A debt between siblings/ }).click()
  await expect(field).toHaveValue("A promise in ink")
  await expect(add.getByRole("textbox", { name: "Position" })).toHaveValue("5")
  await button(add, "Create").click()
  await expect(d).toContainText("A promise in ink")
  await button(d, "Link existing beat").click()
  await button(d, "Link here · " + recognition).click()
  await expect(d.locator(".beat-at-linked")).toHaveCount(2)
  await page.setViewportSize({ width: 320, height: 680 })
  expect(await d.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
  await leave(page)
  const next = await read()
  const beats = next.storylines![2].beats
  expect(beats).toHaveLength(5)
  for (const beat of [beats[0], beats[4]])
    expect(beat.anchor).toEqual({ kind: "choice", id: original.scenes[0].choices[1].id })
  expect(next.scenes).toEqual(original.scenes)
})
