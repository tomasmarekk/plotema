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

async function request(page: Page, action: "save" | "get", payload: object): Promise<Project> {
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

async function fixture(page: Page) {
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
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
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
