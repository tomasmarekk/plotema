import { expect, type Locator, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { editPart } from "./officeCopy"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

const modal = (page: Page) => page.getByRole("dialog", { name: "Excel review" })
const line = (page: Page, id: string) => page.locator(".script-pane #b-" + id)
const detail = (form: Locator) => form.locator(".wr-detail")
const row = (form: Locator, text: string) => form.locator(".wr-row").filter({ hasText: text })

async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function open(page: Page) {
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Excel review", exact: true }).click()
  await expect(modal(page)).toBeVisible()
}

async function seed(page: Page) {
  const project = makeProject("Winter train", "Departure")
  project.characters = [
    { id: "lee", name: "Lee", description: "", color: "#c8c0ff" },
    { id: "ivy", name: "Ivy", description: "", color: "#84cebe" },
  ]
  project.scenes[0].blocks = [
    {
      ...makeBlock("dialogue", "We leave soon.", "lee"),
      id: "lead",
      meta: {
        direction: "Quietly",
        status: "final",
        voice: "recorded",
        translations: { fr: { text: "Bientôt.", status: "final" } },
      },
    },
    { ...makeBlock("dialogue", "Stay here.", "ivy"), id: "reply" },
  ]
  project.scenes.push({
    ...makeScene("Last stop"),
    blocks: [{ ...makeBlock("dialogue", "Over here!", "lee"), id: "last" }],
  })
  return request(page, "save", { project })
}
async function fixture(page: Page) {
  const saved = await seed(page)
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(line(page, "lead")).toHaveValue("We leave soon.")
  return { saved, current: () => request(page, "get", { id: saved.id }) }
}
async function download(page: Page) {
  const pending = page.waitForEvent("download")
  await button(modal(page), "Export workbook").click()
  const file = await pending
  expect(file.suggestedFilename()).toMatch(/\.xlsx$/i)
  return readFile(await file.path())
}

function change(file: Buffer, changes: Record<string, string>) {
  return editPart(file, "xl/worksheets/sheet1.xml", (xml) => {
    for (const [address, value] of Object.entries(changes)) {
      const blank = '<c r="' + address + '" s="10"/>'
      expect(xml).toContain(blank)
      xml = xml.replace(blank, '<c r="' + address + '" t="inlineStr"><is><t>' + value + "</t></is></c>")
    }
    return xml
  })
}
async function compare(page: Page, buffer: Buffer) {
  const form = modal(page)
  await form.getByRole("tab", { name: "Review returned edits" }).click()
  await form.getByLabel("Returned workbook", { exact: true }).setInputFiles({
    name: "Session.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer,
  })
  await button(form, "Compare changes").click()
  return form
}
async function apply(form: Locator) {
  await form.getByRole("button", { name: /Review selection/ }).click()
  await form.getByRole("button", { name: /Apply selected edits/ }).click()
  await expect(form).toBeHidden()
}

test("Excel review applies independent cells and a single undo restores dialogue, direction and approvals", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await fixture(page)
  await open(page)
  const form = await compare(
    page,
    change(await download(page), { F2: "We leave now.", H2: "A whisper", H3: "Urgently" }),
  )
  await expect(form.locator(".wr-row")).toHaveCount(3)
  await expect(detail(form)).toContainText("F2 · lead")
  await row(form, "Urgently").click()
  await page.setViewportSize({ width: 390, height: 820 })
  await expect(row(form, "Urgently")).toBeInViewport({ ratio: 0.97 })
  await page.setViewportSize({ width: 1440, height: 960 })
  await row(form, "We leave now.").click()
  await expect(detail(form)).toContainText("Quietly")
  await button(form, "Select ready edits").click()
  await row(form, "A whisper").click()
  await expect(detail(form)).toContainText("We leave soon.")
  await detail(form).getByRole("checkbox").press("Space")
  expect(await current()).toEqual(saved)
  await apply(form)
  await expect(line(page, "lead")).toBeFocused()
  const next = await current()
  expect(next.revision).toBe(saved.revision + 1)
  expect(next.scenes[0].blocks[0]).toMatchObject({
    text: "We leave now.",
    meta: {
      direction: "Quietly",
      voice: "pickup",
      status: "review",
      translations: { fr: { status: "review" } },
    },
  })
  expect(next.scenes[0].blocks[1].meta?.direction).toBe("Urgently")
  await page.keyboard.press("Control+z")
  await expect(line(page, "lead")).toHaveValue("We leave soon.")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await current()).scenes).toEqual(saved.scenes)
})

test("a newer save before the first comparison reloads the file and keeps the local line", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await fixture(page)
  await open(page)
  const file = change(await download(page), { F2: "We leave at dusk.", F3: "Stay safe." })
  saved.scenes[0].blocks[0].text = "We leave at noon."
  const newer = await request(page, "save", { project: saved })
  const form = await compare(page, file)
  await expect(form.getByRole("alert")).toBeVisible()
  await button(form, "Load latest and compare").click()
  await expect(form.locator(".wr-row")).toHaveCount(2)
  await expect(detail(form)).toContainText("We leave at noon.")
  await button(form, "Select ready edits").click()
  await apply(form)
  const result = await current()
  expect(result.revision).toBe(newer.revision + 1)
  expect(result.scenes[0].blocks.map((b: { text: string }) => b.text)).toEqual([
    "We leave at noon.",
    "Stay safe.",
  ])
})

test("a stale return must be compared again and explicitly override each disputed cell", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await fixture(page)
  await open(page)
  const form = await compare(
    page,
    change(await download(page), { F2: "We leave now.", H2: "Rushed", F3: "Stay by the door." }),
  )
  await button(form, "Select ready edits").click()
  await form.getByRole("button", { name: /Review selection/ }).click()
  saved.scenes[0].blocks[0].text = "We leave at dawn."
  const latest = await request(page, "save", { project: saved })
  await form.getByRole("button", { name: /Apply selected edits/ }).click()
  await expect(form.getByRole("alert")).toBeVisible()
  expect(await current()).toEqual(latest)
  await button(form, "Load latest and compare").click()
  await expect(detail(form)).toContainText("We leave at dawn.")
  await expect(detail(form).getByRole("checkbox")).not.toBeChecked()
  await button(form, "Select ready edits").click()
  await expect(form.getByRole("button", { name: "Review selection · 1" })).toBeEnabled()
  await row(form, "Rushed").click()
  await expect(detail(form)).toContainText("Context changed")
  await expect(detail(form)).toContainText("We leave at dawn.")
  await detail(form).getByRole("checkbox", { name: "Use this cell despite the changes" }).press("Space")
  await apply(form)
  const after = await current()
  expect(after.scenes[0].blocks[0]).toMatchObject({
    text: "We leave at dawn.",
    meta: { direction: "Rushed" },
  })
  expect(after.scenes[0].blocks[1].text).toBe("Stay by the door.")
})

test("the Dialogue selection limits the exported workbook and the review stays searchable on a small screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await fixture(page)
  await page.locator(".workbench-bar").getByRole("tab", { name: "Dialogue", exact: true }).click()
  const grid = page.locator(".production-grid:not(.pg-compact)")
  const reply = grid.locator('[data-line-id="reply"]')
  await reply.locator(".pg-mark [data-slot=checkbox-control]").click()
  await expect(reply).toHaveAttribute("data-marked", "true")
  await button(grid, "Excel review").click()
  const form = modal(page)
  await expect(form.locator(".xr-preview")).toContainText("Lines · 1")
  await expect(form.locator(".xr-preview")).toContainText("Stay here.")
  const returned = editPart(await download(page), "xl/worksheets/sheet1.xml", (xml) => {
    expect(xml).not.toContain("Over here!")
    expect(xml).not.toContain("We leave soon.")
    expect(xml).toContain("Stay here.")
    return xml.replace('<c r="H2" s="10"/>', '<c r="H2" t="inlineStr"><is><t>Quiet</t></is></c>')
  })
  await compare(page, returned)
  await expect(form.locator(".wr-row")).toHaveCount(1)
  for (const width of [1440, 940, 690, 390, 320]) {
    await page.setViewportSize({ width, height: 830 })
    const input = form.locator(".wr-search input")
    await expect.poll(() => input.evaluate((e) => e.clientWidth)).toBeGreaterThan(145)
    await expect.poll(() => form.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  }
  await form.locator(".wr-search").click({ position: { x: 14, y: 16 } })
  await page.keyboard.type("H2")
  await expect(form.locator(".wr-search input")).toHaveValue("H2")
  await expect(detail(form)).toContainText("H2 · reply")
  await button(form, "Column").click()
  await page.getByRole("menuitem", { name: "Text", exact: true }).click()
  await expect(form.locator(".wr-row")).toHaveCount(0)
  await button(form, "Column").click()
  await page.getByRole("menuitem", { name: "Direction", exact: true }).click()
  await expect(form.locator(".wr-row")).toHaveCount(1)
  await button(form, "Close").click()
  expect(await current()).toEqual(saved)
})

test("an edited reference is unavailable and a damaged workbook can be replaced without saving", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, current } = await fixture(page)
  await open(page)
  const file = await download(page)
  const form = await compare(page, file.subarray(0, 200))
  await expect(form.getByRole("alert")).toBeVisible()
  await compare(
    page,
    editPart(file, "xl/worksheets/sheet1.xml", (xml) => xml.replace("We leave soon.", "Edited reference")),
  )
  await expect(detail(form)).toContainText("reference cell")
  await expect(detail(form)).toContainText("E2")
  await expect(detail(form)).toContainText("Edited reference")
  await expect(button(form, "Select ready edits")).toBeDisabled()
  await expect(detail(form).getByRole("checkbox")).toHaveCount(0)
  expect(await current()).toEqual(saved)
})

async function dialogue(page: Page, project: Project) {
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  return page.getByRole("dialog", { name: "Dialogue", exact: true })
}

test("paged workbook compares an earlier full export, reloads conflicts and recovers a lost reply after growth", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(95000)
  await signIn(page, "editor")
  const project = await seed(page)
  const { id } = project
  const scene = project.scenes[0]
  const file = Buffer.from(
    await request<string>(page, "workbookExport", { id, revision: 1, lineIds: ["lead", "last"] }),
    "base64",
  )
  await request(page, "assignScenes", {
    id,
    revision: 1,
    edit: { scenes: [{ id: scene.id, version: 0 }], writer: "@maya", brief: "Check the carriage number." },
  })
  let seedValue = 98451
  for (let i = 0; i < 465; i++) {
    const extra = makeScene("Log " + i)
    extra.notes = Array.from({ length: 1650 }, () => {
      seedValue = (seedValue * 48271) % 2147483647
      return seedValue.toString(16).padStart(8, "0") + " 潮"
    }).join("")
    extra.blocks = [makeBlock("dialogue", "Signal " + seedValue + " · " + i, "ivy")]
    project.scenes.push(extra)
  }
  expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
  await request(page, "expandScript", { id, project, revision: 1 })
  const reads: string[] = [],
    attempts: object[] = [],
    errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) reads.push(r.postDataJSON().action)
  })
  const table = await dialogue(page, project)
  await button(table, "Excel review").click()
  await expect(modal(page).locator(".xr-preview")).toContainText("Lines · 468")
  const form = await compare(page, change(file, { F2: "We leave now.", H2: "A whisper", H3: "Urgently" }))
  await button(form, "Select ready edits").click()
  await button(form, "Review selection · 3").click()
  const changed = structuredClone(scene)
  changed.blocks[0].text = "We leave at dawn."
  await request(page, "saveScenes", { id, revision: 2, scenes: [changed] })
  await form.getByRole("button", { name: /Apply selected edits/ }).click()
  await button(form, "Load latest and compare").click()
  await expect(detail(form)).toContainText("We leave at dawn.")
  await expect(detail(form).getByRole("checkbox")).not.toBeChecked()
  await button(form, "Select ready edits").click()
  await expect(button(form, "Review selection · 1")).toBeEnabled()
  await row(form, "A whisper").click()
  await expect(detail(form)).toContainText("Context changed")
  await expect(detail(form)).toContainText("We leave at dawn.")
  await detail(form).getByRole("checkbox", { name: "Use this cell despite the changes" }).press("Space")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/batch-" + browserName + ".png",
      animations: "disabled",
    })
  await button(form, "Review selection · 2").click()
  await expect(form).toContainText("Restoring an earlier revision affects the entire script")
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "applyScriptWorkbook") {
      attempts.push(payload)
      if (attempts.length === 1) {
        const result = await route.fetch()
        expect(result.ok()).toBe(true)
        expect(await result.json()).toMatchObject({ id, revision: 4 })
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  await form.getByRole("button", { name: /Apply selected edits/ }).click()
  await expect(form).toBeHidden()
  await expect(table.locator('[data-line-id="lead"]')).toContainText("We leave at dawn.")
  expect(attempts).toHaveLength(2)
  expect(attempts[1]).toEqual(attempts[0])
  const readScene = async (position: number) =>
    (
      await request<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
        id,
        revision: 4,
        position,
        sceneId: project.scenes[position].id,
      })
    ).scene
  expect((await readScene(0)).blocks[0]).toMatchObject({
    text: "We leave at dawn.",
    meta: {
      direction: "A whisper",
      voice: "pickup",
      translations: { fr: { text: "Bientôt.", status: "review" } },
    },
  })
  expect((await readScene(1)).blocks[0].meta?.direction).toBe("Urgently")
  expect((await readScene(466)).blocks).toEqual(project.scenes[466].blocks)
  expect(await request(page, "sceneBrief", { id, revision: 4, sceneId: scene.id })).toMatchObject({
    assignment: { writer: "@maya", version: 1 },
  })
  expect(reads).not.toContain("get")
  expect(reads).not.toContain("openProject")
  expect(errors).toEqual([])
})

test("paged workbook follows checked rows in grid order and returns after compaction", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const project = await seed(page)
  const { id } = project
  for (let i = 0; i < 44; i++)
    project.scenes.push({
      ...makeScene("Platform " + i),
      blocks: [{ ...makeBlock("dialogue", "Lantern " + i, "ivy"), id: "lamp-" + i }],
    })
  await request(page, "expandScript", { id, revision: 1, project })
  const table = await dialogue(page, project)
  const check = (key: string) => table.locator('[data-line-id="' + key + '"]').getByRole("checkbox")
  await button(table, "Next page").click()
  await check("lamp-43").press("Space")
  await button(table, "Previous page").click()
  await check("lead").press("Space")
  await button(table, "Excel review").click()
  const form = modal(page),
    preview = form.locator(".xr-preview")
  await expect(preview).toContainText("Lines · 2")
  await expect(preview.locator(".xr-row").first()).toContainText("We leave soon.")
  await expect(preview.locator(".xr-row").last()).toContainText("Lantern 43")
  await form.locator(".wr-options button").last().click()
  await page.getByRole("option", { name: "Lee", exact: true }).click()
  await expect(preview).toContainText("Lines · 1")
  await expect(preview).not.toContainText("Lantern")
  await button(form, "Close").click()
  await page.setViewportSize({ width: 390, height: 820 })
  await button(table, "Excel review").click()
  await expect(preview).toContainText("Lines · 2")
  expect(await form.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/scope-" + browserName + ".png",
      animations: "disabled",
    })
  const exported = await download(page)
  const returned = editPart(exported, "xl/worksheets/sheet1.xml", (xml) => {
    expect(xml).not.toMatch(/Over here!|Stay here\.|Lantern 42|Bientôt/)
    expect(xml).toContain("We leave soon.")
    expect(xml.indexOf("Lantern 43")).toBeGreaterThan(xml.indexOf("We leave soon."))
    return xml.replace(
      '<c r="F3" s="10"/>',
      '<c r="F3" t="inlineStr"><is><t>Return with the lantern.</t></is></c>',
    )
  })
  await button(form, "Close").click()
  await request(page, "compactScript", { id, revision: 2 })
  const result = await request<{ rows: { state: string; cell: { lineId: string } }[] }>(
    page,
    "workbookPreview",
    { id, revision: 3, data: returned.toString("base64") },
  )
  expect(result.rows).toMatchObject([{ state: "ready", cell: { lineId: "lamp-43" } }])
})
