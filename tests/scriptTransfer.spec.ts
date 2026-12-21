import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({ managed: true, trace: "off", screenshot: "off", video: "off" })

async function request(page: Page, action: string, payload: object) {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function start(page: Page) {
  const project = makeProject("Night train", "Platform")
  project.characters = [{ id: "m", name: "Mira", color: "#2255ee", description: "Night shift" }]
  const [first] = project.scenes
  const last = makeScene("Terminus")
  project.scenes.push(last)
  first.notes = "Keep for the director.\nLate change."
  first.blocks = [makeBlock("dialogue", "Wait for {name}.\nLast call 🚆", "m")]
  first.blocks[0].meta = {
    voice: "recorded",
    translations: { ja: { text: "お待ちください。", status: "final" } },
  }
  first.choices = [makeChoice(last.id, "Board", "aboard", "!late")]
  first.choices[0].translations = { ar: { text: "اصعد", status: "review" } }
  const saved = await request(page, "save", { project }) as Project
  saved.outline = saved.scenes.map(({ id }) => ({ type: "scene", id }))
  growCastProject(saved)
  await request(page, "expandScript", { id: saved.id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  const open = button(page.locator(".pg-head"), "Export · .jsonl")
  await expect(open).toBeEnabled()
  const popup = page.getByRole("dialog", { name: "Export · .jsonl", exact: true })
  return { saved, open, popup }
}

test("hosted transfer downloads only a complete revision and can be cancelled between pages", async ({
  page, signIn, browserName,
}) => {
  await signIn(page, "editor")
  const { saved, open, popup } = await start(page)
  const actions: string[] = []
  const offsets: number[] = []
  let downloads = 0
  page.on("download", () => { downloads++ })
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "scriptTransfer") {
      offsets.push(payload.offset)
      if (offsets.length === 2) {
        held.resolve()
        await release.promise
        return route.abort()
      }
    }
    await route.continue()
  })
  await open.click()
  await expect(popup).toContainText("private notes")
  await expect(popup).toContainText("media references")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-transfer.png", animations: "disabled"})
  await button(popup, "Export").click()
  await held.promise
  try {
    await expect(popup.getByRole("status")).toContainText("/ 519")
    await button(popup, "Cancel").click()
    await expect(popup).toHaveCount(0)
  } finally {
    release.resolve()
  }
  expect(downloads).toBe(0)
  await open.click()
  const complete = page.waitForEvent("download")
  await button(popup, "Export").click()
  const download = await complete
  expect(download.suggestedFilename()).toBe("Night train.jsonl")
  const data = await readFile(await download.path(), "utf8")
  expect(Buffer.byteLength(data)).toBeGreaterThan(8 * 1024 * 1024)
  const rows = data.trimEnd().split("\n").map((row) => JSON.parse(row))
  const { scenes, ...metadata } = saved
  expect(rows[0]).toEqual({
    format: "plotema-script/1", sceneCount: 519,
    project: { ...metadata, revision: 0, updatedAt: 0, scenes: [] },
  })
  expect(rows.slice(1)).toEqual(scenes)
  expect(offsets[0]).toBe(0)
  expect(offsets[1]).toBeGreaterThan(0)
  expect(offsets[2]).toBe(0)
  expect(offsets.length).toBeGreaterThan(5)
  expect(downloads).toBe(1)
  for (const action of ["get", "save", "compactScript", "copyScript"])
    expect(actions).not.toContain(action)
})

test("hosted transfer abandons the download if a writer changes the script", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { saved, open, popup } = await start(page)
  let changed = false
  let downloads = 0
  page.on("download", () => { downloads++ })
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptTransfer" && payload.offset > 0 && !changed) {
      changed = true
      await request(page, "saveParagraph", {
        id: saved.id, revision: 2, position: 0, sceneId: saved.scenes[0].id,
        lineId: saved.scenes[0].blocks[0].id, text: "Stop the train.",
      })
    }
    await route.continue()
  })
  await open.click()
  await button(popup, "Export").click()
  await expect(popup.getByRole("alert")).toBeVisible()
  expect(changed).toBe(true)
  expect(downloads).toBe(0)
  await button(popup, "Check latest revision").click()
  await expect(popup).toHaveCount(0)
  await expect(page.locator(".script-browser")).toContainText("Stop the train.")
  await open.click()
  await expect(popup).toContainText("Revision 3")
  await page.keyboard.press("Escape")
  await expect(popup).toHaveCount(0)
  expect(downloads).toBe(0)
})
