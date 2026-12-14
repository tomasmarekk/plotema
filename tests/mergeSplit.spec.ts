import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { removeScene, splitScene, type Project } from "../src/model"
import { test, button, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

async function call(page: Page, action: string, payload: object): Promise<Project> {
  const result = await page.request.post(new URL("/api/call", page.url()).href, {
    headers: { Origin: new URL(page.url()).origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(result.status()).toBe(200)
  return result.json()
}

async function scene(page: Page) {
  const before = example()
  const original = await call(page, "save", { project: before })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await expect(page.locator(".scene-title")).toHaveText(original.scenes[0].title)
  return original
}

test("the merged script follows a rewritten line through a scene split and rechecks approvals", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await scene(page)
  const first = original.scenes[0]
  const dialog = page.getByRole("dialog", { name: "Merge changes" })
  const reply = first.blocks[4]
  const split = splitScene(original, first.id, first.blocks[1].id, "The voice on the line")
  const version = split.scenes[1]
  const moved = version.blocks.find((b) => b.id === reply.id)!
  moved.meta = {
    ...moved.meta,
    assignee: "Riley",
    status: "final",
    voice: "recorded",
    translations: { es: { status: "final", text: "¿Eli?" } },
  }
  const other = await call(page, "save", { project: split })
  const line = page.locator(".manuscript .paragraph textarea").nth(4)
  const updated = "Is it really you, Eli?"
  await line.fill(updated)
  await button(page, "Review changes").click()
  await expect(dialog.getByText("Approvals to revisit", { exact: false })).toBeVisible()
  await expect(dialog.locator(".merge-notices")).toContainText("Pickup")
  await expect(dialog.locator(".merge-notices")).toContainText("es")
  await button(dialog, "My draft").click()
  await expect(dialog.locator(".merge-changes")).toContainText("The voice on the line")
  if (process.env.PLOTEMA_MERGE_SHOTS)
    await page.screenshot({ path: "target/merge-split.png", animations: "disabled" })
  await button(dialog, "Save merge").click()
  await expect(dialog).toHaveCount(0)
  const final = await call(page, "get", { id: original.id })
  expect(final.revision).toBe(other.revision + 1)
  expect(final.outline).toEqual(other.outline)
  expect(final.scenes[0].choices[0].target).toBe(version.id)
  expect(final.scenes[1].choices).toEqual(first.choices)
  expect(final.scenes.flatMap((s) => s.blocks.filter((b) => b.id === reply.id))).toHaveLength(1)
  expect(final.scenes[1].blocks.find((b) => b.id === reply.id)).toMatchObject({
    text: updated,
    speaker: reply.speaker,
    meta: {
      assignee: "Riley",
      status: "review",
      voice: "pickup",
      translations: { es: { text: "¿Eli?", status: "review" } },
    },
  })
  await expect(page.locator(".scene-title")).toHaveText(version.title)
})

test("leaving a comparison keeps the unsent draft and the saved revision separate", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const before = await scene(page)
  await button(page, "Settings").click()
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Dark / })
    .click()
  await page.getByRole("option", { name: "Light", exact: true }).click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await button(page.getByRole("dialog", { name: "Settings" }), "Close").click()
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0)
  before.scenes[0].blocks[0].text = "A single bell breaks the silence."
  const saved = await call(page, "save", { project: before })
  const line = page.locator(".manuscript .paragraph textarea").first()
  const local = "A bell rings in the fog. A second answers."
  await line.fill(local)
  await button(page, "Review changes").click()
  const dialog = page.getByRole("dialog", { name: "Merge changes" })
  await button(dialog, "Keep mine").click()
  for (const [width, height] of [
    [880, 600],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(button(dialog, "Review result")).toBeInViewport()
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    if (process.env.PLOTEMA_MERGE_SHOTS)
      await page.screenshot({ path: "target/merge-light-" + width + ".png", animations: "disabled" })
  }
  await button(dialog, "Close").click()
  const prompt = page.getByRole("dialog", { name: "Leave comparison" })
  await button(prompt, "Cancel").click()
  await expect(button(dialog, "Keep mine")).toHaveAttribute("aria-pressed", "true")
  await button(dialog, "Close").click()
  await button(prompt, "Leave comparison").click()
  await expect(dialog).toHaveCount(0)
  await expect(line).toHaveValue(local)
  await expect(button(page, "Review changes")).toBeVisible()
  expect(await call(page, "get", { id: before.id })).toEqual(saved)
})

test("batch decisions respect the filter across pages and preserve hand-written wording", async ({
  page,
  signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const original = example()
  const first = original.scenes[0]
  first.blocks = Array.from({ length: 36 }, (_, i) => ({
    id: "call" + i,
    kind: "dialogue" as const,
    speaker: "mara",
    text: (i === 35 ? "Final" : "Radio") + " call " + i + " before sunrise.",
  }))
  const before = await call(page, "save", { project: original })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await expect(page.locator(".scene-title")).toHaveText(first.title)
  for (const line of before.scenes[0].blocks) line.text = line.text.replace("before sunrise.", "at noon.")
  await call(page, "save", { project: before })
  const lines = page.locator(".manuscript .paragraph textarea")
  await expect(lines).toHaveCount(first.blocks.length)
  for (const [i, row] of first.blocks.entries())
    await lines.nth(i).fill(row.text.replace("before sunrise.", "at dusk."))
  await page.keyboard.press("Control+s")
  const dialog = page.getByRole("dialog", { name: "Merge changes" })
  await button(page, "Review changes").click()
  await button(dialog, "Write another version").click()
  const special = "This is the first call of the night."
  await dialog.getByLabel("Custom wording").fill(special)
  await dialog.getByLabel("Filter", { exact: true }).fill("Radio call")
  await button(dialog, "Resolve matching text").click()
  await page.getByRole("menuitem", { name: "Keep mine · 34" }).click()
  const prompt = page.getByRole("dialog", { name: "Resolve matching text" })
  await button(prompt, "Keep mine · 34").click()
  await expect(prompt).toHaveCount(0)
  await expect(button(dialog, "Review result")).toBeDisabled()
  await button(dialog, "Next unresolved").click()
  await expect(dialog).toContainText("Final call 35")
  await button(dialog, "Keep latest").click()
  await button(dialog, "Review result").click()
  await button(dialog, "Save merge").click()
  await expect(dialog).toHaveCount(0)
  const final = await call(page, "get", { id: original.id })
  const expected = first.blocks.map((r) => r.text.replace("before sunrise.", "at dusk."))
  expected[0] = special
  expected[35] = before.scenes[0].blocks[35].text
  expect(final.scenes[0].blocks.map((b) => b.text)).toEqual(expected)
})

test("keeping a scene after a concurrent deletion recovers sibling lines, choices and storyline links", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await scene(page)
  const entry = original.scenes[0]
  const target = original.scenes[1]
  const afterDelete = removeScene(original, target.id)
  afterDelete.scenes[0].notes = "Independent camera note"
  const saved = await call(page, "save", { project: afterDelete })
  await page.locator(".scene-link").filter({ hasText: target.title }).click()
  await expect(page.locator(".scene-title")).toHaveText(target.title)
  const newText = "Do you remember what you left in my coat?"
  await page.locator(".manuscript .paragraph textarea").first().fill(newText)
  await button(page, "Review changes").click()
  const dialog = page.getByRole("dialog", { name: "Merge changes" })
  await expect(dialog.locator(".merge-versions")).toContainText("Removed")
  await expect(dialog.locator(".merge-versions")).toContainText(newText)
  await button(dialog, "Keep mine").click()
  await button(dialog, "Review result").click()
  await expect(button(dialog, "Save merge")).toBeEnabled()
  await button(dialog, "Save merge").click()
  await expect(dialog).toHaveCount(0)
  const final = await call(page, "get", { id: original.id })
  expect(final.revision).toBe(saved.revision + 1)
  expect(final.scenes[0].notes).toBe(afterDelete.scenes[0].notes)
  expect(final.scenes[0].choices).toEqual(entry.choices)
  expect(final.scenes[1].blocks.slice(1)).toEqual(target.blocks.slice(1))
  expect(final.scenes[1].blocks[0].text).toBe(newText)
  expect(final.scenes[1].choices).toEqual(target.choices)
  expect(final.outline).toEqual(original.outline)
  expect(final.storylines).toEqual(original.storylines)
})
