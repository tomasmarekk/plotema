import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { growCastProject } from "./castGrowth"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

const panel = (page: Page) => page.getByRole("dialog", { name: "Storylines", exact: true })
async function enter(page: Page, title: string) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
}
async function trial(page: Page) {
  const desk = page.locator(".cb-desk")
  await button(desk, "Try another order").click()
  const draft = page.locator(".cb-trial")
  for (const name of [/Select scene .*The Reef/, /Select scene .*The Logbook/])
    await draft.getByRole("checkbox", { name }).press("Space")
  await draft.getByRole("button", { name: /Move selection/ }).click()
  await button(page.getByRole("dialog").last(), "Move here").click()
  await expect(draft.locator(".cb-title").first()).toHaveText("The Logbook")
  await draft.getByRole("button", { name: /Review order/ }).click()
  await button(page.getByRole("dialog").last(), "Apply to script").click()
  await expect(draft).toHaveCount(0)
  await expect(desk.locator(".cb-title").first()).toHaveText("The Logbook")
  return desk.locator('.cb-card[data-current="true"] .cb-title').innerText()
}

test("a shared beat and nested card selection keep their identities through growth and return", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(110000)
  await signIn(page, "editor")
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const p = example()
  const beats = p.storylines![0].beats
  beats[0].anchor = { kind: "choice", id: p.scenes[0].choices[0].id }
  beats[1].anchor = { kind: "line", id: p.scenes[1].blocks[0].id }
  const original = await request(page, "save", { project: p })
  const { id, title } = original
  const get = () => request(page, "get", { id })
  await enter(page, title)
  const tab = (name: string) => page.locator(".workbench-bar").getByRole("tab", { name, exact: true })
  await tab("Structure").click()
  const sheet = page.locator(".structure-sheet")
  await button(sheet, "More actions · A Familiar Voice").click()
  await page.getByRole("menuitem", { name: "Bookmark", exact: true }).click()
  await tab("Storylines").click()
  await button(page.locator(".arc-board"), "Beat order").click()
  await button(page.locator(".arc-order"), "Move up · Verify the caller").click()
  await expect.poll(async () => (await get()).storylines![0].beats[0].id).toBe(beats[1].id)
  const full = await get()
  expect(full.scenes).toEqual(original.scenes)
  await tab("Scene cards").click()
  const selected = await trial(page)
  const reordered = await get()
  await page.keyboard.press("Control+z")
  await expect.poll(async () => (await get()).scenes[0].id).toBe("watch")
  await page.reload()
  const saved = await get()
  expect(saved.storylines).toEqual(full.storylines)
  const notes = growCastProject(saved)
  const grown = await request(page, "expandScript", { id, revision: saved.revision, project: saved })
  await page.reload()
  await enter(page, title)
  const head = page.locator(".pg-head")
  await button(head, "Storylines").click()
  const planner = panel(page)
  const rows = planner.locator(".psl-beat")
  await expect(rows.first()).toContainText("Verify the caller")
  await button(planner, "Move down · Verify the caller").click()
  await expect(rows.first()).toContainText("Break the silence")
  const read = async (revision: number) =>
    request<{ beats: { beat: (typeof beats)[number] }[] }>(page, "scriptStorylines", {
      id,
      revision,
      sceneId: "watch",
    })
  const updated = await read(grown.revision + 1)
  expect(updated.beats.map((b) => b.beat)).toEqual(original.storylines![0].beats)
  await expect(button(planner, "Move down · Verify the caller")).toBeFocused()
  await page.keyboard.press("Control+z")
  await expect(rows.first()).toContainText("Verify the caller")
  await expect(button(planner, "Redo")).toBeFocused()
  await page.keyboard.press("Control+Shift+z")
  await expect(rows.first()).toContainText("Break the silence")
  await button(planner, "Move up · Verify the caller").click()
  await expect(rows.first()).toContainText("Verify the caller")
  await expect(button(planner, "Redo")).toBeDisabled()
  await shot(page, "beats-" + browserName)
  await planner.getByRole("tab", { name: "Script order", exact: true }).click()
  await expect(rows.first()).toContainText("Break the silence")
  await expect(button(planner, "Move up · Verify the caller")).toHaveCount(0)
  await button(planner.locator(".psl-head"), "Close").click()
  await button(head, "Scene cards").click()
  expect(await trial(page)).toBe(selected)
  const bar = page.locator(".script-cards-body > header")
  const cards = page.locator(".cb-desk .cb-title")
  await button(bar, "Undo").click()
  await expect(cards.first()).toHaveText("The Night Watch")
  await button(bar, "Redo").click()
  await expect(cards.first()).toHaveText("The Logbook")
  await button(bar, "Close").click()
  await button(head, "Structure").click()
  await expect(sheet.locator('[data-key="scene/answer"] .lucide-pin')).toBeVisible()
  await button(bar, "Close").click()
  const trimmed = await request(page, "saveScriptCards", { id, revision: grown.revision + 7, notes })
  const returned = await request(page, "compactScript", { id, revision: trimmed.revision })
  expect(returned.id).toBe(id)
  expect(returned.scenes.slice(0, original.scenes.length)).toEqual(reordered.scenes)
  expect(returned.outline!.slice(0, reordered.outline!.length)).toEqual(reordered.outline)
  expect(returned.startSceneId).toBe("watch")
  expect(returned.storylines).toEqual(full.storylines)
  await page.reload()
  await enter(page, title)
  await tab("Structure").click()
  await expect(sheet.locator('[data-key="scene/answer"] .lucide-pin')).toBeVisible()
  expect(errors).toEqual([])
})

test("reorder across an outline page, recover receipts and protect the next writer", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(65000)
  await signIn(page, "editor")
  const p = example()
  const story = p.storylines![0]
  for (let n = story.beats.length + 1; n <= 42; n++)
    story.beats.push({ id: "loose-" + n, title: "Cue " + n, status: "draft", description: "Unplaced" })
  const { id } = await request(page, "createPagedScript", { project: p })
  const seen: Record<string, object[]> = {}
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (["saveScriptStoryline", "restoreScriptRevision"].includes(action)) {
      const key = action + "-" + payload.revision
      const log = (seen[key] ??= [])
      log.push(payload)
      if ([1, 2, 4].includes(payload.revision) && log.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  await enter(page, p.title)
  await button(page.locator(".pg-head"), "Storylines").click()
  const planner = panel(page)
  const header = planner.locator(".psl-head")
  const search = planner.getByPlaceholder("Filter beats")
  await search.fill("Cue 40")
  await expect(planner.locator(".psl-beat")).toHaveCount(1)
  await expect(button(planner, "Move down · Cue 40")).toHaveCount(0)
  await search.fill("")
  await button(planner, "Move down · Cue 40").click()
  const selected = planner.locator('.psl-beat[data-selected="true"]')
  await expect(selected).toContainText("Cue 40")
  await expect(selected.locator(".psl-number")).toHaveText("41")
  await expect(button(planner, "Move down · Cue 42")).toBeDisabled()
  await button(header, "Undo").click()
  await expect(selected.locator(".psl-number")).toHaveText("40")
  await button(header, "Redo").click()
  await expect(selected.locator(".psl-number")).toHaveText("41")
  await button(planner, "Add beat").click()
  const form = page.getByRole("dialog", { name: "Add beat", exact: true })
  await form.getByLabel("Title", { exact: true }).fill("Final watch")
  await button(form, "Create").click()
  await expect(selected).toContainText("Final watch")
  await expect(selected.locator(".psl-number")).toHaveText("43")
  for (const key of ["saveScriptStoryline-1", "restoreScriptRevision-2", "saveScriptStoryline-4"]) {
    expect(seen[key]).toHaveLength(2)
    expect(seen[key][1]).toEqual(seen[key][0])
  }
  await page.setViewportSize({ width: 540, height: 740 })
  await expect(button(planner, "Move up · Final watch")).toBeVisible()
  await shot(page, "boundary-" + browserName)
  for (const width of [540, 320]) {
    await page.setViewportSize({ width, height: 740 })
    expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    expect(
      await planner.locator(".psl-list").evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1)
  }
  await button(header, "Undo").click()
  await expect(selected).toContainText("Cue 40")
  await button(header, "Undo").click()
  await expect(selected.locator(".psl-number")).toHaveText("40")
  await button(header, "Redo").click()
  await expect(selected.locator(".psl-number")).toHaveText("41")
  await request(page, "saveScriptCards", {
    id,
    revision: 8,
    notes: [{ id: "watch", before: p.scenes[0].notes, after: "Second writer" }],
  })
  await button(header, "Redo").click()
  await expect(planner.getByRole("alert")).toContainText("The script changed")
  await expect(button(header, "Undo")).toBeDisabled()
  const full = await request(page, "compactScript", { id, revision: 9 })
  expect(full.scenes[0].notes).toBe("Second writer")
  expect(full.storylines![0].beats).toHaveLength(42)
  expect(full.storylines![0].beats[40].id).toBe("loose-40")
})
