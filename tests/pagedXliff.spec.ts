import { readFile } from "node:fs/promises"
import { expect, type Locator, type Page } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, uid, type Project, type Scene } from "../src/model"
import { asRead, type Session } from "../src/recordingModel"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function invoke<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const result = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(result.status(), action).toBe(200)
  return result.json()
}
const translations = (page: Page) => page.getByRole("dialog", { name: "Translate scene", exact: true })
const form = (page: Page) => page.getByRole("dialog", { name: "Export XLIFF" })
const review = (page: Page) => page.getByRole("dialog", { name: "Import XLIFF" })
const batch = (page: Page) => page.locator(".pg-wording")
const label = "The crossing"
async function manuscript(page: Page, large = false) {
  const project = makeProject(label, "The signal")
  const [office] = project.scenes
  const destination = makeScene("After the storm")
  office.notes = "PRIVATE direction"
  office.blocks = [
    {
      ...makeBlock("action", "Night falls."),
      id: "signal",
      meta: {
        translations: {
          FR: { text: "La nuit tombe.", status: "final" },
          de: { text: "Die Nacht kommt.", status: "review" },
        },
      },
    },
  ]
  office.choices = [{ ...makeChoice(destination.id, "Call the ferry"), id: "cross" }]
  destination.blocks = [{ ...makeBlock("action", "Dawn breaks."), id: "morning" }]
  project.scenes.push(destination)
  project.outline = project.scenes.map(({ id }) => ({ id, type: "scene" as const }))
  project.objectives = [
    {
      id: "signal",
      title: "Get to the island",
      published: true,
      notes: "PRIVATE objective",
      stages: [
        {
          id: "cross",
          title: "PRIVATE stage",
          text: "Ring the bell.",
          notes: "",
          mode: "all",
          requires: [],
          outcome: "active",
        },
      ],
    },
    { id: "private", title: "PRIVATE log", notes: "", published: false, stages: [] },
  ]
  const saved = await invoke(page, "save", { project })
  const { id } = saved
  const issued = await invoke<string>(page, "xliffExport", {
    project: saved,
    source: "en",
    locale: "FR",
    context: false,
    includePrivate: false,
  })
  expect(issued).not.toContain("PRIVATE")
  const text = issued
    .replaceAll('state="initial"', 'state="final"')
    .replace("La nuit tombe.", "La nuit arrive.")
    .replace(
      "Call the ferry</source><target></target>",
      "Call the ferry</source><target>Appeler le bac</target>",
    )
    .replace(
      "Dawn breaks.</source><target></target>",
      "Dawn breaks.</source><target>Le jour se lève.</target>",
    )
    .replace(
      "Ring the bell.</source><target></target>",
      "Ring the bell.</source><target>Sonnez la cloche.</target>",
    )
  const notes = large ? growCastProject(saved) : []
  if (large) {
    saved.scenes.push(...saved.scenes.splice(1, 1))
    saved.outline!.push(...saved.outline!.splice(1, 1))
  }
  await invoke(page, "expandScript", { id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, label).click()
  await button(page, "Translate scene").click()
  const language = translations(page).getByRole("combobox", { name: "Target language" })
  await language.fill("FR")
  await language.press("Tab")
  await expect(language).toHaveValue("FR")
  return { saved, id, text, notes, issued }
}
async function upload(page: Page, text: string) {
  await button(translations(page), "Import XLIFF").click()
  await review(page)
    .getByLabel("Choose file")
    .setInputFiles({ name: "ferry.xlf", mimeType: "application/xliff+xml", buffer: Buffer.from(text) })
}
async function download(page: Page, dialog: Locator) {
  const action = page.waitForEvent("download")
  await button(dialog, "Export").click()
  const file = await action
  const text = await readFile(await file.path(), "utf8")
  await expect(dialog).toHaveCount(0)
  return text
}

test("review new dubbing pickups for a Czech Paged XLIFF import on a narrow screen", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Pobřeží", "Večer")
  project.characters = [{ id: "rae", name: "Rae", color: "#5282ff", description: "" }]
  const scene = project.scenes[0]
  scene.blocks = ["Come back.", "Wait.", "Stay here."].map((text, i) => ({
    ...makeBlock("dialogue", text, "rae"),
    meta: {
      translations: i ? { fr: { text: i === 1 ? "Attends." : "Reste ici.", status: "final" } } : undefined,
      voiceTracks: { fr: { voice: i ? "recorded" : "pickup" } },
    },
  }))
  const { id } = project
  const saved = await invoke(page, "save", { project })
  const xml = await invoke<string>(page, "xliffExport", {
    project: saved, source: "en", locale: "fr", context: false, includePrivate: false,
  })
  const text = xml.replace("<target></target>", "<target>Reviens.</target>")
    .replace("<target>Attends.</target>", "<target>Patiente.</target>")
    .replace("<target>Reste ici.</target>", "<target>Ne bouge pas.</target>")
  await invoke(page, "expandScript", { id, revision: 1, project: saved })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  await expect(page.locator(".read-chapter")).toContainText("Come back.")
  await page.setViewportSize({ width: 360, height: 812 })
  const translate = button(page, "Přeložit scénu")
  await expect(translate).toBeEnabled()
  await translate.press("Enter")
  const editor = page.getByRole("dialog", { name: "Přeložit scénu", exact: true })
  await expect(editor.getByRole("combobox", { name: "Cílový jazyk" })).toHaveValue("fr")
  await button(editor, "Importovat XLIFF").press("Enter")
  const dialog = page.getByRole("dialog", { name: "Importovat XLIFF" })
  await dialog.getByLabel("Vybrat soubor").setInputFiles({
    name: "návrat.xlf", mimeType: "application/xliff+xml", buffer: Buffer.from(text),
  })
  const count = dialog.locator(".xlf-pickups")
  const marks = dialog.getByRole("checkbox")
  await expect(marks).toHaveCount(3)
  await expect(marks.first()).toBeChecked()
  await expect(marks.nth(1)).not.toBeChecked()
  await expect(marks.last()).not.toBeChecked()
  await expect(count).toHaveCount(0)
  await expect(dialog.locator(".xlf-item").first().locator(".translation-voice")).toHaveCount(0)
  await marks.nth(1).press("Space")
  await expect(count).toContainText("Nové přetáčky · 1")
  await expect(dialog.locator(".translation-voice")).toHaveCount(2)
  await expect(marks.last()).toHaveAccessibleName(/Po uložení přetočit/)
  await marks.last().press("Space")
  await expect(marks.last()).toBeFocused()
  await expect(count).toContainText("Nové přetáčky · 2")
  await expect(count).toBeInViewport()
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/xliff-paged-pickups-cs.png", animations: "disabled" })
  const overflow = await dialog.evaluate((node) =>
    [node, ...node.querySelectorAll(".xlf-body, .xlf-item, .xlf-foot, .translation-voice")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
  )
  expect(overflow).toEqual([])
  await marks.last().press("Space")
  await expect(count).toContainText("Nové přetáčky · 1")
  await button(dialog, "Importovat koncepty").press("Enter")
  await expect(dialog).toHaveCount(0)
  const result = await invoke<{ scene: Scene }>(page, "scriptScene", {
    id, revision: 3, sceneId: scene.id, position: 0,
  })
  expect(result.scene.blocks[0].meta).toEqual({
    translations: { fr: { text: "Reviens.", status: "draft" } },
    voiceTracks: { fr: { voice: "pickup" } },
  })
  expect(result.scene.blocks[1].meta).toEqual({
    translations: { fr: { text: "Patiente.", status: "draft" } },
    voiceTracks: { fr: { voice: "pickup" } },
  })
  expect(result.scene.blocks[2]).toEqual(scene.blocks[2])
})

test("cross the editor boundary with an issued XLIFF, choose conflicts, retry and undo all changes together", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { id, text, notes, saved } = await manuscript(page, true)
  const actions: string[] = [],
    attempts: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "applyScriptXliff") {
      attempts.push(payload.requestId)
      expect(payload.project).toBeUndefined()
      expect(payload.overrides).toEqual([{ id: "signal", kind: "block" }])
      if (attempts.length === 1) {
        const result = await route.fetch()
        expect(result.status()).toBe(200)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  await upload(page, text)
  const dialog = review(page)
  await expect(dialog).toContainText("Translation units · 3 / 5")
  const replace = dialog.getByRole("checkbox", { name: "Line · signal" })
  await expect(replace).not.toBeChecked()
  await replace.press("Space")
  await expect(dialog).toContainText("Translation units · 4 / 5")
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/review-" + browserName + ".png" })
  await button(dialog, "Import drafts").click()
  await expect(batch(page)).toContainText("Revision 3")
  expect(attempts).toHaveLength(2)
  expect(attempts[0]).toBeTruthy()
  expect(attempts[1]).toBe(attempts[0])
  await button(batch(page), "Undo").click()
  await expect(batch(page)).toContainText("Revision 4")
  const read = (revision: number) =>
    invoke<string>(page, "scriptXliffExport", {
      id,
      revision,
      source: "en",
      locale: "FR",
      scope: "project",
      includePrivate: false,
      context: false,
    })
  const undone = await read(4)
  expect(undone).toContain("La nuit tombe.")
  expect(undone).not.toContain("Sonnez la cloche.")
  await button(batch(page), "Redo").click()
  await expect(batch(page)).toContainText("Revision 5")
  expect(
    actions.filter((a) => ["get", "save", "openProject", "xliffPreview", "xliffExport"].includes(a)),
  ).toEqual([])
  expect(actions).toContain("scriptXliffPreview")
  await invoke(page, "saveScriptCards", { id, revision: 5, notes })
  const full = await invoke(page, "compactScript", { id, revision: 6 })
  expect(full.id).toBe(id)
  expect(full.scenes[0].blocks[0].meta!.translations).toEqual({
    FR: { status: "draft", text: "La nuit arrive." },
    de: { status: "review", text: "Die Nacht kommt." },
  })
  expect(full.scenes[0].choices[0].translations).toEqual({ FR: { status: "draft", text: "Appeler le bac" } })
  expect(full.scenes.at(-1)!.blocks[0].meta!.translations).toEqual({
    FR: { status: "draft", text: "Le jour se lève." },
  })
  expect(full.objectives![0].stages[0].translations).toEqual({
    FR: { status: "draft", text: "Sonnez la cloche." },
  })
  expect(full.objectives![0].translations).toBeUndefined()
  expect(full.objectives![1]).toEqual(saved.objectives![1])
})

test("export exactly the project, a numbered range, filtered current units and opted-in objectives", async ({
  page,
  signIn,
  browserName,
}) => {
  const out = process.env.PLOTEMA_PAGE_SHOTS
  await signIn(page, "editor")
  const { issued, id } = await manuscript(page)
  const dialog = form(page)
  const start = async () => {
    await button(translations(page), "Export XLIFF").click()
    await expect(dialog).toContainText("Private units excluded · 1")
    await expect(dialog).toContainText("Translation units · 5")
  }
  const pick = async (name: string | RegExp) => {
    await dialog.getByRole("button", { name: /Export scope/ }).click()
    await page.getByRole("option", { name }).click()
  }
  await start()
  expect(await download(page, dialog)).toBe(issued)
  await start()
  await pick("Scene range")
  await dialog.getByLabel("First scene").fill("2")
  await expect(button(dialog, "Export")).toBeDisabled()
  await dialog.getByLabel(/Last scene/).fill("2")
  await expect(dialog).toContainText("Translation units · 1")
  if (out) await page.screenshot({ path: out + "/range-" + browserName + ".png" })
  const xml = await download(page, dialog)
  expect(xml).toContain("Dawn breaks.")
  expect(xml).not.toContain("Night falls.")
  expect(xml).not.toContain("Ring the bell.")
  await translations(page).getByRole("searchbox").fill("ferry")
  await start()
  await pick(/^Current scene/)
  await dialog.getByRole("checkbox", { name: "Include context notes" }).press("Space")
  const selected = await download(page, dialog)
  expect(selected).toContain('category="Destination">After the storm')
  expect(selected).not.toContain("Night falls.")
  await start()
  await pick("Objectives")
  await dialog
    .getByRole("checkbox", { name: "Include unpublished objectives and journal entries" })
    .press("Space")
  const goals = await download(page, dialog)
  expect(goals).toContain("PRIVATE log")
  expect(goals).not.toContain("PRIVATE objective")
  expect(goals).not.toContain("Call the ferry")
  const current = await invoke(page, "scriptPage", { id })
  expect(current.revision).toBe(2)
})

test("cancel the preview and recheck a concurrent translation without keeping old overrides", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { id, text, saved } = await manuscript(page)
  const dialog = review(page)
  await upload(page, text)
  await expect(dialog).toContainText("Translation units · 3 / 5")
  await button(dialog, "Cancel").click()
  expect((await invoke(page, "scriptPage", { id })).revision).toBe(2)
  await upload(page, text)
  const replace = dialog.getByRole("checkbox", { name: "Line · signal" })
  await replace.press("Space")
  await invoke(page, "saveScriptTranslations", {
    id,
    revision: 2,
    locale: "fr",
    position: 0,
    sceneId: saved.scenes[0].id,
    changes: [{ lineId: "cross", source: "Call the ferry", text: "Version locale", status: "review" }],
  })
  // Leave both bulk actions available before submitting a partial selection.
  await dialog.getByRole("checkbox", { name: "Line · morning" }).press("Space")
  await expect(dialog).toContainText("Translation units · 3 / 5")
  const incoming = dialog.locator(".xlf-incoming")
  // Inert controls are absent from the accessibility tree.
  const tool = (hasText: string) => incoming.locator(".xlf-tools button").filter({ hasText })
  const check = incoming.locator(".xlf-item").filter({ hasText: "La nuit arrive." }).locator('input[type="checkbox"]')
  async function locked() {
    await expect(incoming).toHaveAttribute("inert", "")
    await dialog.focus()
    for (const control of [check, tool("Clear"), tool("Select all new translations")]) {
      await control.press("Space")
      await expect(control).not.toBeFocused()
      await expect(check).toBeChecked()
      await expect(dialog).toContainText("Translation units · 3 / 5")
    }
  }
  const release = Promise.withResolvers<void>()
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "applyScriptXliff" || payload.revision !== 2) return route.continue()
    const response = await route.fetch()
    await release.promise
    await route.fulfill({ response })
  })
  try {
    await button(dialog, "Import drafts").click()
    await expect(button(dialog, "Cancel")).toBeDisabled()
    await locked()
  } finally {
    release.resolve()
  }
  await expect(dialog).toContainText("A newer revision is available.")
  await expect(button(dialog, "Import drafts")).toBeDisabled()
  await locked()
  await button(dialog, "Load latest").click()
  await expect(dialog).toContainText("Translation units · 2 / 5")
  await expect(dialog).toContainText("Version locale")
  await expect(replace).not.toBeChecked()
  await expect(incoming).not.toHaveAttribute("inert", "")
  await replace.press("Space")
  await expect(replace).toBeChecked()
  await button(dialog, "Clear").press("Space")
  await expect(dialog).toContainText("Translation units · 0 / 5")
  await button(dialog, "Select all new translations").press("Space")
  await expect(dialog).toContainText("Translation units · 2 / 5")
  await expect(replace).not.toBeChecked()
  await button(dialog, "Import drafts").click()
  await expect(batch(page)).toContainText("Revision 4")
  const full = await invoke(page, "compactScript", { id, revision: 4 })
  expect(full.scenes[0].choices[0].translations).toEqual({ fr: { status: "review", text: "Version locale" } })
  expect(full.scenes[0].blocks[0].meta!.translations!.FR.text).toBe("La nuit tombe.")
  expect(full.scenes[1].blocks[0].meta!.translations!.FR.text).toBe("Le jour se lève.")
})

test("return an older Full XLIFF after a rewrite and approve one paged translation without changing the take", async ({
  page,
  signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const project = makeProject("Night ferry", "North pier")
  project.characters = [{ id: "lee", name: "Lee", description: "", color: "#84cebe" }]
  const dialogue = (id: string, text: string, french?: string) => ({
    ...makeBlock("dialogue", text, "lee"),
    id,
    meta: {
      status: "final" as const,
      voice: "recorded" as const,
      translations: french ? { fr: { text: french, status: "final" as const } } : undefined,
    },
  })
  project.scenes[0].blocks = [
    dialogue("lead", "We leave at dawn.", "Nous partons à l’aube."),
    dialogue("steady", "Stay here.", "Reste ici."),
    dialogue("local", "Wait.", "Attends."),
    dialogue("reply", "You go first."),
    dialogue("later", "Not yet."),
  ]
  const { id, revision } = await invoke(page, "save", { project })
  const ref = { id, sessionId: uid() }
  const reads = [asRead("lead"), asRead("reply")]
  const plan = { alias: "Pier", role: "Lee", brief: "", locale: "", picture: "", fps: 24, reads }
  const issued = await invoke<Session>(page, "recordingIssue", { ...ref, revision, plan })
  const take = { ...ref, readId: reads[0].readId, takeId: uid() }
  const logged = await invoke<Session>(page, "recordingLog", {
    ...take, version: issued.summary.version, action: "take", actual: "", note: "",
  })
  const recorded = await invoke<Session>(page, "recordingLog", {
    ...take, version: logged.summary.version, action: "choose",
  })
  expect(recorded.logs[take.readId].chosen).toBe(take.takeId)

  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const lead = page.locator(".script-pane #b-lead")
  await expect(lead).toHaveValue("We leave at dawn.")
  await page.keyboard.press("Control+g")
  const go = page.getByRole("dialog").getByRole("textbox", { name: "Go to" })
  await go.fill("Localization")
  await go.press("Enter")
  await button(page, "Export XLIFF").click()
  await form(page).getByLabel("Source language").fill("en")
  const xml = await download(page, form(page))
  const returned = xml
    .replaceAll('state="initial"', 'state="final"')
    .replace("Nous partons à l’aube.", "Départ à l’aube.")
    .replace("Attends.", "Patiente.")
    .replace("You go first.</source><target></target>", "You go first.</source><target>Passe devant.</target>")
    .replace("Not yet.</source><target></target>", "Not yet.</source><target>Pas encore.</target>")
  await page.getByRole("tab", { name: "Script", exact: true }).click()
  await lead.fill("We leave at noon.")
  await page.keyboard.press("Control+s")
  const read = () => invoke(page, "get", { id })
  await expect.poll(async () => (await read()).scenes[0].blocks[0].text).toBe("We leave at noon.")
  const revised = (await read()).scenes[0]
  expect(revised.blocks[0].meta).toMatchObject({
    status: "review", voice: "pickup", translations: { fr: { text: "Nous partons à l’aube.", status: "review" } },
  })
  expect(revised.blocks.slice(1)).toEqual(project.scenes[0].blocks.slice(1))

  const switchName = "Switch to paged script"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: switchName }).click()
  await button(page.getByRole("dialog", { name: switchName }), switchName).click()
  await button(page, "Translate scene").click()
  await upload(page, returned)
  const dialog = review(page)
  const row = (key: string) => dialog.locator(".xlf-item").filter({ has: page.locator('code[title="' + key + '"]') })
  await expect(row("lead")).toContainText("Source or context changed")
  await expect(row("lead").getByRole("checkbox")).toHaveCount(0)
  await expect(row("steady")).toContainText("Unchanged")
  await expect(row("local")).toContainText("Replace existing")
  await expect(row("local").getByRole("checkbox")).not.toBeChecked()
  await expect(row("reply").getByRole("checkbox")).toBeChecked()
  await row("later").getByRole("checkbox").press("Space")
  await expect(dialog).toContainText("Translation units · 1 / 5")
  await button(dialog, "Import drafts").click()

  async function verify(revision: number, status?: "draft" | "final") {
    const expected = structuredClone(revised)
    if (status) expected.blocks[3].meta!.translations = { fr: { text: "Passe devant.", status } }
    const { scene } = await invoke<{ scene: Scene }>(page, "scriptScene", {
      id, revision, position: 0, sceneId: revised.id,
    })
    expect(scene).toEqual(expected)
    const session = await invoke<Session>(page, "recordingGet", ref)
    expect(session.packet).toEqual(recorded.packet)
    expect(session.logs).toEqual(recorded.logs)
    expect(session.changes).toEqual({ [take.readId]: ["text"], [reads[1].readId]: [] })
  }
  await expect(batch(page)).toContainText("Revision 4")
  await verify(4, "draft")
  await button(batch(page), "Undo").click()
  await expect(batch(page)).toContainText("Revision 5")
  await verify(5)
  await button(batch(page), "Redo").click()
  await expect(batch(page)).toContainText("Revision 6")
  await verify(6, "draft")

  await button(page.locator(".pg-head"), "Delivery").click()
  const delivery = page.getByRole("dialog", { name: "Delivery", exact: true })
  await button(delivery, "Approve results").click()
  const approval = page.getByRole("dialog", { name: "Approve results", exact: true })
  await approval.getByRole("article").filter({ hasText: "Passe devant." }).getByRole("checkbox").press("Space")
  await button(approval, "Mark final").click()
  const preview = page.getByRole("dialog", { name: "Approve as final" })
  await expect(preview.locator(".pa-count")).toHaveText("fr · 1")
  await button(preview, "Confirm").click()
  await expect(delivery.getByText("Revision 7", { exact: true })).toBeVisible()
  await page.reload()
  await button(page, project.title).click()
  await expect(page.locator(".pg-head")).toContainText("Revision 7")
  await verify(7, "final")
})
