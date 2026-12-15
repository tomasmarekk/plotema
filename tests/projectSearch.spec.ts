import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1540, height: 1010 },
})

async function invoke<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}

async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")

  return saved
}

async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_QA_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/find-" + name + ".png", animations: "disabled" })
}

async function search(page: Page, text: string, replacement?: string) {
  await page.keyboard.press(replacement === undefined ? "Control+k" : "Control+h")
  const modal = page.locator(".fs-dialog")
  await modal.getByLabel("Search script").fill(text)
  if (replacement !== undefined) await modal.getByLabel("Replace", { exact: true }).fill(replacement)
  return modal
}
const load = (page: Page, id: string) => invoke(page, "get", { id })

test("search a group and a speaker, open an exact script range, and recall a recent query", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  project.scenes[1].blocks[1].text = "🌫️ We were lost in the fog. The bus fare home."
  const saved = await enter(page, project)
  const modal = await search(page, "the")
  await button(modal, "Whole words").click()
  await expect(modal.locator(".fs-hit").first()).toBeVisible()
  await shot(page, "all")
  await button(modal, "Search in").click()
  await page.getByRole("menuitem", { name: /The Call/ }).click()
  const actor = modal.getByRole("combobox", { name: "Any speaker" })
  await actor.fill("Eli")
  await page.getByRole("option", { name: /Eli Ward/ }).click()
  await button(modal, "Paragraph type").click()
  await page.getByRole("menuitem", { name: /Dialogue/ }).click()
  await modal.getByLabel("Search script").fill("fog")
  await expect(modal.locator(".fs-hit")).toHaveCount(1)
  await shot(page, "narrowed")
  await modal.getByLabel("Search script").press("Enter")
  const line = page.locator("#b-" + saved.scenes[1].blocks[1].id)
  await expect(line).toBeFocused()
  await expect
    .poll(() =>
      line.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd)),
    )
    .toBe("fog")
  await page.keyboard.press("Control+f")
  await button(modal, "fog").click()
  await expect(button(modal, "Whole words")).toHaveAttribute("aria-pressed", "true")
  await expect(modal.locator(".fs-hit").first()).toBeVisible()
  await page.keyboard.press("Escape")
})

test("select matches on several pages, inspect pickups and approvals, undo and redo one rewrite", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example(),
    line = project.scenes[0].blocks[2]
  line.text = Array(60).fill("Beacon").join(" ")
  line.meta!.translations = { fr: { text: "Balise", status: "final" } }
  const saved = await enter(page, project)
  const modal = await search(page, "Beacon", "Signal")
  const mark = (n: number) => modal.getByRole("checkbox", { name: "Select match " + n, exact: true })
  const latest = async () => (await load(page, saved.id)).scenes[0].blocks[2]
  await expect(mark(2)).toBeChecked()
  await mark(2).uncheck({ force: true })
  await button(modal, "Next page of matches").click()
  await expect(mark(31)).toBeChecked()
  await mark(31).uncheck({ force: true })
  await button(modal, "Next page of matches").click()
  await expect(mark(60)).toBeChecked()
  await button(modal, "Replace selection").click()
  await expect(modal.locator(".fs-metrics b")).toHaveText(["58", "1", "1", "2"])
  await expect(modal.locator(".fs-hit")).toHaveCount(28)
  await expect(modal.locator(".fs-after").first()).toHaveText(/^Signal Beacon Signal Signal /)
  await expect(modal.locator(".fs-after").last()).toHaveText(/Signal Signal Beacon Signal/)
  await shot(page, "preview")
  expect((await load(page, saved.id)).revision).toBe(saved.revision)
  await button(modal, "Back").click()
  await expect(mark(60)).toBeChecked()
  await button(modal, "Previous page of matches").click()
  await expect(mark(31)).not.toBeChecked()
  await button(modal, "Replace selection").click()
  await button(modal, "Confirm").click()
  const expected = line.text
    .split(" ")
    .map((word, i) => ([1, 30].includes(i) ? word : "Signal"))
    .join(" ")
  await expect.poll(async () => (await latest()).text).toBe(expected)
  expect((await latest()).meta).toMatchObject({
    status: "review",
    voice: "pickup",
    translations: { fr: { text: "Balise", status: "review" } },
  })
  await page.keyboard.press("Control+z")
  await expect.poll(async () => (await latest()).text).toBe(line.text)
  expect((await latest()).meta).toEqual(line.meta)
  await page.keyboard.press("Control+Shift+z")
  await expect.poll(async () => (await latest()).text).toBe(expected)
})

test("search translations and related records directly from other workspaces", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = example()
  p.scenes[0].blocks[2].meta!.translations = { fr: { text: "Le courant de minuit", status: "draft" } }
  await enter(page, p)
  const modal = await search(page, "minuit")
  const locale = modal.getByRole("combobox", { name: "Translation language" })
  await locale.fill("fr")
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await expect(modal.locator(".fs-hit")).toHaveCount(1)
  await modal.locator(".fs-result").click()
  await expect(page.locator("textarea:visible").first()).toHaveValue("Le courant de minuit")
  await search(page, "Believes him")
  await modal.locator(".fs-result").first().click()
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Turning point" })).toHaveValue(
    "Believes him",
  )
  await page.keyboard.press("Escape")
  await search(page, "Break the silence")
  await modal.locator(".fs-result").first().click()
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Title" })).toHaveValue(
    "Break the silence",
  )
})

test("filter in a narrow window, recover from an invalid pattern and cancel an isolated replacement", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const saved = await enter(page, example())
  await page.setViewportSize({ width: 390, height: 770 })
  const modal = await search(page, "[", "New Point")
  await button(modal, "Regular expression").click()
  await expect(modal.getByRole("alert")).toHaveText("Check the regular expression.")
  await modal.getByLabel("Search script").fill("North +Point")
  await expect(modal.locator(".fs-hit").first()).toBeVisible()
  await shot(page, "phone")
  await button(modal, "Filters").click()
  await expect(button(modal, "Search in")).toBeVisible()
  await shot(page, "filters")
  await button(modal, "Filters").click()
  await modal.locator(".fs-result").first().click()
  await expect(modal.locator(".fs-metrics b").first()).toHaveText("1")
  await expect(button(modal, "Confirm")).toBeEnabled()
  await shot(page, "phone-preview")
  await page.keyboard.press("Escape")
  await expect(modal.getByLabel("Search script")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(modal).toHaveCount(0)
  expect((await load(page, saved.id)).revision).toBe(saved.revision)
})

test("refuse a stale selection after another editor saves the same project", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const saved = await enter(page, example())
  const modal = await search(page, "Meridian", "Ferry")
  await expect(modal.locator(".fs-hit").first()).toBeVisible()
  const changed = structuredClone(saved)
  changed.scenes[0].blocks[0].text = "The Meridian is already here."
  const remote = await invoke(page, "save", { project: changed })
  await button(modal, "Replace all").click()
  await expect(modal.getByRole("alert")).toContainText("A newer revision exists")
  await expect(button(modal, "Confirm")).toHaveCount(0)
  await page.keyboard.press("Escape")
  expect(await load(page, saved.id)).toEqual(remote)
})
