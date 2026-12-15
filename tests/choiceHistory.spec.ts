import { expect, type Locator, type Page } from "@playwright/test"
import { makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1360, height: 860 },
})

const ask = "Ask about the wreck"
const follow = "Ask about the cargo"
const leave = "Leave the office"
const back = "Back to the office"

async function setup(page: Page, dependent = false) {
  const { origin } = new URL(page.url())
  async function request(action: "save" | "get", payload: object): Promise<Project> {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const project = makeProject("Pilot station", "Harbour office")
  const [office] = project.scenes
  const story = makeScene("The captain's reply")
  const ending = makeScene("Departures")
  project.scenes.push(story, ending)
  project.variables = [
    { id: "trust", name: "Trust", description: "", kind: "number", min: 0, max: 10, initial: 1 },
  ]
  office.choices = [
    {
      ...makeChoice(story.id, ask, "asked"),
      id: "wreck",
      logic: { mode: "all", tests: [{ variable: "trust", op: "ge", value: 1 }], effects: [] },
    },
    { ...makeChoice(ending.id, follow), id: "cargo" },
    { ...makeChoice(ending.id, leave), id: "exit" },
  ]
  if (dependent) office.choices[1].prior = { mode: "all", tests: [{ choice: "wreck", taken: false }] }
  story.choices = [{ ...makeChoice(office.id, back), id: "return" }]
  const original = await request("save", { project })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  const branches = page.locator(".branch-list")
  await expect(branches).toContainText(ask)
  const choices = async () => (await request("get", { id: original.id })).scenes[0].choices
  const edit = async (label: string) => {
    await button(branches, "Edit choice · " + label).click()
    return page.getByRole("dialog", { name: "Edit choice", exact: true })
  }
  return { edit, choices, original: original.scenes[0].choices }
}

async function submit(page: Page, form: Locator, action = "Save") {
  await button(form, action).click()
  await expect(form).toHaveCount(0)
  await page.keyboard.press("Control+s")
}

test("a map node explains a prerequisite by scene and prompt", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await setup(page, true)
  await page.getByRole("tab", { name: "Story map", exact: true }).first().click()
  const choice = page.locator(".graph-choice").filter({ hasText: follow }).first()
  await expect(choice).toHaveAccessibleName(/Harbour office · Ask about the wreck/)
})

test("ask once, return to the hub and unlock a follow-up while preserving the flag and variable rules", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { edit, choices, original } = await setup(page)
  const first = await edit(ask)
  const once = first.getByRole("checkbox", { name: "Use once per playthrough" })
  await once.press("Space")
  await expect(once).toBeChecked()
  await submit(page, first)
  await expect.poll(async () => (await choices())[0]).toEqual({ ...original[0], once: true })

  const form = await edit(follow)
  const add = button(form, "Add previous choice")
  const search = form.getByRole("textbox", { name: "Find a choice by scene, label or ID" })
  await add.click()
  await search.fill("cargo")
  await expect(form.locator(".hc-result")).toHaveCount(0)
  await search.fill("wreck")
  await search.press("Enter")
  await expect(form.locator(".hc-row")).toContainText(ask)
  await add.click()
  await search.fill("wreck")
  await expect(form.locator(".hc-result")).toHaveCount(0)
  await search.fill("office departures")
  await form.locator(".hc-result").filter({ hasText: leave }).click()
  await form.getByRole("button", { name: /^Taken Previous choices 2/ }).click()
  await page.getByRole("option", { name: "Not yet taken", exact: true }).click()
  await submit(page, form)
  const expected = {
    mode: "all",
    tests: [
      { choice: "wreck", taken: true },
      { choice: "exit", taken: false },
    ],
  }
  await expect.poll(async () => (await choices())[1]).toEqual({ ...original[1], prior: expected })

  await button(page, "Play").click()
  const player = page.locator(".player .manuscript")
  await expect(button(player, ask)).toBeVisible()
  await expect(button(player, follow)).toHaveCount(0)
  await button(player, ask).click()
  await button(player, back).click()
  await expect(button(player, follow)).toBeVisible()
  await expect(button(player, ask)).toHaveCount(0)
  await expect(button(player, leave)).toBeVisible()
})

test("protect a referenced choice until the condition is removed and undo the edits independently", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { edit, choices, original } = await setup(page, true)
  const protectedForm = await edit(ask)
  await expect(button(protectedForm, "Delete")).toBeDisabled()
  await expect(protectedForm).toContainText("Other choices depend on this choice.")
  await button(protectedForm, "Used by").click()
  await expect(protectedForm.locator(".hc-protected")).toContainText(follow)
  await button(protectedForm, "Cancel").click()

  const conditions = await edit(follow)
  await button(conditions, "Add previous choice").click()
  await conditions.getByRole("textbox", { name: "Find a choice by scene, label or ID" }).fill("captain")
  await conditions.locator(".hc-result").filter({ hasText: back }).click()
  await conditions.getByRole("button", { name: /Match conditions · Previous choices$/ }).click()
  await page.getByRole("option", { name: "Any of these", exact: true }).click()
  await submit(page, conditions)
  const prior = {
    mode: "any",
    tests: [
      { choice: "wreck", taken: false },
      { choice: "return", taken: true },
    ],
  }
  await expect.poll(async () => (await choices())[1].prior).toEqual(prior)

  const remove = await edit(follow)
  await button(remove, "Delete · Previous choices 1 · " + ask).click()
  await submit(page, remove)
  const after = { ...original[1], prior: { ...prior, tests: prior.tests.slice(1) } }
  await expect.poll(choices).toEqual([original[0], after, original[2]])
  await submit(page, await edit(ask), "Delete")
  await expect.poll(choices).toEqual([after, original[2]])

  for (const cargo of [after, { ...original[1], prior }, original[1]]) {
    await page.keyboard.press("Control+z")
    await page.keyboard.press("Control+s")
    await expect.poll(choices).toEqual([original[0], cargo, original[2]])
  }
})
