import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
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
const form = (page: Page) => page.getByRole("dialog", { name: "Import translations", exact: true })
async function begin(page: Page, large = false) {
  const project = makeProject("Morning service", "First call")
  project.characters = [{ id: "ida", name: "Ida Lee", color: "#117799", description: "" }]
  const [first] = project.scenes
  first.blocks = [
    {
      ...makeBlock("dialogue", "Doors closing.", "ida"),
      id: "doors",
      meta: { translations: { ja: { text: "ドアが閉まります。", status: "review" } } },
    },
    {
      ...makeBlock("dialogue", "Next stop.", "ida"),
      id: "arrival",
      meta: { translations: { "pt-BR": { text: "Parada.", status: "final" } } },
    },
  ]
  const late = makeScene("Terminus")
  late.blocks = [{ ...makeBlock("dialogue", "All change.", "ida"), id: "terminus" }]
  project.scenes.push(late)
  project.outline = project.scenes.map(({ id }) => ({ id, type: "scene" as const }))
  const saved = await invoke(page, "save", { project })
  const { id } = saved
  const issued = await invoke<string>(page, "export", { project: saved, format: "csv", locale: "pt-BR" })
  const notes = large ? growCastProject(saved) : []
  if (large) {
    saved.scenes.push(...saved.scenes.splice(1, 1))
    saved.outline!.push(...saved.outline!.splice(1, 1))
  }
  await invoke(page, "expandScript", { id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  const grid = page.getByRole("dialog", { name: "Dialogue", exact: true })
  await expect(grid.locator("[data-line-id]")).toHaveCount(3)
  const header = grid.locator("header")
  const revision = (n: number) => expect(header).toContainText("Revision " + n)
  const upload = async (input: string) => {
    await button(grid, "Import translations").click()
    await form(page).getByLabel("Choose file").setInputFiles({
      name: "service.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(input),
    })
  }
  return {
    id, sceneId: first.id, grid, upload, revision, issued, notes,
    undo: button(header, "Undo"), redo: button(header, "Redo"),
  }
}

function returned(csv: string) {
  return csv
    .replace('"","missing"', '"Portas, fechando.","final"')
    .replace('"Parada.","final"', '"Próxima parada.","final"')
    .replace('"","missing"', '"Todos descem.","final"')
}

test("import an issued dialogue CSV after growth and undo the batch without losing checked lines", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { id, grid, upload, revision, undo, redo, issued, notes } = await begin(page, true)
  const checked = grid.locator('[data-line-id="doors"]').getByRole("checkbox")
  await checked.press("Space")
  const dialog = form(page)
  const attempts: string[] = []
  const actions: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "applyScriptTranslationCsv") {
      expect(payload.project).toBeUndefined()
      expect(payload.overrides).toEqual([{ kind: "block", id: "arrival" }])
      attempts.push(payload.requestId)
      if (attempts.length === 1) {
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  await upload(returned(issued))
  await expect(dialog).toContainText("2 / 3")
  await expect(button(dialog, "Choose file")).toBeVisible()
  await expect(dialog).toContainText("service.csv")
  await expect(dialog).toContainText("Terminus")
  await expect(dialog).toContainText("Ida Lee")
  await expect(dialog).not.toContainText("ドアが閉まります。")
  const replace = dialog.getByRole("checkbox", { name: "Replace existing · arrival" })
  await expect(replace).not.toBeChecked()
  await replace.press("Space")
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ animations: "disabled", path: out + "/import-" + browserName + ".png" })
  await button(dialog, "Import · 3").click()
  await revision(3)
  await expect(checked).toBeChecked()
  expect(attempts).toHaveLength(2)
  expect(attempts[0]).toBeTruthy()
  expect(attempts[1]).toBe(attempts[0])
  await undo.click()
  await revision(4)
  const review = await invoke<{ rows: { status: string }[] }>(page, "scriptTranslationCsvPreview", {
    id, revision: 4, text: returned(issued),
  })
  expect(review.rows.map(({ status }) => status)).toEqual(["ready", "conflict", "ready"])
  await redo.click()
  await revision(5)
  await expect(checked).toBeChecked()
  expect(actions).toContain("scriptTranslationCsvPreview")
  expect(actions.filter((action) => ["get", "save", "validate", "translations"].includes(action))).toEqual([])
  await invoke(page, "saveScriptCards", { id, revision: 5, notes })
  const compact = await invoke(page, "compactScript", { id, revision: 6 })
  expect(compact.id).toBe(id)
  expect(compact.scenes[0].blocks[0].meta!.translations).toEqual({
    ja: { text: "ドアが閉まります。", status: "review" },
    "pt-BR": { text: "Portas, fechando.", status: "draft" },
  })
  expect(compact.scenes[0].blocks[1].meta!.translations).toEqual({
    "pt-BR": { text: "Próxima parada.", status: "draft" },
  })
  expect(compact.scenes.at(-1)!.blocks[0].meta!.translations).toEqual({
    "pt-BR": { text: "Todos descem.", status: "draft" },
  })
})

test("recheck the same table export after another writer saves and undo only the reviewed import", async ({
  page, signIn, browserName,
}) => {
  await page.setViewportSize({ width: 880, height: 650 })
  await signIn(page, "editor")
  const { id, grid, sceneId, upload, revision, undo } = await begin(page)
  await button(grid, "Filter").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters" })
  await filters.getByRole("combobox", { name: "Target language", exact: true }).fill("pt-BR")
  await page.getByRole("option", { name: "pt-BR", exact: true }).click()
  await button(filters, "Show results").click()
  await expect(grid).toContainText("Parada.")
  const file = page.waitForEvent("download")
  await button(grid, "Export results · CSV · 3").click()
  const text = returned(await readFile(await (await file).path(), "utf8"))
  const dialog = form(page)
  await upload(text.replace("Doors closing.", "Original changed."))
  const changed = dialog.getByRole("checkbox", { name: "Source changed · doors" })
  await expect(changed).toBeDisabled()
  await button(dialog, "Cancel").click()
  await revision(2)
  await upload(text)
  await expect(dialog).toContainText("2 / 3")
  const replace = dialog.getByRole("checkbox", { name: "Replace existing · arrival" })
  await replace.press("Space")
  await invoke(page, "saveScriptTranslations", {
    id, revision: 2, position: 0, sceneId, locale: "pt-BR",
    changes: [{ lineId: "doors", source: "Doors closing.", text: "Fechando.", status: "review" }],
  })
  await button(dialog, "Import · 3").click()
  await expect(dialog).toContainText("A newer revision is available.")
  await button(dialog, "Load latest").click()
  await expect(dialog).toContainText("1 / 3")
  await expect(replace).not.toBeChecked()
  await expect(dialog).toContainText("Fechando.")
  await button(dialog, "Import · 1").click()
  await revision(4)
  await expect(grid).toContainText("Todos descem.")
  await expect(grid).toContainText("Fechando.")
  await expect(grid).not.toContainText("Próxima parada.")
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ animations: "disabled", path: out + "/dialogue-" + browserName + ".png" })
  await undo.click()
  await revision(5)
  await expect(undo).toBeDisabled()
  await expect(grid).toContainText("Fechando.")
  await expect(grid).not.toContainText("Todos descem.")
})
