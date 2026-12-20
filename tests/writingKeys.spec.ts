import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1360, height: 860 },
})

const line = (page: Page, n: number) => page.locator(".manuscript .paragraph textarea").nth(n)
const keys = (page: Page) => page.getByRole("dialog", { name: "Writing keys", exact: true })
const speaker = (page: Page) => page.getByRole("textbox", { name: "Find a speaker by name, alias or ID" })

async function open(page: Page) {
  const project = makeProject("The telephone", "After midnight")
  project.characters = [
    { id: "r", name: "Ruth", description: "", color: "#a4baff" },
    { id: "j", name: "Joel", description: "", color: "#ebb988", profile: { aliases: "Officer" } },
  ]
  project.scenes[0].heading = "INT. KITCHEN - NIGHT"
  project.scenes[0].blocks = [
    makeBlock("action", "The phone rings."),
    { ...makeBlock("dialogue", "Wait. Stay there.", "r"), cueExtension: "(V.O.)", meta: { listener: "j" } },
    makeBlock("action"),
  ]
  const result = await page.request.post(new URL(page.url()).origin + "/api/call", {
    headers: { Origin: new URL(page.url()).origin },
    data: { username: users.editor.username, action: "save", payload: { project } },
  })
  expect(result.status()).toBe(200)
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(line(page, 0)).toHaveValue("The phone rings.")
  return project
}

async function settings(page: Page) {
  await button(page, "View").click()
  await page.getByRole("menuitem", { name: "Writing keys", exact: true }).click()
  await expect(keys(page)).toBeVisible()
}

test("screenplay keys split a speech around a direction and advance into the same voice", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await open(page)
  await settings(page)
  await button(keys(page), "Screenplay").click()
  await keys(page).getByRole("checkbox").press("Space")
  await button(keys(page), "Save").click()
  const speech = line(page, 1)
  await speech.focus()
  await speech.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(5, 5))
  await expect(page.locator(".wk-strip")).toContainText("Insert direction")
  await speech.press("Tab")
  await expect(speech).toHaveValue("Wait.")
  await expect(speech).toHaveId("b-" + p.scenes[0].blocks[1].id)
  const note = line(page, 2)
  await expect(note).toBeFocused()
  await note.pressSequentially("quietly")
  await note.press("Enter")
  const rest = line(page, 3)
  await expect(rest).toBeFocused()
  await expect(rest).toHaveValue(" Stay there.")
  await expect(page.locator(".manuscript .speaker").last()).toContainText("Ruth")
  await expect(page.locator(".manuscript .voice-extension").last()).toHaveText("(V.O.)")
  await rest.press("End")
  await rest.press("Enter")
  await expect(line(page, 4)).toBeFocused()
  await expect(line(page, 4)).toHaveAttribute("aria-label", "Action 5")
  await page.locator(".wk-strip button").click()
  await expect(button(keys(page), "Screenplay")).toHaveAttribute("aria-pressed", "true")
})

test("conversation keys leave no edit on Escape and accept a cast alias or a new character", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  await settings(page)
  await button(keys(page), "Conversation").click()
  await button(keys(page), "Save").click()
  const cue = line(page, 1)
  await cue.press("End")
  await cue.press("Enter")
  await expect(speaker(page)).toBeFocused()
  await expect(page.locator(".speaker-match").first()).toContainText("Joel")
  await speaker(page).press("Escape")
  await expect(cue).toBeFocused()
  await expect(page.locator(".manuscript .paragraph textarea")).toHaveCount(3)
  await expect(button(page, "Undo")).toBeDisabled()
  await cue.press("Enter")
  await expect(speaker(page)).toBeFocused()
  await speaker(page).pressSequentially("officer")
  await speaker(page).press("Enter")
  await expect(line(page, 2)).toBeFocused()
  await expect(button(page, "Choose speaker 3 · Joel")).toHaveText("Joel")
  await page.keyboard.type("Can you hear me?")
  await expect(line(page, 2)).toHaveValue("Can you hear me?")
  const blank = line(page, 3)
  const oldId = await blank.getAttribute("id")
  await blank.press("Tab")
  await expect(speaker(page)).toBeFocused()
  await speaker(page).pressSequentially("Esther")
  await speaker(page).press("Enter")
  const create = page.getByRole("dialog", { name: "New character" })
  await expect(create).toBeVisible()
  await button(create, "Save").click()
  await expect(button(page, "Choose speaker 4 · Esther")).toHaveText("Esther")
  await expect(blank).toHaveId(oldId!)
  await expect(blank).toBeFocused()
  await button(page, "Undo").click()
  await expect(blank).toHaveAttribute("aria-label", "Action 4")
  await blank.press("Tab")
  await expect(speaker(page)).toBeFocused()
  await expect(page.locator(".speaker-match")).toHaveCount(2)
})

test("fast keyboard input moves from action to cast search and back without losing letters", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  await settings(page)
  await button(keys(page), "Screenplay").click()
  await button(keys(page), "Save").click()
  await line(page, 1).press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("A bell rings.")
  await page.keyboard.press("Tab")
  await page.keyboard.type("officer")
  await page.keyboard.press("Enter")
  await page.keyboard.type("Coming in.")
  await expect(line(page, 1)).toHaveValue("Wait. Stay there.")
  await expect(line(page, 2)).toHaveValue("A bell rings.")
  await expect(button(page, "Choose speaker 4 · Joel")).toHaveText("Joel")
  await expect(line(page, 3)).toHaveValue("Coming in.")
})

test("custom rules survive reload, keep native Tab and show their current shortcuts", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  await settings(page)
  await button(keys(page), "Screenplay").click()
  await keys(page)
    .getByRole("button", { name: /Dialogue · Enter/ })
    .click()
  await page.getByRole("option", { name: "Same speaker", exact: true }).click()
  await keys(page)
    .getByRole("button", { name: /Action · Tab/ })
    .click()
  await page.getByRole("option", { name: "Move focus", exact: true }).click()
  await button(keys(page), "Save").click()
  await page.reload()
  await button(page, project.title).click()
  const action = line(page, 0)
  await action.press("End")
  await action.press("Tab")
  await expect(action).not.toBeFocused()
  await expect(page.locator(".manuscript .paragraph textarea")).toHaveCount(3)
  const first = line(page, 1)
  await first.press("End")
  await first.dispatchEvent("keydown", { key: "Enter", isComposing: true })
  await expect(page.locator(".manuscript .paragraph textarea")).toHaveCount(3)
  await first.press("Enter")
  await expect(line(page, 2)).toBeFocused()
  await expect(button(page, "Choose speaker 3 · Ruth (V.O.)")).toContainText("Ruth")
  await expect(button(page, "Choose speaker 3 · Ruth (V.O.)")).toContainText("(V.O.)")
  await button(page, "Keyboard shortcuts").click()
  await expect(page.locator(".shortcut-guide")).toContainText("Dialogue → Same speaker")
  await expect(page.locator(".shortcut-guide")).toContainText("Action → Move focus")
})
