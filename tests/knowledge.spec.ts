import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import type { Project } from "../src/model"
import { example } from "../src/example"

test.use({
  managed: true,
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
const proof = (page: Page) => page.locator(".kn-proof")
const dialog = (page: Page) => page.getByRole("dialog")
const fact = "The caller remembers the bus fare"

async function jump(page: Page, query: string) {
  await page.keyboard.press("Control+g")
  const input = dialog(page).getByRole("textbox", { name: "Go to" })
  await input.fill(query)
  await input.press("Enter")
}
async function enter(page: Page, p = example()) {
  const saved = await request(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await jump(page, fact)
  await expect(page.locator(".kn-detail h2")).toHaveText(fact)
  return saved
}

test("prove or disprove the same line and inspect each route in playback without changing the draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const detail = proof(page)
  await button(page, "Needs attention 1").click()
  await expect(page.locator(".kn-item")).toHaveCount(1)
  for (const [which, via, known] of [
    ["Conflicting path", "Check the logbook", false],
    ["Supporting path", "Answer the call", true],
  ] as const) {
    await button(detail, which).click()
    await expect(detail.locator(".kn-step").nth(1)).toContainText(via)
    const holders = known ? ["Eli Ward", "Mara Vale"] : ["Eli Ward"]
    await expect(
      detail.locator(".kn-delta > div").first().locator(".kn-holders button > span[dir]"),
    ).toHaveText(holders)
    const source = detail.locator(".kn-origin")
    if (known) {
      await expect(source).toContainText("Learned · Step 2")
      await expect(source).toContainText("The bus fare home.")
    } else await expect(source).toHaveCount(0)
    await button(detail, "Replay this path").click()
    const play = page.locator(".player")
    await expect(play.locator(".manuscript")).toContainText("two coins, still warm")
    await button(play, "Inspect knowledge").click()
    const sheet = dialog(page)
    await expect(sheet.locator(".kn-record").first()).toContainText(fact)
    await expect(sheet.locator(".kn-record").first().locator(".kn-pair>div").first()).toHaveText(
      "Before this line" + (known ? "Eli Ward, Mara Vale" : "Eli Ward"),
    )
    await expect(sheet.locator(".kn-happened>.kn-alert")).toHaveCount(known ? 0 : 1)
    await button(sheet, "Close").click()
    await button(play, "Back to knowledge").click()
    await expect(button(detail, which)).toHaveAttribute("aria-pressed", "true")
  }
  await button(page, "Facts 3").click()
  await button(page, "Script order").click()
  await page.locator(".kn-card").last().click()
  await expect(detail).toContainText("The check passed.")
  await expect(detail.locator(".kn-step")).toHaveCount(0)
  await detail.locator(".kn-origin").click()
  await expect(page.locator(".scene-title")).toHaveText("A Familiar Voice")
  await expect(page.locator(`#b-${p.scenes[1].blocks[1].id}`)).toBeFocused()
  expect(await request(page, "get", { id: p.id })).toEqual(p)
})

test("track two ordered operations on one paragraph and author a new fact on that line", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await page.locator(".kn-item").filter({ hasText: "The call comes every year" }).click()
  const cards = page.locator(".kn-card")
  await cards.nth(1).click()
  const delta = proof(page).locator(".kn-delta > div")
  await expect(delta.first().locator("button > span[dir]")).toHaveText(["Ida Finch"])
  await expect(delta.last().locator("button > span[dir]")).toHaveText(["Ida Finch", "Mara Vale"])
  await cards.nth(2).click()
  await expect(delta.first().locator("button > span[dir]")).toHaveText(["Ida Finch", "Mara Vale"])
  await button(proof(page), "Show in script").click()
  await expect(page.locator(".scene-title")).toHaveText("Footsteps Below")
  await button(page, "Knowledge at this line").click()
  const sheet = dialog(page)
  await expect(sheet).toContainText("Every year.")
  await expect(sheet.locator(".kn-happened")).toHaveCount(2)
  await button(sheet, "New fact").click()
  const name = "A message for the next lighthouse keeper"
  await sheet.getByRole("textbox", { name: /^Title/ }).fill(name)
  await sheet.getByRole("textbox", { name: "Notes" }).fill("Leave the lamp on.")
  await sheet.getByRole("checkbox", { name: "Eli Ward" }).press("Space")
  await button(sheet, "Save").click()
  await expect(sheet.getByRole("combobox", { name: "Character" })).toHaveValue("Ida Finch")
  await button(sheet, "Save").click()
  await button(sheet, "Attached to this line").click()
  const row = sheet.locator(".kn-record").filter({ hasText: name })
  await expect(row.locator(".kn-pair")).toContainText("After this lineEli Ward, Ida Finch")
  await button(row, "Open knowledge · " + name).click()
  await expect(page.locator(".kn-detail h2")).toHaveText(name)
  await page.keyboard.press("Control+s")
  const get = () => request(page, "get", { id: p.id })
  await expect.poll(async () => (await get()).facts?.length).toBe(4)
  const next = await get()
  expect(next.facts?.at(-1)).toMatchObject({
    title: name,
    notes: "Leave the lamp on.",
    initial: ["eli"],
    events: [{ kind: "learn", characterId: "ida", blockId: p.scenes[3].blocks[3].id }],
  })
  expect(next.scenes).toEqual(p.scenes)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get()).facts?.at(-1)?.events).toEqual([])
})

test("mark an unplaced check, connect it to the script, and return using a fact bookmark", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  const check = p.facts![0].events[1]
  delete check.blockId
  await enter(page, p)
  await expect(proof(page)).toContainText("Choose a paragraph for this event.")
  await button(proof(page), "Edit event").click()
  const sheet = dialog(page)
  await sheet.getByRole("textbox", { name: "Search paragraphs" }).fill("two coins")
  await sheet.locator(".ke-line").filter({ hasText: "still warm" }).click()
  await button(sheet, "Save").click()
  await expect(proof(page)).toContainText("This character has not learned the fact.")
  await button(page, "Bookmark here").click()
  await sheet.getByLabel("Custom label").fill("Coin callback")
  await button(sheet, "Save").click()
  await expect(sheet).toHaveCount(0)
  await button(proof(page), "Show in script").click()
  await expect(page.locator(".scene-title")).toHaveText("First Light")
  await jump(page, "Coin callback")
  await expect(page.locator(".kn-detail h2")).toHaveText(fact)
  await button(page, "Edit fact").click()
  await sheet.getByRole("checkbox", { name: "Mara Vale" }).press("Space")
  await button(sheet, "Save").click()
  await expect(page.getByRole("button", { name: "Needs attention 0" })).toBeVisible()
  await page.locator(".kn-card").last().click()
  await expect(proof(page)).toContainText("The check passed.")
  await page.keyboard.press("Control+s")
  const get = async () => (await request(page, "get", { id: p.id })).facts?.[0]
  await expect.poll(async () => (await get())?.initial).toEqual(expect.arrayContaining(["eli", "mara"]))
  expect((await get())?.events[1].blockId).toBe(p.scenes.at(-1)?.blocks[0].id)
})
