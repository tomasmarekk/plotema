import { expect, type Page } from "@playwright/test"
import { wave } from "./wave"
import { readFile } from "node:fs/promises"
import { makeBlock, makeProject, makeScene } from "../src/model"
import { button, test, users } from "./accountServer"

function script() {
  const project = makeProject("Night Watch", "North pier")
  project.id = "watch"
  project.characters = [
    { id: "lia", name: "Lia", color: "#72aca9", description: "" },
    { id: "ben", name: "Ben", color: "#9363e1", description: "" },
  ]
  const scenes = Array.from({ length: 84 }, (_, i) => {
    const scene = makeScene(i ? "Watch " + (i + 1) : "North pier")
    scene.id = "scene" + i
    scene.blocks = [
      { ...makeBlock("action", "The tide is rising."), id: "tide" + i },
      {
        ...makeBlock("dialogue", i ? "Still waiting " + i : "Is anyone there?", "lia"),
        id: "line" + i,
        meta: {
          voice: i === 3 ? ("pickup" as const) : ("pending" as const),
          translations: {
            it: {
              text: i === 0 ? "Mi sentite?" : i === 83 ? "Rientriamo." : "In attesa.",
              status: i === 0 || i === 83 ? ("final" as const) : ("review" as const),
            },
          },
        },
      },
      { ...makeBlock("dialogue", "Stay on the line.", "ben"), id: "answer" + i },
    ]
    return scene
  })
  const head = { format: "plotema-script/1", sceneCount: scenes.length, project: { ...project, scenes: [] } }
  return [head, ...scenes].map((row) => JSON.stringify(row)).join("\n")
}
test.use({ pagedScript: script(), trace: "off", video: "off", screenshot: "off" })
const reader = (page: Page) => page.getByRole("dialog", { name: "Read script", exact: true })
const studio = (page: Page) => page.getByRole("dialog", { name: "Recording", exact: true })
async function open(page: Page) {
  await page.getByRole("button", { name: /^Night Watch Paged script/ }).click()
  await expect(reader(page).locator(".read-chapter")).toContainText("Is anyone there?")
  await button(reader(page), "Recording").click()
  await expect(studio(page).locator(".pg-rec-summary")).toContainText("1–84 / 84")
}
async function pick(page: Page, label: string, option: string) {
  await studio(page)
    .locator(".pg-rec-options .select")
    .filter({ hasText: label })
    .locator(".select__trigger")
    .click()
  await page.getByRole("option", { name: option, exact: true }).click()
}

test("filter across scene pages, inspect a line and keep unsaved work until explicitly discarded", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  const range = desk.locator(".pg-rec-summary")
  await pick(page, "Lines per session", "25")
  await expect(range).toContainText("1–25 / 84")
  await button(desk, "Next page").click()
  await expect(range).toContainText("26–50 / 84")
  await expect(desk.locator(".pg-rec-lines")).toContainText("Still waiting 25")
  const line = page.getByRole("checkbox", { name: "Dialogue 26", exact: true })
  await desk.locator(".pg-rec-line").filter({ has: line }).locator(".checkbox__control").click()
  await expect(line).not.toBeChecked()
  await expect(button(desk, "Prepare recording")).toContainText("24")
  await pick(page, "Recording status", "Pickup")
  await expect(range).toContainText("1–1 / 1")
  await expect(range).toContainText("Scene 4")
  await pick(page, "Recording status", "All")
  await pick(page, "Script", "Current scene")
  await expect(range).toContainText("Scene 1")
  await button(desk, "Choose speaker").click()
  await page.getByRole("option", { name: "Ben", exact: true }).click()
  await expect(range).toContainText("1–1 / 1")
  await button(desk, "Prepare recording").click()
  await expect(desk.locator(".rec-read")).toContainText("Stay on the line.")
  await button(desk, "Open in script").click()
  const context = page.getByRole("dialog", { name: "Source scene", exact: true })
  await expect(context.locator("[data-current-line]")).toContainText("Stay on the line.")
  await expect(context).toContainText("The tide is rising.")
  await page.keyboard.press("Escape")
  await expect(context).toHaveCount(0)
  await button(desk, "Open in script").focus()
  await page.keyboard.press("Escape")
  await button(page, "Discard").click()
  await expect(desk).toHaveCount(0)
  await expect(reader(page)).toBeVisible()
})

test("issue final translations, log a take and prepare pickups after the translated script changes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  const btn = (name: string) => button(desk, name)
  await pick(page, "Language", "Translation")
  await expect(desk.locator(".pg-rec-summary")).toContainText("1–2 / 2")
  await expect(desk.locator(".pg-rec-summary")).toContainText("Excluded without final translation · 82")
  await expect(desk.locator(".pg-rec-lines")).toContainText("Rientriamo.")
  await expect(desk.locator(".pg-rec-lines")).not.toContainText("Still waiting")
  await btn("Prepare recording").click()
  await expect(desk.locator(".rec-read")).toHaveCount(2)
  await desk.getByLabel("Internal session name").fill("Confidential estimate")
  await desk.getByLabel("Public title").fill("Blue hour")
  await desk.getByLabel("Public role").fill("The keeper")
  await btn("Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  await page.reload()
  await open(page)
  await btn("Confidential estimate").click()
  await btn("Preview sides").click()
  const paper = desk.locator(".rec-paper")
  await expect(paper).toContainText("Mi sentite?")
  await expect(paper).toContainText("Rientriamo.")
  await expect(paper).not.toContainText("In attesa.")
  await desk.getByText("I have checked the content for this recipient.").click()
  await btn("Issue session").click()
  await desk.getByLabel("Take notes", { exact: true }).fill("Check radio noise")
  await btn("Log take").click()
  await btn("Select take 1").click()
  await expect(btn("Unselect take 1")).toBeVisible()
  await btn("More actions").click()
  const preview = page.getByRole("menuitem", { name: "Preview sides" })
  await expect(preview).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Update dialogue status" })).toHaveCount(0)
  await preview.press("Escape")
  await expect(preview).toHaveCount(0)
  async function sheet() {
    await btn("Export").click()
    const file = page.waitForEvent("download")
    await page.getByRole("menuitem", { name: "Recording CSV", exact: true }).click()
    return readFile(await (await file).path(), "utf8")
  }
  const csv = await sheet()
  expect(csv).toContain("Rientriamo.")
  expect(csv).not.toMatch(/Confidential estimate|North pier|Check radio noise|Lia|In attesa|Still waiting/)
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: {
      username: users.editor.username,
      action: "saveScriptTranslations",
      payload: {
        id: "watch",
        revision: 1,
        position: 83,
        sceneId: "scene83",
        locale: "it",
        changes: [
          { lineId: "line83", source: "Still waiting 83", text: "Torniamo a casa.", status: "final" },
        ],
      },
    },
  })
  expect(response.status()).toBe(200)
  await page.reload()
  await open(page)
  await btn("Blue hour · The keeper").click()
  await expect(btn("Prepare pickups")).toHaveText(/1/)
  expect(await sheet()).toBe(csv)
  await btn("Prepare pickups").click()
  await expect(desk.locator(".rec-read")).toHaveCount(1)
  await expect(desk.locator(".rec-read")).toContainText("Torniamo a casa.")
})

test("review access keeps the recording library private", async ({ page, signIn }) => {
  await signIn(page, "reviewer")
  await expect(reader(page).locator(".read-chapter")).toContainText("Is anyone there?")
  await expect(button(reader(page), "Recording")).toHaveCount(0)
})

test("export privately, then link audio and apply a voice decision to the same script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const desk = studio(page)
  const btn = (name: string) => button(desk, name)
  await desk.getByRole("searchbox", { name: "Search text" }).fill("waiting 83")
  await expect(desk.locator(".pg-rec-summary")).toContainText("Scene 84")
  await btn("Prepare recording").click()
  await desk.getByLabel("Public title").fill("Beacon")
  await desk.getByLabel("Public role").fill("Operator")
  await btn("Preview sides").click()
  await desk.getByText("I have checked the content for this recipient.").click()
  const issued = page.waitForResponse(
    (r) => r.url().endsWith("/api/call") && r.request().postDataJSON()?.action === "recordingIssue",
  )
  await btn("Issue session").click()
  const { packet } = await (await issued).json()
  expect(packet.reads[0].scene).toBe(84)
  const filename = packet.reads[0].filename
  await btn("Import WAVs").click()
  const dialog = page.getByRole("dialog").filter({ has: page.locator(".wa-assign") })
  await page
    .locator('input[type="file"][accept*="wav"]')
    .last()
    .setInputFiles({ name: filename, mimeType: "audio/wav", buffer: Buffer.from(wave(), "base64") })
  await button(dialog, "Import takes · 1").click()
  await btn("Select take 1").click()
  await expect(btn("Unselect take 1")).toBeVisible()
  await btn("Audio delivery").click()
  await page.getByRole("menuitem", { name: "Export selected WAVs" }).click()
  const download = page.waitForEvent("download")
  await button(page, "Export selected WAVs · 1").click()
  const zip = await readFile(await (await download).path())
  expect(zip.subarray(0, 2).toString()).toBe("PK")
  expect(zip.includes(filename)).toBe(true)
  expect(zip.includes("Still waiting 83")).toBe(false)
  async function source(revision: number) {
    const { origin } = new URL(page.url())
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: {
        username: users.editor.username,
        action: "scriptScene",
        payload: { id: "watch", revision, sceneId: "scene83", position: 83 },
      },
    })
    expect(response.status()).toBe(200)
    return (await response.json()).scene.blocks[1]
  }
  const before = await source(1)
  expect(before.timing).toBeUndefined()
  await btn("Audio delivery").click()
  await page.getByRole("menuitem", { name: "Link to script" }).click()
  await button(page, "Link to script · 1").click()
  await expect(desk.locator(".wa-notice")).toContainText("Revision 2")
  const linked = await source(2)
  expect(linked.timing.audioId).toBeTruthy()
  expect(linked.meta).toEqual(before.meta)
  await btn("More actions").click()
  await page.getByRole("menuitem", { name: "Update dialogue status" }).click()
  const review = page.getByRole("dialog", { name: "Update dialogue status" })
  await expect(review.getByRole("checkbox", { name: "Still waiting 83" })).toBeChecked()
  await button(review, "Apply changes").click()
  await expect(review).toHaveCount(0)
  expect(await source(3)).toEqual({ ...linked, meta: { ...before.meta, voice: "recorded" } })
  await button(desk.locator(".rec-header"), "Close").click()
  await expect(reader(page).locator("header").first()).toContainText("Revision 3")
})
