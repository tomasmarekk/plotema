import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import { search, type Project } from "../src/model"
import { growCastProject } from "./castGrowth"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

test("structure keeps complete matches, bookmarks and safe table edits as the same project grows", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(110000)
  await signIn(page, "editor")
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const p = example()
  p.scenes[1].blocks.push({
    kind: "action",
    speaker: "",
    text: "岸".repeat(500) + " Cafe\u0301 Meridian",
    id: "late-cue",
  })
  p.scenes[1].synopsis = "Original lantern plan"
  p.scenes[4].blocks[0].text = "岸".repeat(500) + " Café Meridian"
  p.scenes[2].blocks[0].meta = { direction: "Tidal whisper" }
  p.scenes[2].omitted = true
  p.scenes[2].productionNumber = "42B"
  p.scenes[0].choices[0].label = "Outbound route"
  p.variables![0].name = "Lantern score"
  const entry = p.world!.entries[0]
  entry.aliases = "Celestial lens"
  entry.links = [{ kind: "scene", target: p.scenes[3].id, label: "Discovered" }]
  p.events = [
    {
      id: "sunrise",
      title: "Watch change",
      description: "Witnesses arrive",
      color: "#84cebe",
      status: "draft",
      duration: 5,
      sceneId: p.scenes[5].id,
      characterIds: [],
      storylineIds: [],
      branch: "Distant anchorage",
      after: [],
    },
  ]
  const saved = await request(page, "save", { project: p })
  const { id, title } = saved
  const desk = page.locator(".structure-view")
  const sheet = desk.locator(".structure-sheet")
  const filter = desk.getByRole("textbox", { name: "Filter scenes", exact: true })
  const keys = () =>
    sheet.locator(".scene-entry").evaluateAll((els) => els.map((el) => el.getAttribute("data-key")!.slice(6)))
  const queries = [
    "CAFÉ Meridian",
    "late-cue",
    "Tidal whisper",
    "#42B",
    "Outbound route",
    "Lantern score",
    "Celestial lens",
    "Distant anchorage",
    "The lost ferry",
  ]
  async function check(paged: boolean) {
    await button(page, "Refresh projects").click()
    await button(page, title).click()
    if (paged) await button(page.locator(".pg-head"), "Structure").click()
    else await page.locator(".workbench-bar").getByRole("tab", { name: "Structure", exact: true }).click()
    for (const text of queries) {
      const expected = search(p, text).map((s) => s.id)
      expect(expected.length, text).toBeGreaterThan(0)
      await filter.fill(text)
      await expect.poll(keys, { message: text }).toEqual(expected)
    }
  }
  const calls: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.method() === "POST") calls.push(r.postDataJSON().action)
  })
  await check(false)
  await button(sheet, "More actions · A Familiar Voice").click()
  await page.getByRole("menuitem", { name: "Bookmark", exact: true }).click()
  expect(calls).not.toContain("scriptStructureSearch")
  await page.reload()
  const notes = growCastProject(saved)
  saved.scenes[518].blocks[0].text = "Beyond the narrows"
  await request(page, "expandScript", { id, revision: 1, project: saved })
  await page.reload()
  calls.length = 0
  await check(true)
  await filter.fill("Beyond the narrows")
  await expect.poll(keys).toEqual([saved.scenes[518].id])
  await filter.fill("café meridian")
  const pair = [p.scenes[1].id, p.scenes[4].id]
  await expect.poll(keys).toEqual(pair)
  const status = async (name: string) => {
    await button(desk, "Filter").click()
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  await status("Bookmark")
  await expect.poll(keys).toEqual(pair.slice(0, 1))
  await status("All")
  await expect.poll(keys).toEqual(pair)
  await button(desk, "Scene table").click()
  const rows = desk.locator(".sct-grid tbody tr")
  await expect(rows).toHaveCount(2)
  const paste = button(desk, "Paste cells")
  let release!: () => void
  const wait = new Promise<void>((done) => {
    release = done
  })
  let corrupt = true
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptStructureSearch") {
      if (payload.query === "late-cue") {
        await wait
        return route.fulfill({ status: 200, json: { id, revision: 2, total: 519, ids: ["answer"] } })
      }
      if (payload.query === "Café Meridian" && corrupt) {
        corrupt = false
        return route.fulfill({
          status: 200,
          json: { id, revision: 2, total: 519, ids: ["answer", "answer"] },
        })
      }
    }
    await route.continue()
  })
  const slow = page.waitForRequest(
    (r) => r.url().endsWith("/api/call") && r.postDataJSON()?.payload?.query === "late-cue",
  )
  await filter.fill("late-cue")
  await slow
  await expect(paste).toBeDisabled()
  await expect(desk.getByLabel("Edit cell", { exact: true })).toBeDisabled()
  await filter.fill("Café Meridian")
  const retry = button(desk, "Try again")
  await expect(retry).toBeVisible()
  await expect(paste).toBeDisabled()
  await retry.click()
  await expect(rows).toHaveCount(2)
  release()
  await button(desk, "02 · Synopsis").click()
  await paste.click()
  const modal = page.getByRole("dialog").last()
  await modal.getByLabel("Cells from a spreadsheet").fill("Revised schedule\tHold\nRevised arrival\t雲")
  await button(modal, "Review changes").click()
  await button(modal, "Apply changes · 2").click()
  await filter.fill("Original lantern plan")
  await expect(desk.getByText("No matches", { exact: true })).toBeVisible()
  await filter.fill("Revised")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(1)).toContainText("Revised arrival")
  await shot(page, "filter-" + browserName)
  const bar = page.locator(".script-cards-body > header")
  await button(bar, "Save").click()
  await expect(bar).toContainText("3")
  await expect(rows).toHaveCount(2)
  await button(desk, "02 · Notes").click()
  await desk.getByLabel("Edit cell", { exact: true }).fill("Preserve my draft")
  await request(page, "saveScriptCards", { id, revision: 3, notes })
  await filter.fill("Tidal whisper")
  await expect(page.getByText(/Copy your input before reopening/)).toBeVisible()
  await expect(paste).toBeDisabled()
  await expect(button(bar, "Save")).toBeDisabled()
  expect(calls).toContain("scriptStructureSearch")
  for (const name of ["get", "export", "compactScript"]) expect(calls).not.toContain(name)
  const full = await request(page, "compactScript", { id, revision: 4 })
  expect(full.id).toBe(id)
  Object.assign(saved.scenes[1], { synopsis: "Revised schedule", notes: "Hold" })
  Object.assign(saved.scenes[4], { synopsis: "Revised arrival", notes: "雲" })
  expect(full.scenes.slice(0, p.scenes.length)).toEqual(saved.scenes.slice(0, p.scenes.length))
  expect(full.outline).toEqual(saved.outline)
  expect(errors).toEqual([])
})
