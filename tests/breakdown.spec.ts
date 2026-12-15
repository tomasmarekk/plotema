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
const desk = (page: Page) => page.locator(".bd")
const inspector = (page: Page) => page.locator(".bd-inspector")
const dialog = (page: Page) => page.getByRole("dialog")
const coins = "Bus fare coins"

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
  await jump(page, coins)
  await expect(inspector(page).locator("h2")).toHaveText(coins)
  return saved
}

async function save(page: Page) {
  await page.keyboard.press("Control+s")
}
async function download(page: Page, count: number) {
  const item = page.waitForEvent("download")
  await button(dialog(page), "Export · " + count).click()
  const file = await item
  const chunks: Buffer[] = []
  for await (const chunk of await file.createReadStream()) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString("utf8")
}
test("a shifted quote follows a rewrite, an ambiguous one requires a deliberate selection, and undo keeps the rewrite", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = example()
  const line = original.scenes[1].blocks[1]
  line.text = "He pauses. The bus fare home. You walked anyway."
  const p = await enter(page, original)
  const get = async () =>
    (await request(page, "get", { id: p.id })).breakdown!.find((tag) => tag.id === "fare-coins-answer")!
  const panel = inspector(page)
  await button(panel, "Confirm new position").click()
  await save(page)
  await expect.poll(async () => (await get()).anchor.start).toBe(line.text.indexOf("bus fare"))
  await button(panel.locator(".bd-use").first(), "Show passage").click()
  const input = page.locator("#b-" + line.id)
  await expect(input).toBeFocused()
  expect(
    await input.evaluate((node: HTMLTextAreaElement) =>
      node.value.slice(node.selectionStart, node.selectionEnd),
    ),
  ).toBe("bus fare")
  const changed = "I left bus fare but you paid your own bus fare."
  await input.fill(changed)
  await jump(page, coins)
  await desk(page)
    .getByRole("button", { name: /^Check tags/ })
    .click()
  const issue = page.locator(".bd-review .bd-use").filter({ hasText: coins })
  await expect(issue).toContainText("Multiple matches")
  await button(issue, "Reattach tag").click()
  const text = page.locator("[data-bd-text]").nth(1)
  await text.evaluate((e) => {
    const selection = window.getSelection()!
    const start = e.textContent!.lastIndexOf("bus fare")
    selection.setBaseAndExtent(e.firstChild!, start, e.firstChild!, start + 8)
    e.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
  })
  await button(page, "Use this selection").click()
  await expect(desk(page)).toContainText("No tags need review in this view.")
  await save(page)
  await expect.poll(async () => (await get()).anchor.start).toBe(changed.lastIndexOf("bus fare"))
  expect((await get()).quantity).toBe(2)
  await page.keyboard.press("Control+z")
  await expect(issue).toContainText("Multiple matches")
  await save(page)
  await expect.poll(async () => (await get()).anchor.start).toBe(line.text.indexOf("bus fare"))
  expect((await request(page, "get", { id: p.id })).scenes[1].blocks[1].text).toBe(changed)
})
test("review linked names and aliases across pages, add only marked passages and undo in one step", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = example()
  const lines = Array.from({ length: 28 }, (_, i) => ({
    ...data.scenes[0].blocks[0],
    id: "passage-" + i,
    text: "At the stop " + i + ", she takes out two coins.",
  }))
  data.scenes[0].blocks.push(...lines)
  const p = await enter(page, data)
  const get = async () => (await request(page, "get", { id: p.id })).breakdown!
  await button(inspector(page), "Find mentions").click()
  const popup = dialog(page)
  await button(popup, "Search the script").click()
  await expect(popup).toContainText("Proposed tags · 28")
  await popup.locator(".bd-match").first().click()
  await popup.getByRole("button", { name: /25–28/ }).click()
  await popup.locator(".bd-match").last().click()
  await button(popup, "Tag selected passages · 2").click()
  await expect(popup).toHaveCount(0)
  await save(page)
  await expect.poll(async () => (await get()).length).toBe(p.breakdown!.length + 2)
  const added = (await get()).slice(-2)
  expect(added.map((t) => t.anchor.blockId)).toEqual(["passage-0", "passage-27"])
  expect(added.every((t) => t.quantity === 1 && t.anchor.quote === "two coins")).toBe(true)
  await page.keyboard.press("Control+z")
  await save(page)
  await expect.poll(get).toEqual(p.breakdown)
})
test("export only marked requirements with explicit text options and apply a reversible cross-page assignment", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = example()
  data.elements!.push(
    ...Array.from({ length: 56 }, (_, i) => ({
      ...data.elements![0],
      id: "testprop" + i,
      name: "Flag " + i,
      entryId: undefined,
    })),
  )
  const p = await enter(page, data)
  const get = () => request(page, "get", { id: p.id })
  const table = desk(page).locator(".bd-table")
  const first = table.getByRole("checkbox", { name: coins, exact: true })
  await first.press("Space")
  await expect(first).toBeChecked()
  await button(table, "Continue").click()
  await table
    .getByRole("checkbox", { name: "Manifest page", exact: true })
    .locator("xpath=ancestor::label")
    .click()
  await expect(desk(page).locator(".bd-bulk")).toContainText("Selected · 2")
  await button(page, "Export selection").click()
  const html = await download(page, 4)
  expect(html).toContain(coins)
  expect(html).toContain("Manifest page")
  expect(html).not.toContain("Radio static")
  expect(html).not.toContain("Close-up in Mara")
  expect(html).not.toContain("Matching pair")
  await button(page, "Export selection").click()
  const popup = dialog(page)
  await popup.getByRole("button", { name: /Scene sheets \(HTML\)/ }).click()
  await page.getByRole("option", { name: "Tag list (CSV)" }).click()
  await popup.getByRole("checkbox", { name: "Include element and tag notes" }).press("Space")
  await popup.getByRole("checkbox", { name: "Include script excerpts" }).press("Space")
  const csv = await download(page, 4)
  expect(csv).toContain("Matching pair of nickel coins")
  expect(csv).toContain("two coins")
  expect(csv).toContain("Close-up in Mara")
  expect(csv).not.toContain("radio-mix")
  await button(page, "Apply changes").click()
  await popup.getByRole("checkbox", { name: "Owner" }).press("Space")
  await popup.getByRole("textbox", { name: "Owner" }).fill("Production design")
  await button(popup, "Apply changes").click()
  await save(page)
  await expect
    .poll(async () => (await get()).elements?.filter((e) => e.owner === "Production design").map((e) => e.id))
    .toEqual(["fare-coins", "log-page"])
  await page.keyboard.press("Control+z")
  await save(page)
  await expect.poll(async () => (await get()).elements).toEqual(p.elements)
  expect((await get()).breakdown).toEqual(p.breakdown)
})
test("a full-paragraph selection preserves text across highlighted spans and never takes the next line", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await button(page, "Scene sheets").click()
  const block = page.locator(".bd-script-text").first()
  await expect(block.locator("mark")).toHaveCount(2)
  await block.click({ clickCount: 3 })
  await expect(page.locator(".bd-preview")).toHaveText(p.scenes[0].blocks[0].text)
  await button(page, "Tag selection").click()
  await expect(dialog(page)).toContainText(p.scenes[0].blocks[0].text)
})
