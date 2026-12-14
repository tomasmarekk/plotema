import { test, expect, type Locator, type Page } from "@playwright/test"
import { makeChoice, makeProject, makeScene } from "../src/model"

const button = (root: Page | Locator, name: string) => root.getByRole("button", { name, exact: true })

test("reproduce a blocked route to a shared scene, fix an impossible choice and verify the report", async ({
  page,
}) => {
  test.setTimeout(50000)
  page.setDefaultTimeout(5800)
  page.on("pageerror", (error) => {
    throw error
  })
  const modal = page.getByRole("dialog")
  const player = page.locator(".player")
  const issue = (root: Locator, code: string) => root.locator('.check-item[data-code="' + code + '"]')
  const shot = async (name: string) => {
    await page.mouse.move(1, 1)
    await page.screenshot({ path: "target/" + name + ".png", animations: "disabled" })
  }
  await page.goto("/")
  await page.getByLabel("Workspace password").fill(process.env.PLOTEMA_TEST_SECRET!)
  await button(page, "Sign in").click()
  await page.locator(".project-select").click()
  await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
  await button(modal, "Import").click()
  const project = makeProject("The Departure", "Ticket office")
  const gate = makeScene("North gate")
  const end = makeScene("Last train")
  const missing = makeScene("Closed platform")
  const opening = project.scenes[0]
  project.scenes.push(gate, end, missing)
  project.variables = [
    {
      id: "passes",
      kind: "number",
      name: "Tickets",
      initial: 0,
      min: 0,
      max: 2,
      description: "Valid tickets in the passenger's pocket.",
    },
  ]
  opening.blocks[0].text = "The station clock strikes eleven. The clerk is closing the window."
  gate.blocks[0].text = "The conductor holds out his hand. A warning bell sounds on the platform."
  end.blocks[0].text = "The train pulls out just as the first snow falls."
  missing.blocks[0].text = "A chain hangs across the entrance."
  opening.choices = [
    {
      ...makeChoice(gate.id, "Buy a ticket"),
      logic: { mode: "all", tests: [], effects: [{ variable: "passes", op: "add", value: 1 }] },
    },
    makeChoice(gate.id, "Walk past the counter"),
  ]
  gate.choices = [1, 2].map((n) => ({
    ...makeChoice(end.id, n === 1 ? "Show one ticket" : "Show two tickets"),
    logic: { mode: "all", tests: [{ variable: "passes", op: "eq", value: n }], effects: [] },
  }))
  await modal
    .locator("input[type=file]")
    .setInputFiles({
      name: "Departure.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(project)),
    })
  await button(modal, "Import").click()
  await expect(page.locator(".project-select")).toContainText("The Departure")
  await button(page, "Story checks").click()
  await expect(issue(modal, "unreachable")).toContainText("Closed platform")
  await expect(issue(modal, "unreachable").locator(".check-replay")).toHaveCount(0)
  await expect(issue(modal, "neverAvailable")).toContainText("Show two tickets")
  await expect(issue(modal, "neverAvailable")).not.toContainText("Show one ticket")
  await shot("story-checks")
  const search = modal.getByLabel("Find a scene, choice or issue")
  await search.fill("two tickets")
  await expect(modal.locator(".check-item")).toHaveCount(1)
  await search.clear()
  await issue(modal, "blocked").locator(".check-replay").click()
  await expect(player.locator("h1")).toHaveText("North gate")
  await expect(player.locator(".play-variable strong")).toHaveText("0")
  await expect(player.locator(".play-trace")).toContainText("Walk past the counter")
  await expect(player.locator(".play-blocked")).toHaveCount(2)
  await expect(player.locator(".player-choice")).toHaveCount(0)
  await shot("blocked-route")
  await button(player, "Back").click()
  await button(player, "Buy a ticket").click()
  await expect(button(player, "Show one ticket")).toBeVisible()
  await expect(player.locator(".play-variable strong")).toHaveText("1")
  await button(player, "Replay this path").click()
  await expect(player.locator(".play-variable strong")).toHaveText("0")
  await button(player, "Open scene").click()
  await expect(page.locator(".scene-title")).toHaveText("North gate")
  await button(page, "Story checks").click()
  await button(modal, "Edit choice · Show two tickets").click()
  await modal.getByLabel("Choice text").fill("Wait for the clerk")
  await modal.getByRole("textbox", { name: "Value · Conditions 1" }).fill("0")
  await button(modal, "Save").click()
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await button(page, "Story checks").click()
  await expect(issue(modal, "unreachable")).toBeVisible()
  await expect(modal.locator(".check-item")).toHaveCount(1)
  await page.keyboard.press("Escape")
  await page.locator(".dock").getByRole("tab", { name: "Issues", exact: true }).click()
  await expect(issue(page.locator(".dock"), "unreachable")).toHaveCount(1)
  await button(page, "Undo").click()
  const dock = page.locator(".dock")
  await expect(issue(dock, "blocked")).toBeVisible()
  await issue(dock, "blocked").locator(".check-replay").click()
  await expect(player.locator(".play-variable strong")).toHaveText("0")
  await button(player, "Back to script").click()
})
