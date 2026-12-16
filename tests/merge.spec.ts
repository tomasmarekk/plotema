import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test as studio, users } from "./accountServer"

const line = (page: Page, number: number) => page.locator(".manuscript .paragraph textarea").nth(number - 1)
const saved = (page: Page) => expect(page.locator(".save-state")).toHaveText("Saved")
const merge = (page: Page) => page.getByRole("dialog", { name: "Merge changes", exact: true })

async function open(page: Page) {
  await button(page, "The Last Signal").click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
}

// Two real editor accounts, independent cookies and a private database per test.
// The writer reconciling the draft has edit permission without ownership.
const test = studio.extend<{ colleague: Page }>({
  colleague: async ({ browser, page, signIn }, use) => {
    const owner = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    try {
      await signIn(owner, "editor")
      await button(owner, "Sample project").click()
      await button(owner, "Project access").click()
      const access = owner.getByRole("dialog", { name: "Project access" })
      const name = users.successor.displayName
      await access.getByLabel("Find people").fill(users.successor.username)
      await button(access, "Add · " + name).click()
      await button(access, "Role · " + name).click()
      await owner.getByRole("menuitem", { name: "Editor", exact: true }).click()
      await button(access, "Save changes").click()
      await expect(access).toHaveCount(0)
      await signIn(page, "successor")
      await open(page)
      await expect(button(page, "Project access")).toHaveCount(0)
      await use(owner)
    } finally {
      await owner.close()
    }
  },
})

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

async function capture(page: Page, stage: "edit" | "review" | "stale") {
  if (process.env.PLOTEMA_MERGE_SHOTS !== "1") return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/merge-" + stage + ".png", animations: "disabled" })
}

async function review(page: Page) {
  await page.bringToFront()
  await button(page, "Review changes").click()
  await expect(merge(page)).toBeVisible()
  return merge(page)
}

async function finish(page: Page) {
  const dialog = merge(page)
  await button(dialog, "Save merge").click()
  await expect(dialog).toHaveCount(0)
  await saved(page)
  await expect(button(page, "Review changes")).toHaveCount(0)
}

const mine = {
  fog: "A foghorn sounds twice. Mara draws a line in the salt on the glass.",
  call: "North Point, this is the Meridian. We’ve lost the coast. Is your lamp still turning?",
  reply: "Eli? Say my name.",
}
const latest = {
  fog: "Fog seals the windows. The lens turns once, then shudders to a stop.",
  call: "North Point, this is the Meridian. Your light is behind us. How can that be?",
  reply: "Eli? You went down with the ship.",
}
const custom = "North Point, this is the Meridian. We’ve lost the coast, but your light is behind us."

test("combine separate edits, choose overlapping words and save only after review", async ({
  page,
  colleague,
}) => {
  const first = "Mist swallows the panes. The great lens turns, washing the room in blue every five seconds."
  const second = "Mist swallows the walls. The old lens turns, washing the room in red every seven seconds."
  const combined = "Mist swallows the panes. The old lens turns, washing the room in red every five seconds."
  await line(colleague, 1).fill(second)
  await saved(colleague)
  await line(page, 1).fill(first)
  const dialog = await review(page)
  const popup = page.getByRole("dialog", { name: "Combine wording", exact: true })
  await button(dialog, "Combine wording").click()
  const take = button(popup, "Use combined text")
  await expect(take).toBeDisabled()
  const preview = popup.locator(".mw-preview")
  await expect(preview).toHaveText(
    "Mist swallows the windows. The old lens turns, washing the room in gold every five seconds.",
  )
  await expect(popup.getByRole("status")).toContainText("2")
  const size = page.viewportSize()!
  for (const width of [size.width, 320]) {
    await page.setViewportSize({ width, height: 740 })
    await expect
      .poll(() =>
        popup.evaluate((root) => {
          const choices = root.querySelector(".mw-choices")!
          const options = [...choices.querySelectorAll("button")]
          return (
            root.scrollWidth <= root.clientWidth + 1 &&
            options.length === 3 &&
            options.every((option) => Math.abs(choices.clientWidth - option.offsetWidth) <= 1)
          )
        }),
      )
      .toBe(true)
  }
  await page.setViewportSize(size)
  await button(popup, "My draft · panes").click()
  await expect(take).toBeDisabled()
  await button(popup, "Next unresolved").click()
  await button(popup, "Latest saved · red").click()
  await expect(preview).toHaveText(combined)
  await expect(preview.locator("button:not([tabindex='-1'])")).toHaveCount(1)
  await preview.getByText("Mist", { exact: true }).click()
  await button(popup, "Original · Fog").click()
  await expect(preview).toHaveText(combined.replace("Mist", "Fog"))
  await button(popup, "Both drafts · Mist").click()
  await take.click()
  const customText = dialog.getByLabel("Custom wording", { exact: true })
  await expect(customText).toHaveValue(combined)
  const edited = combined.replace("turns", "stutters")
  await customText.fill(edited)
  await button(dialog, "Combine wording").click()
  await expect(button(popup, "Replace custom wording")).toBeDisabled()
  await button(popup, "Cancel").click()
  await expect(customText).toHaveValue(edited)
  await colleague.reload()
  await open(colleague)
  await expect(line(colleague, 1)).toHaveValue(second)
  await button(dialog, "Review result").click()
  await expect(dialog).toContainText(edited)
  await finish(page)
  await colleague.reload()
  await open(colleague)
  await expect(line(colleague, 1)).toHaveValue(edited)
})

test("combine separate words without making a choice and keep the result across an unrelated save", async ({
  page,
  colleague,
}) => {
  const original = await line(page, 3).inputValue()
  const earlier = original.replace("North", "West")
  const later = original.replace("see", "hear")
  const combined = earlier.replace("see", "hear")
  await line(colleague, 3).fill(later)
  await saved(colleague)
  await line(page, 3).fill(earlier)
  const dialog = await review(page)
  await button(dialog, "Combine wording").click()
  const popup = page.getByRole("dialog", { name: "Combine wording", exact: true })
  await expect(popup.locator(".mw-preview")).toHaveText(combined)
  await button(popup, "Use combined text").click()
  await expect(dialog.getByLabel("Custom wording", { exact: true })).toHaveValue(combined)
  await button(dialog, "Review result").click()
  await expect(button(dialog, "Save merge")).toBeEnabled()
  await line(colleague, 1).fill("The lens stops turning.")
  await saved(colleague)
  await button(dialog, "Save merge").click()
  await button(dialog, "Check latest revision").click()
  await expect(dialog.getByLabel("Custom wording", { exact: true })).toHaveValue(combined)
  await button(dialog, "Review result").click()
  await finish(page)
  await expect(line(page, 1)).toHaveValue("The lens stops turning.")
  await expect(line(page, 3)).toHaveValue(combined)
})

test("resolve three rewrites in script order and save the selected wording", async ({ page, colleague }) => {
  await line(colleague, 1).fill(latest.fog)
  await line(colleague, 3).fill(latest.call)
  await line(colleague, 5).fill(latest.reply)
  await saved(colleague)
  await line(page, 1).fill(mine.fog)
  await line(page, 3).fill(mine.call)
  await line(page, 5).fill(mine.reply)
  const dialog = await review(page)
  const result = button(dialog, "Review result")
  await expect(result).toBeDisabled()
  await button(dialog, "Keep latest").click()
  await button(dialog, "Next unresolved").click()
  await expect(dialog).toContainText(mine.call)
  await expect(dialog).toContainText(latest.call)
  await button(dialog, "Write another version").click()
  await dialog.getByLabel("Custom wording", { exact: true }).fill(custom)
  await capture(page, "edit")
  await expect(result).toBeDisabled()
  await button(dialog, "Next unresolved").click()
  await button(dialog, "Keep mine").click()
  await result.click()
  await expect(button(dialog, "Save merge")).toBeEnabled()
  await expect(dialog).toContainText(latest.call)
  await expect(dialog).toContainText(custom)
  await expect(dialog).toContainText(mine.reply)
  await capture(page, "review")
  await button(dialog, "My draft").click()
  await expect(dialog).toContainText(mine.fog)
  await expect(dialog).toContainText(latest.fog)
  await expect(dialog).toContainText(custom)
  await finish(page)
  await colleague.reload()
  await open(colleague)
  for (const writer of [page, colleague]) {
    await expect(line(writer, 1)).toHaveValue(latest.fog)
    await expect(line(writer, 3)).toHaveValue(custom)
    await expect(line(writer, 5)).toHaveValue(mine.reply)
  }
})

test("independent edits combine directly and undo restores the colleague's saved revision", async ({
  page,
  colleague,
}) => {
  const original = await line(page, 3).inputValue()
  await line(colleague, 1).fill(latest.fog)
  await saved(colleague)
  await line(page, 3).fill(mine.call)
  const dialog = await review(page)
  await expect(button(dialog, "Save merge")).toBeEnabled()
  await expect(button(dialog, "Keep mine")).toHaveCount(0)
  await finish(page)
  await expect(line(page, 3)).toHaveValue(mine.call)
  await expect(line(page, 1)).toHaveValue(latest.fog)
  await page.keyboard.press("Control+z")
  await expect(line(page, 3)).toHaveValue(original)
  await expect(line(page, 1)).toHaveValue(latest.fog)
  await saved(page)
  await colleague.reload()
  await open(colleague)
  await expect(line(colleague, 3)).toHaveValue(original)
  await expect(line(colleague, 1)).toHaveValue(latest.fog)
})

test("a newer save invalidates only the changed decision and preserves custom wording for recovery", async ({
  page,
  colleague,
}) => {
  await line(colleague, 1).fill(latest.fog)
  await line(colleague, 3).fill(latest.call)
  await saved(colleague)
  await line(page, 1).fill(mine.fog)
  await line(page, 3).fill(mine.call)
  const dialog = await review(page)
  await button(dialog, "Keep mine").click()
  await button(dialog, "Next unresolved").click()
  await button(dialog, "Write another version").click()
  await dialog.getByLabel("Custom wording", { exact: true }).fill(custom)
  const result = button(dialog, "Review result")
  await result.click()
  const submit = button(dialog, "Save merge")
  await expect(submit).toBeEnabled()

  const newer = "North Point, this is the Meridian. Your light is behind us. We can see two shores."
  await line(colleague, 3).fill(newer)
  await saved(colleague)
  await submit.click()
  await expect(dialog.getByRole("alert")).toContainText("A new revision arrived")
  await expect(submit).toBeDisabled()
  await capture(page, "stale")
  await button(dialog, "Check latest revision").click()
  await expect(dialog).toContainText(newer)
  await expect(result).toBeDisabled()
  await dialog.getByRole("button", { name: /Earlier wording/ }).click()
  await expect(dialog.getByText(custom, { exact: true })).toBeVisible()
  await button(dialog, "Keep latest").click()
  await result.click()
  await finish(page)
  await expect(line(page, 1)).toHaveValue(mine.fog)
  await expect(line(page, 3)).toHaveValue(newer)
})

test("losing edit access during review offers typed wording separately from the local draft", async ({
  page,
  colleague,
}) => {
  test.setTimeout(45000)
  await line(colleague, 1).fill(latest.fog)
  await saved(colleague)
  await line(page, 1).fill(mine.fog)
  const dialog = await review(page)
  await button(dialog, "Write another version").click()
  const typed = "The fog spills in through a crack in the glass."
  await dialog.getByLabel("Custom wording").fill(typed)
  await button(colleague, "Project access").click()
  const roles = colleague.getByRole("dialog", { name: "Project access" })
  await button(roles, "Remove · " + users.successor.displayName).click()
  await button(roles, "Save changes").click()
  await expect(roles).toHaveCount(0)
  await page.bringToFront()
  const recover = button(page, "Download custom wording")
  await expect(recover).toBeVisible({ timeout: 14500 })
  const file = page.waitForEvent("download")
  await recover.click()
  expect(await readFile(await (await file).path(), "utf8")).toBe(typed)
  await expect(dialog).toHaveCount(0)
  const projectFile = page.waitForEvent("download")
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Download/ })
    .click()
  const draft = JSON.parse(await readFile(await (await projectFile).path(), "utf8"))
  expect(draft.scenes[0].blocks[0].text).toBe(mine.fog)
  await expect(button(page, "The Last Signal")).toHaveCount(0)
})
