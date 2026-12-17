import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1460, height: 920 },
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
async function start(page: Page, p: Project) {
  const saved = await request(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(page.locator(".manuscript .scene-title")).toHaveText("The Night Watch")
  return saved
}
const line = (page: Page, id: string) => page.locator(".script-pane #b-" + id)
const view = (page: Page) => page.getByRole("region", { name: "Character knowledge" })
async function inspect(page: Page, blockId: string) {
  await line(page, blockId).click()
  const panel = page.locator(".properties")
  await panel.getByRole("tab", { name: "Character", exact: true }).click()
  await panel.getByRole("tab", { name: "Knowledge", exact: true }).click()
  await expect(view(page)).toBeVisible()
}
const fare = "The caller remembers the bus fare"
const facts = (page: Page) => view(page).getByRole("article")
const fact = (page: Page, name: string) => view(page).getByRole("article", { name, exact: true })
const compare = (page: Page) => view(page).getByRole("combobox", { name: "Compare with" })
const status = (page: Page, name: string) => fact(page, name).locator(".ck-person strong")
async function fits(page: Page) {
  const panel = page.locator(".property-scroll")
  expect(await panel.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  const icons = view(page).locator(".search-field__search-icon")
  const icon = await icons.boundingBox()
  const input = await view(page).locator(".search-field__input").boundingBox()
  expect(icon!.x + icon!.width).toBeLessThanOrEqual(input!.x)
  expect(icon!.width).toBeGreaterThanOrEqual(13)
}
async function shot(page: Page, file: string) {
  const dir = process.env.PLOTEMA_KNOWLEDGE_SHOTS
  if (!dir) return
  await page.screenshot({ path: dir + "/" + file + ".png", animations: "disabled" })
}

test("compare the exchange, disclose in the right direction and undo without touching dialogue", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await start(page, example())
  const spoken = p.scenes[0].blocks[4]
  await inspect(page, spoken.id)
  await expect(compare(page)).toHaveValue("Eli Ward")
  await expect(status(page, fare)).toHaveText(["Not known", "Known"])
  await expect(facts(page)).toHaveCount(3)
  await fits(page)
  await shot(page, "exchange")
  await view(page).getByText("Differences only", { exact: true }).click()
  await expect(view(page).getByRole("checkbox", { name: "Differences only" })).toBeChecked()
  await expect(facts(page)).toHaveCount(1)
  await button(view(page), "Add disclosure · Eli Ward · Mara Vale").click()
  const form = page.getByRole("dialog", { name: "New event" })
  await expect(form.getByRole("combobox", { name: "Character" })).toHaveValue("Eli Ward")
  await expect(form.getByRole("combobox", { name: "Recipient" })).toHaveValue("Mara Vale")
  await button(form, "Save").click()
  await expect(button(view(page), "After this line")).toHaveAttribute("aria-pressed", "true")
  await expect(status(page, fare)).toHaveText(["Known", "Known"])
  await expect(fact(page, fare).locator(".ck-events")).toContainText("Eli Ward · Tells · Mara Vale")
  await expect(fact(page, fare).locator(".ck-tell")).toHaveCount(0)
  await button(view(page), "Before this line").click()
  await expect(status(page, fare)).toHaveText(["Not known", "Known"])
  await page.keyboard.press("Control+s")
  const get = () => request(page, "get", { id: p.id })
  await expect.poll(async () => (await get()).facts![0].events.length).toBe(3)
  const saved = await get()
  expect(saved.scenes).toEqual(p.scenes)
  expect(saved.facts![0].events).toContainEqual(
    expect.objectContaining({ kind: "tell", blockId: spoken.id, characterId: "eli", recipientId: "mara" }),
  )
  await page.keyboard.press("Control+z")
  await expect(fact(page, fare).locator(".ck-events")).toHaveCount(0)
  await button(view(page), "After this line").click()
  await expect(status(page, fare)).toHaveText(["Not known", "Known"])
})

for (const choice of ["Answer the call", "Check the logbook"])
  test("stay on the exact reading after " + choice, async ({ page, signIn }) => {
    await signIn(page, "editor")
    const p = await start(page, example())
    const player = page.locator(".player")
    await button(page, "Play").click()
    await button(player, choice).click()
    await button(player, "Continue").click()
    await button(player, "Edit path in script").click()
    await expect(page.locator(".flow-index")).toHaveText("3 / 3")
    const spoken = p.scenes[3].blocks[2].id
    await inspect(page, spoken)
    await line(page, spoken).evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(3, 8))
    await compare(page).fill("Eli")
    await page.getByRole("option", { name: /Eli Ward/ }).click()
    const knows = choice === "Answer the call"
    await expect(status(page, fare)).toHaveText([knows ? "Known" : "Not known", "Known"])
    const link = fact(page, fare).locator(".ck-source")
    await expect(link).toHaveCount(knows ? 1 : 0)
    if (knows) {
      await shot(page, "path")
      await link.click()
      await expect(page.locator(".flow-index")).toHaveText("2 / 3")
      await expect(line(page, p.scenes[1].blocks[1].id)).toBeFocused()
      await expect(button(page, "Follow speaker · Mara Vale")).toBeVisible()
      await expect(status(page, fare)).toHaveText(["Known", "Known"])
      await button(view(page), "Return to line 03").click()
      await expect(line(page, spoken)).toBeFocused()
      expect(
        await line(page, spoken).evaluate((e: HTMLTextAreaElement) => [e.selectionStart, e.selectionEnd]),
      ).toEqual([3, 8])
      await expect(page.locator(".flow-index")).toHaveText("3 / 3")
      await expect(button(page, "Pin character · Mara Vale")).toBeVisible()
      await expect(button(view(page), "Before this line")).toHaveAttribute("aria-pressed", "true")
      await expect(compare(page)).toHaveValue("Eli Ward")
    }
    await button(view(page), "Follow the conversation").click()
    await expect(status(page, fare)).toHaveCount(1)
    await page.keyboard.press("Control+s")
    await expect(page.locator(".save-state")).toHaveText("Saved")
    expect(await request(page, "get", { id: p.id })).toEqual(p)
  })

test("search, handle failed disclosures, edit and delete events in a light, compact workspace", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
  await page.setViewportSize({ width: 1200, height: 790 })
  await signIn(page, "editor")
  const p = example()
  const first = p.scenes[0].blocks[4]
  p.facts![0].events.push({
    id: "misread",
    kind: "tell",
    characterId: "mara",
    recipientId: "eli",
    blockId: first.id,
  })
  const saved = await start(page, p)
  const reads: string[] = []
  page.on("request", (req) => {
    if (
      req.url().endsWith("/api/call") &&
      req.method() === "POST" &&
      req.postDataJSON()?.action === "knowledgeAt"
    )
      reads.push(req.url())
  })
  await inspect(page, first.id)
  const issue = fact(page, fare).locator(".ck-events")
  await expect(issue).toContainText("The sender does not know this fact")
  await fits(page)
  await shot(page, "conflict")
  const count = reads.length
  expect(count).toBeGreaterThan(0)
  const text = line(page, first.id)
  await text.press("End")
  await text.pressSequentially(" Wait.")
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await expect(text).toBeFocused()
  expect(reads.length).toBe(count)
  const search = view(page).locator(".search-field__input")
  await search.fill("bus fare")
  await expect(facts(page)).toHaveCount(1)
  await fits(page)
  await issue.getByRole("button").click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toHaveAccessibleName("Edit event")
  await button(dialog, "Delete").click()
  await button(dialog, "Delete").click()
  await expect(issue).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await request(page, "get", { id: saved.id })).facts![0].events.length)
    .toBe(2)
  await button(view(page), "New fact").click()
  await dialog.getByRole("textbox", { name: /^Title/ }).fill("Night signal")
  await button(dialog, "Save").click()
  await expect(dialog.getByRole("combobox", { name: "Character" })).toHaveValue("Mara Vale")
  await button(dialog, "Save").click()
  await expect(status(page, "Night signal")).toHaveText(["Known", "Not known"])
  await expect(fact(page, "Night signal").locator(".ck-source")).toContainText("Line 5")
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await request(page, "get", { id: saved.id })).facts!.at(-1)?.events[0])
    .toMatchObject({ kind: "learn", characterId: "mara", blockId: first.id })
})
