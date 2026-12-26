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
  await button(modal, "Search in · Entire project").click()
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
  await expect(button(modal, "Search in · Entire project")).toBeVisible()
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

test("paged replacement reviews several scenes, retries one receipt and undoes the entire selection", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const first = project.scenes[0].blocks[2]
  first.text = Array(30).fill("Beacon").join(" ")
  first.meta!.translations = { fr: { text: "Balise", status: "final" } }
  const last = project.scenes.at(-1)!
  last.blocks[0].text = "One more Beacon."
  await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  const attempts: string[] = []
  const reviews: number[] = []
  const forbidden: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (
      ["get", "projectSearch", "projectReplace", "save", "compactScript"].includes(action) ||
      payload?.project
    )
      forbidden.push(action)
    if (action === "scriptFind" && payload.selection) reviews.push(payload.offset)
    if (action === "applyScriptReplace") {
      attempts.push(payload.requestId)
      if (attempts.length === 1) {
        const saved = await route.fetch()
        expect(saved.status()).toBe(200)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  await button(page, project.title).click()
  const reader = page.locator(".script-browser")
  const modal = page.locator(".fs-dialog")
  await button(reader, "Find and replace").click()
  await modal.getByLabel("Search script").fill("Beacon")
  await modal.getByRole("textbox", { name: "Replace", exact: true }).fill("Relay")
  const mark = (n: number) => modal.getByRole("checkbox", { name: "Select match " + n, exact: true })
  await expect(mark(2)).toBeChecked()
  await mark(2).uncheck({ force: true })
  await shot(page, "paged-matches")
  await button(modal, "Next page of matches").click()
  await mark(30).uncheck({ force: true })
  await expect(mark(31)).toBeChecked()
  await button(modal, "Replace selection").click()
  await expect(modal.locator(".fs-metrics b")).toHaveText(["29", "2", "1", "2"])
  await expect(modal.locator(".fs-hit")).toHaveCount(28)
  await button(modal, "Next page of matches").click()
  await expect(modal.locator(".fs-after")).toHaveText("One more Relay.")
  // The initial review page and approval counts share a single pass.
  expect(reviews).toEqual([28])
  await button(modal, "Previous page of matches").click()
  await expect(modal.locator(".fs-hit")).toHaveCount(28)
  expect(reviews).toEqual([28])
  await shot(page, "paged-review")
  const scene = async (position: number, revision: number) =>
    (
      await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
        id: project.id,
        revision,
        position,
        sceneId: project.scenes[position].id,
      })
    ).scene
  expect((await scene(0, 1)).blocks[2].text).toBe(first.text)
  await button(modal, "Confirm").click()
  const bar = reader.locator(".pg-wording")
  await expect(bar).toContainText("Replace · 29 · Revision 2")
  expect(attempts).toEqual([expect.any(String), attempts[0]])
  const changed = (await scene(0, 2)).blocks[2]
  expect(changed.text).toBe(
    first.text
      .split(" ")
      .map((word, i) => (i === 1 || i === 29 ? word : "Relay"))
      .join(" "),
  )
  expect(changed.meta?.voice).toBe("pickup")
  expect(changed.meta?.translations?.fr.status).toBe("review")
  expect((await scene(project.scenes.length - 1, 2)).blocks[0].text).toBe("One more Relay.")
  await button(bar, "Undo").click()
  await expect(bar).toContainText("Revision 3")
  expect((await scene(0, 3)).blocks[2]).toEqual(first)
  expect((await scene(project.scenes.length - 1, 3)).blocks[0].text).toBe("One more Beacon.")
  await button(bar, "Redo").click()
  await expect(bar).toContainText("Revision 4")
  expect((await scene(0, 4)).blocks[2]).toEqual(changed)
  expect(forbidden).toEqual([])
})

test("paged replacement narrows by speaker and refuses a change after review on a stale revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const scene = project.scenes[0]
  scene.blocks[0].text = "Listen for the bell."
  scene.blocks[2].text = "Do you hear the bell?"
  await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const reader = page.locator(".script-browser")
  await expect(button(reader, "Find and replace")).toBeEnabled()
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 760 })
    const header = reader.locator(".pg-head")
    await expect(header).toHaveAttribute("data-fit", "narrow")
    const rows = await header.evaluate((node) => {
      const centers = Array.from(node.querySelectorAll("button"))
        .map((b) => b.getBoundingClientRect())
        .filter((r) => r.width > 0)
        .map((r) => Math.round(r.y + r.height / 2))
      return new Set(centers).size
    })
    expect(rows, "Reader controls at " + width).toBe(2)
    await expect(button(reader, "Edit scene")).toBeInViewport()
    await expect(button(header, "File").locator("svg").first()).toBeVisible()
    expect(await header.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
  }
  const header = reader.locator(".pg-head")
  const strip = header.locator(".pg-actions")
  await button(header, "Show more commands").click()
  await expect.poll(() => strip.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0)
  await button(header, "Show earlier commands").click()
  await expect.poll(() => strip.evaluate((e) => e.scrollLeft)).toBe(0)
  const order = button(header, "Script order")
  await button(header, "Scene assignments").focus()
  await page.keyboard.press("Tab")
  await expect(order).toBeFocused()
  await expect(order).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(order).toBeFocused()
  await expect(order).toBeInViewport({ ratio: 1 })
  await button(reader, "Find and replace").focus()
  await page.keyboard.press("Control+h")
  const modal = page.locator(".fs-dialog")
  await modal.getByLabel("Search script").fill("bell")
  await modal.getByRole("textbox", { name: "Replace", exact: true }).fill("tide")
  await button(modal, "Search in · Script").click()
  await page.getByRole("menuitem", { name: /Current scene/ }).click()
  await expect(modal.locator(".fs-hit")).toHaveCount(2)
  await button(modal, "Any speaker").click()
  const people = page.getByRole("dialog", { name: "Any speaker", exact: true })
  await people.getByText("Eli Ward", { exact: true }).click()
  await expect(modal.locator(".fs-hit")).toHaveCount(1)
  await expect(modal.locator(".fs-hit")).toContainText("Do you hear")
  const filters = modal.locator(".fs-filters")
  expect(await filters.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
  await shot(page, "paged-speaker")
  await page.setViewportSize({ width: 390, height: 760 })
  await button(modal, "Replace all").click()
  await expect(modal.locator(".fs-metrics b").first()).toHaveText("1")
  await expect(button(modal, "Confirm")).toBeEnabled()
  await shot(page, "paged-small")
  await invoke(page, "applyScriptReplace", {
    id: project.id,
    revision: 1,
    requestId: crypto.randomUUID(),
    query: { text: "bell", areas: ["script"], sceneIds: [scene.id], replacement: "whistle" },
    selection: { all: false, ordinals: [0] },
  })
  await button(modal, "Confirm").click()
  await expect(modal.getByRole("alert")).toContainText("A newer revision exists")
  await expect(button(modal, "Confirm")).toBeDisabled()
  const now = await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
    id: project.id,
    revision: 2,
    position: 0,
    sceneId: scene.id,
  })
  expect(now.scene.blocks[0].text).toBe("Listen for the whistle.")
  expect(now.scene.blocks[2].text).toBe("Do you hear the bell?")
})

test("paged replacement changes only one locale and keeps the recording approved", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const scene = project.scenes[0]
  const line = scene.blocks[2]
  line.meta!.translations = {
    fr: { text: "Balise au large", status: "final" },
    it: { text: "Balise", status: "final" },
  }
  await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const reader = page.locator(".script-browser")
  await button(reader, "Find and replace").click()
  const modal = page.locator(".fs-dialog")
  await modal.getByLabel("Search script").fill("Balise")
  await modal.getByRole("textbox", { name: "Replace", exact: true }).fill("Phare")
  const language = modal.getByRole("combobox", { name: "Target language" })
  await language.fill("fr")
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await expect(modal.locator(".fs-hit")).toHaveCount(1)
  await button(modal, "Replace all").click()
  await expect(modal.locator(".fs-metrics b")).toHaveText(["1", "1", "0", "1"])
  await expect(modal.locator(".fs-after")).toHaveText("Phare au large")
  await button(modal, "Confirm").click()
  await expect(reader.locator(".pg-wording")).toContainText("Revision 2")
  const saved = await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
    id: project.id,
    revision: 2,
    position: 0,
    sceneId: scene.id,
  })
  const copy = saved.scene.blocks[2]
  expect(copy.text).toBe(line.text)
  expect(copy.meta?.voice).toBe("recorded")
  expect(copy.meta?.status).toBe(line.meta?.status)
  expect(copy.meta?.translations).toEqual({
    fr: { text: "Phare au large", status: "review" },
    it: { text: "Balise", status: "final" },
  })
})

test("paged search opens the exact second match in the writer and keeps the previous scene in history", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const block = project.scenes[1].blocks[1]
  block.text = "🌫️ We were lost in sea mist. More sea mist."
  await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const reader = page.locator(".script-browser")
  const command = button(reader, "Search project")
  await expect(command).toBeEnabled()
  await command.focus()
  const modal = await search(page, "sea mist")
  await expect(modal.locator(".fs-hit")).toHaveCount(2)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  const input = page.locator("#scene-write-" + block.id)
  await expect(input).toBeFocused()
  const index = block.text.lastIndexOf("sea mist")
  await expect
    .poll(() =>
      input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]),
    )
    .toEqual([index, index + 8, "forward"])
  await shot(page, "paged-range")
  await page.keyboard.press("Escape")
  await expect(reader.locator('[data-current-line="true"]')).toContainText(block.text)
  await command.focus()
  await page.keyboard.press("Control+[")
  await expect(reader.locator(".pg-scroll")).toHaveAttribute("aria-label", project.scenes[0].title)
  await command.focus()
  await page.keyboard.press("Control+f")
  await button(modal, "sea mist").click()
  await expect(modal.locator(".fs-hit")).toHaveCount(2)
  await button(modal, "Replace").click()
  await expect(modal.getByRole("checkbox", { name: "Select match 2" })).toBeChecked()
  await button(modal, "Search project").click()
  await expect(modal.getByRole("checkbox", { name: "Select match 2" })).toHaveCount(0)
})

test("paged search follows a read-only title, a choice and its translated wording", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const scene = project.scenes[1]
  scene.title = "Signalhouse"
  const first = project.scenes[0].choices[0]
  first.label = "Summon the lightkeeper"
  first.translations = { fr: { text: "Réveiller le gardien", status: "final" } }
  await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const reader = page.locator(".script-browser")
  const modal = page.locator(".fs-dialog")
  const find = async (term: string) => {
    await button(reader, "Search project").click()
    await modal.getByLabel("Search script").fill(term)
    await expect(modal.locator(".fs-hit")).toHaveCount(1)
    await button(modal, "Open result").click()
    await expect(modal).toHaveCount(0)
  }
  await find("Signalhouse")
  await expect(reader.locator(".pg-scroll")).toHaveAttribute("aria-label", scene.title)
  await find("lightkeeper")
  await expect(reader.locator('[data-selected-choice="true"]')).toContainText(first.label)
  await find("gardien")
  const localized = page.locator('.pg-loc-unit[data-highlight="true"] textarea')
  await expect(localized).toHaveAttribute("lang", "fr")
  await expect(localized).toHaveValue("Réveiller le gardien")
  await shot(page, "paged-translation")
  await page.keyboard.press("Escape")
  await expect(localized).toHaveCount(0)
  const result = await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
    id: project.id,
    sceneId: project.scenes[0].id,
    position: 0,
    revision: 1,
  })
  expect(result.scene.choices[0]).toEqual(first)
})

test("search from the writer protects a draft, selects saved text and undoes only the later replacement", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const scene = project.scenes[0]
  const line = scene.blocks[2]
  const next = project.scenes[1].blocks[1]
  next.text = "A silver compass."
  await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const reader = page.locator(".script-browser")
  const editor = page.locator(".scene-writer")
  const modal = page.locator(".fs-dialog")
  const guard = page.getByRole("dialog", { name: "Unsaved changes" })
  const read = async (position: number, revision: number) =>
    (
      await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
        id: project.id,
        sceneId: project.scenes[position].id,
        position,
        revision,
      })
    ).scene
  await button(reader, "Edit scene").click()
  const draft = editor.locator("#scene-write-" + line.id)
  const text = "Keep the silver compass safe."
  await draft.fill(text)
  await draft.press("Control+h")
  await expect(guard).toContainText("Find and replace")
  await button(guard, "Keep editing").click()
  await expect(draft).toHaveValue(text)
  await expect(modal).toHaveCount(0)
  expect((await read(0, 1)).blocks[2].text).toBe(line.text)
  await button(editor, "Search project").click()
  await expect(guard).toContainText("Search project")
  await button(guard, "Save changes").click()
  const query = modal.getByLabel("Search script")
  await query.fill("silver compass")
  await expect(modal.locator(".fs-hit")).toHaveCount(2)
  await query.press("Enter")
  await expect(draft).toBeFocused()
  await expect
    .poll(() => draft.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd)))
    .toBe("silver compass")
  await shot(page, "writer-range")
  await draft.press("Control+f")
  await button(modal, "silver compass").click()
  await expect(modal.locator(".fs-hit")).toHaveCount(2)
  await modal.locator(".fs-result").last().click()
  const second = editor.locator("#scene-write-" + next.id)
  await expect(second).toBeFocused()
  await second.press("Control+h")
  await query.fill("silver compass")
  await modal.getByRole("textbox", { name: "Replace", exact: true }).fill("copper key")
  await button(modal, "Replace all").click()
  await button(modal, "Confirm").click()
  const bar = reader.locator(".pg-wording")
  await expect(bar).toContainText("Replace · 2 · Revision 3")
  await expect(reader.locator(".pg-scroll")).toHaveAttribute("aria-label", project.scenes[1].title)
  expect((await read(0, 3)).blocks[2].text).toBe("Keep the copper key safe.")
  expect((await read(1, 3)).blocks[1].text).toBe("A copper key.")
  await button(bar, "Undo").click()
  await expect(bar).toContainText("Revision 4")
  expect((await read(0, 4)).blocks[2].text).toBe(text)
  expect((await read(1, 4)).blocks[1].text).toBe(next.text)
})
