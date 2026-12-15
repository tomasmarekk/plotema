import { expect, type Page } from "@playwright/test"
import { makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function open(page: Page, project: Project) {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action: "save", username: users.editor.username, payload: { project } },
  })
  expect(response.status()).toBe(200)
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText(project.scenes[0].title)
}

function desk() {
  const project = makeProject("Midnight train", "Ticket desk")
  const hub = project.scenes[0]
  const reply = makeScene("Clerk")
  const exit = makeScene("Platform")
  project.scenes.push(reply, exit)
  // Both questions deliberately reach the very same reply. IDs sort in the
  // opposite order to the route under test.
  const questions = [
    { choice: "z-trunk", taken: true },
    { choice: "a-clock", taken: true },
  ]
  hub.choices = [
    {
      ...makeChoice(reply.id, "Ask about the trunk"),
      id: "z-trunk",
      once: true,
      translations: { FR: { text: "Parler de la malle", status: "final" } },
    },
    {
      ...makeChoice(reply.id, "Ask about the clock"),
      id: "a-clock",
      once: true,
      translations: { fr: { text: "Private draft", status: "draft" } },
    },
    {
      ...makeChoice(exit.id, "Compare both clues"),
      id: "compare",
      prior: { mode: "all", tests: questions },
    },
    {
      ...makeChoice(exit.id, "Call inspector", "", "summoned"),
      id: "call",
      prior: { mode: "any", tests: questions },
    },
    {
      ...makeChoice(exit.id, "Pretend to know nothing"),
      id: "bluff",
      prior: { mode: "all", tests: [{ choice: "z-trunk", taken: false }] },
    },
    makeChoice(exit.id, "Leave"),
  ]
  reply.choices = [makeChoice(hub.id, "Back to topics")]
  return project
}

test("track choices independently through a shared reply and rewind before the decision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page, desk())
  await button(page, "Play").click()
  const player = page.locator(".player")
  const blocked = (id: string) => player.locator('.play-blocked[data-choice="' + id + '"]')
  await button(player, "Ask about the trunk").click()
  await button(player, "Back to topics").click()
  await expect(button(player, "Ask about the clock")).toBeEnabled()
  await expect(button(player, "Ask about the trunk")).toHaveCount(0)
  await expect(button(player, "Compare both clues")).toHaveCount(0)
  await expect(player).not.toContainText("Already used")
  await button(player, "Inspect path").click()
  await expect(player.locator(".hp-progress")).toContainText("1 / 2")
  await expect(blocked("z-trunk")).toContainText("Already used")
  await expect(blocked("compare").locator("[data-prior]")).toHaveCount(1)
  await expect(blocked("compare")).toContainText("Ticket desk · Ask about the clock")
  await expect(blocked("call")).toContainText("summoned")
  await expect(blocked("call").locator("[data-prior]")).toHaveCount(0)
  await expect(blocked("bluff")).toContainText("Requires · Not yet taken")
  await button(player, "Ask about the clock").click()
  await button(player, "Back to topics").click()
  await expect(button(player, "Compare both clues")).toBeEnabled()
  await expect(player.locator(".hp-progress")).toContainText("2 / 2")
  const history = player.locator(".hp-history")
  await expect(history.locator(".hp-entry")).toHaveText([
    /Ask about the trunk.*Step 01/,
    /Ask about the clock.*Step 03/,
  ])
  await button(history, "Rewind to before this choice · 03 · Ticket desk · Ask about the clock").click()
  await expect(player.locator(".hp-progress")).toContainText("1 / 2")
  await expect(button(player, "Ask about the clock")).toBeEnabled()
  await expect(button(player, "Compare both clues")).toHaveCount(0)
  await blocked("bluff").locator(".hp-before").click()
  await expect(player.locator(".hp-progress")).toContainText("0 / 2")
  await expect(button(player, "Pretend to know nothing")).toBeEnabled()
  await button(player, "Leave").click()
  await expect(player).toContainText("End of story")
})

test("an exhausted loop exposes the blocker on narrow screens and restart resets it", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = desk()
  project.scenes[0].choices = project.scenes[0].choices.slice(0, 1)
  await open(page, project)
  await button(page, "Play").click()
  await page.setViewportSize({ width: 390, height: 700 })
  const player = page.locator(".player")
  await button(player, "Ask about the trunk").click()
  await button(player, "Back to topics").click()
  await expect(player.locator(".hp-end")).toContainText("No more choices")
  await button(player, "Blocked choices").click()
  await expect(player.locator(".play-blocked")).toContainText("Already used")
  await expect(player.locator(".hp-progress")).toContainText("1 / 1")
  expect(await player.locator(".debug-pane").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(
    2,
  )
  await button(player, "Restart").click()
  await expect(button(player, "Ask about the trunk")).toBeEnabled()
  await expect(player.locator(".hp-progress")).toContainText("0 / 1")
})

test("delivery uses approved translated choices and rewinds the same path as script playback", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page, desk())
  await page.getByRole("tab", { name: "Delivery", exact: true }).click()
  await button(page.locator(".dl-tags"), "FR").click()
  await page.getByTitle("Fall back to source text").click()
  await button(page, "Run test").click()
  const run = page.locator(".dl-test")
  await button(run, "Language").click()
  await page.getByRole("menuitem", { name: "fr", exact: true }).click()
  await button(run, "Parler de la malle").click()
  await button(run, "Back to topics").click()
  await expect(button(run, "Parler de la malle")).toBeDisabled()
  await expect(button(run, "Ask about the clock")).toBeEnabled()
  await expect(button(run, "Compare both clues")).toBeDisabled()
  await expect(run.locator(".hp-history")).toContainText("Ticket desk · Parler de la malle")
  await expect(run.locator('[data-prior="a-clock"]')).toContainText("Ask about the clock")
  await expect(run).not.toContainText("Private draft")
  await button(run, "Ask about the clock").click()
  await button(run, "Back to topics").click()
  await expect(button(run, "Compare both clues")).toBeEnabled()
  await run.locator('.dl-option[data-choice="z-trunk"] .hp-before').click()
  await expect(button(run, "Parler de la malle")).toBeEnabled()
  await expect(button(run, "Compare both clues")).toBeDisabled()
  await expect(run.locator(".hp-progress")).toContainText("0 / 2")
})
