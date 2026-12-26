import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, makeScene } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

async function call(page: Page, action: string, payload: object) {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}

async function start(
  page: Page, count = 47, longLines = false, firstId = "line-0", omittedScenes: number[] = [],
) {
  const project = makeProject("Night train", "Station")
  project.characters = [
    { id: "c", name: "Robin", description: "Unpublished biography", color: "#aaccee" },
    { id: "s", name: "Jamie", description: "", color: "#bbccdd" },
  ]
  project.scenes = Array.from({ length: Math.ceil(count / 12) }, (_, i) => {
    const s = makeScene("Stop " + (i + 1))
    s.productionNumber = i + 1 + "B"
    if (omittedScenes.includes(i)) s.omitted = true
    s.notes = "Internal production notes"
    s.blocks = Array.from({ length: Math.min(count - i * 12, 12) }, (_, j) => {
      const n = i * 12 + j
      const line = makeBlock("dialogue", "Car " + n + " · " + "🚉".repeat((n % 8) + 1), n % 2 ? "s" : "c")
      if (longLines && n >= 40) line.text += " " + "\u96e8".repeat(360 + (n % 80))
      line.id = n === 0 ? firstId : "line-" + n
      line.meta = {
        listener: n % 2 ? "c" : "s",
        direction: "Through the window",
        voice: n % 2 ? "recorded" : "pickup",
        status: "review",
        translations: {
          "pt-BR": { text: "Estação " + n, status: "review" },
          ja: { text: "Unrequested language", status: "draft" },
        },
      }
      return line
    })
    return s
  })
  const { id } = await call(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  const table = page.getByRole("dialog", { name: "Dialogue", exact: true })
  await expect(table.locator("[data-line-id]")).toHaveCount(40)
  return { id, table, project }
}

test("dialogue selection spans pages, survives reopening and exports only checked lines in script order", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { table } = await start(page)
  const check = (id: string) => table.locator('[data-line-id="' + id + '"]').getByRole("checkbox")
  await check("line-2").press("Space")
  await expect(check("line-2")).toBeChecked()
  await expect(button(table, "Filter")).toBeEnabled()
  await button(table, "Next page").click()
  await check("line-46").press("Space")
  await expect(button(table, "Export selection · CSV · 2")).toBeEnabled()
  await button(table, "Close").click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  await expect(check("line-46")).toBeChecked()
  const file = page.waitForEvent("download")
  await button(table, "Export selection · CSV · 2").click()
  const csv = await readFile(await (await file).path(), "utf8")
  expect(csv.split("\r\n").filter(Boolean)).toHaveLength(3)
  expect(csv.indexOf('"line-2"')).toBeGreaterThan(0)
  expect(csv.indexOf('"line-46"')).toBeGreaterThan(csv.indexOf('"line-2"'))
  expect(csv).not.toMatch(/Estação|Unrequested language|Unpublished biography|Internal production notes/)
  await button(table, "Clear selection · 2").click()
  await expect(button(table, "Export results · CSV · 47")).toBeEnabled()
  await table
    .locator('[data-line-id="line-46"]')
    .getByRole("button", { name: /^Open in script/ })
    .click()
  await expect(table).toHaveCount(0)
  await expect(page.locator(".scene-writer textarea").filter({ visible: true }).first()).toBeVisible()
  await expect(page.locator(".scene-writer textarea:focus")).toHaveValue(/^Car 46 ·/)
})

test("dialogue searches the chosen language and opens the exact translation on a compact screen", async ({
  page,
  signIn,
}) => {
  await page.setViewportSize({ width: 880, height: 650 })
  await signIn(page, "editor")
  const { table } = await start(page)
  await button(table, "Filter").click()
  const form = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await form.getByRole("combobox", { name: "Target language", exact: true }).fill("pt-BR")
  await page.getByRole("option", { name: "pt-BR", exact: true }).click()
  await button(form, "Show results").click()
  await table.getByLabel("Search original or translation").fill("ESTAÇÃO 43")
  const row = table.locator('[data-line-id="line-43"]')
  await expect(row).toContainText("Estação 43")
  await expect(table.locator("[data-line-id]")).toHaveCount(1)
  await expect(table).not.toContainText("Unrequested language")
  expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const file = page.waitForEvent("download")
  await button(table, "Export results · CSV · 1").click()
  const csv = await readFile(await (await file).path(), "utf8")
  expect(csv).toContain('"pt-BR","Estação 43","review"')
  expect(csv).not.toContain("Unrequested language")
  await row.getByRole("button", { name: /^Translate scene/ }).click()
  await expect(table).toHaveCount(0)
  const translate = page.getByRole("dialog", { name: "Translate scene", exact: true })
  await expect(translate.getByRole("combobox", { name: "Target language", exact: true })).toHaveValue("pt-BR")
  await expect(translate.locator("[data-highlight=true] textarea")).toHaveValue("Estação 43")
  await translate.locator("[data-highlight=true] textarea").fill("Estação 43, revisada")
  await button(translate, "Save changes · 1").click()
  await expect(translate).toHaveCount(0)
  await button(page.locator(".pg-head"), "Dialogue").click()
  await expect(row).toBeFocused()
  await page.setViewportSize({ width: 360, height: 720 })
  await expect(row.getByText("Estação 43, revisada", { exact: true })).toBeInViewport({ ratio: 0.9 })
})

test("an intervening revision discards the entire partial dialogue export", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { id, table, project } = await start(page, 920, true)
  const files: string[] = []
  page.on("download", (file) => files.push(file.suggestedFilename()))
  let changed = false
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptDialogue" && payload.csv && payload.offset > 0 && !changed) {
      changed = true
      expect(payload.csv.maxRows).toBe(8192)
      expect(payload.offset).toBeGreaterThan(512)
      expect(payload.offset).toBeLessThan(920)
      expect(payload.csv.bytes).toBeGreaterThanOrEqual(1024 * 1024)
      await call(page, "saveScriptTiming", {
        id,
        revision: 1,
        position: 0,
        sceneId: project.scenes[0].id,
        changes: [{ lineId: "line-0", timing: { durationMs: 790 } }],
      })
    }
    await route.continue()
  })
  await button(table, "Export results · CSV · 920").click()
  await expect(table.getByRole("alert")).toContainText("The script changed")
  await expect(button(table, "Export results · CSV · 920")).toBeDisabled()
  expect(changed).toBeTruthy()
  expect(files).toEqual([])
})

test("cancel a partial export and retry from the header against a 512-row server", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const offsets: number[] = []
  const files: string[] = []
  page.on("download", (file) => files.push(file.suggestedFilename()))
  let release!: () => void
  const pause = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "scriptDialogue") return route.continue()
    if (!payload.csv) {
      const response = await route.fetch()
      const json = await response.json()
      delete json.csvMaxRows
      return route.fulfill({ response, json })
    }
    expect(payload.csv.maxRows).toBeUndefined()
    offsets.push(payload.offset)
    if (offsets.length === 2) await pause
    return route.continue()
  })
  const { table } = await start(page, 535)
  const save = button(table, "Export results · CSV · 535")
  try {
    await save.click()
    await expect.poll(() => offsets).toEqual([0, 512])
    await expect(table.getByText("512 / 535", { exact: true })).toBeVisible()
    await button(table, "Cancel").click()
    await expect(save).toBeEnabled()
  } finally {
    release()
  }
  const file = page.waitForEvent("download")
  await save.click()
  const csv = await readFile(await (await file).path(), "utf8")
  expect(offsets).toEqual([0, 512, 0, 512])
  expect(files).toHaveLength(1)
  expect(csv.charCodeAt(0)).toBe(0xfeff)
  expect(csv.split("\r\n").filter(Boolean)).toHaveLength(536)
  expect([...csv.matchAll(/"line-(\d+)"/g)].map((m) => Number(m[1]))).toEqual(
    Array.from({ length: 535 }, (_, i) => i),
  )
  await expect(table.getByRole("alert")).toHaveCount(0)
})

test("return to an edited dialogue line across a page boundary and resolve only the missing checks", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { table } = await start(page, 81)
  const open = button(page.locator(".pg-head"), "Dialogue")
  const row = (n: number) => table.locator('[data-line-id="line-' + n + '"]')
  const field = table.getByRole("searchbox")
  await field.fill("Car")
  await expect(row(2)).toBeVisible()
  await row(2).getByRole("checkbox").press("Space")
  await button(table, "Next page").click()
  await row(79).getByRole("checkbox").press("Space")
  await button(table, "Next page").click()
  await row(80).getByRole("checkbox").press("Space")
  await expect(button(table, "Export selection · CSV · 3")).toBeEnabled()
  await row(80)
    .getByRole("button", { name: /^Open in script/ })
    .click()
  const writer = page.getByRole("dialog", { name: "Edit scene", exact: true })
  await expect(writer.locator("textarea:focus")).toHaveValue(/^Car 80/)
  const previous = writer.getByLabel("Dialogue 8", { exact: true })
  await expect(previous).toHaveValue(/^Car 79/)
  await previous.fill("Outside the search")
  await writer.getByLabel("Dialogue 9", { exact: true }).fill("Car 80, revised")
  await page.keyboard.press("Control+s")
  await expect(writer.getByText("Revision 2", { exact: true })).toBeVisible()
  await button(writer, "Read script").click()
  await open.click()
  await expect(field).toHaveValue("Car")
  await expect(table.getByLabel("Page", { exact: true })).toHaveValue("2")
  await expect(row(80)).toContainText("Car 80, revised")
  await expect(row(80)).toBeInViewport()
  await expect(row(80)).toBeFocused()
  await page.setViewportSize({ width: 360, height: 720 })
  await expect(row(80).getByText("Car 80, revised", { exact: true })).toBeInViewport({ ratio: 0.9 })
  await page.setViewportSize({ width: 1200, height: 800 })
  await expect(row(80).getByRole("checkbox")).toBeChecked()
  await expect(row(79)).toHaveCount(0)
  await expect(button(table, "Export selection · CSV · 3")).toBeDisabled()
  await expect(table.getByRole("alert")).toContainText("Some selected lines are no longer in these results.")
  await button(table, "Close").click()
  await open.click()
  await expect(button(table, "Export selection · CSV · 3")).toBeDisabled()
  await button(table, "Remove from selection · 1").click()
  await expect(table.getByRole("alert")).toHaveCount(0)
  const file = page.waitForEvent("download")
  await button(table, "Export selection · CSV · 2").click()
  const csv = await readFile(await (await file).path(), "utf8")
  expect(csv).toContain('"Car 80, revised"')
  expect(csv.match(/"line-\d+"/g)).toEqual(['"line-2"', '"line-80"'])
})

test("losing the only checked row never changes an export to all results", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { table } = await start(page, 41)
  await table.getByRole("searchbox").fill("Car")
  await button(table, "Next page").click()
  const row = table.locator("[data-line-id=line-40]")
  await row.getByRole("checkbox").press("Space")
  await row.getByRole("button", { name: /^Open in script/ }).click()
  const writer = page.getByRole("dialog", { name: "Edit scene", exact: true })
  await expect(writer.locator("textarea:focus")).toHaveValue(/^Car 40/)
  await writer.locator("textarea:focus").fill("Platform four")
  await page.keyboard.press("Control+s")
  await expect(writer.getByText("Revision 2", { exact: true })).toBeVisible()
  await button(writer, "Read script").click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  await expect(table.locator("[data-line-id]")).toHaveCount(40)
  await expect(button(table, "Export selection · CSV · 1")).toBeDisabled()
  await expect(button(table, "Export results · CSV · 40")).toHaveCount(0)
  await expect(table.getByRole("alert")).toContainText("None of the selected lines are in these results.")
  await expect(button(table, "Remove from selection · 1")).toHaveCount(0)
  await button(table, "Clear selection · 1").click()
  await expect(button(table, "Export results · CSV · 40")).toBeEnabled()
})

test("jump to the last dialogue page and change the export selection with the mouse", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { table } = await start(page, 91)
  // The application status bar has a fixed height. Dialogue needs to wrap
  // its numeric pager without cutting off the page field or the buttons.
  for (const width of [1440, 880, 360]) {
    await page.setViewportSize({ width, height: 720 })
    const controls = table.locator("footer")
    for (const item of [
      controls.getByLabel("Page", { exact: true }),
      button(controls, "Go to page"),
      button(controls, "Next page"),
    ])
      await expect(item).toBeInViewport({ ratio: 1 })
    expect(await table.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
  }
  await page.setViewportSize({ width: 1200, height: 800 })
  const target = table.getByLabel("Page", { exact: true })
  await target.fill("4")
  await expect(button(table, "Go to page")).toBeDisabled()
  // An unrelated tooltip must not consume the page field's first Escape.
  await button(table, "Save as new view").hover()
  await expect(page.getByRole("tooltip")).toHaveText("Save as new view")
  await expect(target).toBeFocused()
  await target.press("Escape")
  await expect(target).toHaveValue("1")
  let release!: () => void
  const pause = new Promise<void>((done) => { release = done })
  const requests: number[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptDialogue") {
      requests.push(payload.offset)
      await pause
    }
    await route.continue()
  })
  try {
    await target.fill("3")
    await target.press("Enter")
    await expect.poll(() => requests).toEqual([80])
    await expect(target).toBeFocused()
    await expect(target).not.toBeEditable()
    await target.press("Enter")
    await expect(button(table, "Go to page")).toBeDisabled()
  } finally {
    release()
  }
  await expect(table.locator("[data-line-id]")).toHaveCount(11)
  expect(requests).toEqual([80])
  await expect(target).toBeEditable()
  await expect(target).toBeFocused()
  await expect(target).toHaveValue("3")
  await table.locator("th [data-slot=checkbox-control]").first().click()
  await expect(button(table, "Export selection · CSV · 11")).toBeVisible()
  await table.locator("[data-line-id=line-90] [data-slot=checkbox-control]").click()
  await expect(button(table, "Export selection · CSV · 10")).toBeVisible()
  await target.fill("1")
  await button(table, "Go to page").click()
  await expect(table.locator("[data-line-id=line-0]")).toBeVisible()
  await expect(button(table, "Export selection · CSV · 10")).toBeVisible()
  await expect(table.getByRole("checkbox", { name: "Select page", exact: true })).not.toBeChecked()
})

test("paged searches validate checked lines and ignore obsolete answers without a second read", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table } = await start(page, 91)
  const row = (n: number) => table.locator(`[data-line-id="line-${n}"]`)
  await row(2).getByRole("checkbox").press("Space")
  const target = table.getByLabel("Page", { exact: true })
  await target.fill("3")
  await target.press("Enter")
  await row(90).getByRole("checkbox").press("Space")
  const field = table.getByRole("searchbox")
  const csv = button(table, "Export selection · CSV · 2")
  const pending = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const requests: { query: string; resume?: { includePage?: boolean; lineIds: string[] } }[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptDialogue") {
      requests.push(payload)
      if (payload.query === "Car 2") {
        started.resolve()
        await pending.promise
      }
    }
    await route.continue()
  })
  try {
    await field.fill("Car 2")
    await started.promise
    await expect(csv).toBeDisabled()
    await expect(field).toBeFocused()
    await field.fill("Car 90")
    await expect(row(90).getByRole("checkbox")).toBeChecked()
    await expect(table.getByRole("alert")).toContainText("Some selected lines")
    expect(requests.map((p) => p.query)).toEqual(["Car 2", "Car 90"])
    for (const { resume } of requests)
      expect(resume).toMatchObject({ includePage: true, lineIds: ["line-2", "line-90"] })
  } finally {
    pending.resolve()
  }
  await expect(csv).toBeDisabled()
  await field.fill("Car")
  await expect(csv).toBeEnabled()
  await expect(row(2).getByRole("checkbox")).toBeChecked()
  await expect(table.getByRole("alert")).toHaveCount(0)
  await field.fill("Car 90")
  const remove = button(table, "Remove from selection · 1")
  await page.setViewportSize({ width: 360, height: 720 })
  await expect(remove).toBeInViewport({ ratio: 1 })
  await remove.click()
  await expect(button(table, "Export selection · CSV · 1")).toBeEnabled()
  await expect(row(90).getByRole("checkbox")).toBeChecked()
})

test("paged dialogue can recheck filters on a server that returns validation and rows separately", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const reads: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "scriptDialogue") return route.continue()
    const response = await route.fetch()
    const json = await response.json()
    if (payload.resume) {
      expect(payload.resume.includePage).toBeUndefined()
      reads.push("validation")
    } else {
      delete json.resumePage
      delete json.productionEdit
      delete json.idBatch
      reads.push("rows")
    }
    await route.fulfill({ response, json })
  })
  const { table } = await start(page)
  await expect(table.locator(".pd-control")).toHaveCount(0)
  await table.locator('[data-line-id="line-2"]').getByRole("checkbox").press("Space")
  await expect(button(table, "Edit selection · 1")).toHaveCount(0)
  await expect(button(table, "Select all results (47)")).toHaveCount(0)
  await table.getByRole("searchbox").fill("Car 41")
  await expect(table.locator('[data-line-id="line-41"]')).toBeVisible()
  await expect(table.getByRole("alert")).toContainText("None of the selected lines")
  await expect(button(table, "Export selection · CSV · 1")).toBeDisabled()
  expect(reads).toEqual(["rows", "validation", "rows"])
})

test("edit dialogue wording in the grid, keep its page and review a pickup without leaving the table", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  const row = table.locator('[data-line-id="line-43"]')
  await button(table, "Next page").click()
  await row.getByRole("checkbox").press("Space")
  const requests: string[] = []
  page.on("request", (request) => {
    if (request.url().endsWith("/api/call")) requests.push(request.postDataJSON().action)
  })
  await row.getByText(/^Car 43 ·/).click()
  const draft = row.getByRole("textbox")
  await expect(draft).toBeFocused()
  await draft.fill("The signal has changed.")
  await draft.press("Shift+Enter")
  await draft.pressSequentially("Look ahead.")
  const revised = "The signal has changed.\nLook ahead."
  await expect(draft).toHaveValue(revised)
  await draft.press("Escape")
  await expect(row.getByRole("alert")).toContainText("Unsaved changes")
  await button(row, "Keep editing").click()
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue(revised)
  await draft.press("Enter")
  await expect(row).toContainText("Look ahead.")
  await expect(row).toBeFocused()
  await expect(row.getByRole("checkbox")).toBeChecked()
  await expect(table.getByLabel("Page", { exact: true })).toHaveValue("2")
  await expect(button(table, "Export selection · CSV · 1")).toBeEnabled()
  expect(requests.filter((a) => a === "saveParagraph")).toHaveLength(1)
  expect(requests).not.toContain("get")
  expect(requests).not.toContain("scriptScene")
  const { scene } = await call(page, "scriptScene", { id, revision: 2, position: 3, sceneId: project.scenes[3].id })
  expect(scene.blocks[7]).toMatchObject({ id: "line-43", text: revised, meta: { voice: "pickup" } })
  expect(scene.blocks[6].text).toBe(project.scenes[3].blocks[6].text)
  await row.press("F2")
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue(revised)
  await draft.fill("Never persisted")
  await button(row, "Cancel").click()
  await button(row, "Discard").click()
  await expect(row).toBeFocused()
  await expect(row).toContainText("Look ahead.")
  await row.press("F2")
  await expect(draft).toBeFocused()
  await draft.press("Escape")
  await expect(row).toBeFocused()
  await button(table, "Close").click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  await expect(row.getByRole("checkbox")).toBeChecked()
  await expect(row).toContainText("Look ahead.")
  await expect(table).not.toContainText("Never persisted")
})

test("F2 updates the chosen translation in place as a draft and leaves the original intact", async ({
  page, signIn,
}) => {
  await page.setViewportSize({ width: 880, height: 650 })
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  await button(table, "Filter").click()
  const filter = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filter.getByRole("combobox", { name: "Target language", exact: true }).fill("pt-BR")
  await page.getByRole("option", { name: "pt-BR", exact: true }).click()
  await button(filter, "Show results").click()
  const search = table.getByLabel("Search original or translation")
  await search.fill("Estação 7")
  const row = table.locator('[data-line-id="line-7"]')
  await expect(row).toContainText("Estação 7")
  await row.getByRole("checkbox").press("Space")
  await row.press("F2")
  const draft = row.getByRole("textbox")
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue("Estação 7")
  await draft.fill(" ")
  const save = button(row, "Save changes")
  await expect(save).toBeDisabled()
  await expect(row.getByRole("alert")).toContainText("Blank translation")
  await draft.fill("A última parada")
  await expect(save).toBeInViewport({ ratio: 1 })
  await save.click()
  await expect(table.getByRole("alert")).toContainText("None of the selected lines")
  await expect(button(table, "Export selection · CSV · 1")).toBeDisabled()
  await search.fill("última parada")
  await expect(row.getByRole("checkbox")).toBeChecked()
  await expect(row).toContainText("A última parada")
  await expect(button(table, "Export selection · CSV · 1")).toBeEnabled()
  const { scene } = await call(page, "scriptScene", { id, revision: 2, position: 0, sceneId: project.scenes[0].id })
  expect(scene.blocks[7].text).toBe(project.scenes[0].blocks[7].text)
  expect(scene.blocks[7].meta.translations["pt-BR"]).toEqual({ text: "A última parada", status: "draft" })
  expect(scene.blocks[7].meta.translations.ja.text).toBe("Unrequested language")
})

test("a concurrent scene change keeps the unsaved dialogue cell available without overwriting the writer", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  const row = table.locator('[data-line-id="line-3"]')
  await row.press("F2")
  const draft = row.getByRole("textbox")
  await draft.fill("Working copy")
  const source = { id, sceneId: project.scenes[0].id, position: 0 }
  await call(page, "saveParagraph", { ...source, revision: 1, lineId: "line-3", text: "Other writer" })
  await draft.press("Control+s")
  await expect(row.getByRole("alert")).toContainText("The scene changed.")
  await expect(draft).toHaveValue("Working copy")
  await expect(button(row, "Save changes")).toBeDisabled()
  const { scene } = await call(page, "scriptScene", { ...source, revision: 2 })
  expect(scene.blocks[3].text).toBe("Other writer")
  await button(row, "Cancel").click()
  await button(row, "Discard").click()
  await expect(row).toContainText("Other writer")
  await expect(row).not.toContainText("Working copy")
  await expect(table.locator("header")).toContainText("Revision 2")
  await expect(row).toBeFocused()
})

test("a pending dialogue save blocks closing, repeated saves and changes to the draft", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  const row = table.locator('[data-line-id="line-5"]')
  await row.press("F2")
  const draft = row.getByRole("textbox")
  await expect(draft).toBeFocused()
  await draft.fill("Keep the doors open")
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<void>()
  const writes: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveParagraph") {
      writes.push(payload.text)
      started.resolve()
      await pending.promise
    }
    await route.continue()
  })
  try {
    await draft.press("Control+s")
    await started.promise
    await expect(draft).not.toBeEditable()
    await expect(button(row, "Save changes")).toBeDisabled()
    await expect(button(row, "Save changes")).toHaveAttribute("aria-busy", "true")
    await expect(button(row, "Cancel")).toBeDisabled()
    await expect(button(table, "Close")).toBeDisabled()
    await draft.press("Enter")
    await draft.press("Escape")
    expect(await page.evaluate(() =>
      window.dispatchEvent(new Event("plotema:before-close", { cancelable: true })),
    )).toBe(false)
    await expect(draft).toHaveValue("Keep the doors open")
  } finally {
    pending.resolve()
  }
  await expect(row).toBeFocused()
  await expect(row).toContainText("Keep the doors open")
  expect(writes).toEqual(["Keep the doors open"])
  const source = { id, sceneId: project.scenes[0].id, position: 0 }
  const { scene } = await call(page, "scriptScene", { ...source, revision: 2 })
  expect(scene.blocks[5].text).toBe("Keep the doors open")
  await row.getByRole("button", { name: /^Open in script/ }).click()
  await expect(page.locator(".scene-writer textarea:focus")).toHaveValue("Keep the doors open")
})

test("dialogue shows the row shortcuts and copies the full line ID even when abbreviated", async ({ page, signIn }) => {
  await page.setViewportSize({ width: 1440, height: 940 })
  await signIn(page, "editor")
  const id = "cue" + "0".repeat(120) + "71235"
  const { table } = await start(page, 47, false, id)
  const row = table.locator("[data-line-id]").first()
  const copy = row.getByRole("button", { name: "cue…71235 · Copy ID · " + id, exact: true })
  await expect(copy).toHaveText("cue…71235")
  await expect(row.locator("[data-voice=pickup] svg")).toBeVisible()
  await expect(row.locator(".marker.review")).toBeVisible()
  await expect(table.locator("footer")).toContainText("F2")
  await expect(table.locator("footer")).toContainText("Open in script")
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => { document.body.dataset.copied = value } },
    })
  })
  await copy.press("Enter")
  await expect(page.locator("body")).toHaveAttribute("data-copied", id)
  await expect(row.getByRole("status")).toHaveText("Copied")
  await expect(row.getByRole("checkbox")).not.toBeChecked()
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }))
  for (const width of [880, 360]) {
    await page.setViewportSize({ width, height: 640 })
    await expect(table.locator("footer kbd").first()).toBeHidden()
    expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  // A toolbar hint may still be closing when the copy dialog opens.
  await button(table, "Save as new view").hover()
  await expect(page.getByRole("tooltip")).toHaveText("Save as new view")
  await copy.click()
  const manual = page.getByRole("dialog", { name: "Copy ID", exact: true })
  await expect(manual.getByRole("textbox")).toHaveValue(id)
  await expect(manual.getByRole("textbox")).toHaveAttribute("readonly", "")
  // The text is mounted before the overlay has received keyboard focus.
  await expect(manual.and(page.locator(":focus-within"))).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(manual).toHaveCount(0)
  await expect(table).toBeVisible()
  await expect(row.getByRole("checkbox")).not.toBeChecked()
  await copy.press("F2")
  await expect(row.getByRole("textbox")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(row.getByRole("textbox")).toHaveCount(0)
})

test("Tab and Shift+Tab skip omitted pages and preserve a checked line that left the search", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, project, id } = await start(page, 96, false, "line-0", [3, 4, 5, 6])
  await table.getByRole("searchbox").fill("Car")
  await expect(table.locator("footer")).toContainText("96")
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  const input = (n: number) => row(n).getByRole("textbox")
  await row(35).getByRole("checkbox").press("Space")
  await row(35).press("F2")
  await expect(input(35)).toBeFocused()
  const actions: string[] = []
  page.on("request", (request) => {
    if (request.url().endsWith("/api/call")) actions.push(request.postDataJSON().action)
  })
  await input(35).fill("Leave from the station.")
  await input(35).press("Tab")
  await expect(input(84)).toBeFocused()
  await expect(input(84)).toHaveValue(/^Car 84/)
  await expect(table.getByLabel("Page", { exact: true })).toHaveValue("3")
  await expect(table.getByRole("alert")).toContainText("None of the selected lines")
  expect(actions.filter((action) => action === "saveParagraph")).toHaveLength(1)
  expect(actions.filter((action) => action === "scriptDialogue")).toHaveLength(1)
  expect(actions).not.toContain("scriptScene")
  await input(84).press("Shift+Tab")
  await expect(input(34)).toBeFocused()
  await expect(table.getByLabel("Page", { exact: true })).toHaveValue("1")
  await input(34).press("Escape")
  await expect(button(table, "Export selection · CSV · 1")).toBeDisabled()
  await table.getByRole("searchbox").fill("")
  await expect(row(35).getByRole("checkbox")).toBeChecked()
  await expect(row(35)).toContainText("Leave from the station.")
  expect(actions.filter((action) => action === "saveParagraph")).toHaveLength(1)
  const { scene } = await call(page, "scriptScene", { id, revision: 2, position: 2, sceneId: project.scenes[2].id })
  expect(scene.blocks[11].text).toBe("Leave from the station.")
})

test("continue translating in both directions without touching source or writing unchanged rows", async ({
  page, signIn,
}) => {
  await page.setViewportSize({ width: 880, height: 650 })
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  await button(table, "Filter").click()
  const filter = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filter.getByRole("combobox", { name: "Target language", exact: true }).fill("pt-BR")
  await page.getByRole("option", { name: "pt-BR", exact: true }).click()
  await button(filter, "Show results").click()
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  const input = (n: number) => row(n).getByRole("textbox")
  await expect(row(39)).toContainText("Estação 39")
  await row(39).press("F2")
  await expect(input(39)).toBeFocused()
  await input(39).fill("Perto do cais")
  await input(39).press("Tab")
  await expect(input(40)).toBeFocused()
  await expect(input(40)).toHaveValue("Estação 40")
  await row(40).getByRole("button", { name: /Next line/ }).click()
  await expect(input(41)).toBeFocused()
  await input(41).press("Shift+Tab")
  await expect(input(40)).toBeFocused()
  await input(40).fill("Ao seu lado")
  await row(40).getByRole("button", { name: /Previous line/ }).click()
  await expect(input(39)).toBeFocused()
  await expect(input(39)).toHaveValue("Perto do cais")
  await input(39).press("Escape")
  const { scene } = await call(page, "scriptScene", { id, revision: 3, position: 3, sceneId: project.scenes[3].id })
  for (const [i, text] of [[3, "Perto do cais"], [4, "Ao seu lado"]] as const) {
    expect(scene.blocks[i].text).toBe(project.scenes[3].blocks[i].text)
    expect(scene.blocks[i].meta.translations["pt-BR"]).toEqual({ text, status: "draft" })
  }
})

test("a concurrent change that filters out the next cue never opens a replacement row", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  await table.getByRole("searchbox").fill("Car")
  const source = table.locator("[data-line-id=line-11]")
  await source.press("F2")
  const draft = source.getByRole("textbox")
  await expect(draft).toBeFocused()
  await draft.fill("Car leaving.")
  await call(page, "saveParagraph", {
    id, revision: 1, position: 1, sceneId: project.scenes[1].id, lineId: "line-12", text: "Other writer",
  })
  await draft.press("Tab")
  await expect(table.locator("header")).toContainText("Revision 3")
  await expect(source).toContainText("Car leaving.")
  await expect(button(table.locator("header"), "Undo")).toBeDisabled()
  await expect(button(table.locator("header"), "Redo")).toBeDisabled()
  await expect(table.locator("[data-line-id=line-12]")).toHaveCount(0)
  await expect(table.locator("[data-line-id=line-13]")).toBeVisible()
  await expect(table.locator("textarea")).toHaveCount(0)
  await table.getByRole("searchbox").fill("")
  await expect(table.locator("[data-line-id=line-12]")).toContainText("Other writer")
})

test("remove translations across pages only after confirming the target language and final count", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  await button(table, "Filter").click()
  const filter = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filter.getByRole("combobox", { name: "Target language", exact: true }).fill("pt-BR")
  await page.getByRole("option", { name: "pt-BR", exact: true }).click()
  await button(filter, "Show results").click()
  await button(row(4), "Translation · pt-BR · Status · line-4 · In review").click()
  await page.getByRole("menuitem", { name: "Final", exact: true }).click()
  const state = button(row(4), "Translation · pt-BR · Status · line-4 · Final")
  const action = "Remove translations · pt-BR"
  const modal = page.getByRole("dialog", { name: /^Remove translations · pt-BR · / })
  const remove = button(modal, "Delete")
  await state.click()
  await page.getByRole("menuitem", { name: action }).click()
  await expect(modal).toContainText("Final · 1")
  await button(modal, "Cancel").click()
  await expect(row(4)).toContainText("Estação 4")
  await expect(table.locator("header")).toContainText("Revision 2")
  await button(table, "Next page").click()
  await row(46).getByRole("checkbox").press("Space")
  await button(table, "Previous page").click()
  await row(4).getByRole("checkbox").press("Space")
  const selected = async () => {
    await button(table, "Edit selection · 2").click()
    await page.getByRole("menuitem", { name: action }).click()
  }
  await selected()
  await expect(modal).toContainText("Lines · 2 / 2")
  await expect(modal).toContainText("Final · 1")
  await expect(modal).toContainText("Scenes · 2")
  await remove.click()
  await expect(table.locator("header")).toContainText("Revision 3")
  await expect(row(4)).toContainText("Untranslated")
  await expect(row(4).getByRole("checkbox")).toBeChecked()
  await selected()
  await expect(modal).toContainText("Lines · 0 / 2")
  await expect(remove).toBeDisabled()
  await button(modal, "Cancel").click()
  for (const n of [4, 46]) {
    const position = Math.floor(n / 12)
    const source = project.scenes[position]
    const { scene } = await call(page, "scriptScene", { id, revision: 3, position, sceneId: source.id })
    const expected = structuredClone(source.blocks)
    delete expected[n % 12].meta!.translations!["pt-BR"]
    expect(scene.blocks).toEqual(expected)
  }
  await row(5).press("F2")
  const edit = row(5).getByRole("textbox")
  await expect(edit).toHaveValue("Estação 5")
  await edit.fill("")
  await button(row(5), "Remove translations").click()
  await expect(modal).toContainText("Lines · 1 / 1")
  await remove.click()
  await expect(row(5)).toContainText("Untranslated")
  await expect(table.locator("header")).toContainText("Revision 4")
  await expect(button(table, "Edit selection · 2")).toBeVisible()
})

test("repair a single rejected translation from its status menu without approving the checked line", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  await button(table, "Filter").press("Enter")
  const filter = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  const language = filter.getByRole("combobox", { name: "Target language", exact: true })
  await language.fill("pt-BR")
  await language.press("Tab")
  await button(filter, "Show results").press("Enter")
  const row = table.locator("[data-line-id=line-4]")
  const other = table.locator("[data-line-id=line-7]").getByRole("checkbox")
  const input = row.getByRole("textbox", { name: "Edit cell · pt-BR · line-4", exact: true })
  const status = "Translation · pt-BR · Status · line-4 · "
  const approve = async () => {
    await button(row, status + "Draft").press("Enter")
    await page.getByRole("menuitem", { name: "Final", exact: true }).press("Enter")
  }
  const original = project.scenes[0]
  const verify = async (revision: number, text: string, state: "draft" | "final") => {
    await expect(table.locator("header")).toContainText("Revision " + revision)
    await expect(other).toBeChecked()
    await expect(row.getByRole("checkbox")).not.toBeChecked()
    const { scene } = await call(page, "scriptScene", { id, revision, position: 0, sceneId: original.id })
    const expected = structuredClone(original.blocks)
    expected[4].meta!.translations!["pt-BR"] = { text, status: state }
    expect(scene.blocks).toEqual(expected)
  }
  await expect(row).toContainText("Estação 4")
  await other.press("Space")
  await row.press("F2")
  await expect(input).toHaveValue("Estação 4")
  await input.fill("Estação {extra}")
  await input.press("Control+s")
  await approve()
  const preview = page.getByRole("dialog", { name: "Translation · pt-BR · Status · 1", exact: true })
  await expect(preview.getByRole("radio", { name: "Final" })).toBeChecked()
  await expect(preview).toContainText("Placeholder mismatch")
  await expect(button(preview, "Apply changes")).toBeDisabled()
  const edit = button(preview, "Edit cell · line-4")
  await edit.press("Enter")
  await expect(input).toBeFocused()
  await expect(input).toHaveValue("Estação {extra}")
  await input.press("Escape")
  await expect(row).toBeFocused()
  await verify(2, "Estação {extra}", "draft")

  await approve()
  await edit.press("Enter")
  await expect(input).toBeFocused()
  await input.fill("Estação quatro")
  await input.press("Control+s")
  await verify(3, "Estação quatro", "draft")
  await approve()
  await expect(button(row, status + "Final")).toBeVisible()
  await verify(4, "Estação quatro", "final")
})

test("production menus update the chosen language, source, recording and assignee independently", async ({
  page, signIn,
}) => {
  await page.setViewportSize({ width: 880, height: 650 })
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  await button(table, "Filter").click()
  const filter = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filter.getByRole("combobox", { name: "Target language", exact: true }).fill("pt-BR")
  await page.getByRole("option", { name: "pt-BR", exact: true }).click()
  await button(filter, "Show results").click()
  const row = table.locator("[data-line-id=line-4]")
  const change = async (label: string, value: string) => {
    await button(row, label).click()
    await page.getByRole("menuitem", { name: value, exact: true }).click()
    await expect(row).toBeFocused()
  }
  await change("Translation · pt-BR · Status · line-4 · In review", "Final")
  await expect(button(row, "Translation · pt-BR · Status · line-4 · Final")).toBeVisible()
  await change("Source · Status · line-4 · In review", "Draft")
  await change("Recording · line-4 · Pickup", "Recorded")
  await button(row, "Assign · line-4").click()
  const form = page.getByRole("dialog", { name: "Assigned to · line-4" })
  const apply = button(form, "Apply changes")
  await expect(apply).toBeDisabled()
  await form.getByRole("textbox").fill("Morgan")
  await apply.click()
  await expect(button(row, "Assigned to · line-4 · Morgan")).toBeVisible()
  await expect(table.locator("header")).toContainText("Revision 5")
  const original = project.scenes[0]
  const { scene } = await call(page, "scriptScene", { id, revision: 5, sceneId: original.id, position: 0 })
  expect(scene.blocks[4].meta).toMatchObject({
    assignee: "Morgan", voice: "recorded", status: "draft",
    translations: { "pt-BR": { text: "Estação 4", status: "final" }, ja: { status: "draft" } },
  })
  expect(scene.blocks[4].text).toBe(original.blocks[4].text)
  expect(scene.blocks[5]).toEqual(original.blocks[5])
  await button(row, "Assigned to · line-4 · Morgan").click()
  await form.getByRole("checkbox", { name: "Remove assignment" }).press("Space")
  await apply.click()
  await expect(button(row, "Assign · line-4")).toBeVisible()
})

test("production selection previews all pages, retries one lost reply and keeps checks on return", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table } = await start(page)
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  await row(2).getByRole("checkbox").press("Space")
  await button(table, "Next page").click()
  await row(46).getByRole("checkbox").press("Space")
  await button(table, "Edit selection · 2").click()
  await page.getByRole("menuitem", { name: "Recording", exact: true }).click()
  const form = page.getByRole("dialog", { name: "Recording · 2", exact: true })
  await form.getByRole("radio", { name: "Pickup" }).press("Space")
  await expect(form.getByRole("status")).toContainText("Lines · 0 / 2")
  await expect(button(form, "Apply changes")).toBeDisabled()
  await form.getByRole("radio", { name: "Recorded" }).press("Space")
  await expect(form.getByRole("status")).toContainText("Lines · 2 / 2")
  await expect(form.getByRole("status")).toContainText("Scenes · 2")
  const writes: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "applyScriptDialogue") return route.continue()
    expect(payload.lineIds).toEqual(["line-2", "line-46"])
    writes.push(payload.requestId)
    if (writes.length === 1) {
      expect((await route.fetch()).ok()).toBe(true)
      return route.abort("failed")
    }
    await route.continue()
  })
  await button(form, "Apply changes").click()
  await expect(table.locator("header")).toContainText("Revision 2")
  expect(writes).toHaveLength(2)
  expect(writes[0]).toBe(writes[1])
  await expect(row(46).getByRole("checkbox")).toBeChecked()
  await expect(button(row(46), "Recording · line-46 · Recorded")).toBeVisible()
  await button(table, "Previous page").click()
  await expect(row(2).getByRole("checkbox")).toBeChecked()
  await expect(button(row(2), "Recording · line-2 · Recorded")).toBeVisible()
  await expect(button(row(4), "Recording · line-4 · Pickup")).toBeVisible()
})

test("production changes block an omitted selection and cannot overwrite a later revision", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, id } = await start(page, 47, false, "line-0", [1])
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  await row(0).getByRole("checkbox").press("Space")
  await row(12).getByRole("checkbox").press("Space")
  await expect(row(12).locator(".pd-control")).toHaveCount(0)
  const review = async (count: number) => {
    await button(table, "Edit selection · " + count).click()
    await page.getByRole("menuitem", { name: "Source · Status" }).click()
    const form = page.getByRole("dialog", { name: "Source · Status · " + count })
    await form.getByRole("radio", { name: "Final" }).press("Space")
    return form
  }
  const blocked = await review(2)
  await expect(blocked.getByRole("status")).toContainText("Omitted · 1")
  await expect(button(blocked, "Apply changes")).toBeDisabled()
  await button(blocked, "Cancel").click()
  await row(12).getByRole("checkbox").press("Space")
  const valid = await review(1)
  await expect(button(valid, "Apply changes")).toBeEnabled()
  await call(page, "applyScriptDialogue", { id, revision: 1, lineIds: ["line-0"], change: { assignee: "Jules" } })
  await button(valid, "Apply changes").click()
  await expect(valid.getByRole("alert")).toContainText("The script changed")
  await button(valid, "Load latest").click()
  await expect(button(row(0), "Assigned to · line-0 · Jules")).toBeVisible()
  await expect(button(row(0), "Source · Status · line-0 · In review")).toBeVisible()
  await expect(row(0).getByRole("checkbox")).toBeChecked()
})

test("select all results edits only matching dialogue across pages and supports exceptions", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, project, id } = await start(page, 145)
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  await table.getByRole("searchbox").fill("Car 1")
  await expect(button(table, "Export results · CSV · 56")).toBeEnabled()
  await row(1).getByRole("checkbox").press("Space")
  const parts: number[] = []
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/call")) return
    const { action, payload } = request.postDataJSON()
    if (action === "scriptDialogue" && payload.idsOnly) parts.push(payload.offset)
  })
  await button(table, "Select all results (56)").click()
  await expect(button(table, "Edit selection · 56")).toBeEnabled()
  expect(parts).toEqual([0])
  const file = page.waitForEvent("download")
  await button(table, "Export selection · CSV · 56").click()
  const csv = await readFile(await (await file).path(), "utf8")
  expect(csv).toContain('"line-144"')
  expect(csv).not.toContain('"line-2"')
  await button(table, "Next page").click()
  await expect(row(144).getByRole("checkbox")).toBeChecked()
  await row(144).getByRole("checkbox").press("Space")
  await button(table, "Edit selection · 55").click()
  await page.getByRole("menuitem", { name: "Assigned to" }).click()
  const form = page.getByRole("dialog", { name: "Assigned to · 55" })
  await form.getByRole("textbox").fill("Rowan")
  await expect(form.getByRole("status")).toContainText("Lines · 55 / 55")
  await button(form, "Apply changes").click()
  await expect(button(row(143), "Assigned to · line-143 · Rowan")).toBeVisible()
  await expect(button(row(144), "Assign · line-144")).toBeVisible()
  await expect(row(144).getByRole("checkbox")).not.toBeChecked()
  const { scene } = await call(page, "scriptScene", { id, revision: 2, position: 0, sceneId: project.scenes[0].id })
  expect(scene.blocks[1].meta.assignee).toBe("Rowan")
  expect(scene.blocks[2].meta.assignee).toBeUndefined()
})

test("select all results retains the original checks after cancellation or a broken second batch", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  let part = 0
  let release!: () => void
  const pause = new Promise<void>((done) => { release = done })
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "scriptDialogue") return route.continue()
    if (!payload.idsOnly) {
      const response = await route.fetch()
      return route.fulfill({ response, json: { ...await response.json(), idBatch: 24 } })
    }
    const offset = payload.offset
    const lineIds = Array.from({ length: Math.min(24, 47 - offset) }, (_, n) => "line-" + (offset + n))
    if (offset > 0) {
      part++
      if (part === 1) await pause
      if (part === 2) lineIds[0] = "line-0"
    }
    await route.fulfill({ json: { lineIds, offset, total: 47 } })
  })
  const { table } = await start(page)
  const check = (n: number) => table.locator("[data-line-id=line-" + n + "]").getByRole("checkbox")
  await check(5).press("Space")
  const all = button(table, "Select all results (47)")
  await all.click()
  await expect.poll(() => part).toBe(1)
  await expect(table.locator(".pd-tools")).toContainText("24 / 47")
  await button(table, "Cancel").click()
  release()
  await expect(check(5)).toBeChecked()
  await expect(check(0)).not.toBeChecked()
  await all.click()
  await expect(table.getByRole("alert")).toBeVisible()
  await expect(button(table, "Edit selection · 1")).toBeEnabled()
  await expect(check(5)).toBeChecked()
  await expect(check(0)).not.toBeChecked()
  await all.click()
  await expect(button(table, "Edit selection · 47")).toBeEnabled()
  await expect(check(0)).toBeChecked()
  await expect(table.getByRole("alert")).toHaveCount(0)
})

test("prepare recording keeps approved translations in script order across pages and saves a reusable draft", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table } = await start(page)
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  await button(table, "Filter").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters" })
  await filters.getByRole("combobox", { name: "Target language", exact: true }).fill("pt-BR")
  await page.getByRole("option", { name: "pt-BR", exact: true }).click()
  await button(filters, "Show results").click()
  await expect(row(1)).toContainText("Estação 1")
  await button(table, "Next page").click()
  await row(46).getByRole("checkbox").press("Space")
  await button(table, "Previous page").click()
  await row(4).getByRole("checkbox").press("Space")
  await button(table, "Edit selection · 2").click()
  await page.getByRole("menuitem", { name: "Translation · pt-BR · Status" }).click()
  const review = page.getByRole("dialog", { name: "Translation · pt-BR · Status · 2" })
  await review.getByRole("radio", { name: "Final" }).press("Space")
  await button(review, "Apply changes").click()
  await expect(table.locator("header")).toContainText("Revision 2")
  const sources: { revision: number; lineIds: string[]; locale: string }[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.postDataJSON().action === "recordingSource")
      sources.push(r.postDataJSON().payload)
  })
  await button(table, "Prepare recording · 2").click()
  const desk = page.getByRole("dialog", { name: "Recording", exact: true })
  await expect(desk.getByRole("checkbox", { name: "Limit to selected lines" })).toBeChecked()
  await expect(desk.locator(".rec-read")).toHaveText([/Estação 4/, /Estação 46/])
  expect(sources).toHaveLength(1)
  expect(sources[0]).toMatchObject({ revision: 2, lineIds: ["line-46", "line-4"], locale: "pt-BR" })
  await expect(desk.locator(".rec-lines")).not.toContainText(/Estação 3|Estação 45|Unrequested language/)
  await desk.getByLabel("Internal session name").fill("Platform reads")
  await desk.getByLabel("Public title").fill("Departures")
  await desk.getByLabel("Public role").fill("The guard")
  await button(desk, "Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  await button(desk, "Close").click()
  await expect(row(4).getByRole("checkbox")).toBeChecked()
  await expect(button(table, "Edit selection · 2")).toBeEnabled()
  await button(table, "Close").click()
  await button(page.locator(".pg-head"), "Recording").click()
  const draft = button(desk, "Platform reads")
  await expect(draft.or(desk.locator(".rec-read")).first()).toBeVisible()
  if (await draft.isVisible()) await draft.click()
  await expect(desk.locator(".rec-read")).toHaveText([/Estação 4/, /Estação 46/])
})

test("prepare recording respects a mixed cast, the active search and the original selection on return", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table } = await start(page, 145)
  await table.getByRole("searchbox").fill("Car 1")
  await button(table, "Prepare recording · 56").click()
  const desk = page.getByRole("dialog", { name: "Recording", exact: true })
  const speaker = desk.getByRole("combobox", { name: "Choose speaker" })
  await expect(speaker).toHaveValue("")
  await speaker.press("ArrowDown")
  await page.getByRole("option", { name: "Robin", exact: true }).click()
  await expect(desk.locator(".rec-line")).toHaveCount(28)
  await button(desk, "Add matching lines").click()
  await expect(desk.locator(".rec-read")).toHaveCount(28)
  await button(desk, "Close").click()
  await button(page, "Discard").click()
  await expect(table.getByRole("searchbox")).toHaveValue("Car 1")
  await expect(button(table, "Export results · CSV · 56")).toBeEnabled()
})

test("prepare recording never drops checked omitted or hidden lines silently", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { table } = await start(page, 47, false, "line-0", [1])
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  for (const n of [0, 12]) await row(n).getByRole("checkbox").press("Space")
  await button(table, "Prepare recording · 2").click()
  await expect(table.getByRole("alert")).toContainText("Exclude omitted lines")
  await expect(row(0).getByRole("checkbox")).toBeChecked()
  await expect(row(12).getByRole("checkbox")).toBeChecked()
  await table.getByRole("searchbox").fill("Car 0")
  await expect(table.locator("[data-line-id]")).toHaveCount(1)
  await expect(button(table, "Prepare recording · 2")).toBeDisabled()
})

test("prepare recording refuses oversized and stale batches before opening a draft", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, id } = await start(page, 2001)
  let reads = 0
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.postDataJSON().action === "recordingSource") reads++
  })
  await button(table, "Prepare recording · 2001").click()
  await expect(table.getByRole("alert")).toContainText("up to 2,000 reads")
  expect(reads).toBe(0)
  const first = table.locator("[data-line-id=line-0]")
  await first.getByRole("checkbox").press("Space")
  await call(page, "applyScriptDialogue", { id, revision: 1, lineIds: ["line-0"], change: { voice: "recorded" } })
  await button(table, "Prepare recording · 1").click()
  await expect(table.getByRole("alert")).toContainText("The script changed")
  expect(reads).toBe(1)
  await expect(page.getByRole("dialog", { name: "Recording", exact: true })).toHaveCount(0)
  await button(table, "Load latest").click()
  await expect(first.getByRole("checkbox")).toBeChecked()
  await expect(button(first, "Recording · line-0 · Recorded")).toBeVisible()
})

test("paged paste previews checked translations in grid order and retries one lost acknowledgement", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, id, project } = await start(page)
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  await button(table, "Filter").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filters.getByRole("combobox", { name: "Target language", exact: true }).fill("pt-BR")
  await page.getByRole("option", { name: "pt-BR", exact: true }).click()
  await button(filters, "Show results").click()
  await expect(row(3)).toContainText("Estação 3")
  await button(table, "Next page").click()
  await row(46).getByRole("checkbox").press("Space")
  await button(table, "Previous page").click()
  for (const n of [6, 3]) await row(n).getByRole("checkbox").press("Space")
  await button(table, "Paste rows").click()
  const modal = page.getByRole("dialog", { name: "Paste rows", exact: true })
  await modal.locator(".select__trigger").first().click()
  await page.getByRole("option", { name: "Use selected rows in grid order" }).click()
  const text = modal.getByRole("textbox", { name: "Cells from a spreadsheet" })
  await text.fill("Primeiro\nÚltimo")
  await button(modal, "Compare changes").click()
  await expect(modal.getByRole("alert")).toContainText("number of rows")
  await text.fill('Primeiro\n\n"Último\nAndar"')
  await text.press("Control+Enter")
  await expect(modal.locator(".gp-row code")).toHaveText(["line-3", "line-46"])
  await expect(modal.locator(".gp-row").first()).toContainText("Jamie")
  await expect(modal.locator(".gp-row").last()).toContainText("Stop 4")
  await expect(modal.locator(".gp-quote").last()).toContainText("Car 46")
  await expect(modal).not.toContainText("Unrequested language")
  const writes: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "applyScriptPaste") return route.continue()
    expect(payload.lineIds).toEqual(["line-3", "line-6", "line-46"])
    writes.push(payload.requestId)
    if (writes.length === 1) {
      expect((await route.fetch()).ok()).toBe(true)
      return route.abort("failed")
    }
    await route.continue()
  })
  await button(modal, "Apply selected edits").click()
  await expect(modal).toBeHidden()
  await expect(table.locator("header")).toContainText("Revision 2")
  expect(writes).toHaveLength(2)
  expect(writes[1]).toBe(writes[0])
  await expect(row(3)).toContainText("Primeiro")
  await expect(row(6).getByRole("checkbox")).toBeChecked()
  await button(table, "Next page").click()
  await expect(row(46).getByRole("checkbox")).toBeChecked()
  await button(table.locator("header"), "Undo").click()
  await expect(table.locator("header")).toContainText("Revision 3")
  await expect(row(46)).toContainText("Estação 46")
  await expect(row(46).getByRole("checkbox")).toBeChecked()
  await button(table, "Previous page").click()
  await expect(row(3)).toContainText("Estação 3")
  await expect(row(6).getByRole("checkbox")).toBeChecked()
  const restored = await call(page, "scriptScene", { id, revision: 3, sceneId: project.scenes[3].id, position: 3 })
  expect(restored.scene.blocks).toEqual(project.scenes[3].blocks)
  await button(table.locator("header"), "Redo").click()
  await expect(table.locator("header")).toContainText("Revision 4")
  await expect(row(3)).toContainText("Primeiro")
  const full = await call(page, "compactScript", { id, revision: 4 })
  project.scenes[0].blocks[3].meta!.translations!["pt-BR"] = { text: "Primeiro", status: "draft" }
  project.scenes[3].blocks[10].meta!.translations!["pt-BR"] = { text: "Último\nAndar", status: "draft" }
  expect(full.scenes).toEqual(project.scenes)
})

test("paged paste rejects hidden IDs and applies only reviewed rows across a filtered view", async ({
  page, signIn,
}) => {
  await page.setViewportSize({ width: 880, height: 650 })
  await signIn(page, "editor")
  const { table, id, project } = await start(page, 145)
  await table.getByRole("searchbox").fill("Car 1")
  await expect(button(table, "Export results · CSV · 56")).toBeEnabled()
  await button(table, "Paste rows").click()
  const modal = page.getByRole("dialog", { name: "Paste rows", exact: true })
  const text = modal.getByRole("textbox", { name: "Cells from a spreadsheet" })
  await text.fill("line-141\tNew words\nline-2\tHidden")
  await button(modal, "Compare changes").click()
  await expect(modal.getByRole("alert")).toContainText("Row 2")
  await text.fill("line-141\tNew words\nline-11\tSkip this\nline-1\tFirst")
  await button(modal, "Compare changes").click()
  await expect(modal.locator(".gp-stats")).toContainText("Pickup · 3")
  await modal.getByRole("checkbox", { name: "Row 2 · line-11" }).press("Space")
  await expect(modal.locator(".gp-stats")).toContainText("Pickup · 2")
  await button(modal, "Apply selected edits").click()
  await expect(button(table, "Export results · CSV · 54")).toBeEnabled()
  const full = await call(page, "compactScript", { id, revision: 2 })
  for (const [n, value] of [[141, "New words"], [1, "First"]] as const) {
    const line = project.scenes[Math.floor(n / 12)].blocks[n % 12]
    line.text = value
    line.meta!.voice = "pickup"
  }
  expect(full.scenes).toEqual(project.scenes)
})

test("paged paste preserves clipboard text on conflict and never shifts around omitted lines", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { table, id } = await start(page, 47, false, "line-0", [1])
  const row = (n: number) => table.locator("[data-line-id=line-" + n + "]")
  for (const n of [12, 0]) await row(n).getByRole("checkbox").press("Space")
  await table.getByRole("searchbox").fill("Car 0")
  await expect(button(table, "Paste rows")).toBeDisabled()
  await table.getByRole("searchbox").fill("")
  await button(table, "Paste rows").click()
  const modal = page.getByRole("dialog", { name: "Paste rows", exact: true })
  await expect(modal).toContainText("Omitted lines excluded · 1")
  await expect(modal.getByText("Match by line ID", { exact: true })).toBeVisible()
  await expect(modal.getByLabel("Match rows")).toHaveCount(0)
  const text = modal.getByRole("textbox", { name: "Cells from a spreadsheet" })
  await text.fill("line-12\tNot a target")
  await button(modal, "Compare changes").click()
  await expect(modal.getByRole("alert")).toContainText("outside this selection")
  const source = "line-0\tKeep this draft"
  await text.fill(source)
  await button(modal, "Compare changes").click()
  await expect(modal.locator(".gp-row")).toHaveCount(1)
  await call(page, "applyScriptDialogue", { id, revision: 1, lineIds: ["line-0"], change: { assignee: "Jules" } })
  await button(modal, "Apply selected edits").click()
  await expect(modal.getByRole("alert")).toContainText("The project changed")
  await expect(button(modal, "Apply selected edits")).toBeDisabled()
  await button(modal, "Back").click()
  await expect(text).toHaveValue(source)
  await page.keyboard.press("Escape")
  const discard = page.getByRole("dialog", { name: "Discard pasted rows?" })
  await button(discard, "Cancel").click()
  await expect(text).toHaveValue(source)
  await button(modal, "Close").click()
  await button(discard, "Confirm").click()
  await button(table, "Load latest").click()
  await expect(row(0)).toContainText("Car 0")
  await expect(button(row(0), "Assigned to · line-0 · Jules")).toBeVisible()
  await expect(row(0).getByRole("checkbox")).toBeChecked()
})
