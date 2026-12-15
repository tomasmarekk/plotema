import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeBlock, makeProject, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 940 },
})
const first = "Do you have the new code?"
const second = "Three short, then two long."
const third = "We are running late."
const desk = (page: Page) => page.getByRole("dialog", { name: "Reactive dialogue", exact: true })
const top = (page: Page) => page.getByRole("dialog").last()

async function request(page: Page, action: "save" | "get", payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}
async function start(page: Page) {
  page.setDefaultTimeout(5800)
  page.on("pageerror", (err) => {
    throw err
  })
  const project = makeProject("The relay", "Observation deck")
  project.characters = ["Hugo", "Zara"].map((name, i) => ({
    name,
    id: "person" + i,
    color: "#78b2a1",
    description: "",
  }))
  project.scenes[0].blocks = [first, second, third].map((text, i) => ({
    ...makeBlock("dialogue", text, "person" + (i % 2)),
    id: "line" + i,
  }))
  const original = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await expect(page.locator(".script-pane #b-line0")).toHaveValue(first)
  return { original, read: () => request(page, "get", { id: original.id }) }
}
async function create(page: Page, key: string) {
  const modal = top(page)
  await button(desk(page).locator(".rs-events"), "New event").click()
  await modal.getByLabel("Event key", { exact: true }).fill("45 invalid")
  await expect(button(modal, "Create")).toBeDisabled()
  await modal.getByLabel("Event key", { exact: true }).fill(key)
  await modal.getByLabel("Event cooldown (seconds)").fill("0.125")
  await button(modal, "Create").click()
}
async function tools(page: Page) {
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Reactive dialogue", exact: true }).click()
  await expect(desk(page)).toBeVisible()
}

test("link a passage, create a condition inline and follow both references", async ({ page, signIn }) => {
  test.setTimeout(55000)
  await signIn(page, "editor")
  const { original, read } = await start(page)
  const modal = top(page),
    main = desk(page)
  await button(page, "More actions 1").click()
  await page.getByRole("menuitem", { name: "Use in reactive dialogue" }).click()
  await expect(main.locator(".rs-source")).toContainText(first)
  await create(page, "Relay.Arrival")
  const ordered = modal.locator(".rs-ordered")
  await expect(ordered).toContainText(first)
  await modal.getByLabel("Find dialogue or a speaker").fill("Zara")
  await modal
    .locator(".rs-options")
    .getByRole("button", { name: /Three short/ })
    .click()
  await button(ordered, "Move up · 2").click()
  await expect(ordered.locator(".rs-chosen")).toHaveText(["Zara" + second, "Hugo" + first])
  await modal.getByLabel("Priority", { exact: true }).fill("73")
  await modal.getByLabel("Cooldown (seconds)", { exact: true }).fill("2,25")
  await modal.getByText("Only once per session", { exact: true }).click()
  await button(modal, "Add condition").click()
  await modal.getByLabel("Name", { exact: true }).fill("Clearance")
  await button(modal, "Create").click()
  await modal.getByLabel("Value · Conditions 1").fill("2")
  await button(modal, "Add effect").click()
  await modal.getByLabel("Value · Effects 1").fill("5")
  await button(modal, "Add").click()
  const side = main.locator(".rs-inspector")
  await expect(side).toContainText("Clearance = 2")
  await expect(side).toContainText("Clearance ← 5")
  await expect(side.locator(".rs-line p")).toHaveText([second, first])
  await button(main, "Rehearse").click()
  await button(main, "Fire event").click()
  await expect(main.locator(".rs-played")).toContainText("No response")
  await main.getByLabel("Clearance", { exact: true }).fill("2")
  await button(main, "Fire event").click()
  await expect(main.locator(".rs-played p")).toHaveText([second, first])
  await expect(main.locator(".rs-changes")).toContainText("2 → 5")
  await button(main, "Close").click()
  const saved = await read()
  expect(saved.scenes).toEqual(original.scenes)
  expect(saved.variables).toMatchObject([{ name: "Clearance", initial: 0 }])
  expect(saved.responses).toMatchObject([
    {
      key: "Relay.Arrival",
      cooldownMs: 125,
      variants: [{ lineIds: ["line1", "line0"], cooldownMs: 2250, priority: 73, once: true }],
    },
  ])
  await page.locator(".workbench-bar").getByRole("tab", { name: "Variables", exact: true }).click()
  const ref = page.locator(".variable-inspector")
  await expect(ref).toContainText("Relay.Arrival")
  await button(ref, "Delete").click()
  await expect(button(modal, "Delete")).toHaveCount(0)
  await button(modal, "Close").click()
  await ref.getByRole("button", { name: /Relay.Arrival/ }).click()
  await expect(side).toContainText(second)
  await button(side, "Open source line · 1").click()
  await expect(main).toHaveCount(0)
  await expect(page.locator(".script-pane #b-line1")).toHaveValue(second)
})

test("bulk add from the dialogue table, order responses and undo deletion", async ({ page, signIn }) => {
  test.setTimeout(45000)
  await signIn(page, "editor")
  const { read, original } = await start(page)
  const modal = top(page),
    main = desk(page)
  await page.locator(".workbench-bar").getByRole("tab", { name: "Dialogue", exact: true }).click()
  for (const n of [0, 2])
    await page
      .locator(".pg-mark")
      .getByRole("checkbox", { name: new RegExp("line" + n + "$") })
      .check({ force: true })
  await button(page, "Use in reactive dialogue").click()
  await create(page, "Relay.Check")
  await expect(modal.getByRole("checkbox", { name: "One response per line" })).toBeChecked()
  await button(modal, "Add · 2").click()
  const lines = main.locator(".rs-quote")
  await expect(lines).toHaveText([first, third])
  await button(main, "Move down").click()
  await expect(lines).toHaveText([third, first])
  await button(main, "Duplicate").click()
  await expect(lines).toHaveCount(3)
  await button(main, "Undo").click()
  await expect(lines).toHaveCount(2)
  await button(main, "Redo").click()
  await expect(lines).toHaveCount(3)
  await button(main, "Remove response").click()
  await button(modal, "Delete").click()
  await expect(lines).toHaveText([third, first])
  await button(main, "Delete event").click()
  await button(modal, "Delete").click()
  await expect(main.locator(".rs-event-list>button")).toHaveCount(0)
  await button(main, "Undo").click()
  await expect(lines).toHaveText([third, first])
  await button(main, "Rehearse").click()
  await button(main, "Fire event").click()
  await expect(main.locator(".rs-played")).toContainText(third)
  const saved = await read()
  expect(saved.scenes).toEqual(original.scenes)
  expect(saved.responses?.[0].variants.map((v) => v.lineIds)).toEqual([["line2"], ["line0"]])
})
test("repair a broken link from a narrow window while retaining response identity", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { read, original } = await start(page)
  const item = { id: "stable", lineIds: ["lost"], cooldownMs: 0, priority: 4, once: false }
  const next = await request(page, "save", {
    project: {
      ...original,
      responses: [
        {
          id: "check",
          key: "Call.Check",
          description: "",
          policy: "shuffle",
          cooldownMs: 0,
          variants: [item],
        },
      ],
    },
  })
  await page.reload()
  await button(page, next.title).click()
  await expect(page.locator(".script-pane #b-line0")).toBeVisible()
  await tools(page)
  await page.setViewportSize({ width: 390, height: 780 })
  const modal = top(page),
    main = desk(page)
  await expect(main.locator(".rs-inspector")).toContainText("Source line missing")
  await button(main, "Rehearse").click()
  await expect(button(main, "Fire event")).toBeDisabled()
  await button(main, "Responses").click()
  await button(main, "Edit response").click()
  await expect(button(modal, "Save")).toBeDisabled()
  await button(modal.locator(".rs-ordered"), "Delete · 1").click()
  await modal
    .locator(".rs-options")
    .getByRole("button", { name: /running late/ })
    .click()
  expect(await modal.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await button(modal, "Save").click()
  await expect(main.locator(".rs-inspector")).toContainText(third)
  expect(await main.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await button(main, "Rehearse").click()
  await button(main, "Fire event").click()
  await expect(main.locator(".rs-played")).toContainText(third)
  const final = await read()
  expect(final.revision).toBeGreaterThan(next.revision)
  expect(final.responses?.[0].variants).toEqual([{ ...item, lineIds: ["line2"] }])
})
