import { readFile } from "node:fs/promises"
import { expect, type Locator, type Page } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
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
  await button(dialog, "Import drafts").click()
  await expect(dialog).toContainText("A newer revision is available.")
  await expect(button(dialog, "Import drafts")).toBeDisabled()
  await button(dialog, "Load latest").click()
  await expect(dialog).toContainText("Translation units · 2 / 5")
  await expect(dialog).toContainText("Version locale")
  await expect(replace).not.toBeChecked()
  await button(dialog, "Import drafts").click()
  await expect(batch(page)).toContainText("Revision 4")
  const full = await invoke(page, "compactScript", { id, revision: 4 })
  expect(full.scenes[0].choices[0].translations).toEqual({ fr: { status: "review", text: "Version locale" } })
  expect(full.scenes[0].blocks[0].meta!.translations!.FR.text).toBe("La nuit tombe.")
  expect(full.scenes[1].blocks[0].meta!.translations!.FR.text).toBe("Le jour se lève.")
})
