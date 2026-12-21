import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})

const coins = "Bus fare coins"
const dialog = (page: Page) => page.getByRole("dialog").last()

async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function open(page: Page, p: Project, write = false) {
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  if (write) await button(page, "Edit scene").click()
  else await button(page.locator(".pg-head"), "Breakdown").click()
  const desk = page.locator(".bd")
  const panel = desk.locator(".bd-inspector")
  if (!write) await expect(panel.locator("h2")).toHaveText(coins)
  return { desk, panel, bar: page.locator(".script-world").locator("header").first() }
}
async function download(page: Page, count: number) {
  const item = page.waitForEvent("download")
  await button(dialog(page), "Export · " + count).click()
  return readFile(await (await item).path(), "utf8")
}

test("find and tag distant passages once above the full limit and compare their revisions", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(95000)
  await signIn(page, "editor")
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const p = example()
  for (let i = p.scenes.length; i < 528; i++) {
    const scene = makeScene("Quay " + i)
    p.scenes.push(scene)
    p.outline!.push({ type: "scene", id: scene.id })
  }
  for (let i = 0; i < 28; i++)
    p.scenes[i < 14 ? 0 : 527].blocks.push({
      ...p.scenes[0].blocks[0],
      id: "passage-" + i,
      text: "At the stop " + i + ", she takes out two coins.",
    })
  const saved = await call(page, "save", { project: p })
  const { id } = saved
  const notes = []
  let seed = 1709
  for (const scene of saved.scenes.slice(8, 488)) {
    const after = scene.notes
    scene.notes = Array.from({ length: 1550 }, () => {
      seed = (seed * 48271) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 港"
    }).join("")
    notes.push({ id: scene.id, before: scene.notes, after })
  }
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeGreaterThan(8 * 1024 * 1024)
  await call(page, "expandScript", { id, revision: 1, project: saved })
  const reads: string[] = [],
    offsets: number[] = [],
    writes: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    reads.push(action)
    if (action === "scriptWorld" && payload.breakdown) offsets.push(payload.offset)
    if (action === "saveScriptWorld") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { desk, bar, panel } = await open(page, p)
  expect(offsets).toEqual([0, 512])
  const count = () => reads.filter((r) => r === "scriptScene").length
  const initial = count()
  await button(panel, "Find mentions").click()
  const popup = dialog(page)
  await button(popup, "Search the script").click()
  await expect(popup).toContainText("Proposed tags · 28")
  await popup.locator(".bd-match").first().click()
  await popup.getByRole("button", { name: /25–28/ }).click()
  await expect(popup).toContainText("At the stop 27")
  await popup.locator(".bd-match").last().click()
  await button(popup, "Tag selected passages · 2").click()
  await expect(panel.locator(".bd-use")).toHaveCount(4)
  await button(bar, "Undo").click()
  await expect(panel.locator(".bd-use")).toHaveCount(2)
  await button(bar, "Redo").click()
  await expect(panel.locator(".bd-use")).toHaveCount(4)
  await button(bar, "Save").click()
  await expect(button(bar, "Save")).toBeDisabled()
  await expect.poll(() => writes.length).toBe(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).toMatchObject({
    revision: 2,
    entries: [],
    breakdown: {
      elements: [],
      removeElements: [],
      removeTags: [],
      tags: [{ anchor: { blockId: "passage-0" } }, { anchor: { blockId: "passage-27" } }],
    },
  })
  expect(count()).toBe(initial)
  expect(reads).not.toContain("openProject")
  expect(reads).not.toContain("get")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/desk-" + browserName + ".png",
      animations: "disabled",
    })
  await button(desk, "Changes").click()
  const changes = desk.locator(".bc")
  await expect(changes.getByRole("combobox", { name: "Later revision" })).toHaveValue(/^#3/)
  await expect(changes.locator(".bc-line").filter({ hasText: coins })).toHaveCount(2)
  await changes.locator(".bc-line").last().getByRole("button").click()
  await button(changes, "Show in scene sheet").click()
  await expect(desk.locator(".bd-sheet")).toContainText("At the stop 27")
  expect(count()).toBe(initial + 1)
  await call(page, "saveScriptCards", { id, revision: 3, notes })
  const full = await call(page, "compactScript", { id, revision: 4 })
  expect(full.id).toBe(id)
  expect(full.scenes).toEqual(p.scenes)
  expect(full.world).toEqual(saved.world)
  expect(full.elements).toEqual(saved.elements)
  expect(full.breakdown!.slice(0, -2)).toEqual(saved.breakdown)
  expect(full.breakdown!.slice(-2).map((t) => [t.anchor.blockId, t.anchor.quote, t.quantity])).toEqual([
    ["passage-0", "two coins", 1],
    ["passage-27", "two coins", 1],
  ])
  expect(errors).toEqual([])
})

test("cross-page requirements match full HTML and CSV, and batch edits preserve unselected fields", async ({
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
  const project = await call(page, "save", { project: data })
  const { id } = project
  const selected = ["fare-coins", "log-page"]
  const ids = project.breakdown!.filter((t) => selected.includes(t.elementId)).map((t) => t.id)
  const expected = async (format: string, include: boolean) =>
    (
      await call<{ content: string }>(page, "breakdownReport", {
        // Compare both renderers with the same revision printed on each sheet.
        project: { ...project, revision: 2 },
        ids,
        format,
        quotes: include,
        notes: include,
      })
    ).content
  const sheets = await expected("sheets", false),
    csv = await expected("csv", true)
  await call(page, "expandScript", { id, revision: 1, project })
  const { desk, bar } = await open(page, project)
  const table = desk.locator(".bd-table")
  const first = table.getByRole("checkbox", { name: coins, exact: true })
  await first.press("Space")
  await expect(first).toBeChecked()
  await button(table, "Continue").click()
  await table
    .getByRole("checkbox", { name: "Manifest page", exact: true })
    .locator("xpath=ancestor::label")
    .click()
  await expect(desk.locator(".bd-bulk")).toContainText("Selected · 2")
  await button(desk, "Export selection").click()
  const html = await download(page, 4)
  expect(html).toBe(sheets)
  expect(html).not.toContain("Matching pair")
  await button(desk, "Export selection").click()
  const popup = dialog(page)
  await popup.getByRole("button", { name: /Scene sheets \(HTML\)/ }).click()
  await page.getByRole("option", { name: "Tag list (CSV)" }).click()
  await popup.getByRole("checkbox", { name: "Include element and tag notes" }).press("Space")
  await popup.getByRole("checkbox", { name: "Include script excerpts" }).press("Space")
  expect(await download(page, 4)).toBe(csv)
  expect(csv).toContain("Matching pair of nickel coins")
  await button(desk, "Apply changes").click()
  await popup.getByRole("checkbox", { name: "Owner" }).press("Space")
  await popup.getByRole("textbox", { name: "Owner" }).fill("Production design")
  await button(popup, "Apply changes").click()
  await button(bar, "Save").click()
  await expect(button(bar, "Undo")).toBeDisabled()
  const full = await call(page, "compactScript", { id, revision: 3 })
  expect(full.elements).toEqual(
    project.elements!.map((e) => (selected.includes(e.id) ? { ...e, owner: "Production design" } : e)),
  )
  expect(full.breakdown).toEqual(project.breakdown)
  expect(full.scenes).toEqual(project.scenes)
  expect(full.world).toEqual(project.world)
})

test("repair ambiguous text on a retried scene sheet and drill into the exact passage", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example(),
    line = p.scenes[1].blocks[1]
  line.text = "I left bus fare but you paid your own bus fare."
  const project = await call(page, "save", { project: p }),
    { id } = project
  await call(page, "expandScript", { id, revision: 1, project })
  const { desk, bar, panel } = await open(page, p)
  await desk.getByRole("button", { name: /^Check tags/ }).click()
  const issue = desk.locator(".bd-review .bd-use").filter({ hasText: coins })
  await expect(issue).toContainText("Multiple matches")
  let failed = false
  await page.route("**/api/call", (route) => {
    const { action } = route.request().postDataJSON()
    if (!failed && action === "scriptScene") {
      failed = true
      return route.abort("failed")
    }
    return route.continue()
  })
  await button(issue, "Reattach tag").click()
  await expect(desk.locator(".bd-error")).toBeVisible()
  await button(desk, "Check positions again").click()
  await page
    .locator("[data-bd-text]")
    .nth(1)
    .evaluate((e) => {
      const selection = window.getSelection()!
      const start = e.textContent!.lastIndexOf("bus fare")
      selection.setBaseAndExtent(e.firstChild!, start, e.firstChild!, start + 8)
      e.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
    })
  await button(page, "Use this selection").click()
  await expect(desk).toContainText("No tags need review in this view.")
  await button(bar, "Save").click()
  await expect(button(bar, "Undo")).toBeDisabled()
  await button(desk, "Elements").click()
  await button(panel.locator(".bd-use").first(), "Show passage").click()
  const input = page.locator("#scene-write-" + line.id)
  await expect(input).toBeFocused()
  const start = line.text.lastIndexOf("bus fare")
  expect(
    await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
  ).toEqual([start, start + 8])
  const full = await call(page, "compactScript", { id, revision: 3 })
  const tag = project.breakdown!.find((t) => t.id === "fare-coins-answer")!
  tag.anchor.start = start
  expect(full.breakdown).toEqual(project.breakdown)
  expect(full.scenes).toEqual(project.scenes)
})

test("tag a new passage in the writer, keep its world link and return to the same selection", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const project = await call(page, "save", { project: example() })
  const { id } = project
  await call(page, "expandScript", { id, revision: 1, project })
  const { bar, desk } = await open(page, project, true)
  const block = project.scenes[0].blocks[0]
  const line = page.locator("#scene-write-" + block.id)
  const quote = "brass fitting"
  const text = block.text + " 🌅 She checks the " + quote + "."
  await line.fill(text)
  const start = text.indexOf(quote)
  const range = [start, start + quote.length]
  const select = () =>
    line.evaluate((node: HTMLTextAreaElement, [start, end]) => node.setSelectionRange(start, end), range)
  await select()
  await line.press("Control+Alt+t")
  const prompt = page.getByRole("dialog", { name: "Unsaved changes" })
  await button(prompt, "Keep editing").click()
  await expect(line).toHaveValue(text)
  await line.focus()
  await select()
  await button(page, "Tag passage").click()
  await button(prompt, "Save changes").click()
  const form = page.getByRole("dialog", { name: "Tag selection" })
  await expect(form.locator("blockquote")).toHaveText(quote)
  await button(form, "New element").click()
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(quote)
  await form.getByLabel("Owner", { exact: true }).fill("Art department")
  const combo = form.getByRole("combobox", { name: "World entry", exact: true })
  await combo.fill("Lantern lens")
  await page.getByRole("option").filter({ hasText: "Lantern lens" }).click()
  await form.getByLabel("Element notes").fill("Match the brass mount.")
  await form.getByLabel("Quantity").fill("2")
  await form.getByLabel("Tag notes").fill("Include the close-up insert.")
  await button(form, "Save").click()
  await expect(form).toHaveCount(0)
  await expect(desk.locator(".bd-script-text mark").filter({ hasText: quote })).toHaveCount(1)
  await button(bar, "Undo").click()
  await expect(desk.locator(".bd-script-text mark").filter({ hasText: quote })).toHaveCount(0)
  await button(bar, "Redo").click()
  await expect(desk.locator(".bd-script-text mark").filter({ hasText: quote })).toHaveCount(1)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/sheet-" + browserName + ".png",
      animations: "disabled",
    })
  await button(bar, "Back · Edit scene").click()
  await button(prompt, "Save").click()
  await expect(line).toBeFocused()
  await expect
    .poll(() => line.evaluate((n: HTMLTextAreaElement) => [n.selectionStart, n.selectionEnd]))
    .toEqual(range)
  const full = await call(page, "compactScript", { id, revision: 4 })
  const element = full.elements!.find((e) => e.name === quote)!
  expect(element).toMatchObject({
    category: "Props",
    entryId: "lens",
    owner: "Art department",
    status: "planned",
    notes: "Match the brass mount.",
  })
  expect(full.elements!.filter((e) => e.id !== element.id)).toEqual(project.elements)
  expect(full.breakdown).toEqual([
    ...project.breakdown!,
    {
      id: expect.any(String),
      elementId: element.id,
      quantity: 2,
      notes: "Include the close-up insert.",
      anchor: { sceneId: "watch", blockId: block.id, start, quote },
    },
  ])
  block.text = text
  expect(full.scenes).toEqual(project.scenes)
  expect(full.world).toEqual(project.world)
})
