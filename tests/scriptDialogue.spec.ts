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

async function start(page: Page, count = 47, longLines = false) {
  const project = makeProject("Night train", "Station")
  project.characters = [
    { id: "c", name: "Robin", description: "Unpublished biography", color: "#aaccee" },
    { id: "s", name: "Jamie", description: "", color: "#bbccdd" },
  ]
  project.scenes = Array.from({ length: Math.ceil(count / 12) }, (_, i) => {
    const s = makeScene("Stop " + (i + 1))
    s.productionNumber = i + 1 + "B"
    s.notes = "Internal production notes"
    s.blocks = Array.from({ length: Math.min(count - i * 12, 12) }, (_, j) => {
      const n = i * 12 + j
      const line = makeBlock("dialogue", "Car " + n + " · " + "🚉".repeat((n % 8) + 1), n % 2 ? "s" : "c")
      if (longLines && n >= 40) line.text += " " + "\u96e8".repeat(360 + (n % 80))
      line.id = "line-" + n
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
  await expect(button(table, "Filter")).toBeDisabled()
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
  await target.fill("3")
  await target.press("Enter")
  await expect(table.locator("[data-line-id]")).toHaveCount(11)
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
