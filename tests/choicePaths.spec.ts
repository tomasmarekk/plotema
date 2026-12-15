import { expect, type Page } from "@playwright/test"
import { makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1360, height: 860 },
})

const dialog = (page: Page) => page.getByRole("dialog", { name: "Edit choice", exact: true })
const report = (page: Page) => page.getByRole("dialog", { name: "Test choice", exact: true })
const label = "Board the train"
async function fixture(page: Page) {
  const { origin } = new URL(page.url())
  async function request(action: string, payload: object): Promise<Project> {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const p = makeProject("The last passenger", "Ticket office")
  p.variables = [
    { id: "tokens", kind: "number", name: "Tokens", description: "", min: 0, max: 5, initial: 0 },
  ]
  const first = p.scenes[0],
    gate = makeScene("Platform"),
    end = makeScene("Carriage")
  p.scenes.push(gate, end)
  first.choices = [
    {
      ...makeChoice(gate.id, "Buy a ticket", "paid"),
      id: "pay",
      logic: { mode: "all", tests: [], effects: [{ variable: "tokens", op: "add", value: 2 }] },
    },
    { ...makeChoice(gate.id, "Skip the queue"), id: "skip" },
    { ...makeChoice(gate.id, "Buy a pass", "paid"), id: "pass" },
  ]
  gate.choices = [
    {
      ...makeChoice(end.id, label, "", "paid"),
      id: "board",
      logic: { mode: "all", tests: [{ variable: "tokens", op: "ge", value: 2 }], effects: [] },
      prior: {
        mode: "any",
        tests: [
          { choice: "pay", taken: true },
          { choice: "pass", taken: true },
        ],
      },
    },
    makeChoice(end.id, "Wait for the next one"),
  ]
  const original = await request("save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await page.locator(".scene-link").filter({ hasText: gate.title }).click()
  await button(page.locator(".branch-list"), "Edit choice · " + label).click()
  await expect(dialog(page)).toBeVisible()
  return { original, current: () => request("get", { id: p.id }) }
}
const run = async (page: Page) => {
  await button(dialog(page), "Test choice").click()
  const form = report(page)
  await expect(form.locator(".cx-overview")).toBeVisible()
  return form
}

test("compare playable arrivals, trace previous choices, replay a lock and take an available branch without saving", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, current } = await fixture(page)
  const form = await run(page)
  const rows = form.locator(".cx-matrix tbody tr")
  await expect(form).toContainText("Depends on the path")
  await expect(rows).toHaveCount(5)
  await expect(rows.last()).toContainText("Tokens ≥ 2")
  await expect(rows.last().locator(".cx-value").first()).toContainText("Buy a ticket")
  await expect(rows.last().locator(".cx-value").last()).toContainText("Initial value")
  await expect(form.locator(".cx-column").first().locator(".cx-pick-label")).toHaveText("Available · 01")
  await form.getByRole("checkbox", { name: "Differences only" }).press("Space")
  await expect(rows).toHaveCount(4)
  await button(form, "Play · B").click()
  const player = form.locator(".player")
  await expect(player.locator("h1")).toHaveText("Platform")
  await expect(button(player, label)).toHaveCount(0)
  await expect(button(player, "Save as test")).toHaveCount(0)
  await button(player, "Back to comparison").click()
  await expect(rows).toHaveCount(4)
  await form
    .locator(".cx-column")
    .last()
    .getByRole("button", { name: /Path B/ })
    .click()
  await page.getByRole("option", { name: /Locked · 03/ }).click()
  await expect(form.locator(".cx-trail").last()).toContainText("Buy a pass")
  await expect(rows).toHaveCount(3)
  await button(form, "Play · A").click()
  await button(player, label).click()
  await expect(player.locator("h1")).toHaveText("Carriage")
  await expect(player.locator("h1")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(form.locator(".cx-pickers")).toBeVisible()
  await expect(button(form, "Play · A")).toBeFocused()
  await button(form, "Back to choice").click()
  await button(dialog(page), "Cancel").click()
  expect(await current()).toEqual(original)
})

test("a draft never changes the original, even after switching versions or leaving a rehearsal", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, current } = await fixture(page)
  const edit = dialog(page)
  await edit.getByLabel("Requires", { exact: true }).fill("not set")
  await expect(button(edit, "Test choice")).toBeDisabled()
  await edit.getByLabel("Requires", { exact: true }).fill("reserved")
  const form = await run(page)
  await expect(form).toContainText("Always locked")
  await expect(form.locator(".cx-impossible")).toHaveText("Never met")
  await form.getByRole("tab", { name: "Original" }).click()
  await expect(form).toContainText("Depends on the path")
  await form.getByRole("tab", { name: "Draft" }).click()
  await expect(form).toContainText("Always locked")
  for (const width of [1360, 820, 705, 600, 390, 320]) {
    await page.setViewportSize({ width, height: 820 })
    await expect
      .poll(() =>
        form.evaluate((el) =>
          Math.max(
            ...[
              el,
              ...el.querySelectorAll(
                ".modal__header,.modal__body,.cx-column,.table__scroll-container,.cx-trail",
              ),
            ].map((e) => e.scrollWidth - e.clientWidth),
          ),
        ),
      )
      .toBeLessThanOrEqual(1)
  }
  await button(form, "Play · A").click()
  await expect(form.locator(".player h1")).toHaveText("Platform")
  await button(form, "Back to comparison").click()
  await button(form, "Back to choice").click()
  await expect(edit.getByLabel("Requires", { exact: true })).toHaveValue("reserved")
  expect(await current()).toEqual(original)
  await button(edit, "Save").click()
  await expect(edit).toBeHidden()
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await current()).scenes[1].choices[0].condition).toBe("reserved")
})

test("preview a new destination through to its ending and cancel both changes", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { original, current } = await fixture(page)
  const edit = dialog(page)
  await edit.locator(".choice-destination button.button").last().click()
  await expect(button(edit, "Test choice")).toBeDisabled()
  await edit.getByLabel("Title", { exact: true }).fill("Private compartment")
  const form = await run(page)
  await expect(form.locator(".cx-summary")).toContainText("Private compartment")
  await button(form, "Play · A").click()
  await button(form.locator(".player"), label).click()
  await expect(form.locator(".player h1")).toHaveText("Private compartment")
  await button(form, "Back to comparison").click()
  await expect(button(form, "Play · A")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(form).toBeHidden()
  await expect(edit.getByLabel("Title", { exact: true })).toHaveValue("Private compartment")
  await button(edit, "Cancel").click()
  expect(await current()).toEqual(original)
})

test("detect a combination that is never met even when each rule is possible alone", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, current } = await fixture(page)
  const edit = dialog(page)
  await edit.getByLabel("Requires", { exact: true }).fill("!paid")
  const form = await run(page)
  await expect(form.locator(".cx-warning")).toContainText("No path meets all the requirements together.")
  await expect(form.locator(".cx-impossible")).toHaveCount(0)
  await button(form, "Back to choice").click()
  await button(edit, "Cancel").click()
  expect(await current()).toEqual(original)
})

test("a newly declared variable exists only during draft rehearsal and cancels with the edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, current } = await fixture(page)
  const edit = dialog(page)
  await button(edit, "Add condition").click()
  await edit.getByRole("button", { name: /Variable · Conditions 2$/ }).click()
  await page.getByRole("option", { name: "+ New variable", exact: true }).click()
  const create = page.getByRole("dialog").last()
  await create.getByLabel("Name", { exact: true }).fill("Provisional permit")
  await button(create, "Create").click()
  const form = await run(page)
  await expect(form.locator(".cx-matrix")).toContainText("Provisional permit")
  await form.getByRole("tab", { name: "Original" }).click()
  await expect(form.locator(".cx-overview")).toBeVisible()
  await button(form, "Play · A").click()
  await expect(form.locator(".player h1")).toHaveText("Platform")
  await expect(form.locator(".player")).not.toContainText("Provisional permit")
  await button(form, "Back to comparison").click()
  await form.getByRole("tab", { name: "Draft" }).click()
  await button(form, "Play · A").click()
  await expect(form.locator(".player")).toContainText("Provisional permit")
  await button(form, "Back to comparison").click()
  await button(form, "Back to choice").click()
  await button(edit, "Cancel").click()
  expect(await current()).toEqual(original)
})
