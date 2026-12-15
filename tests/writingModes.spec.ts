import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

const script = (page: Page) => page.locator(".script-pane")
const suggestions = (page: Page) => page.getByRole("listbox", { name: "Writing suggestions" })
const option = (page: Page, name: string) => suggestions(page).getByRole("option", { name })

async function call(page: Page, action: "save" | "get", payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function prepare(page: Page) {
  const project = makeProject("Night shift", "First call")
  project.characters = [{ id: "mara", name: "Mara Vale", color: "#77acbf", description: "" }]
  const scene = project.scenes[0]
  scene.blocks = [makeBlock("action"), makeBlock("dialogue", "", "mara"), makeBlock("transition")]
  const saved = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  const [action, dialogue, transition] = scene.blocks.map((b) => script(page).locator("#b-" + b.id))
  const heading = script(page).locator("textarea.slug")
  await expect(action).toBeVisible()
  const read = async () => (await call(page, "get", { id: saved.id })).scenes[0]
  return { action, dialogue, transition, heading, title: saved.title, read }
}

async function mode(page: Page, name: string) {
  await button(page, "Settings").first().click()
  const settings = page.getByRole("dialog", { name: "Settings" })
  const picker = settings.getByRole("button", { name: /Writing suggestions/ })
  await picker.click()
  await page.getByRole("option", { name, exact: true }).click()
  await expect(picker).toContainText(name)
  await button(settings, "Close").click()
  await expect(settings).toBeHidden()
}

test("headings and transitions mode leaves prose alone until all script elements are enabled", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { action, dialogue, heading, transition, read } = await prepare(page)
  await mode(page, "Headings and transitions")
  await action.pressSequentially("Mar")
  // Wait for the normal autosave to pass the suggestion debounce while the input keeps focus.
  await expect.poll(async () => (await read()).blocks[0].text).toBe("Mar")
  await expect(action).toBeFocused()
  await expect(suggestions(page)).toHaveCount(0)
  await heading.pressSequentially("IN")
  await expect(option(page, "INT. ·")).toBeVisible()
  await heading.press("Escape")
  await transition.pressSequentially("CUT")
  await expect(option(page, "CUT TO:")).toBeVisible()
  await transition.press("Escape")
  await mode(page, "All script elements")
  await dialogue.pressSequentially("Mar")
  await expect(option(page, "Mara Vale")).toBeVisible()
})

test("on request only survives reload and Show suggestions targets the last focused field", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { title, heading, action, read } = await prepare(page)
  await mode(page, "On request only")
  await page.reload()
  await button(page, title).click()
  await action.pressSequentially("Mar")
  await expect.poll(async () => (await read()).blocks[0].text).toBe("Mar")
  await expect(action).toBeFocused()
  await expect(suggestions(page)).toHaveCount(0)
  await heading.pressSequentially("EX")
  await expect.poll(async () => (await read()).heading).toBe("EX")
  await expect(heading).toBeFocused()
  await expect(suggestions(page)).toHaveCount(0)
  await button(script(page), "Writing suggestions").click()
  await page.getByRole("menuitem", { name: "Show suggestions", exact: true }).click()
  await expect(option(page, "EXT. ·")).toBeVisible()
  await expect(heading).toBeFocused()
  await option(page, "EXT. ·").click()
  await expect(heading).toHaveValue("EXT. ")
  await expect(action).toHaveValue("Mar")
  await expect(suggestions(page)).toHaveCount(0)
})

test.describe("touch completion", () => {
  test.use({ hasTouch: true })

  test("a tap on a narrow screen inserts the suggestion and keeps the dialogue caret", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const { dialogue, read } = await prepare(page)
    await page.setViewportSize({ width: 390, height: 720 })
    await dialogue.tap()
    await page.keyboard.type("Call Mar")
    const person = option(page, "Mara Vale")
    await expect(person).toBeInViewport({ ratio: 1 })
    await person.tap()
    await expect(dialogue).toHaveValue("Call Mara Vale")
    await expect(dialogue).toBeFocused()
    await expect(suggestions(page)).toHaveCount(0)
    await page.keyboard.type(".")
    await expect(dialogue).toHaveValue("Call Mara Vale.")
    await expect
      .poll(async () => (await read()).blocks[1])
      .toMatchObject({
        kind: "dialogue",
        speaker: "mara",
        text: "Call Mara Vale.",
      })
  })
})
