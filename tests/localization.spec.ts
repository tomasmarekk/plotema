import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { wave } from "./wave"
import { type Asset, type Project, makeChoice, makeProject, makeBlock, makeScene } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})
async function request<T = Project>(
  page: Page, action: string, payload: object, username = users.editor.username,
): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}
async function open(page: Page, project: Project) {
  const p = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(page.locator(".scene-title")).toHaveText(p.scenes[0].title)
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Localization").click()
  const desk = page.locator(".lz")
  await expect(desk).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  const read = () => request(page, "get", { id: p.id })
  return { desk, read }
}
const modal = (page: Page) => page.getByRole("dialog")

function sample() {
  const p = makeProject("Long watch", "Waiting room")
  const scene = p.scenes[0]
  p.characters = [{ id: "pilot", name: "Rae", color: "#5282ff", description: "Pilot" }]
  scene.blocks = [
    { ...makeBlock("dialogue", "Meridian here, {officer}.", "pilot"), timing: { durationMs: 1200 } },
    {
      ...makeBlock("dialogue", "Again.", "pilot"),
      meta: { translations: { fr: { text: "Encore.", status: "final" } } },
    },
    makeBlock("dialogue", "Again.", "pilot"),
    makeBlock("action", "Again."),
  ]
  scene.choices = [makeChoice(scene.id, "Start over")]
  return p
}
const input = (page: Page) => page.getByRole("textbox", { name: "Target text · fr" })
async function glossaryShot(page: Page, name: string) {
  if (!process.env.PLOTEMA_GLOSSARY_SHOTS) return
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/glossary-" + name + ".png", animations: "disabled" })
}

test("compare inconsistent final translations across pages and resolve the only differing choice", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Night crossings", "Port of arrival")
  const port = project.scenes[0]
  const source = "Board the ferry and wait for the pilot to signal before leaving the lower deck."
  const tail = " et attendre le signal du pilote avant de quitter le pont inférieur."
  const usual = "Monter sur le ferry" + tail
  const different = "Embarquer à bord du traversier" + tail
  const crossings = Array.from({ length: 41 }, (_, i) => {
    const scene = makeScene(i === 40 ? "Last departure" : "Crossing " + (i + 1))
    const choice = makeChoice(port.id, source)
    choice.translations = { fr: { text: i === 40 ? different : usual, status: "final" } }
    scene.choices = [choice]
    return scene
  })
  const last = crossings[40]
  last.status = "review"
  const outlier = last.choices[0]
  project.scenes = [...crossings, port]
  const { id } = await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "en", theme: "dark" })))
  await page.reload()
  const actions: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
  })
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Script text" }).click()
  const directory = page.locator(".pg-directory")
  await button(directory, "Paragraph filters").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filters.getByRole("combobox", { name: "Target language" }).fill("fr")
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await filters.getByRole("button", { name: /Quality checks/ }).click()
  await glossaryShot(page, "finals-filter-after")
  await page.getByRole("option", { name: "Inconsistent final translations", exact: true }).click()
  const status = filters.getByRole("button", { name: /Translation status/ })
  await expect(status).toBeDisabled()
  await expect(status).toContainText("Final")
  const consistencyPage = (offset: number) => page.waitForResponse((r) => {
    if (!r.url().endsWith("/api/call")) return false
    const { action, payload } = r.request().postDataJSON()
    return action === "scriptPage" && payload.offset === offset && payload.lineFilter?.inconsistentFinals
  })
  const response = consistencyPage(0)
  await button(filters, "Show results").click()
  const result = await response
  expect(result.request().postDataJSON().payload).toMatchObject({
    text: true, lineFilter: { locale: "fr", inconsistentFinals: true },
  })
  expect(result.request().postDataJSON().payload.lineFilter).not.toHaveProperty("translation")
  const report = await result.json()
  expect(report.consistencyCheck).toEqual({ checked: 41 })
  expect(report.matches).toBe(41)
  expect(report.rows[0].line.inconsistentWith).toMatchObject({
    sceneId: last.id, position: 40, lineId: outlier.id, excerpt: expect.anything(),
  })
  const rows = directory.getByRole("option")
  const summary = directory.locator(".pg-translation-check")
  const issues = rows.locator(".pg-translation-issue")
  await expect(summary).toContainText("Translations checked · 41")
  await expect(issues).toHaveCount(40)
  await expect(issues.first()).toContainText("Embarquer à bord du traversier")
  await expect(issues.last()).toContainText("Embarquer à bord du traversier")
  await glossaryShot(page, "inconsistent-finals")

  // Both filters hide every comparison partner, but the outlier still needs review.
  const query = directory.getByRole("searchbox")
  await query.fill("traversier")
  await expect(rows).toHaveCount(1)
  await expect(issues).toContainText("Monter sur le ferry")
  await query.fill("")
  await expect(rows).toHaveCount(40)
  await button(directory, "Status · All").click()
  await page.getByRole("menuitem", { name: "In review", exact: true }).click()
  await expect(rows).toHaveCount(1)
  await expect(issues).toContainText("Monter sur le ferry")
  await button(directory, "Status · In review").click()
  await page.getByRole("menuitem", { name: "All", exact: true }).click()
  await expect(rows).toHaveCount(40)
  const next = consistencyPage(40)
  await button(directory, "Next page of scenes").click()
  const partner = (await (await next).json()).rows[0].line.inconsistentWith
  const other = crossings[partner.position]
  expect(partner).toMatchObject({ sceneId: other.id, lineId: other.choices[0].id })
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText(last.title)
  await expect(page.locator('[data-selected-choice="true"]')).toContainText(source)
  await button(page.locator(".pg-right"), "Compare translations").click()
  const compare = page.getByRole("dialog", { name: "Compare translations", exact: true })
  for (const text of [last.title, other.title, source, different, usual]) {
    await expect(compare).toContainText(text)
  }
  await expect(compare.locator("mark").filter({ hasText: "traversier" })).toHaveCount(1)
  await glossaryShot(page, "compare-translations")
  await page.keyboard.press("Escape")
  await expect(compare).toHaveCount(0)
  await button(page.locator(".pg-right"), "Compare translations").click()
  await button(compare, "Translate scene").click()
  const edit = page.getByRole("dialog", { name: "Translate scene", exact: true })
  const entry = edit.getByLabel("Translation · " + outlier.id, { exact: true })
  await expect(entry).toHaveValue(different)
  await entry.fill(usual)
  await button(edit, "Translation status · " + outlier.id).click()
  await page.getByRole("menuitem", { name: "Final", exact: true }).click()
  await button(edit, "Save changes · 1").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  await expect(summary).toContainText("Translations checked · 41")
  await expect(rows).toHaveCount(0)
  const message = "All checked final translations are consistent."
  await expect(directory.getByRole("status").filter({ hasText: message })).toBeVisible()
  await expect(page.locator(".pg-right").getByText(message, { exact: true })).toBeVisible()
  await query.fill("unmatched")
  await expect(summary).toContainText("Translations checked · 0")
  await expect(directory).toContainText("No final translations match these filters.")
  const saved = await request<{ scene: typeof last }>(page, "scriptScene", {
    id, revision: 2, position: 40, sceneId: last.id,
  })
  expect(saved.scene.choices[0].translations?.fr).toEqual({ text: usual, status: "final" })
  const wholeProject = ["get", "openProject", "save", "expandScript", "scriptTransfer"]
  expect(actions.filter((action) => wholeProject.includes(action))).toEqual([])
})

test("reuse the other final translation as a draft on the original choice beyond the first page", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Pilot station", "Outer harbour")
  const partner = project.scenes[0]
  const original = makeScene("Inner harbour")
  const port = makeScene("Arrival")
  project.scenes.push(original, port)
  original.blocks = Array.from({ length: 10 }, (_, i) => makeBlock("action", "Check buoy " + (i + 1)))
  const source = "Wait for the pilot to signal before taking the passengers across the harbour."
  const current = "Guetter le signal du pilote avant de faire traverser le port aux passagers."
  const other = "Attendre que le pilote donne le signal avant de faire traverser le port aux passagers du ferry."
  const choice = makeChoice(port.id, source)
  choice.translations = { fr: { text: current, status: "final" }, it: { text: "Aspettare.", status: "draft" } }
  original.choices = [choice]
  partner.choices = [{ ...makeChoice(port.id, source), translations: { fr: { text: other, status: "final" } } }]
  const { id } = await request(page, "createPagedScript", { project })
  const read = async (position: number, revision: number) =>
    (await request<{ scene: typeof original }>(page, "scriptScene", {
      id, revision, position, sceneId: project.scenes[position].id,
    })).scene
  const before = await read(1, 1)
  const reference = await read(0, 1)
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "en", theme: "dark" })))
  await page.reload()
  const saves: unknown[] = []
  page.on("request", (r) => {
    if (!r.url().endsWith("/api/call")) return
    const { action, payload } = r.postDataJSON()
    if (action === "saveScriptTranslations") saves.push(payload)
  })
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Script text" }).click()
  const directory = page.locator(".pg-directory")
  await button(directory, "Paragraph filters").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filters.getByRole("combobox", { name: "Target language" }).fill("fr")
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await filters.getByRole("button", { name: /Quality checks/ }).click()
  await page.getByRole("option", { name: "Inconsistent final translations", exact: true }).click()
  await button(filters, "Show results").click()
  const rows = directory.getByRole("option")
  await expect(rows).toHaveCount(2)
  const query = directory.getByRole("searchbox")
  await query.fill("Guetter")
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText(original.title)
  const compare = page.getByRole("dialog", { name: "Compare translations", exact: true })
  const edit = page.getByRole("dialog", { name: "Translate scene", exact: true })
  const entry = edit.getByLabel("Translation · " + choice.id, { exact: true })
  const status = button(edit, "Translation status · " + choice.id)
  const save = button(edit, "Save changes · 1")
  async function reuse() {
    await button(page.locator(".pg-right"), "Compare translations").click()
    await expect(compare).toContainText(other)
    await button(compare, "Use as draft").click()
    await expect(edit).toContainText(original.title)
    await expect(button(edit, "Previous page")).toBeEnabled()
    await expect(entry).toHaveValue(other)
    await expect(status).toContainText("Draft")
    await expect(save).toBeEnabled()
    expect(saves).toEqual([])
  }
  await reuse()
  await glossaryShot(page, "reuse-final-draft")
  await button(edit, "Undo · " + choice.id).click()
  await expect(entry).toHaveValue(current)
  await expect(status).toContainText("Final")
  await expect(button(edit, "Save changes")).toBeDisabled()
  await button(edit, "Cancel").click()
  await expect(edit).toHaveCount(0)
  await expect(query).toHaveValue("Guetter")
  await expect(page.locator(".pg-head")).toContainText("Revision 1")
  expect(await read(1, 1)).toEqual(before)

  await reuse()
  await save.click()
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  await expect(rows).toHaveCount(0)
  expect(saves).toHaveLength(1)
  expect(saves[0]).toMatchObject({
    id, revision: 1, position: 1, sceneId: original.id, locale: "fr",
    changes: [{ lineId: choice.id, source, text: other, status: "draft" }],
  })
  before.choices[0].translations!.fr = { text: other, status: "draft" }
  expect(await read(1, 2)).toEqual(before)
  expect(await read(0, 2)).toEqual(reference)
})

for (const timing of ["during autosave", "after autosave", "with a lost save response"]) {
  test(`undo a translation in Full ${timing} without clearing the dub pickup`, async ({ page, signIn }) => {
    await signIn(page, "editor")
    const file = await request<Asset>(page, "putAsset", {
      base64: wave(), mime: "audio/wav",
    })
    const project = sample()
    const clip = { ...file, id: "take", name: "Rae-fr.wav", description: "" }
    project.assets = [clip]
    const scene = project.scenes[0]
    const line = scene.blocks[1]
    const approved = { text: "Encore.", status: "final" } as const
    const draft = { text: "Une autre fois.", status: "draft" } as const
    const track = { audioId: clip.id, voice: "recorded" } as const
    line.meta = { translations: { fr: approved }, voiceTracks: { fr: track } }
    scene.blocks = [line]
    scene.choices = []
    const { desk, read } = await open(page, project)
    const snapshot = (p: Project) => {
      const meta = p.scenes[0].blocks[0].meta
      return { revision: p.revision, translation: meta?.translations?.fr, track: meta?.voiceTracks?.fr }
    }
    await expect(input(page)).toHaveValue(approved.text)
    expect(snapshot(await read())).toEqual({ revision: 1, translation: approved, track })
    const pickup = { ...track, voice: "pickup" }
    const committed = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const writes: number[] = []
    if (timing === "with a lost save response") {
      await page.route("**/api/call", async (route) => {
        const { action, payload } = route.request().postDataJSON()
        if (action !== "saveScenes") return route.continue()
        writes.push(payload.revision)
        if (payload.revision !== 2) return route.continue()
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        await route.abort()
      })
    } else if (timing === "during autosave") {
      await page.route("**/api/call", async (route) => {
        const { action, payload } = route.request().postDataJSON()
        if (action !== "saveScenes" || payload.revision !== 1) return route.continue()
        const response = await route.fetch()
        committed.resolve()
        await release.promise
        await route.fulfill({ response })
      })
    }
    try {
      await input(page).fill(draft.text)
      await expect(desk.locator(".lz-edit .lz-badge")).toHaveText("Draft")
      if (timing === "during autosave") await committed.promise
      else await expect(page.locator(".save-state")).toHaveText("Saved")
      expect(snapshot(await read())).toEqual({ revision: 2, translation: draft, track: pickup })

      // Leave the textarea so Ctrl+Z uses project history, not native text undo.
      await desk.locator(".lz-nav strong").click()
      await page.keyboard.press("Control+z")
      await expect(input(page)).toHaveValue(approved.text)
    } finally {
      release.resolve()
    }
    const restored = { revision: 3, translation: approved, track: pickup }
    if (timing === "with a lost save response") {
      const retry = button(page.getByRole("alert"), "Try again")
      await expect(retry).toBeVisible()
      expect(snapshot(await read())).toEqual(restored)
      await retry.click()
    }
    async function checkRestored(limit: number) {
      await expect(input(page)).toHaveValue(approved.text)
      await expect(desk.locator(".lz-edit .lz-badge")).toHaveText("Final")
      await expect(page.locator(".save-state")).toHaveText("Saved")
      expect(snapshot(await read())).toEqual(restored)

      // Force a fresh check from the live desk after the save was acknowledged.
      // The limit identifies this request separately from automatic checks.
      await button(desk, "Quality checks").click()
      await modal(page).getByLabel("Dialogue characters").fill(String(limit))
      const check = page.waitForResponse((response) => {
        if (!response.url().endsWith("/api/call")) return false
        const { action, payload } = response.request().postDataJSON()
        return action === "localizationCheck" && payload.locale === "fr" && payload.maxDialogue === limit
      })
      await button(modal(page), "Run checks").click()
      const response = await check
      expect(response.status()).toBe(200)
      expect(snapshot(response.request().postDataJSON().payload.project)).toEqual(restored)
    }
    await checkRestored(63)
    if (timing === "with a lost save response") expect(writes).toEqual([1, 2])
    if (timing === "during autosave") {
      await desk.locator(".lz-nav strong").click()
      await page.keyboard.press("Control+Shift+z")
      await expect(input(page)).toHaveValue(draft.text)
      await expect(page.locator(".save-state")).toHaveText("Saved")
      expect(snapshot(await read())).toEqual({ revision: 4, translation: draft, track: pickup })
      return
    }
    await page.reload()
    await button(page, project.title).click()
    await expect(page.locator(".scene-title")).toHaveText(scene.title)
    await page.keyboard.press("Control+g")
    await button(modal(page), "Localization").click()
    await checkRestored(64)
  })
}

test("undoing another translation cannot approve a dub that still needs a pickup", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = sample()
  const scene = project.scenes[0]
  const line = scene.blocks[1]
  const file = await request<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  project.assets = [{ ...file, id: "take", name: "Rae-fr.wav", description: "" }]
  const track = { audioId: "take", voice: "recorded" } as const
  line.meta!.translations!.it = { text: "Ancora.", status: "final" }
  line.meta!.voiceTracks = { fr: track, it: track }
  scene.blocks = [line, makeBlock("dialogue", "Another line", "pilot")]
  scene.choices = []
  const { desk, read } = await open(page, project)
  const rows = desk.locator(".lz-list tbody tr")
  const saved = page.locator(".save-state")
  await rows.nth(1).getByText("Another line", { exact: true }).click()
  await input(page).fill("Autre")
  await expect(saved).toHaveText("Saved")
  await rows.first().getByText("Again.", { exact: true }).click()
  await input(page).fill("Une autre fois.")
  await expect(saved).toHaveText("Saved")
  const step = async (revision: number, redo: boolean, other?: string) => {
    await desk.locator(".lz-nav strong").click()
    await page.keyboard.press(redo ? "Control+Shift+z" : "Control+z")
    await expect.poll(async () => (await read()).revision).toBe(revision)
    await expect(saved).toHaveText("Saved")
    const [first, second] = (await read()).scenes[0].blocks
    expect(second.meta?.translations?.fr?.text).toBe(other)
    expect(first.meta?.translations).toEqual(line.meta!.translations)
    expect(first.meta?.voiceTracks).toEqual({ fr: { ...track, voice: "pickup" }, it: track })
  }
  await step(4, false, "Autre")
  await step(5, false)
  await step(6, true, "Autre")
  await step(7, false)
})

test("preview a dub pickup in Full when taking the other final translation as a draft", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const scene = project.scenes[0]
  const [, line, partner] = scene.blocks
  const file = await request<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  project.assets = [{ ...file, id: "take", name: "Rae-fr.wav", description: "" }]
  line.meta!.voice = "recorded"
  line.meta!.translations!.it = { text: "Ancora.", status: "final" }
  line.meta!.voiceTracks = { fr: { voice: "recorded", audioId: "take" }, it: { voice: "pending" } }
  const other = "Une autre fois."
  partner.meta = { translations: { fr: { text: other, status: "final" } } }
  scene.blocks = [line, partner]
  const { desk, read } = await open(page, project)
  const voice = desk.locator(".translation-voice")
  const preview = desk.locator(".translation-voice[data-preview=true]")
  const inspect = button(desk.locator(".lz-alerts"), "Compare translation")
  await expect(input(page)).toHaveValue("Encore.")
  await expect(inspect).toBeEnabled()
  await expect(desk.locator(".translation-voice[data-voice=recorded]")).toBeVisible()
  await expect(preview).toHaveCount(0)
  await expect(input(page)).toHaveAccessibleDescription("Dubbing · Recorded · Audio linked")
  await glossaryShot(page, "full-dub-recorded")

  // Hold the write, not just its response, so the preview cannot race autosave.
  const resume = Promise.withResolvers<void>()
  await page.route("**/api/call", async (route) => {
    if (["saveScenes", "save"].includes(route.request().postDataJSON().action)) await resume.promise
    await route.continue()
  })
  try {
    await inspect.click()
    const compare = page.getByRole("dialog", { name: "Compare translations", exact: true })
    await button(compare, "Use as draft").press("Enter")
    await expect(input(page)).toHaveValue(other)
    await expect(desk.locator(".lz-edit .lz-badge")).toHaveText("Draft")
    await expect(preview).toHaveAttribute("data-voice", "pickup")
    await expect(input(page)).toHaveAccessibleDescription("Dubbing · Pickup on save · Audio linked")
    await glossaryShot(page, "full-dub-preview")
    expect(await read()).toMatchObject({ revision: 1, scenes: [scene] })
  } finally {
    resume.resolve()
  }
  const saved = page.locator(".save-state")
  const pickup = desk.locator(".translation-voice[data-voice=pickup]")
  await expect(saved).toHaveText("Saved")
  await expect(pickup).toBeVisible()
  await expect(preview).toHaveCount(0)
  const expected = structuredClone(scene)
  const meta = expected.blocks[0].meta!
  meta.translations!.fr = { text: other, status: "draft" }
  meta.voiceTracks!.fr.voice = "pickup"
  const committed = await read()
  expect(committed.revision).toBe(2)
  expect(committed.scenes).toEqual([expected])
  await expect(input(page)).toHaveAccessibleDescription("Dubbing · Pickup · Audio linked")
  await glossaryShot(page, "full-dub-saved")

  // Project Undo restores the approved words, but the committed pickup remains.
  await desk.locator(".lz-nav strong").click()
  await page.keyboard.press("Control+z")
  await expect(input(page)).toHaveValue("Encore.")
  await expect(desk.locator(".lz-edit .lz-badge")).toHaveText("Final")
  await expect(saved).toHaveText("Saved")
  await expect(pickup).toBeVisible()
  await expect(preview).toHaveCount(0)
  meta.translations!.fr = line.meta!.translations!.fr
  const restored = await read()
  expect(restored.revision).toBe(3)
  expect(restored.scenes).toEqual([expected])
  await desk.getByRole("button", { name: /Target language/ }).click()
  await page.getByRole("menuitem", { name: "it", exact: true }).click()
  await expect(desk.getByRole("textbox", { name: "Target text · it" })).toHaveValue("Ancora.")
  await expect(desk.locator(".translation-voice[data-voice=pending]")).toBeVisible()
  await expect(preview).toHaveCount(0)
  await expect(voice).toContainText("Pending · No linked audio")
  await desk.locator(".lz-list tbody tr").last().getByText("Start over", { exact: true }).click()
  await expect(voice).toHaveCount(0)
})

test("review inconsistent finals in Full and use a hidden partner as a draft without changing its approval", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  project.glossary = [{
    id: "ship", locale: "fr", source: "Meridian", target: "Méridien",
    alternatives: [], notes: "", caseSensitive: true,
  }]
  const first = project.scenes[0]
  const last = makeScene("West pier")
  const source = "Wait for the next signal before leaving the watch station."
  const other = "Attendez le prochain signal avant de quitter le poste de garde."
  const original = "Attendez le prochain signal avant de quitter le poste de surveillance."
  function finalLine(text: string) {
    const line = makeBlock("dialogue", source, "pilot")
    line.meta = { translations: { fr: { text, status: "final" } } }
    return line
  }
  const term = first.blocks[0]
  term.meta = { translations: { fr: { text: "Ici le navire, {officer}.", status: "final" } } }
  first.blocks = [term, finalLine(other)]
  last.blocks = [finalLine(original)]
  project.scenes.push(last)

  const { desk, read } = await open(page, project)
  const filters = desk.locator(".lz-filters")
  const rows = desk.locator(".lz-list tbody tr")
  const search = filters.getByLabel("Find text, a speaker, scene or ID")
  const state = "Inconsistent final translations"
  const inspect = button(desk.locator(".lz-alerts"), "Compare translation")
  await expect(button(filters, "Issues · 3")).toBeVisible()
  await expect(desk.locator(".lz-alerts")).toContainText("Expected term")
  await expect(inspect).toHaveCount(0)
  await button(filters, "Status").click()
  await glossaryShot(page, "full-finals-filter")
  await page.getByRole("menuitem", { name: state, exact: true }).click()
  await expect(rows).toHaveCount(2)
  await expect(rows).toContainText([source, source])
  await search.fill("surveillance")
  await expect(rows).toHaveCount(1)
  await expect(input(page)).toHaveValue(original)
  const mark = rows.getByRole("checkbox")
  await rows.locator("label").click()
  await expect(mark).toBeChecked()
  await inspect.click()
  const compare = page.getByRole("dialog", { name: "Compare translations", exact: true })
  for (const text of [source, original, other]) await expect(compare).toContainText(text)
  await expect(button(compare, "Show other translation")).toBeEnabled()
  const useDraft = button(compare, "Use as draft")
  await expect(useDraft).toBeEnabled()
  await glossaryShot(page, "full-inconsistent-finals")
  await page.keyboard.press("Escape")
  await expect(compare).toHaveCount(0)
  await expect(button(filters, "Status · " + state)).toBeVisible()
  await expect(search).toHaveValue("surveillance")
  await expect(rows).toHaveCount(1)
  await expect(rows).toHaveAttribute("data-active", "true")
  await expect(input(page)).toHaveValue(original)
  await expect(mark).toBeChecked()
  await inspect.click()
  await button(compare, "Show other translation").click()
  await expect(input(page)).toHaveValue(other)
  await expect(search).toHaveValue("surveillance")
  await expect(mark).toBeChecked()
  await button(desk, "Next string").click()
  await expect(input(page)).toHaveValue(original)
  // The desk keeps findings visible while the next scan runs. They must
  // not supply a second draft after the first edit invalidates the pair.
  let resume!: () => void
  const hold = new Promise<void>((resolve) => { resume = resolve })
  let partial = true
  await page.route("**/api/call", async (route) => {
    if (!partial || route.request().postDataJSON().action !== "localizationCheck") return route.continue()
    const response = await route.fetch()
    await hold
    await route.fulfill({ response, json: { ...await response.json(), truncated: true } })
  })
  await inspect.click()
  await useDraft.click()
  await expect(compare).toHaveCount(0)
  try {
    await expect(inspect).toBeDisabled()
  } finally {
    resume()
  }
  await expect(desk).toContainText("Partial report.")
  await expect(inspect).toHaveCount(0)
  partial = false
  await expect(input(page)).toHaveValue(other)
  await expect(desk.locator(".lz-edit .lz-badge")).toHaveText("Draft")
  await expect(button(filters, "Issues · 1")).toBeVisible()
  const saved = async () => {
    const [a, b] = (await read()).scenes
    return [a.blocks[1], b.blocks[0]].map((line) => line.meta?.translations?.fr)
  }
  const partner = { text: other, status: "final" }
  await expect.poll(saved).toEqual([partner, { text: other, status: "draft" }])
  await desk.locator(".lz-nav strong").click()
  await page.keyboard.press("Control+z")
  await expect.poll(saved).toEqual([partner, { text: original, status: "final" }])
  await expect(desk).not.toContainText("Partial report.")
  await expect(mark).toBeChecked()
  await expect(search).toHaveValue("surveillance")
  await expect(button(filters, "Issues · 3")).toBeVisible()
})

test("compare selected journal stages in Full by keyboard without losing the checked scope", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const original = "Rejoindre le port."
  const other = "Aller jusqu’au port."
  const source = "Go to the port."
  project.objectives = [{
    id: "passage", title: "Přístav", notes: "", published: false,
    stages: [original, other].map((text, i) => ({
      id: "port-" + i, title: i ? "Ráno" : "Večer", text: source,
      notes: "", outcome: "active", mode: "all", requires: [],
      translations: { fr: { text, status: "final" } },
    })),
  }]
  const { id } = await request(page, "save", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText(project.scenes[0].title)
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Lokalizace").press("Enter")
  const desk = page.locator(".lz")
  await expect(button(desk, "Problémy · 2")).toBeVisible()
  await page.setViewportSize({ width: 390, height: 800 })
  await button(desk, "Stav").press("Enter")
  await page.getByRole("menuitem", { name: "Rozdílné finální překlady" }).press("Enter")
  const rows = desk.locator(".lz-list tbody tr")
  await expect(rows).toHaveCount(2)
  await rows.first().focus()
  await page.keyboard.press("ArrowRight")
  await expect(rows.first().locator("td").first()).toBeFocused()
  await page.keyboard.press("Tab")
  const mark = rows.first().getByRole("checkbox")
  await expect(mark).toBeFocused()
  await page.keyboard.press("Space")
  await expect(mark).toBeChecked()
  await button(desk, "Operace s překladem").press("Enter")
  await page.getByRole("menuitem", { name: "Zkontrolovat výběr" }).press("Enter")
  await expect(desk.locator(".lz-scope")).toContainText("Jen vybrané řetězce · 1")
  await expect(button(desk, "Problémy · 1")).toBeVisible()
  const inspect = button(desk, "Porovnat překlad")
  await inspect.press("Enter")
  const comparison = page.getByRole("dialog", { name: "Porovnat překlady", exact: true })
  await expect(comparison.locator(".translation-versions section > div")).toHaveText([original, other])
  await expect(comparison).toContainText("Přístav / Večer")
  await expect(comparison).toContainText("Přístav / Ráno")
  expect(await comparison.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await glossaryShot(page, "full-finals-cs")
  await page.keyboard.press("Escape")
  await expect(inspect).toBeFocused()
  await inspect.press("Enter")
  await button(comparison, "Použít jako koncept").press("Enter")
  await expect(desk.locator(".lz-edit .lz-badge")).toHaveText("Koncept")
  await expect(button(desk, "Problémy · 0")).toBeVisible()
  await expect(desk.locator(".lz-scope")).toContainText("Jen vybrané řetězce · 1")
  await expect(rows).toHaveCount(1)
  await expect.poll(async () => (await request(page, "get", { id }))
    .objectives?.[0].stages.map((s) => s.translations?.fr)).toEqual([
      { text: other, status: "draft" }, { text: other, status: "final" },
    ])
})

test("check translation length and reading speed across pages and shorten a choice to the limit", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  function line(source: string, text: string, durationMs?: number) {
    const block = makeBlock("dialogue", source, "pilot")
    block.meta = { translations: { fr: { text, status: "draft" } } }
    if (durationMs) block.timing = { durationMs }
    return block
  }
  const first = project.scenes[0]
  first.blocks = [
    line("See you soon!", "À bientôt !", 1200),
    line("Go!", "Allez !", 500),
    // The combining accent leaves this at exactly 10 graphemes and 8 per second.
    line("Coffee, quick!", "Cafe\u0301, vite", 1250),
    line("Last call.", " ", 500),
    makeBlock("dialogue", "Can you hear me?", "pilot"),
    ...Array.from({ length: 38 }, (_, i) => line("Gate " + (i + 1), "Dernier appel " + (i + 1) + ".")),
  ]
  const last = makeScene("Departure")
  first.choices = [makeChoice(last.id, "Continue")]
  const board = makeChoice(first.id, "Board the ferry")
  board.translations = { fr: { text: "Monter à bord", status: "draft" } }
  last.choices = [board]
  project.scenes.push(last)
  await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "en", theme: "dark" })))
  await page.reload()
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Script text" }).click()
  const directory = page.locator(".pg-directory")
  const openFilters = button(directory, "Paragraph filters")
  await openFilters.click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filters.getByRole("combobox", { name: "Target language" }).fill("fr")
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await filters.getByRole("button", { name: /Quality checks/ }).click()
  await page.getByRole("option", { name: "Length and reading speed", exact: true }).click()
  const dialogue = filters.getByLabel("Dialogue characters")
  const choice = filters.getByLabel("Choice characters")
  const speed = filters.getByLabel("Characters per second")
  await dialogue.fill("10")
  await choice.fill("9")
  await speed.fill("8")
  await glossaryShot(page, "reading-limits")
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/api/call") && r.request().postDataJSON().action === "scriptPage",
  )
  await button(filters, "Show results").click()
  const result = await response
  expect(result.request().postDataJSON().payload).toMatchObject({
    text: true,
    lineFilter: { locale: "fr", translationLimits: { maxDialogue: 10, maxChoice: 9, maxReadingSpeed: 8 } },
  })
  const report = await result.json()
  expect(report.limitCheck).toEqual({ checked: 42 })
  expect(report.matches).toBe(41)
  expect(report.rows[0].line.limitIssues).toEqual([
    { code: "length", actual: 11, limit: 10 },
    { code: "speed", actual: 9.17, limit: 8 },
  ])
  expect(report.rows[1].line.limitIssues).toEqual([{ code: "speed", actual: 14, limit: 8 }])
  expect(report.rows[2].line.limitIssues).toEqual([{ code: "length", actual: 16, limit: 10 }])
  const rows = directory.getByRole("option")
  const summary = directory.locator(".pg-translation-check")
  await expect(summary).toContainText("Translations checked · 42")
  await expect(rows).toHaveCount(40)
  await expect(rows.first()).toContainText("Character limit exceeded · 11 / 10")
  await expect(rows.first()).toContainText("Reading speed exceeded · 9.17 / 8")
  await expect(rows.nth(1)).toContainText("Reading speed exceeded · 14 / 8")
  await expect(rows.last()).toContainText("Gate 38")
  await glossaryShot(page, "reading-issues")
  const translate = button(page, "Translate scene")
  const edit = page.getByRole("dialog", { name: "Translate scene", exact: true })
  await test.step("preview the current draft and keep memory edits separate", async () => {
    await translate.click()
    const id = first.blocks[0].id
    const draft = edit.getByLabel("Translation · " + id, { exact: true })
    const limits = (hasText: string) => edit.locator(".pg-loc-unit").filter({ hasText }).locator(".pg-limit-preview")
    const preview = limits("See you soon!")
    await expect(limits("Coffee, quick!")).toContainText("Characters per second · 8 / 8")
    await expect(draft).toHaveValue("À bientôt !")
    await glossaryShot(page, "reading-original")
    await expect(preview).toContainText("Character limit exceeded · 11 / 10")
    await expect(preview).toContainText("Reading speed exceeded · 9.17 / 8")
    await expect(draft).toHaveAccessibleDescription(/Reading speed exceeded · 9.17 \/ 8/)
    await draft.fill("À bientôt!")
    await expect(preview).toContainText("Dialogue characters · 10 / 10")
    await expect(preview).toContainText("Reading speed exceeded · 8.34 / 8")
    await expect(button(edit, "Save changes · 1")).toBeEnabled()
    await glossaryShot(page, "reading-preview")
    await button(edit, "Translation memory · " + id).click()
    const memory = page.getByRole("dialog", { name: "Translation memory", exact: true })
    const entry = memory.getByRole("textbox", { name: "Translation", exact: true })
    const measure = memory.locator(".pg-limit-preview")
    await expect(measure).toContainText("Reading speed exceeded · 8.34 / 8")
    await entry.fill(" ")
    await expect(measure).toHaveCount(0)
    await expect(entry).not.toHaveAttribute("aria-describedby")
    await entry.fill("À bientôt")
    await expect(measure).toContainText("Characters per second · 7.5 / 8")
    await expect(button(memory, "Apply changes")).toBeEnabled()
    await glossaryShot(page, "reading-memory")
    await button(memory, "Cancel").click()
    await expect(draft).toHaveValue("À bientôt!")
    await expect(preview).toContainText("Reading speed exceeded · 8.34 / 8")
    await button(edit, "Undo · " + id).click()
    await expect(preview).toContainText("Reading speed exceeded · 9.17 / 8")
    await edit.getByRole("combobox", { name: "Target language" }).fill("de")
    await page.getByRole("option", { name: "de", exact: true }).click()
    await draft.fill("Bis demnächst!")
    await expect(preview).toHaveCount(0)
    await button(edit, "Undo · " + id).click()
    await button(edit, "Cancel").click()
  })
  await button(directory, "Next page of scenes").click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText("Character limit exceeded · 13 / 9")
  await expect(page.locator('[data-selected-choice="true"]')).toContainText(board.label)
  const field = edit.getByLabel("Translation · " + board.id, { exact: true })
  const status = button(edit, "Translation status · " + board.id)
  await translate.click()
  await expect(field).toHaveValue("Monter à bord")
  await expect(edit.locator(".pg-limit-preview")).toContainText("Character limit exceeded · 13 / 9")
  await field.fill("Embarquer")
  await expect(edit.locator(".pg-limit-preview")).toContainText("Choice characters · 9 / 9")
  await status.click()
  await page.getByRole("menuitem", { name: "Final", exact: true }).click()
  await button(edit, "Save changes · 1").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  await expect(page.getByRole("navigation", { name: "Scenes", exact: true })).toContainText("1–40 / 40")
  await expect(summary).toContainText("Translations checked · 42")
  await openFilters.click()
  await expect(dialogue).toHaveValue("10")
  await expect(choice).toHaveValue("9")
  await expect(speed).toHaveValue("8")
  await button(filters, "Clear filters").click()
  await expect(summary).toHaveCount(0)
  await expect(rows).toHaveCount(2)
  await rows.last().click()
  await expect(page.locator(".read-chapter")).toContainText(last.title)
  await translate.click()
  await expect(field).toHaveValue("Embarquer")
  await expect(edit.locator(".pg-limit-preview")).toHaveCount(0)
  await expect(status).toContainText("Final")
})

test("check all terms despite a filtered glossary and repair the only choice on the last page", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const ship = {
    id: "ship", locale: "fr", source: "Meridian", target: "Méridien",
    alternatives: ["Étoile"], notes: "Radio call sign", caseSensitive: true,
  }
  project.glossary = [
    ship,
    { ...ship, id: "pier", source: "Pier", target: "quai", alternatives: [], notes: "" },
    { ...ship, id: "nave", locale: "it", target: "Meridiano" },
  ]
  function line(source: string, text: string, status: "draft" | "final" = "final") {
    const block = makeBlock("dialogue", source, "pilot")
    block.meta = { translations: { fr: { text, status } } }
    return block
  }
  const first = project.scenes[0]
  first.blocks = [
    line("Meridian, clear Pier Seven.", "Libérez le passage.", "draft"),
    line("Meridian is back at the Pier.", "Le Méridien est de retour."),
    line("Meridian left the Pier.", "Étoile a quitté le quai."),
    line("Pier closed.", " ", "draft"),
    line(" ", "Ancien signal.", "draft"),
    makeBlock("dialogue", "Meridian calling.", "pilot"),
  ]
  for (let i = 1; i <= 38; i++) {
    const scene = makeScene("Radio check " + i)
    scene.blocks = [line("Meridian, switch to channel " + i + ".", "Passez sur le canal " + i + ".")]
    project.scenes.push(scene)
  }
  const last = makeScene("Departure")
  const board = makeChoice(first.id, "Board Meridian")
  board.translations = { fr: { text: "Monter à bord", status: "draft" } }
  last.choices = [board]
  project.scenes.push(last, {
    ...makeScene("Old departure"), omitted: true, productionNumber: "41",
    blocks: [line("Meridian is late.", "Le bateau est en retard.")],
  })
  await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "en", theme: "dark" })))
  await page.reload()
  await button(page, project.title).click()
  const translate = button(page, "Translate scene")
  await translate.click()
  await button(page, "Glossary").click()
  const glossary = page.getByRole("dialog", { name: "Glossary · fr", exact: true })
  await glossary.getByLabel("Find term or translation").fill("Meridian")
  await expect(glossary.locator(".lz-entry")).toHaveCount(1)
  const check = button(glossary, "Check all terms")
  await check.focus()
  await glossaryShot(page, "all-terms")
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/api/call") && r.request().postDataJSON().action === "scriptPage",
  )
  await check.press("Enter")
  const result = await response
  expect(result.request().postDataJSON().payload).toMatchObject({
    text: true, query: "", lineFilter: { locale: "fr", glossaryIssues: true },
  })
  const report = await result.json()
  expect(report.glossaryCheck).toEqual({ terms: 2, checked: 42, truncated: false })
  expect(report.matches).toBe(41)
  expect(report.rows[0].line.termIssue).toEqual({ source: "Meridian", target: "Méridien", count: 2 })
  expect(JSON.stringify(report)).not.toContain(ship.notes)

  const rows = page.locator(".pg-list [role=option]")
  const active = page.locator(".pg-active-filter")
  const summary = page.locator(".pg-translation-check")
  await expect(active).toContainText("Terminology issues")
  await expect(summary.locator("[role=status] span")).toHaveText(["Glossary · 2", "Translations checked · 42"])
  await expect(rows).toHaveCount(40)
  await expect(rows.locator(".pg-term-issue")).toHaveCount(40)
  await expect(rows.first().locator(".pg-target-result")).toContainText("Draft")
  await expect(rows.first().locator(".pg-term-issue")).toContainText("Meridian → Méridien")
  await expect(rows.first()).toContainText(/\+\s*1\b/)
  await expect(rows.nth(1).locator(".pg-term-issue")).toContainText("Pier → quai")
  await expect(rows.last()).toContainText("Radio check 38")
  await glossaryShot(page, "all-issues")
  const next = button(page, "Next page of scenes")
  await next.click()
  await expect(rows).toHaveCount(1)
  await expect(rows.locator(".pg-line-no")).toHaveText("Choice 1")
  await expect(rows.locator(".pg-term-issue")).toContainText("Meridian → Méridien")
  await expect(page.locator('[data-selected-choice="true"]')).toContainText(board.label)
  await translate.click()
  const entry = page.getByRole("textbox", { name: "Translation · " + board.id, exact: true })
  await expect(entry).toHaveValue("Monter à bord")
  await entry.fill("Embarquer sur Étoile")
  await button(page, "Save changes · 1").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  await expect(active).toContainText("Terminology issues")
  await expect(summary).toContainText("Translations checked · 42")
  await expect(page.getByRole("navigation", { name: "Scenes", exact: true })).toContainText("1–40 / 40")
  await expect(rows).toHaveCount(40)
  await expect(rows.first()).toContainText("Libérez le passage.")
  await expect(next).toBeDisabled()
})

test("start a terminology check in paragraph filters and undo an accepted alternative from an empty list", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  project.glossary = [{
    id: "again", locale: "fr", source: "Again", target: "De nouveau",
    alternatives: [], notes: "", caseSensitive: true,
  }]
  await request(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Script text" }).click()
  const directory = page.locator(".pg-directory")
  await button(directory, "Paragraph filters").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filters.getByRole("combobox", { name: "Target language" }).fill("fr")
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await filters.getByRole("button", { name: /Quality checks/ }).click()
  await page.getByRole("option", { name: "Terminology issues", exact: true }).click()
  await button(filters, "Show results").click()
  const query = directory.getByRole("searchbox")
  await query.fill("Encore")
  const issue = directory.locator(".pg-term-issue")
  await expect(issue).toHaveText("Again → De nouveau")
  await expect(directory.locator("mark")).toHaveText("Encore")
  await button(page, "Translate scene").click()
  await button(page, "Glossary").click()
  await page.locator(".lz-dictionary button").filter({ hasText: "De nouveau" }).click()
  await page.getByLabel("Accepted alternatives").fill("Encore")
  await button(page, "Save").click()
  const clean = directory.getByText("No terminology issues in the checked translations.")
  await expect(clean).toBeVisible()
  await expect(issue).toHaveCount(0)
  await button(page.locator(".pg-wording"), "Undo").click()
  await expect(query).toHaveValue("Encore")
  await expect(issue).toHaveText("Again → De nouveau")
  await button(page.locator(".pg-wording"), "Redo").click()
  await expect(clean).toBeVisible()
  await expect(query).toHaveValue("Encore")
  await expect(directory.locator(".pg-translation-check")).toContainText("Translations checked · 1")
})

test("follow a glossary term across pages and recover after it is renamed or removed", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = sample()
  const term = {
    id: "ship", locale: "FR", source: "Meridian", target: "Méridien",
    alternatives: ["Le Méridien"], notes: "PRIVATE", caseSensitive: true,
  }
  project.glossary = [term]
  const first = project.scenes[0]
  first.blocks[1].meta!.translations!.fr.text = "Meridian"
  first.blocks[2].text = "Meridians and meridian."
  first.blocks[3].text = "Dawn."
  for (let i = 0; i < 41; i++) {
    const scene = makeScene("Call " + i)
    scene.blocks = [makeBlock("action", "Meridian, Meridian!")]
    project.scenes.push(scene)
  }
  project.scenes.at(-1)!.choices = [makeChoice(first.id, "Board Meridian")]
  const { id } = await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  await button(page, "Přeložit scénu").click()
  await button(page, "Glosář").click()
  const glossary = page.getByRole("dialog", { name: "Glosář · fr", exact: true })
  await expect(glossary.locator(".lz-dictionary")).toContainText(term.source)
  await glossaryShot(page, "term-search")
  await page.setViewportSize({ width: 390, height: 812 })
  const find = button(glossary, "Zobrazit odpovídající položky · Meridian")
  await expect(find).toBeVisible()
  await find.focus()
  await glossaryShot(page, "term-search-narrow")
  await find.press("Enter")
  const filter = page.locator(".pg-active-filter")
  const rows = page.locator(".pg-list [role=option]")
  const next = button(page, "Další stránka scén")
  await expect(filter).toBeVisible()
  await expect(filter).toContainText("Meridian")
  await expect(rows).toHaveCount(40)
  await expect(rows.first().locator("mark")).toHaveText("Meridian")
  await next.click()
  await expect(rows).toHaveCount(3)
  await expect(rows.last()).toContainText("Board Meridian")
  await expect(rows.last().locator("mark")).toHaveText("Meridian")
  await glossaryShot(page, "term-matches")
  const scope = { id, locale: "fr" }
  await request(page, "saveScriptTerm", {
    ...scope, revision: 1, requestId: randomUUID(), term: { ...term, source: "Dawn" },
  })
  await button(page, "Předchozí stránka scén").click()
  await button(page, "Načíst nejnovější").click()
  await expect(filter).toContainText("Dawn")
  await expect(rows).toHaveCount(1)
  await expect(rows.first().locator("mark")).toHaveText("Dawn")
  await request(page, "saveScriptTerm", {
    ...scope, revision: 2, requestId: randomUUID(), removeId: term.id,
  })
  await filter.getByRole("button").first().click()
  await button(page, "Zobrazit výsledky").click()
  await button(page, "Načíst nejnovější").click()
  const error = page.locator(".pg-message[role=alert]")
  await button(error, "Zrušit filtry").click()
  await expect(error).toHaveCount(0)
  await expect(filter).toHaveCount(0)
  await expect(rows).toHaveCount(40)
  await expect(rows.first()).toContainText(first.title)
})

test("repair a missing glossary term in dialogue and a choice until the issues queue is empty", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  project.glossary = [{
    id: "ship", locale: "fr", source: "Meridian", target: "Méridien",
    alternatives: ["Étoile"], notes: "", caseSensitive: true,
  }]
  const first = project.scenes[0]
  const [, call, reply, action] = first.blocks // The first line has no translation.
  call.text = "Meridian calling."
  reply.text = "I hear Meridian."
  reply.meta = { translations: { fr: { text: "Je reçois le Méridien.", status: "final" } } }
  action.text = "Meridian docks."
  action.meta = { translations: { fr: { text: "Étoile accoste.", status: "draft" } } }
  const last = makeScene("Departure")
  first.choices = [makeChoice(last.id, "Continue")]
  const board = makeChoice(first.id, "Board Meridian")
  board.translations = { fr: { text: "Monter à bord", status: "draft" } }
  last.choices = [board]
  project.scenes.push(last)
  await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "en", theme: "dark" })))
  await page.reload()
  await button(page, project.title).click()
  const translate = button(page, "Translate scene")
  await translate.click()
  await button(page, "Glossary").click()
  await button(page, "Show matching entries · Meridian").click()
  const rows = page.locator(".pg-list [role=option]")
  await expect(rows).toHaveCount(5)
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  const label = "Only translations without an accepted term"
  await button(page, "Paragraph filters").click()
  await filters.getByText(label, { exact: true }).click()
  await glossaryShot(page, "term-issues")
  await button(filters, "Show results").click()
  const active = page.locator(".pg-active-filter")
  await expect(active).toContainText("With issues")
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText("Encore.")
  await expect(rows.last()).toContainText("Monter à bord")

  async function correct(id: string, text: string) {
    await translate.click()
    const desk = page.getByRole("dialog", { name: "Translate scene", exact: true })
    await desk.getByLabel("Translation · " + id, { exact: true }).fill(text)
    await button(desk, "Save changes · 1").click()
    await expect(desk).toHaveCount(0)
  }
  await correct(call.id, "Ici le Méridien.")
  await expect(rows).toHaveCount(1)
  await expect(page.locator('[data-selected-choice="true"]')).toContainText(board.label)
  await correct(board.id, "Embarquer sur Étoile")
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  await expect(page.locator(".pg-directory")).toContainText("No matches")
  await expect(rows).toHaveCount(0)
  await button(page, "Paragraph filters").click()
  await expect(filters.getByRole("checkbox", { name: label })).toBeChecked()
  await filters.getByText(label, { exact: true }).click()
  await button(filters, "Show results").click()
  await expect(rows).toHaveCount(5)
  await expect(rows.nth(1)).toContainText("Ici le Méridien.")
  await expect(rows.last()).toContainText("Embarquer sur Étoile")
})

test("keep the term issue filter separate from missing translations and changes of language", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const source = "Meridian".repeat(25)
  const [untranslated, translated] = project.scenes[0].blocks
  untranslated.text = source
  translated.text = "Calling " + source
  project.glossary = [{
    id: "ship", locale: "fr", source, target: "Méridien",
    alternatives: [], notes: "", caseSensitive: true,
  }]
  await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  await button(page, "Přeložit scénu").click()
  await button(page, "Glosář").click()
  await page.setViewportSize({ width: 390, height: 812 })
  await button(page, "Zobrazit odpovídající položky · " + source).press("Enter")
  const rows = page.locator(".pg-list [role=option]")
  await expect(rows).toHaveCount(2)
  const open = button(page, "Filtry odstavců")
  const filters = page.getByRole("dialog", { name: "Filtry odstavců", exact: true })
  const apply = button(filters, "Zobrazit výsledky")
  const issues = filters.getByRole("checkbox", { name: "Jen překlady bez povolené varianty termínu" })
  const status = filters.locator(".select__trigger").first()
  await open.press("Enter")
  await expect(button(filters, "Vymazat · " + source)).toBeInViewport()
  await glossaryShot(page, "term-filters")
  await status.click()
  await page.getByRole("option", { name: "Chybí", exact: true }).click()
  await issues.press("Space")
  await expect(issues).toBeChecked()
  await expect(status).toContainText("Vše")
  expect(await filters.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await glossaryShot(page, "term-issues-narrow")
  await issues.press("Space")
  await expect(status).toContainText("Chybí")
  await apply.click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("Chybí")
  await open.click()
  await issues.press("Space")
  await apply.click()
  const active = page.locator(".pg-active-filter")
  await expect(active).toContainText("S problémy")
  await expect(rows.first()).toContainText("Encore.")
  await open.click()
  const language = filters.getByRole("combobox", { name: "Cílový jazyk" })
  await language.fill("it")
  await language.press("Tab")
  await expect(issues).toHaveCount(0)
  await apply.click()
  await expect(active).toContainText("it")
  await expect(active).not.toContainText("S problémy")
  await expect(active).not.toContainText(source)
  await expect(rows).toHaveCount(5)
})

test("recount term issues after editing an alternative, undo and redo, then remove the active term", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const scene = project.scenes[0]
  scene.blocks[2].meta = { translations: { fr: { text: "Bis.", status: "draft" } } }
  project.glossary = [{
    id: "again", locale: "fr", source: "Again", target: "De nouveau",
    alternatives: [], notes: "", caseSensitive: true,
  }]
  await request(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  async function glossary() {
    await button(page, "Translate scene").click()
    await button(page, "Glossary").click()
  }
  await glossary()
  await button(page, "Show matching entries · Again").click()
  await button(page, "Paragraph filters").click()
  await page.getByText("Only translations without an accepted term", { exact: true }).click()
  await button(page, "Show results").click()
  const rows = page.locator(".pg-list [role=option]")
  const active = page.locator(".pg-active-filter")
  const term = page.locator(".lz-dictionary button").filter({ hasText: "De nouveau" })
  const search = page.locator(".pg-directory").getByRole("searchbox")
  await search.fill("Again")
  async function issues(...texts: string[]) {
    await expect(active).toContainText("With issues")
    await expect(active).toContainText("Again")
    await expect(search).toHaveValue("Again")
    await expect(rows).toHaveCount(texts.length)
    await expect(rows).toContainText(texts)
  }
  await issues("Encore.", "Bis.")
  await glossary()
  await term.click()
  await page.getByLabel("Accepted alternatives").fill("Encore")
  await button(page, "Save").click()
  await issues("Bis.")
  await button(page.locator(".pg-wording"), "Undo").click()
  await issues("Encore.", "Bis.")
  await button(page.locator(".pg-wording"), "Redo").click()
  await issues("Bis.")
  await glossary()
  await term.click()
  await button(page, "Remove term").click()
  await button(page, "Delete").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 5")
  await expect(active).toHaveCount(0)
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText(scene.title)
  await expect(rows.locator(".pg-line-no")).toHaveCount(0)
  await expect(page.locator(".pg-message[role=alert]")).toHaveCount(0)

  await button(page.locator(".pg-wording"), "Undo").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 6")
  await glossary()
  await button(page, "Show matching entries · Again").click()
  await expect(rows).toHaveCount(3)
  await button(page.locator(".pg-wording"), "Redo").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 7")
  await expect(active).toHaveCount(0)
  await expect(rows).toHaveCount(1)
  await expect(page.locator(".pg-message[role=alert]")).toHaveCount(0)
})

test("Czech paged glossary edits a term, reverses a removal and keeps the other language", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const term = {
    id: "ship", locale: "FR", source: "Meridian", target: "Méridien",
    alternatives: ["Le Méridien"], notes: "Ship name on radio", caseSensitive: true,
  }
  const other = { ...term, id: "vessel", locale: "fr-CA", notes: "Other locale" }
  project.glossary = [term, other]
  const { id } = await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  const translate = button(page, "Přeložit scénu")
  await translate.click()
  const launch = button(page, "Glosář")
  await expect(page.locator(".pg-loc-list")).toBeVisible()
  await glossaryShot(page, "desk")
  await page.setViewportSize({ width: 390, height: 812 })
  await glossaryShot(page, "narrow")
  await launch.press("Enter")
  const list = page.getByRole("dialog", { name: "Glosář · fr", exact: true })
  const find = list.getByLabel("Hledat termín nebo překlad")
  const row = list.locator(".lz-dictionary button").filter({ hasText: "Meridian" })
  await expect(row).toHaveCount(1)
  await find.fill("ship name")
  await expect(row).toBeVisible()
  await find.press("Escape")
  await expect(launch).toBeFocused()
  await launch.press("Space")
  await row.press("Enter")
  const edit = page.getByRole("dialog", { name: "Upravit termín · fr", exact: true })
  const notes = edit.getByLabel("Poznámky k použití")
  await notes.fill("Volací znak lodi")
  await expect(edit.getByLabel("Povolené varianty")).toHaveValue("Le Méridien")
  await glossaryShot(page, "term")
  await notes.press("Escape")
  const discard = page.getByRole("dialog", { name: "Neuložené změny", exact: true })
  await expect(discard).toBeVisible()
  await button(discard, "Zrušit").press("Enter")
  await expect(notes).toHaveValue("Volací znak lodi")
  await button(edit, "Zrušit").click()
  await button(discard, "Zahodit").click()
  await row.click()
  await expect(notes).toHaveValue(term.notes)
  await notes.fill("Volací znak lodi")
  await button(edit, "Uložit").press("Enter")
  const header = page.locator(".pg-head")
  await expect(header).toContainText("2")
  await translate.click()
  await launch.click()
  await row.click()
  await expect(notes).toHaveValue("Volací znak lodi")
  await button(edit, "Odebrat termín").click()
  const confirm = page.getByRole("dialog", { name: "Odebrat tento termín z projektu?" })
  await button(confirm, "Zrušit").click()
  await expect(notes).toHaveValue("Volací znak lodi")
  await button(edit, "Odebrat termín").click()
  await button(confirm, "Smazat").click()
  const read = (revision: number) => request<{ terms: unknown[] }>(page, "scriptGlossary", { id, revision, locale: "fr" })
  await expect(header).toContainText("3")
  expect((await read(3)).terms).toEqual([])
  const undo = page.locator(".pg-wording").getByRole("button", { name: "Zpět", exact: true })
  await undo.click()
  await expect(header).toContainText("4")
  expect((await read(4)).terms).toEqual([{ ...term, notes: "Volací znak lodi" }])
  await button(page.locator(".pg-wording"), "Znovu").click()
  await expect(header).toContainText("5")
  expect((await read(5)).terms).toEqual([])
  const restored = await request(page, "compactScript", { id, revision: 5 })
  expect(restored.glossary).toEqual([other])
  expect(restored.scenes).toEqual(project.scenes)
})

test("Czech paged translation memory inserts a preferred term at the selection and restores the draft on cancel", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const scene = project.scenes[0]
  const line = scene.blocks[0]
  const original = "À bord du navire, {officer}."
  line.meta = { translations: { fr: { text: original, status: "draft" } } }
  const term = {
    id: "ship", locale: "FR", source: "Meridian", target: "Méridien",
    alternatives: ["Le Méridien"], notes: "Volací znak lodi", caseSensitive: true,
  }
  project.glossary = [term]
  const { id } = await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  await button(page, "Přeložit scénu").click()
  await page.setViewportSize({ width: 390, height: 812 })
  const draft = page.getByRole("textbox", { name: "Překlad · " + line.id, exact: true })
  await expect(draft).toHaveValue(original)
  const pending = "Ici le navire, {officer}."
  await draft.fill(pending)
  const launch = button(page, "Překladová paměť · " + line.id)
  await launch.press("Enter")
  const memory = page.getByRole("dialog", { name: "Překladová paměť", exact: true })
  const text = memory.getByRole("textbox", { name: "Překlad", exact: true })
  const warning = memory.getByRole("status").filter({ hasText: "Očekávaný termín" })
  await expect(warning).toContainText(term.target)
  await expect(text).toHaveValue(pending)
  const start = pending.indexOf("navire")
  await text.focus()
  await text.evaluate((field: HTMLTextAreaElement, from) => field.setSelectionRange(from, from + "navire".length), start)
  await text.press("Tab")
  const insert = button(memory, "Vložit preferovaný termín · " + term.target)
  await expect(insert).toBeFocused()
  await glossaryShot(page, "insert")
  await page.keyboard.press("Enter")
  await expect(text).toHaveValue("Ici le Méridien, {officer}.")
  await expect(text).toBeFocused()
  const caret = start + term.target.length
  await expect.poll(() => text.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]))
    .toEqual([caret, caret])
  await expect(button(memory, "Použít změny")).toBeEnabled()
  await expect(warning).toHaveCount(0)
  await text.press("Escape")
  await expect(memory).toHaveCount(0)
  await expect(launch).toBeFocused()
  await expect(draft).toHaveValue(pending)
  await expect(button(page, "Uložit změny · 1")).toBeEnabled()
  const saved = await request<{ scene: typeof scene }>(page, "scriptScene", { id, revision: 1, sceneId: scene.id, position: 0 })
  expect(saved.scene).toEqual(scene)
})

test("insert a long preferred term at a caret and save only the applied draft", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = sample()
  const scene = project.scenes[0]
  const line = scene.blocks[0]
  const target = "Meridian-" + "X".repeat(220)
  project.glossary = [{
    id: "vessel", locale: "fr", source: "Meridian", target,
    alternatives: [], notes: "Station identifier", caseSensitive: true,
  }]
  const { id } = await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "en", theme: "dark" })))
  await page.reload()
  await button(page, project.title).click()
  await button(page, "Translate scene").click()
  await button(page, "Translation memory · " + line.id).click()
  const memory = page.getByRole("dialog", { name: "Translation memory", exact: true })
  const field = memory.getByRole("textbox", { name: "Translation", exact: true })
  const prefix = "⚓ Ici "
  const tail = ", {officer}."
  await page.setViewportSize({ width: 320, height: 720 })
  await field.fill(prefix + tail)
  const warning = memory.getByRole("status").filter({ hasText: "Expected term" })
  await expect(warning).toContainText("Meridian → " + target)
  await field.evaluate((el: HTMLTextAreaElement, n) => el.setSelectionRange(n, n), prefix.length)
  const insert = button(memory, "Insert preferred term · " + target)
  await expect(insert).toBeInViewport()
  expect(await memory.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await field.press("Tab")
  await expect(insert).toBeFocused()
  const tooltip = page.getByRole("tooltip").filter({ hasText: "Insert preferred term" })
  await expect(tooltip).toBeVisible()
  await glossaryShot(page, "insert-long")
  expect(await tooltip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await insert.click()
  const text = prefix + target + tail
  await expect(field).toHaveValue(text)
  await expect(field).toBeFocused()
  await expect.poll(() => field.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(prefix.length + target.length)
  await button(memory, "Apply changes").click()
  await expect(page.getByLabel("Translation · " + line.id, { exact: true })).toHaveValue(text)
  const read = (revision: number) => request<{ scene: typeof scene }>(page, "scriptScene", {
    id, revision, sceneId: scene.id, position: 0,
  })
  expect((await read(1)).scene).toEqual(scene)
  await button(page, "Save changes · 1").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  const after = (await read(2)).scene
  expect(after.blocks[0].meta?.translations?.fr).toEqual({ text, status: "draft" })
  expect(after.blocks.slice(1)).toEqual(scene.blocks.slice(1))
})

test("Full glossary draft survives Escape and guards the window until explicitly discarded", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { desk, read } = await open(page, sample())
  const source = modal(page).getByLabel("Source term")
  const unload = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))
  await button(desk, "Add term").press("Enter")
  await expect(source).toHaveValue("Meridian here, {officer}.")
  expect(await unload()).toBe(true)
  await source.press("Escape")
  await expect(modal(page)).toHaveCount(0)
  await button(desk, "Glossary").press("Enter")
  await button(modal(page), "Add term").press("Enter")
  await source.fill("Meridian")
  await source.press("Escape")
  const discard = page.getByRole("dialog", { name: "Unsaved changes" })
  await expect(discard).toBeVisible()
  await button(discard, "Cancel").press("Enter")
  await expect(source).toHaveValue("Meridian")
  expect(await unload()).toBe(false)
  expect(await page.evaluate(() => window.dispatchEvent(new Event("plotema:before-close", { cancelable: true })))).toBe(false)
  await button(discard, "Discard").press("Enter")
  await expect(button(modal(page), "Add term")).toBeVisible()
  expect(await unload()).toBe(true)
  expect((await read()).glossary ?? []).toEqual([])
})

test("Full glossary draft downloads all edits during removal confirmation when access is revoked", async ({
  page, browser, signIn,
}) => {
  const admin = await browser.newPage()
  try {
    await signIn(admin, "admin")
    await page.bringToFront()
    await signIn(page, "editor")
    const project = sample()
    const term = {
      id: "ship", locale: "fr", source: "Meridian", target: "Méridien",
      alternatives: ["Le Méridien"], notes: "Ship name", caseSensitive: true,
    }
    project.glossary = [term]
    const { desk, read } = await open(page, project)
    const before = await read()
    const { id, revision } = before
    await button(desk, "Glossary").click()
    await modal(page).locator(".lz-dictionary button").filter({ hasText: "Meridian" }).click()
    const alternatives = ["  Le Méridien", "", "Méridien du sud  ", ""]
    const notes = "Use the call sign on deck."
    await modal(page).getByLabel("Accepted alternatives").fill(alternatives.join("\n"))
    await modal(page).getByLabel("Usage notes").fill(notes)
    await button(page, "Remove term").click()
    await expect(button(page, "Delete")).toBeVisible()
    const owner = users.admin.username
    const { version } = await request<{ version: number }>(admin, "projectAccess", { id }, owner)
    await request(admin, "updateProjectAccess", { id, version, owner, members: [] }, owner)
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
    const recover = button(page, "Download draft")
    await expect(recover).toBeVisible({ timeout: 14000 })
    const download = page.waitForEvent("download")
    await recover.click()
    expect(JSON.parse(await readFile(await (await download).path(), "utf8"))).toEqual({
      id, revision, locale: "fr", term: { ...term, alternatives, notes },
    })
    await expect(recover).toHaveCount(0)
    expect(await request(admin, "get", { id }, owner)).toEqual(before)
  } finally {
    await admin.close()
  }
})

test("format errors prevent approval, while speed limits and glossary forms remain open to judgment", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, read } = await open(page, sample())
  const field = input(page)
  await field.fill("Ici le navire.")
  const ok = button(desk, "Mark final")
  await expect(desk.locator(".lz-alerts")).toContainText("Missing placeholder · {officer}")
  await expect(ok).toBeDisabled()
  await button(desk, "Glossary").click()
  const form = modal(page)
  await button(form, "Add term").click()
  await form.getByLabel("Source term").fill("Meridian")
  await button(form, "Keep original spelling").click()
  await form.getByLabel("Accepted alternatives").fill("Méridien")
  await form.getByLabel("Usage notes").fill("Vessel name.")
  await button(form, "Save").click()
  await expect(form).toHaveCount(0)
  await expect(desk.locator(".lz-alerts")).toContainText("Expected term")
  await expect(desk.locator(".lz-terms")).toContainText("Vessel name.")
  await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(7, 13))
  await button(desk, "Insert preferred term").click()
  await expect(field).toHaveValue("Ici le Meridian.")
  await expect(field).toBeFocused()
  await expect(desk.locator(".lz-alerts")).toContainText("Missing placeholder")
  await expect(desk.locator(".lz-alerts")).not.toContainText("Expected term")
  await field.fill("Ici le navire.")
  await button(desk, "Quality checks").click()
  await form.getByLabel("Characters per second").fill("5")
  await form.getByLabel("Dialogue characters").fill("12")
  await button(form, "Run checks").click()
  await expect(desk.locator(".lz-alerts")).toContainText("Reading speed exceeded")
  await field.fill("Ici le Méridien, {officer}.")
  await expect(ok).toBeEnabled()
  await expect(desk.locator(".lz-alerts")).not.toContainText("Expected term")
  await expect(desk.locator(".lz-alerts")).toContainText("Character limit exceeded")
  await ok.click()
  await expect
    .poll(async () => (await read()).scenes[0].blocks[0].meta?.translations?.fr?.status)
    .toBe("final")
  expect((await read()).glossary?.[0].alternatives).toEqual(["Méridien"])
  await button(desk, "Translation actions").click()
  const file = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Export issues CSV" }).click()
  const bytes = await (await file).createReadStream()
  let csv = ""
  for await (const part of bytes) csv += part.toString()
  expect(csv).toContain('"speed"')
  expect(csv).toContain('"length"')
  expect(csv).not.toContain("Vessel name.")
})

test("count only the new dub pickups selected across a batch of translation status changes", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const file = await request<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  project.assets = [{ ...file, id: "take", name: "Rae-fr.wav", description: "" }]
  const scene = project.scenes[0]
  scene.blocks = Array.from({ length: 12 }, (_, i) => {
    const line = makeBlock("dialogue", "Departure " + (i + 1), "pilot")
    line.meta = {
      voice: "recorded",
      translations: {
        fr: { text: "Départ " + (i + 1), status: "final" },
        it: { text: "Partenza " + (i + 1), status: "final" },
      },
      voiceTracks: {
        it: { voice: "recorded" },
        ...(i === 0 || i === 11 ? { fr: { voice: "recorded" as const, audioId: "take" } } : {}),
        ...(i === 1 ? { fr: { voice: "pickup" as const, audioId: "take" } } : {}),
      },
    }
    return line
  })
  const { desk, read } = await open(page, project)
  await button(desk, "Change status").click()
  const form = modal(page)
  const count = form.locator(".lz-pickups")
  const rows = form.locator(".lz-compare")
  const warnings = rows.locator(".translation-voice[data-preview=true]")
  await expect(rows).toHaveCount(10)
  await glossaryShot(page, "batch-dubs")
  await expect(count).toContainText("New pickups · 2")
  await expect(warnings).toHaveCount(1)
  await expect(rows.first()).toContainText("Pickup on save")
  const first = rows.first().getByRole("checkbox")
  await expect(first).toHaveAccessibleName(/Pickup on save/)
  const status = form.getByRole("button", { name: /Status/ })
  await status.click()
  await page.getByRole("option", { name: "Final", exact: true }).click()
  await expect(count).toHaveCount(0)
  await expect(rows).toHaveCount(0)
  await expect(button(form, "Apply changes · 0")).toBeDisabled()
  await status.click()
  await page.getByRole("option", { name: "In review", exact: true }).click()
  await expect(count).toContainText("New pickups · 2")
  await first.press("Space")
  await expect(first).not.toBeChecked()
  await expect(count).toContainText("New pickups · 1")
  await expect(warnings).toHaveCount(0)
  await button(form, "Review changes · 11–12").press("Enter")
  await expect(rows).toHaveCount(2)
  await expect(rows.last()).toContainText("Pickup on save")
  const last = rows.last().getByRole("checkbox")
  await last.press("Space")
  await expect(count).toHaveCount(0)
  await expect(warnings).toHaveCount(0)
  await last.press("Space")
  await expect(count).toContainText("New pickups · 1")
  await glossaryShot(page, "batch-dubs-selection")
  expect((await read()).revision).toBe(1)
  await button(form, "Apply changes · 11").click()
  await expect(form).toHaveCount(0)
  await expect.poll(async () => (await read()).revision).toBe(2)
  const expected = structuredClone(scene)
  for (const line of expected.blocks.slice(1)) line.meta!.translations!.fr.status = "review"
  expected.blocks[11].meta!.voiceTracks!.fr.voice = "pickup"
  expect((await read()).scenes).toEqual([expected])

  // Undo the status change. Once saved, a pickup still needs a recording decision.
  await desk.locator(".lz-nav strong").click()
  await page.keyboard.press("Control+z")
  await expect.poll(async () => (await read()).revision).toBe(3)
  for (const line of expected.blocks) line.meta!.translations!.fr.status = "final"
  expect((await read()).scenes).toEqual([expected])
})

test("recount selected dub pickups by keyboard and cancel a Czech batch on a narrow screen", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const file = await request<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  project.assets = [{ ...file, id: "take", name: "Rae-fr.wav", description: "" }]
  const scene = project.scenes[0]
  scene.blocks = [
    ["Počkej.", "Attends."],
    ["Už se vrací.", "Il revient."],
    ["Pojď dál.", "Entre."],
  ].map(([source, text], i) => {
    const line = makeBlock("dialogue", source, "pilot")
    line.meta = {
      translations: { fr: { text, status: "final" } },
      voiceTracks: { fr: { voice: i === 2 ? "pickup" : "recorded", audioId: "take" } },
    }
    return line
  })
  scene.choices = []
  const saved = await request(page, "save", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, saved.title).click()
  await expect(page.locator(".scene-title")).toHaveText(scene.title)
  await page.keyboard.press("Control+g")
  await button(modal(page), "Lokalizace").press("Enter")
  const change = button(page.locator(".lz-actions"), "Změnit stav")
  await expect(change).toBeEnabled()
  await page.setViewportSize({ width: 390, height: 844 })
  await change.press("Enter")
  const form = page.getByRole("dialog", { name: "Změnit stav", exact: true })
  const rows = form.locator(".lz-compare")
  const summary = form.locator(".lz-pickups")
  const preview = rows.locator(".translation-voice[data-preview=true]")
  await expect(rows).toHaveCount(3)
  await expect(summary).toContainText("Nové přetáčky · 2")
  await expect(preview).toHaveCount(2)
  await expect(preview.first()).toContainText("Po uložení přetočit")
  await expect(rows.last().locator("[data-preview=true]")).toHaveCount(0)
  expect(await form.evaluate((el) =>
    [el, ...el.querySelectorAll(".fields, .lz-pickups, .lz-compare, .translation-voice")]
      .every((node) => node.scrollWidth <= node.clientWidth + 1),
  )).toBe(true)
  const marks = rows.getByRole("checkbox")
  await marks.first().focus()
  await expect(marks.first()).toBeFocused()
  await glossaryShot(page, "batch-pickups-cs")
  await page.keyboard.press("Space")
  await expect(marks.first()).not.toBeChecked()
  await expect(summary).toContainText("Nové přetáčky · 1")
  await page.keyboard.press("Tab")
  await expect(marks.nth(1)).toBeFocused()
  await page.keyboard.press("Space")
  await expect(marks.nth(1)).not.toBeChecked()
  await expect(marks.nth(1)).toBeFocused()
  await expect(summary).toHaveCount(0)
  await expect(marks.last()).toBeChecked()
  await expect(button(form, "Použít změny · 1")).toBeEnabled()
  await page.keyboard.press("Escape")
  await expect(form).toHaveCount(0)
  await expect(change).toBeFocused()
  await expect(page.locator(".save-state")).toHaveText("Uloženo")
  expect(await request(page, "get", { id: saved.id })).toEqual(saved)
})

test("reuse only unambiguous exact-context translations and undo the operation without changing approval", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, read } = await open(page, sample())
  await button(desk, "Reuse translations").click()
  const form = modal(page)
  await expect(form.locator(".lz-compare")).toHaveCount(1)
  await expect(form).toContainText("Encore.")
  await button(form, "Apply changes · 1").click()
  await expect(form).toHaveCount(0)
  const copies = async () => (await read()).scenes[0].blocks.map((b) => b.meta?.translations?.fr)
  await expect
    .poll(copies)
    .toEqual([
      undefined,
      { text: "Encore.", status: "final" },
      { text: "Encore.", status: "draft" },
      undefined,
    ])
  await page.keyboard.press("Control+z")
  await expect.poll(copies).toEqual([undefined, { text: "Encore.", status: "final" }, undefined, undefined])
  await desk.locator(".lz-list tbody tr").nth(2).getByText("Again.", { exact: true }).click()
  await expect(desk.locator(".lc-memory")).toContainText("Encore.")
  await button(desk, "Use as draft").first().click()
  await expect(input(page)).toHaveValue("Encore.")
  await input(page).press("Control+Enter")
  await expect(input(page)).toHaveValue("")
  await expect(desk.locator(".lz-nav")).toContainText("Action")
})

test("a previous saved revision can supply an approved translation after a rewrite", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, read } = await open(page, sample())
  const second = desk.locator(".lz-list tbody tr").nth(1)
  await second.getByText("Again.", { exact: true }).click()
  await input(page).fill("Renouveler.")
  await expect.poll(async () => (await read()).revision).toBeGreaterThan(1)
  await button(desk, "Quality checks").click()
  const form = modal(page)
  const prior = form.getByRole("combobox", { name: "Include a saved revision" })
  // Search as soon as the revision list mounts. A late default label must
  // never appear before the first query in a newly focused field.
  await prior.fill("#1")
  await expect(prior).toHaveValue("#1")
  await page.getByRole("option").filter({ hasText: "#1 · Long watch" }).click()
  await button(form, "Run checks").click()
  await expect(desk.locator(".lz-prior")).toContainText("Encore.")
  await expect(desk.locator(".lc-memory")).toContainText("Encore.")
  await button(desk, "Reuse translations").click()
  await button(form, "Apply changes · 1").click()
  await expect
    .poll(async () => (await read()).scenes[0].blocks[2].meta?.translations?.fr)
    .toEqual({ text: "Encore.", status: "draft" })
  expect((await read()).scenes[0].blocks[1].meta?.translations?.fr?.text).toBe("Renouveler.")
})

test("approve a cross-page selection while excluding a broken placeholder and unselected strings", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = sample()
  p.scenes[0].blocks = Array.from({ length: 44 }, (_, i) => ({
    ...makeBlock("action", "Wait " + (i + 1) + " {n}"),
    meta: {
      translations: {
        fr: { status: "draft" as const, text: "Attendre " + (i + 1) + (i === 42 ? "" : " {n}") },
      },
    },
  }))
  const { desk, read } = await open(page, p)
  const rows = desk.locator(".lz-list tbody tr")
  await rows.first().locator("label").click()
  await expect(rows.first().getByRole("checkbox")).toBeChecked()
  await button(desk.locator(".lz-list"), "Next page of matches").click()
  await expect(rows.first()).toContainText("Wait 41")
  await expect(desk.locator(".lz-actions")).toContainText("Selected · 1")
  // Enter the grid before moving into a checkbox. Directly focusing a child
  // on entry can race the grid restoring focus to its active row.
  await rows.first().focus()
  await page.keyboard.press("ArrowRight")
  await expect(rows.first().locator("td").first()).toBeFocused()
  for (const index of [1, 2]) {
    const row = rows.nth(index)
    const cell = row.locator("td").first()
    const checkbox = row.getByRole("checkbox")
    await page.keyboard.press("ArrowDown")
    await expect(cell).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(checkbox).toBeFocused()
    await page.keyboard.press("Space")
    await expect(checkbox).toBeChecked()
    await expect(desk.locator(".lz-actions")).toContainText("Selected · " + (index + 1))
    if (index === 1) {
      await page.keyboard.press("Shift+Tab")
      await expect(cell).toBeFocused()
    }
  }
  await button(desk, "Change status").click()
  const form = modal(page)
  await form.getByRole("button", { name: /Status/ }).click()
  await page.getByRole("option", { name: "Final", exact: true }).click()
  await expect(form.locator(".lz-compare")).toHaveCount(2)
  await button(form, "Apply changes · 2").click()
  const finals = async () =>
    (await read()).scenes[0].blocks.flatMap((b, i) =>
      b.meta?.translations?.fr?.status === "final" ? [i] : [],
    )
  await expect.poll(finals).toEqual([0, 41])
  await page.keyboard.press("Control+z")
  await expect.poll(finals).toEqual([])
})

test("keep the active translation visible when a stacked editor replaces the split view", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await page.setViewportSize({ width: 1440, height: 900 })
  const { desk } = await open(page, sample())
  const rows = desk.locator(".lz-list tbody tr")
  await rows.nth(2).getByText("Again.", { exact: true }).click()
  await expect(rows.nth(2)).toHaveAttribute("data-active", "true")
  await page.setViewportSize({ width: 390, height: 844 })
  const inView = () =>
    desk.locator('.lz-list tr[data-active="true"]').evaluate((row) => {
      const box = row.getBoundingClientRect()
      const area = row.closest(".table__scroll-container")!
      return (
        box.top >= area.querySelector("thead")!.getBoundingClientRect().bottom - 1 &&
        box.bottom <= area.getBoundingClientRect().bottom + 1
      )
    })
  await expect.poll(inView).toBe(true)
  await input(page).press("Control+Enter")
  await expect(rows.nth(3)).toHaveAttribute("data-active", "true")
  await expect.poll(inView).toBe(true)
})

test("filter placeholder mismatches in Full and retain terminology warnings after corrections", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  project.glossary = [{
    id: "ship", locale: "fr", source: "Meridian", target: "Méridien",
    alternatives: [], notes: "", caseSensitive: true,
  }]
  const [missing, wording, extra, numbered] = project.scenes[0].blocks
  missing.meta = { translations: { fr: { text: "Ici le navire.", status: "draft" } } }
  wording.text = "Call Meridian."
  wording.meta!.translations!.fr.text = "Appelez le navire."
  extra.text = "Repeat {count}."
  extra.meta = { translations: { fr: { text: "Répétez {count} {count} {count}.", status: "draft" } } }
  numbered.text = "Send %1$s to gate %2$d."
  numbered.meta = { translations: { fr: { text: "Porte %2$d pour %1$s.", status: "draft" } } }
  const choice = project.scenes[0].choices[0]
  choice.label = "Send %s to gate %d."
  choice.translations = { fr: { text: "Porte %d pour %s.", status: "draft" } }

  const { desk, read } = await open(page, project)
  const filters = desk.locator(".lz-filters")
  const rows = desk.locator(".lz-list tbody tr")
  const alerts = desk.locator(".lz-alerts")
  const field = input(page)
  const approve = button(desk, "Mark final")
  await button(filters, "Issues · 4").click()
  await expect(rows).toHaveCount(4)
  await button(filters, "Status · With issues").press("Enter")
  await page.getByRole("menuitem", { name: "Placeholder mismatch", exact: true }).click()
  await expect(rows).toHaveCount(3)
  await expect(rows).toContainText([missing.text, extra.text, choice.label])
  await expect(alerts).toContainText("Missing placeholder · {officer}")
  await expect(alerts).toContainText("Expected term")
  await expect(approve).toBeDisabled()
  await glossaryShot(page, "full-placeholders")

  const search = filters.getByLabel("Find text, a speaker, scene or ID")
  await search.fill("Meridian")
  await expect(rows).toHaveCount(1)
  // Simulate a partial check after the first correction, keeping the real findings.
  let partial = true
  await page.route("**/api/call", async (route) => {
    if (!partial || route.request().postDataJSON().action !== "localizationCheck") return route.continue()
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), truncated: true } })
  })
  await field.fill("Ici le navire, {officer}.")
  await expect(desk).toContainText("Partial report.")
  await expect(desk.locator(".lz-actions")).toContainText("Strings · 0")
  await expect(alerts).toContainText("Expected term")
  await expect(approve).toBeDisabled()
  await search.fill("")
  await expect(rows).toHaveCount(2)
  await expect(alerts).toContainText("Extra placeholder · {count} × 2")
  partial = false
  await field.fill("Répétez {count}.")
  await expect(rows).toHaveCount(1)
  await expect(approve).toBeEnabled()
  await field.press("Control+Enter")
  await expect(alerts).toContainText("Keep unnumbered format codes in their original order.")
  await field.fill("Envoyez %s à la porte %d.")
  await expect(desk.locator(".lz-actions")).toContainText("Strings · 0")
  await button(filters, "Issues · 2").click()
  await expect(rows).toHaveCount(2)
  await expect(rows).toContainText([missing.text, wording.text])
  await expect.poll(async () => {
    const saved = (await read()).scenes[0]
    return [...saved.blocks.map((b) => b.meta?.translations?.fr.text), saved.choices[0].translations?.fr.text]
  }).toEqual([
    "Ici le navire, {officer}.", "Appelez le navire.", "Répétez {count}.",
    "Porte %2$d pour %1$s.", "Envoyez %s à la porte %d.",
  ])
})
