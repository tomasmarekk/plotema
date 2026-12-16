import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import type { Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
const script = (p: Page) => p.locator(".script-pane")
const pair = (p: Page) => script(p).locator(".manuscript .dual-row")
const line = (p: Page, n: number) => script(p).locator(".screenplay .paragraph textarea").nth(n)
const dialog = (p: Page) => p.getByRole("dialog").last()

async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function prepare(page: Page, paired = false, extra = false) {
  const story = example()
  const b = story.scenes[0].blocks
  b[3] = { ...b[3], kind: "parenthetical", speaker: "", text: "(recognizing him)" }
  b[2].timing = { durationMs: 3100 }
  b[4].timing = { durationMs: 850, gapMs: -350 }
  if (paired) b[4].dualWith = b[2].id
  if (extra) {
    b.unshift(...Array.from({ length: 9 }, (_, i) => ({ ...b[0], id: "before" + i, text: "Preceding " + i })))
    b.push(...Array.from({ length: 100 }, (_, i) => ({ ...b[0], id: "after" + i, text: "Following " + i })))
  }
  const saved = await call(page, "save", { project: story })
  await button(page, "Refresh projects").click()
  await button(page, story.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  return saved
}

test("edit both columns in place, keep the same text selection and preserve authored timing across saves", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await prepare(page)
  const before = original.scenes[0].blocks
  const get = () => call(page, "get", { id: original.id })
  const left = line(page, 2),
    right = line(page, 4)
  await left.focus()
  await left.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 7, "backward"))
  await left.press("Control+Alt+d")
  await expect(pair(page)).toBeVisible()
  await expect(left).toBeFocused()
  expect(
    await left.evaluate((el: HTMLTextAreaElement) => [
      el.selectionStart,
      el.selectionEnd,
      el.selectionDirection,
    ]),
  ).toEqual([2, 7, "backward"])
  const row = pair(page)
  const speakers = row.locator("button.speaker")
  await expect(speakers).toHaveText(["Eli Ward", "Mara Vale"])
  const [a, b] = await speakers.evaluateAll((elements) =>
    elements.map((e) => e.getBoundingClientRect().toJSON()),
  )
  expect(a.y).toBeCloseTo(b.y, 0)
  expect(b.x).toBeGreaterThan(a.x + a.width)
  await right.press("F2")
  await expect(dialog(page)).toContainText("Mara Vale")
  await page.keyboard.press("Escape")
  await expect(right).toBeFocused()
  await right.fill("I hear you.")
  await right.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const blocks = (await get()).scenes[0].blocks
  expect(blocks[2]).toEqual(before[2])
  expect(blocks[4]).toEqual({ ...before[4], dualWith: before[2].id, text: "I hear you." })
  await page.reload()
  await button(page, original.title).click()
  await expect(row).toBeVisible()
  await button(row, "Separate dialogue").click()
  await expect(row).toHaveCount(0)
  await button(script(page), "Undo").click()
  await expect(row).toBeVisible()
  await expect(right).toHaveValue("I hear you.")
})

test("a missing or empty speech pauses the original link and can be restored or explicitly detached", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await prepare(page, true)
  const right = line(page, 4)
  await right.focus()
  await right.press("Control+a")
  await page.keyboard.press("Delete")
  await expect(button(script(page), "Pairing paused")).toBeVisible()
  await expect(right).toBeFocused()
  await page.keyboard.type("Wrong frequency.")
  await expect(pair(page)).toBeVisible()
  await expect(right).toHaveValue("Wrong frequency.")
  await button(script(page), "More actions 5").click()
  await page.getByRole("menuitem", { name: "Insert page break" }).click()
  await expect(pair(page)).toHaveCount(0)
  await button(script(page), "Pairing paused").click()
  await expect(dialog(page)).toContainText("original speeches")
  await button(dialog(page), "Remove pairing").click()
  await expect(button(script(page), "Pairing paused")).toHaveCount(0)
  await button(script(page), "Undo").click()
  await expect(button(script(page), "Pairing paused")).toBeVisible()
  await button(script(page), "Undo").click()
  await expect(pair(page)).toBeVisible()
})

test("jump to an eligible pair and verify the reader and printed page share the same two-column layout", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await prepare(page)
  await line(page, 0).focus()
  await script(page).locator(".dual-tool").click()
  await button(dialog(page), "Find next pair").click()
  await expect(line(page, 2)).toBeFocused()
  await script(page).locator(".dual-tool").click()
  await expect(pair(page)).toBeVisible()
  await button(script(page), "Read").click()
  const read = dialog(page).locator(".read-chapter").first().locator(".dual-row")
  await expect(read.locator(".dual-side").first()).toContainText("Meridian")
  await expect(read.locator(".dual-side").last()).toContainText("Eli?")
  await page.keyboard.press("Escape")
  await expect(dialog(page)).toHaveCount(0)
  await page.keyboard.press("Control+p")
  const sheet = dialog(page).locator(".proof-scroll svg.proof-paper")
  await expect(sheet).toBeVisible()
  if (!(await sheet.locator('[data-kind="character"]').count()))
    await button(dialog(page), "Next page").click()
  const cues = sheet.locator('[data-kind="character"]')
  await expect(cues.first()).toHaveText("ELI WARD")
  await expect(cues.nth(1)).toHaveText("MARA VALE")
  expect(await cues.first().getAttribute("y")).toBe(await cues.nth(1).getAttribute("y"))
  expect(Number(await cues.first().getAttribute("x"))).toBeLessThan(
    Number(await cues.nth(1).getAttribute("x")),
  )
})

test("a pair across a window boundary stays together in a compact manuscript and in passage selection", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await prepare(page, true, true)
  await page.setViewportSize({ width: 390, height: 844 })
  const row = pair(page)
  await row.scrollIntoViewIfNeeded()
  const [left, right] = await row
    .locator(".dual-side")
    .evaluateAll((items) => items.map((el) => el.getBoundingClientRect().toJSON()))
  expect(right.y).toBeGreaterThanOrEqual(left.y + left.height)
  // Review buttons intentionally sit in the manuscript margins. Check both
  // edges of their scroll container, including the paragraph controls.
  const pane = script(page).locator(".page-scroll")
  expect(await pane.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(
    await row.evaluate((el) => {
      const pane = el.closest(".page-scroll")!.getBoundingClientRect()
      return [...el.querySelectorAll("textarea,button")].every((node) => {
        const box = node.getBoundingClientRect()
        return box.left >= pane.left && box.right <= pane.right
      })
    }),
  ).toBe(true)
  await row.locator("textarea").first().focus()
  await button(script(page), "Select passage").click()
  await page.locator("#passage-13").click()
  await expect(row.locator('[data-included="true"]')).toHaveCount(3)
  await page.keyboard.press("Escape")
  await expect(row.locator("textarea").last()).toBeFocused()
})

test("a voice extension follows the correct side from a narrow editor to the reader and printed page", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await prepare(page, true)
  await page.setViewportSize({ width: 390, height: 750 })
  const speakers = pair(page).locator("button.speaker")
  await speakers.last().click()
  await expect(dialog(page)).toContainText("Applies to this entire column")
  await dialog(page).locator(".speaker-delivery .select__trigger").click()
  const option = page.getByRole("option", { name: /Off screen/ })
  await expect(option).toBeInViewport({ ratio: 0.95 })
  await option.click()
  await expect(speakers).toHaveText(["Eli Ward", "Mara Vale (O.S.)"])
  await expect(line(page, 4)).toBeFocused()
  await page.setViewportSize({ width: 1480, height: 940 })
  await button(script(page), "Read").click()
  const row = dialog(page).locator(".read-chapter").first().locator(".dual-row")
  await expect(row.locator(".dual-side b")).toHaveText(["Eli Ward", "Mara Vale (O.S.)"])
  await expect(row.locator(".dual-side").last()).toContainText("(recognizing him)")
  await page.keyboard.press("Escape")
  await expect(dialog(page)).toHaveCount(0)
  await page.keyboard.press("Control+p")
  const sheet = dialog(page).locator(".proof-scroll svg.proof-paper")
  await expect(sheet).toBeVisible()
  if (!(await sheet.locator('[data-kind="character"]').count()))
    await button(dialog(page), "Next page").click()
  const cues = sheet.locator('[data-kind="character"]')
  await expect(cues.first()).toHaveText("ELI WARD")
  await expect(cues.nth(1)).toHaveText("MARA VALE (O.S.)")
})
