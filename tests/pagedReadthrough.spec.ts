import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"
import { example } from "../src/example"
import { makeChoice, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.editor.username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function start(page: Page) {
  const project = example()
  project.titlePage = { contact: "Private contact" }
  project.scenes[2].omitted = true
  project.scenes[2].productionNumber = "42B"
  const saved = await call(page, "save", { project })
  const { id } = saved
  const notes = growCastProject(saved)
  saved.scenes[515].blocks[0].text = "Over the ridge. ".repeat(300)
  for (const i of [516, 517, 518]) {
    const scene = saved.scenes[i]
    scene.heading = "EXT. PIER " + i + " - NIGHT"
    scene.blocks[0].text = "A bell sounds at post " + i + "."
  }
  await call(page, "expandScript", { id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await button(page.locator(".pg-head"), "File").click()
  const read = page.getByRole("menuitem", { name: "Read", exact: true })
  const reader = page.locator(".readthrough")
  const scope = async (label: string) => {
    await reader.getByRole("button", { name: /Reading range/ }).click()
    await page.getByRole("option").filter({ hasText: label }).click()
  }
  return { id, notes, reader, read, scope }
}

test("read and export the selected range after growth without changing the saved script", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { id, notes, reader, read, scope } = await start(page)
  const actions: string[] = []
  const copies: object[] = []
  const requests = new Set<number>()
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    actions.push(action)
    if (action === "scriptReadingCopy") copies.push(payload)
    if (action === "scriptScene") requests.add(payload.position)
  })
  await read.click()
  await expect(reader.locator(".read-count")).toContainText("519")
  await expect(reader.locator(".read-chapter").first()).toContainText("Fog swallows")
  await expect(reader.locator(".read-chapter").nth(2)).toContainText("OMITTED")
  expect(requests.has(2)).toBe(false)
  const nav = reader.locator(".read-sidebar")
  expect(await nav.locator(".scene-link").count()).toBeLessThanOrEqual(60)
  await scope("The lost ferry")
  await expect(reader.locator(".read-count")).toContainText("2")
  await expect(reader.locator(".read-chapter").first()).toContainText("The bus fare home")
  await scope("Custom range")
  for (const [label, name] of [
    ["From scene", "Late station 516"],
    ["To scene", "Late station 517"],
  ]) {
    const field = reader.getByRole("combobox", { name: label })
    await field.fill(name)
    await page.getByRole("option").filter({ hasText: name }).click()
    await expect(field).toHaveValue(new RegExp(name))
  }
  await expect(reader.locator(".read-chapter")).toHaveCount(2)
  await expect(reader.locator(".read-chapter").last()).toContainText("A bell sounds at post 517.")
  await button(reader, "Next scene").click()
  await expect(nav.locator("[aria-current=location]")).toContainText("Late station 517")
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/" + browserName + "-range.png" })
  const choose = async (label: string) => {
    await button(reader, "Export").click()
    await page.getByRole("menuitem", { name: label, exact: true }).click()
  }
  for (const label of ["Fountain (.fountain)", "Final Draft (.fdx)"]) {
    const download = page.waitForEvent("download")
    await choose(label)
    const file = await download
    const text = await readFile(await file.path(), "utf8")
    expect(text).toContain("A bell sounds at post 516.")
    expect(text).toContain("A bell sounds at post 517.")
    expect(text).not.toMatch(/Over the ridge|post 518|Private contact|Fog swallows/)
  }
  expect(copies).toEqual(
    ["fountain", "fdx"].map((format) => ({ id, revision: 2, start: 516, end: 518, format })),
  )
  await page.keyboard.press("Control+p")
  const proof = page.locator(".proof")
  await expect(proof.locator(".proof-paper")).toHaveAttribute("aria-label", "Title page")
  await button(proof, "Next page").click()
  await expect(proof.locator(".proof-paper")).toContainText("A bell sounds at post 516.")
  await expect(proof.locator(".proof-scenes")).not.toContainText("Late station 518")
  await button(proof, "Back").click()
  await expect(nav.locator("[aria-current=location]")).toContainText("Late station 517")
  await choose("Export subtitles")
  const form = page.getByRole("dialog", { name: "Export subtitles", exact: true })
  await expect(form).toContainText("517–518 · Custom range")
  await page.keyboard.press("Escape")
  await expect(form).toBeHidden()
  for (const action of ["get", "export", "compactScript", "paginate"]) expect(actions).not.toContain(action)
  expect(requests.size).toBeLessThan(20)
  await call(page, "saveScriptCards", { id, revision: 2, notes })
  await choose("Final Draft (.fdx)")
  await expect(reader.getByRole("alert")).toBeVisible()
  expect((await call(page, "compactScript", { id, revision: 3 })).revision).toBe(4)
})

test("jump beyond the loaded window, anchor late content and edit the selected scene", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { reader, read } = await start(page)
  let release!: () => void
  const wait = new Promise<void>((done) => {
    release = done
  })
  let waiting = false
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptScene" && payload.position === 515 && !waiting) {
      waiting = true
      await wait
    }
    await route.continue()
  })
  await read.click()
  const nav = reader.locator(".read-sidebar")
  const scroll = reader.locator(".read-scroll")
  await expect(scroll.locator(".read-chapter").first()).toContainText("Fog swallows")
  await scroll.focus()
  await page.keyboard.press("PageDown")
  await expect(nav.locator("[aria-current=location]")).not.toContainText("The Night Watch")
  await nav.getByRole("textbox").fill("Late station 517")
  await nav.locator(".scene-link").click()
  const selected = scroll.locator('.read-chapter[aria-label="Late station 517"]')
  await expect(selected).toContainText("A bell sounds at post 517.")
  await expect.poll(() => waiting).toBe(true)
  const inset = () =>
    selected.evaluate((el) =>
      Math.abs(el.getBoundingClientRect().top - el.closest(".read-scroll")!.getBoundingClientRect().top),
    )
  await expect.poll(inset).toBeLessThan(3)
  release()
  await expect(scroll).toContainText("Over the ridge.")
  await expect.poll(inset).toBeLessThan(3)
  expect(await scroll.locator(".read-chapter").count()).toBeLessThanOrEqual(13)
  await nav.getByRole("textbox").fill("")
  await button(reader, "Next scene").click()
  await expect(nav.locator("[aria-current=location]")).toContainText("Late station 518")
  await page.setViewportSize({ width: 720, height: 690 })
  await expect(nav).toBeHidden()
  await expect(reader).toContainText("A bell sounds at post 518.")
  await expect(button(reader, "Edit · Late station 518")).toBeVisible()
  await expect
    .poll(() =>
      scroll
        .locator('.read-chapter[aria-label="Late station 518"]')
        .evaluate((el) =>
          Math.abs(el.getBoundingClientRect().top - el.closest(".read-scroll")!.getBoundingClientRect().top),
        ),
    )
    .toBeLessThan(3)
  expect(await reader.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/" + browserName + "-compact.png" })
  await button(reader, "Edit · Late station 518").click()
  await expect(page.locator(".sw-head")).toContainText("Late station 518")
})

test("read a played loop, hand off its visits and return directly to the chosen line after growth", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const saved = await call(page, "save", { project: example() })
  const { id } = saved
  const notes = growCastProject(saved)
  const first = saved.scenes[0]
  const last = saved.scenes[518]
  last.heading = "EXT. TOWER - NIGHT"
  last.productionNumber = "84B"
  last.blocks[0].text = "The lamp goes out."
  first.choices.push(makeChoice(last.id, "Go up the tower"))
  last.choices.push(makeChoice(first.id, "Return to the radio"))
  await call(page, "expandScript", { id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await button(page, "Play from here").click()
  const player = page.locator(".script-playback")
  await button(player, "Go up the tower").click()
  await button(player, "Return to the radio").click()
  await expect(button(player, "Go up the tower")).toBeEnabled()
  const requests: string[] = []
  const batches: object[] = []
  const fetched = new Set<number>()
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    requests.push(action)
    if (action === "scriptScene") fetched.add(payload.position)
    if (action === "scriptTableRead" && !payload.sceneId) batches.push(payload.visits)
  })
  const reader = page.locator(".readthrough")
  await button(player, "Read · Path").click()
  const chapters = reader.locator(".read-chapter")
  await expect(chapters).toHaveCount(3)
  await expect(chapters.first()).toContainText("Fog swallows")
  await expect(chapters.nth(1)).toContainText("The lamp goes out.")
  await expect(chapters.last()).toContainText("Fog swallows")
  await expect(reader).not.toContainText("84B")
  expect(fetched).toEqual(new Set([0, 518]))
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/" + browserName + "-path.png", animations: "disabled" })
  const choose = async (label: string) => {
    await button(reader, "Export").click()
    await page.getByRole("menuitem", { name: label, exact: true }).click()
  }
  for (const label of ["Fountain (.fountain)", "Final Draft (.fdx)"]) {
    const download = page.waitForEvent("download")
    await choose(label)
    const text = await readFile(await (await download).path(), "utf8")
    const halves = text.split("The lamp goes out.")
    expect(halves).toHaveLength(2)
    for (const side of halves) expect(side.match(/Fog swallows/g)).toHaveLength(1)
    expect(text).not.toMatch(/84B|Passing place|Go up the tower/)
  }
  await page.keyboard.press("Control+p")
  const proof = page.locator(".proof")
  const outline = proof.locator(".proof-scenes")
  await expect(button(outline, "Title page")).toBeVisible()
  const visits = outline.getByRole("button", { name: /^0\d / })
  await expect(visits).toHaveCount(3)
  await expect(visits.nth(0)).toHaveAccessibleName(/^01 The Night Watch /)
  await expect(visits.nth(1)).toHaveAccessibleName(/^02 Late station 518 /)
  await expect(visits.nth(2)).toHaveAccessibleName(/^03 The Night Watch /)
  await expect(proof.locator(".proof-scenes")).not.toContainText("84B")
  await button(proof, "Back").click()
  await choose("Export subtitles")
  const form = page.getByRole("dialog", { name: "Export subtitles", exact: true })
  await expect(form).toContainText("Path · 3")
  await page.keyboard.press("Escape")
  await expect(form).toBeHidden()
  await button(reader, "Table read").click()
  const table = page.locator(".tr-reader")
  const line = table.locator(".tr-line[aria-current=step]")
  await expect(line).toContainText("Fog swallows")
  await button(table, "Next scene").click()
  await expect(line).toContainText("The lamp goes out.")
  await button(table, "Next scene").click()
  await expect(line).toContainText("Fog swallows")
  expect(batches).toEqual([[{ position: 0, sceneId: first.id }, { position: 518, sceneId: last.id }]])
  await button(table, "Back").click()
  await expect(reader.locator(".scene-link").last()).toHaveAttribute("aria-current", "location")
  await button(reader, "Close").click()
  await expect(button(player, "Go up the tower")).toBeEnabled()
  await button(player, "Undo").click()
  await expect(button(player, "Return to the radio")).toBeEnabled()
  await button(player, "Read · Path").click()
  await expect(chapters).toHaveCount(2)
  await button(reader, "Next scene").click()
  await button(reader, "Table read").click()
  await expect(line).toContainText("The lamp goes out.")
  await button(table, "Show in script").click()
  await expect(page.locator(".sw-head")).toContainText("Late station 518")
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLTextAreaElement)?.value))
    .toBe("The lamp goes out.")
  for (const action of ["get", "export", "save", "paginate", "tableRead", "copyScript"])
    expect(requests).not.toContain(action)
  await call(page, "saveScriptCards", { id, revision: 2, notes })
  const compact = await call(page, "compactScript", { id, revision: 3 })
  expect(compact.id).toBe(id)
  expect(compact.revision).toBe(4)
})
