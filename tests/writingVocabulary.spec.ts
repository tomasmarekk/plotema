import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1440, height: 900 },
})

const title = "Writing vocabulary"
const dialog = (page: Page) => page.getByRole("dialog", { name: title, exact: true })
const field = (page: Page, name: string) => dialog(page).getByRole("textbox", { name, exact: true })
const click = (page: Page, name: string) => button(dialog(page), name).click()

async function call(page: Page, action: "save" | "get", payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function prepare(page: Page, project = example()) {
  const saved = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  const first = saved.scenes[0].blocks[0]
  const input = page.locator("#b-" + first.id)
  await expect(input).toHaveValue(first.text)
  const read = () => call(page, "get", { id: saved.id })
  async function revision(number: number) {
    await expect.poll(async () => (await read()).revision).toBe(number)
    const snapshot = await read()
    expect(snapshot.scenes).toEqual(saved.scenes)
    return snapshot.writingTerms ?? []
  }
  return { saved, input, read, revision }
}

async function open(page: Page, selection = false) {
  await button(page.locator(".script-pane"), "Writing suggestions").click()
  const name = selection ? "Save selection to vocabulary" : title
  await page.getByRole("menuitem", { name, exact: true }).click()
  await expect(dialog(page)).toBeVisible()
}

test("save selected words, reopen by abbreviation and edit the same entry without rewriting the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, input, revision } = await prepare(page)
  const phrase = "Fog swallows"
  await input.focus()
  await input.press("Control+Home")
  for (const _ of phrase) await input.press("Shift+ArrowRight")
  await open(page, true)
  await expect(field(page, "Suggested text")).toHaveValue(phrase)
  await field(page, "Abbreviation").fill("fgw")
  await click(page, "Save")
  await expect(dialog(page)).toBeHidden()
  const terms = await revision(saved.revision + 1)
  expect(terms).toEqual([{ id: expect.any(String), kind: "phrase", text: phrase, shortcut: "fgw" }])

  await page.reload()
  await button(page, saved.title).click()
  await open(page)
  await click(page, "Saved")
  const search = field(page, "Search vocabulary")
  await search.fill("fgw")
  const entry = dialog(page).getByRole("button", { name: /^Edit entry · Fog swallows ·/ })
  await expect(entry).toBeVisible()
  await search.press("ArrowDown")
  await expect(entry).toBeFocused()
  await entry.press("Enter")
  await expect(field(page, "Abbreviation")).toHaveValue("fgw")
  await field(page, "Suggested text").fill("Fog envelops")
  await field(page, "Abbreviation").press("Control+s")
  await expect(dialog(page)).toBeHidden()
  expect(await revision(saved.revision + 2)).toEqual([{ ...terms[0], text: "Fog envelops" }])
  await input.press("Control+z")
  expect(await revision(saved.revision + 3)).toEqual(terms)
})

test("hiding and restoring a project suggestion preserves the cast and the manuscript", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, read, revision } = await prepare(page)
  await open(page)
  await click(page, "From project")
  await field(page, "Search vocabulary").fill("Mara Vale")
  await click(page, "Hide suggestion · Mara Vale")
  await click(page, "Hidden")
  await expect(button(dialog(page), "Restore suggestion · Mara Vale")).toBeVisible()
  expect(await read()).toEqual(saved)
  await click(page, "Save")
  await expect(dialog(page)).toBeHidden()
  expect(await revision(saved.revision + 1)).toEqual([
    { id: expect.any(String), kind: "phrase", text: "Mara Vale", hidden: true },
  ])
  await open(page)
  await click(page, "Hidden")
  await click(page, "Restore suggestion · Mara Vale")
  await expect(dialog(page)).toContainText("No matching suggestions")
  await click(page, "Save")
  await expect(dialog(page)).toBeHidden()
  expect(await revision(saved.revision + 2)).toEqual([])
  expect((await read()).characters).toEqual(saved.characters)
  await open(page)
  await field(page, "Search vocabulary").fill("Mara Vale")
  await expect(button(dialog(page), "Hide suggestion · Mara Vale")).toBeVisible()
})

test("compact vocabulary rejects invalid and duplicate entries and can discard staged changes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  project.writingTerms = [{ id: "bell", kind: "phrase", text: "Sound the bell" }]
  const { saved, read } = await prepare(page, project)
  await open(page)
  await page.setViewportSize({ width: 390, height: 720 })
  await click(page, "Add entry")
  const text = field(page, "Suggested text")
  const shortcut = field(page, "Abbreviation")
  const save = button(dialog(page), "Save")
  const stage = button(dialog(page), "Apply and continue editing")
  await expect(save).toBeDisabled()
  await text.fill("  Sound the bell  ")
  await expect(dialog(page).getByRole("alert")).toHaveText("This text already exists in this category.")
  await expect(save).toBeDisabled()
  await expect(stage).toBeDisabled()
  await text.fill("海".repeat(171))
  await expect(dialog(page).getByRole("alert")).toContainText("512 UTF-8 bytes")
  await expect(save).toBeDisabled()
  await text.fill("Secure the gangway")
  await shortcut.fill("🔔".repeat(13))
  await expect(save).toBeDisabled()
  await shortcut.fill("sgw")
  await stage.click()
  await expect(dialog(page).getByRole("button", { name: /^Edit entry · Secure the gangway ·/ })).toBeVisible()
  await click(page, "Delete · Sound the bell")
  await expect(dialog(page)).not.toContainText("Sound the bell")
  await expect(save).toBeEnabled()
  await click(page, "Cancel")
  const discard = page.getByRole("dialog", { name: "Discard vocabulary changes?" })
  await button(discard, "Discard").click()
  await expect(dialog(page)).toBeHidden()
  await expect(discard).toBeHidden()
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await click(page, "Saved")
  await expect(button(dialog(page), "Delete · Sound the bell")).toBeVisible()
  await expect(dialog(page)).not.toContainText("Secure the gangway")
  expect(await read()).toEqual(saved)
})
