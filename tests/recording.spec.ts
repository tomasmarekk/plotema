import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { makeBlock, makeProject } from "../src/model"
import type { Draft, Session } from "../src/recordingModel"
import { test, button, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off" })
const tab = (page: Page, name: string) =>
  page.locator(".workbench-bar").getByRole("tab", { name, exact: true })
const shot = async (page: Page, name: string) => {
  if (!process.env.PLOTEMA_RECORDING_SHOTS) return
  await page.mouse.move(2, 2)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/recording-" + name + ".png", animations: "disabled" })
}
async function download(page: Page, name: string) {
  const area = page.locator(".recording-workspace")
  await button(area, "Export").click()
  const file = page.waitForEvent("download")
  await page.getByRole("menuitem", { name, exact: true }).click()
  const data = await file
  expect(data.suggestedFilename()).toMatch(/^Blue hour - (sides|reads)/)
  return readFile(await data.path(), "utf8")
}
async function open(page: Page) {
  await button(page, "The Last Signal").click()
  await tab(page, "Recording").click()
}
test("issue performer sides, log multiple takes, preserve a fixed revision and prepare pickups", async ({
  page,
  signIn,
}) => {
  test.setTimeout(70000)
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  const manuscript = page.locator(".manuscript .paragraph textarea")
  for (const [index, word, key] of [
    [4, "Eli", "i"],
    [2, "coast", "u"],
  ] as const) {
    const target = manuscript.nth(index)
    await target.focus()
    await target.evaluate((el: HTMLTextAreaElement, word) => {
      const start = el.value.indexOf(word)
      if (start < 0) throw new Error("Missing sample wording")
      el.setSelectionRange(start, start + word.length)
    }, word)
    await page.keyboard.press("Control+" + key)
  }
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await tab(page, "Recording").click()
  const desk = page.locator(".recording-workspace")
  const btn = (name: string) => button(desk, name)
  await btn("Prepare recording · Mara Vale · 4 Lines").click()
  await desk.getByLabel("Internal session name").fill("Confidential estimate")
  await desk.getByLabel("Public title").fill("Blue hour")
  await desk.getByLabel("Public role").fill("The keeper")
  await desk.getByLabel("Performer brief").fill("Waiting for a signal. A familiar voice answers.")
  await btn("Add matching lines").click()
  await expect(desk.locator(".rec-order .rec-read")).toHaveCount(4)
  await btn("Read 1").click()
  await desk.getByLabel("Direction", { exact: true }).fill("Do not let him hear the surprise.")
  await btn("Choose cue").click()
  await page
    .getByRole("dialog")
    .locator(".rec-cue-item")
    .filter({ hasText: "North Point, this is the Meridian" })
    .click()
  await btn("Add variant").click()
  await desk.getByLabel("Variant", { exact: true }).fill("Second reading")
  await desk.getByLabel("Direction", { exact: true }).fill("This time, let the relief show.")
  await desk.getByRole("button", { name: /Free timing/ }).click()
  await page.getByRole("option", { name: "Timed", exact: true }).click()
  await desk.getByLabel("In", { exact: true }).fill("00:01:02:24")
  await desk.getByLabel("Out", { exact: true }).fill("00:01:03:00")
  await expect(btn("Preview sides")).toBeDisabled()
  await desk.getByLabel("In", { exact: true }).fill("00:01:02:08")
  await expect(btn("Preview sides")).toBeEnabled()
  await btn("Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  await expect(desk.locator(".rec-header h2")).toHaveText("Confidential estimate")
  await shot(page, "builder")
  await page.reload()
  await open(page)
  await btn("Confidential estimate").click()
  await expect(desk.locator(".rec-read")).toHaveCount(5)
  await btn("Preview sides").click()
  const preview = desk.locator(".rec-paper")
  await expect(preview).toContainText("Second reading")
  await expect(preview.locator(".rec-spoken span").first()).toHaveText("Eli")
  await expect(preview.locator(".rec-script-cue span").first()).toHaveText("coast")
  await expect(preview).not.toContainText("Confidential estimate")
  await expect(btn("Issue session")).toBeDisabled()
  await desk.getByText("I have checked the content for this recipient.").click()
  await expect(desk.getByRole("checkbox", { name: /I have checked/ })).toBeChecked()
  await shot(page, "preview")
  await btn("Issue session").click()
  const list = desk.locator(".take-queue")
  await expect(list).toBeVisible()
  await expect(desk.locator(".take-copy span")).toHaveText("Eli")
  await desk.getByLabel("As recorded", { exact: true }).fill("Is that you, Eli?")
  await desk.getByLabel("Take notes", { exact: true }).fill("Director only. Noise at the end.")
  await btn("Log take").click()
  await expect(btn("Select take 1")).toBeVisible()
  await btn("Log take").click()
  await btn("Select take 2").click()
  await expect(btn("Unselect take 2")).toBeVisible()
  await desk.getByLabel("Pickup reason").fill("Check mic gain")
  await btn("Request pickup").click()
  await expect(btn("Clear pickup")).toBeVisible()
  await shot(page, "desk")
  const html = await download(page, "Printable sides")
  const csv = await download(page, "Recording CSV")
  for (const file of [html, csv]) {
    expect(file).toContain("Blue hour")
    expect(file).toContain("North Point, this is the Meridian")
    expect(file).toContain("This time, let the relief show.")
    expect(file).toContain("00:01:02:08")
    expect(file).not.toMatch(
      /The Last Signal|Mara Vale|The Night Watch|Fog swallows|Director only|Check mic gain|Is that you|Confidential estimate|No static|Two coins for the last bus/,
    )
  }
  expect(new Set(csv.match(/read_[a-f0-9-]+\.wav/g)).size).toBe(5)
  expect(html).not.toMatch(/<(script|img|iframe)\b/i)
  expect(html).toContain("<em>Eli</em>?")
  expect(html).toContain("<u>coast</u>")
  expect(csv).not.toMatch(/<(?:em|u)>/)
  await btn("More actions").click()
  await page.getByRole("menuitem", { name: "Take log CSV" }).click()
  const privateFile = page.waitForEvent("download")
  await button(page.getByRole("dialog"), "Export").click()
  const log = await readFile(await (await privateFile).path(), "utf8")
  expect(log).toContain("Director only")
  expect(log).toContain("Check mic gain")
  expect(log).toContain("Is that you, Eli?")
  await tab(page, "Script").click()
  const line = page.locator(".manuscript .paragraph textarea").nth(4)
  await expect(line).toHaveValue("Eli?")
  await line.fill("Are you there?")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await page.reload()
  await open(page)
  await expect(btn("Blue hour · The keeper")).toBeVisible()
  await shot(page, "sessions")
  await btn("Blue hour · The keeper").click()
  await expect(btn("Unselect take 2")).toBeVisible()
  await expect(btn("Prepare pickups")).toHaveText(/2/)
  expect(await download(page, "Recording CSV")).toBe(csv)
  await btn("Prepare pickups").click()
  await expect(desk.locator(".rec-read")).toHaveCount(2)
  await expect(desk.locator(".rec-read").first()).toContainText("Are you there?")
})

for (const mode of ["Full", "Paged"]) {
  for (const stage of ["plan", "take log"]) {
    test("recover unsaved recording work after access loss · " + mode + " " + stage, async ({
      page, browser, signIn,
    }) => {
      test.setTimeout(50000)
      const owner = await browser.newPage()
      try {
        await signIn(owner, "admin")
        const origin = new URL(owner.url()).origin
        async function call(action: string, payload: object) {
          const response = await owner.request.post(origin + "/api/call", {
            headers: { Origin: origin },
            data: { username: users.admin.username, action, payload },
          })
          expect(response.status(), action).toBe(200)
          return response.json()
        }
        const project = makeProject("Opening night", "Lobby")
        project.characters = [{ id: "janet", name: "Janet", description: "", color: "#5282ff" }]
        const scene = project.scenes[0]
        scene.blocks = ["Hello.", "Good evening.", "Good night."].map((s) => makeBlock("dialogue", s, "janet"))
        const { id, revision } = await call(mode === "Full" ? "save" : "createPagedScript", { project })
        async function grant(allow: boolean) {
          const { version } = await call("projectAccess", { id })
          await call("updateProjectAccess", {
            id, version, owner: users.admin.username,
            members: allow ? [{ username: users.editor.username, access: "editor" }] : [],
          })
        }
        await grant(true)
        await page.bringToFront()
        await signIn(page, "editor")
        await button(page, project.title).click()
        const desk = page.locator(".recording-workspace")
        const btn = (name: string) => button(desk, name)
        const field = (name: string) => desk.getByLabel(name, { exact: true })
        if (mode === "Full") {
          await tab(page, "Recording").click()
          await btn("Prepare recording · Janet · 3 Lines").click()
          await btn("Add matching lines").click()
        } else {
          await button(page, "Recording").click()
          await btn("Prepare recording · 3").click()
        }
        await field("Internal session name").fill("Private production name")
        await field("Public title").fill("Radio night")
        await field("Public role").fill("Presenter")
        await btn("Read 1").click()
        await field("Direction").fill("Previous direction")
        await field("Listener").fill("Confidential listener")
        await btn("Save draft").click()
        await expect(desk.locator(".rec-header")).toContainText("Saved")
        const simultaneous = mode === "Full" && stage === "plan"
        const dialogue = "Still editing this line."
        let expected: object
        let read: () => Promise<unknown>
        if (stage === "plan") {
          const [{ draftId }] = await call("recordingDraftList", { id })
          read = () => call("recordingDraftGet", { id, draftId })
          const saved = await read() as Draft
          const [a, b, c] = saved.plan.reads
          await field("Direction").fill("")
          await btn("Add variant").click()
          await field("Variant").fill("Whisper")
          await btn("Read 4").click()
          const direction = "  Hold for applause.\n"
          await field("Direction").fill(direction)
          expected = {
            id, revision, draftId, version: saved.summary.version, speaker: "janet", locale: "",
            order: [a.readId, expect.any(String), b.readId, c.readId],
            reads: [
              { readId: a.readId, lineId: a.lineId, direction: "" },
              { readId: expect.any(String), lineId: a.lineId, copiedFrom: a.readId, variant: "Whisper", direction: "" },
              { readId: c.readId, lineId: c.lineId, direction },
            ],
          }
          if (simultaneous) {
            await tab(page, "Dialogue").click()
            const row = page.locator('.production-grid [data-line-id="' + a.lineId + '"]')
            await row.press("F2")
            await row.getByRole("textbox").fill(dialogue)
          }
        } else {
          await btn("Preview sides").click()
          await desk.getByText("I have checked the content for this recipient.").click()
          await btn("Issue session").click()
          const rows = desk.locator(".take-option")
          await expect(rows).toHaveCount(3)
          await field("Take notes").fill("Private saved note")
          await btn("Log take").click()
          await expect(btn("Select take 1")).toBeVisible()
          const [{ sessionId }] = await call("recordingList", { id })
          read = () => call("recordingGet", { id, sessionId })
          const session = await read() as Session
          const [a, b, c] = session.plan.reads
          await field("As recorded").fill("A new reading")
          await rows.nth(1).click()
          await field("Take notes").fill("  Keep this.\n")
          await rows.nth(2).click()
          await field("Pickup reason").fill("Signal noise")
          expected = {
            id, sessionId, version: session.summary.version,
            takes: [
              { readId: a.readId, actual: "A new reading" },
              { readId: b.readId, note: "  Keep this.\n" },
              { readId: c.readId, reason: "Signal noise" },
            ],
          }
        }
        const before = await read()
        await grant(false)
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
        const recover = button(page, "Download draft")
        await expect(recover).toBeVisible({ timeout: 14000 })
        await expect(desk).toHaveCount(0)
        const download = async () => {
          const file = page.waitForEvent("download")
          await recover.click()
          return JSON.parse(await readFile(await (await file).path(), "utf8"))
        }
        if (simultaneous) expect(await download()).toEqual({
          id, revision, sceneId: scene.id, lineId: scene.blocks[0].id, text: dialogue,
        })
        const result = await download()
        expect(result).toEqual(expected)
        if (stage === "plan") expect(result.reads[1].readId).toBe(result.order[1])
        await expect(recover).toHaveCount(0)
        expect(await read()).toEqual(before)
      } finally {
        await owner.close()
      }
    })
  }
}
