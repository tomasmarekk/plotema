import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { type Project, makeProject, makeBlock, uid } from "../src/model"
import { asRead, blankDraft, type Session } from "../src/recordingModel"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 940 },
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
async function prepare(page: Page) {
  const project = makeProject("Studio", "Street")
  project.characters = [{ id: "a", name: "Rae", color: "#549abc", description: "" }]
  const lines = [
    makeBlock("dialogue", "We have company.", "a"),
    makeBlock("dialogue", "Close the door.", "a"),
  ]
  project.scenes[0].blocks = lines
  const { id, revision } = await request(page, "save", { project })
  const plan = blankDraft("a").plan
  plan.role = "Guide"
  plan.alias = "Open channel"
  plan.reads = lines.map((b) => asRead(b.id))
  Object.assign(plan.reads[0], { sync: "timed", inTime: "00:00:02:00", outTime: "00:00:03:00" })
  const ref = { id, sessionId: uid() }
  const s = await request<Session>(page, "recordingIssue", { ...ref, revision, plan })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Recording").click()
  await button(page, "Open channel · Guide").click()
  const desk = page.locator(".take-desk"),
    modal = page.getByRole("dialog")
  await expect(desk).toBeVisible()
  const receive = async (files: ReturnType<typeof wav>[], open = true) => {
    if (open) await button(desk, "Import WAVs").click()
    await modal.locator('input[type="file"]').setInputFiles(files)
    await expect(modal.locator(".wa-assign article")).toHaveCount(files.length)
    await expect(modal.locator("small[role=status]")).not.toContainText("Checking audio")
  }
  const menu = async (name: string) => {
    await button(desk, "Audio delivery").click()
    await page.getByRole("menuitem", { name }).click()
  }
  const get = () => request<Session>(page, "recordingGet", ref)
  const read = () => request(page, "get", { id })
  const [one, two] = s.packet.reads
  return { desk, modal, one, two, get, read, ref, menu, receive }
}
function wav(name: string, seconds = 2) {
  const data = Buffer.alloc(60 + seconds * 16000)
  data.write("RIFF")
  data.writeUInt32LE(data.length - 8, 4)
  data.write("WAVEfmt ", 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(8000, 24)
  data.writeUInt32LE(16000, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write("JUNK", 36)
  data.writeUInt32LE(8, 40)
  data.write("INTERNALdata", 44)
  data.writeUInt32LE(data.length - 60, 56)
  for (let i = 60; i < data.length; i += 2) data.writeInt16LE(Math.round(12 * Math.sin(i / 8)), i)
  return { name, mimeType: "audio/wav", buffer: data }
}

test("audition returned reads, package picks without metadata, then link and undo in one edit", async ({
  page,
  signIn,
}) => {
  test.setTimeout(50000)
  await signIn(page, "editor")
  const { desk, modal, one, two, get, read, menu, receive } = await prepare(page)
  const first = wav(one.filename)
  await receive([first, wav(one.filename.replace(".wav", "_T02.wav"), 3), wav(two.filename, 1)])
  await expect(modal.getByText("Longer than the time slot")).toHaveCount(2)
  await button(modal, "Change assignment · " + first.name).click()
  await modal.getByLabel("Take notes").fill("Private recording note")
  await button(modal, "Import takes · 3").click()
  await expect(modal).toHaveCount(0)
  await expect(desk.locator(".wa-performances")).toContainText("Private recording note")
  await button(desk, "Play take").click()
  await expect(button(desk, "Pause take")).toBeVisible()
  await desk.locator(".wp-switch button").last().click()
  const players = desk.locator(".wp-player audio")
  await expect
    .poll(() => players.evaluateAll((els) => els.map((e) => (e as HTMLAudioElement).paused)))
    .toEqual([true, false])
  await button(desk, "Pause take").click()
  await button(desk, "Select take 2").click()
  await expect(button(desk, "Unselect take 2")).toBeVisible()
  await desk.locator(".take-option").last().click()
  await button(desk, "Select take 1").click()
  await expect(button(desk, "Unselect take 1")).toBeVisible()
  expect((await get()).summary.selected).toBe(2)
  expect((await read()).revision).toBe(1)
  await menu("Export selected WAVs")
  await modal.locator(".world-search input").fill("Close the door")
  const saved = page.waitForEvent("download")
  await button(modal, "Export selected WAVs · 1").click()
  const zip = await readFile(await (await saved).path())
  expect(zip.subarray(0, 2).toString()).toBe("PK")
  expect(zip.includes(two.filename)).toBe(true)
  for (const v of ["INTERNAL", "Private recording note", one.filename, "Close the door"])
    expect(zip.includes(v)).toBe(false)
  const attempts: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "recordingAudioLink") return route.continue()
    attempts.push(payload.requestId)
    if (attempts.length > 1) return route.continue()
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort("failed")
  })
  await menu("Link to script")
  await button(modal, "Link to script · 2").click()
  await expect(modal).toHaveCount(0)
  expect(attempts[0]).toBeTruthy()
  expect(attempts).toEqual([attempts[0], attempts[0]])
  const after = await read()
  expect(after.revision).toBe(2)
  expect(after.scenes[0].blocks.map((b) => b.timing?.durationMs)).toEqual([3000, 1000])
  expect(after.assets?.map((a) => a.name)).toEqual([one.filename, two.filename])
  await expect(button(desk, "Undo")).toBeVisible()
  await page.keyboard.press("Control+z")
  await expect
    .poll(async () => (await read()).scenes[0].blocks.map((b) => !!b.timing))
    .toEqual([false, false])
  expect((await get()).summary.selected).toBe(2)
})

test("assign exceptions, skip duplicates and invalid WAVs, attach and remove while preserving private notes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, modal, one, two, get, receive } = await prepare(page)
  await desk.getByLabel("Take notes").fill("First pass")
  await button(desk, "Log take").click()
  await button(desk, "Select take 1").click()
  await expect(button(desk, "Unselect take 1")).toBeVisible()
  await desk.locator(".wa-tools").getByRole("tab").last().click()
  await button(desk, "Attach").click()
  await receive([wav("local.wav")], false)
  await button(modal, "Import takes · 1").click()
  await expect(desk.locator(".wp-player")).toBeVisible()
  const first = (await get()).logs[one.readId]
  expect(first.takes).toHaveLength(1)
  expect(first.takes[0].audio?.durationMs).toBe(2000)
  expect(first.takes[0].note).toBe("First pass")
  await receive([
    wav(one.filename),
    wav("unknown.wav", 1),
    { ...wav("broken.wav"), buffer: Buffer.from("bad") },
  ])
  await expect(modal).toContainText("The same audio is already assigned")
  await expect(modal).toContainText("Invalid or unsupported WAV")
  await modal.getByRole("combobox", { name: "Assign read" }).fill("Close the door")
  await page.getByRole("option", { name: /^02 · Close the door/ }).click()
  await button(modal, "Import takes · 1").click()
  await expect(modal).toContainText("Imported · 1 / 3")
  await button(modal, "Close").first().click()
  await expect.poll(async () => (await get()).logs[two.readId].takes.length).toBe(1)
  await desk.locator(".take-option").first().click()
  await desk.locator(".wa-more").click()
  await page.getByRole("menuitem", { name: "Remove recording" }).click()
  await button(modal, "Remove recording").click()
  await expect(button(desk, "Attach")).toBeVisible()
  const result = (await get()).logs[one.readId]
  expect(result.chosen).toBe("")
  expect(result.takes[0].audio).toBeUndefined()
  expect(result.takes[0].note).toBe("First pass")
})

test("a failed preview keeps the take menu open and the clip in place", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { desk, modal, one, receive, get } = await prepare(page)
  const preview = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "recordingAudioGet" || payload.format !== "preview") return route.continue()
    preview.resolve()
    await release.promise
    await route.abort()
  })
  const more = desk.locator(".wa-more")
  const remove = page.getByRole("menuitem", { name: "Remove recording" })
  let before: number
  try {
    await receive([wav(one.filename)])
    await button(modal, "Import takes · 1").click()
    await preview.promise
    await more.click()
    await expect(remove).toBeVisible()
    before = await more.evaluate((el) => el.getBoundingClientRect().top)
  } finally {
    release.resolve()
  }
  await expect(desk.locator(".wp-error")).toContainText("Could not load this take")
  const after = await more.evaluate((el) => el.getBoundingClientRect().top)
  expect(Math.abs(after - before)).toBeLessThan(1)
  await remove.click()
  await expect(button(modal, "Remove recording")).toBeVisible()
  await page.keyboard.press("Escape")
  expect((await get()).logs[one.readId].takes[0].audio).toBeDefined()
})

test("reconcile a lost acknowledgement before continuing the next read", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { desk, modal, one, two, receive, get } = await prepare(page)
  let responses = 0
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "recordingAudioAdd" || responses++) return route.continue()
    const saved = await route.fetch()
    expect(saved.status()).toBe(200)
    await route.abort()
  })
  await receive([wav(one.filename), wav(two.filename, 1)])
  await button(modal, "Import takes · 2").click()
  await expect(modal.getByRole("alert")).toBeVisible()
  await expect(modal).toContainText("Imported · 1 / 2")
  await expect(button(modal, "Import takes · 1")).toBeEnabled()
  expect((await get()).logs[one.readId].takes).toHaveLength(1)
  await button(modal, "Import takes · 1").click()
  await expect.poll(async () => (await get()).logs[two.readId]?.takes.length).toBe(1)
  await expect(modal).toHaveCount(0)
  const final = await get()
  expect(final.logs[one.readId].takes).toHaveLength(1)
  expect(final.summary.version).toBe(3)
  await expect(desk.locator(".wa-tools")).toContainText("2/2")
})

test("switching editors restores the audition pair without logging, selecting or playing a take", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, modal, one, get, receive } = await prepare(page)
  await receive([
    wav(one.filename),
    wav(one.filename.replace(".wav", "_T02.wav"), 3),
    wav(one.filename.replace(".wav", "_T03.wav"), 1),
  ])
  await button(modal, "Import takes · 3").click()
  const take = (index: number) => button(desk, "Audition take " + index)
  await take(2).click()
  await button(desk, "Compare with").click()
  await page.getByRole("menuitem", { name: "Take 03", exact: true }).click()
  const before = await get()
  const verify = async () => {
    await expect(take(2)).toHaveAttribute("aria-pressed", "true")
    await expect(take(3)).toHaveText("B")
    await expect(desk.locator(".wp-player audio")).toHaveCount(2)
    expect(
      await desk
        .locator(".wp-player audio")
        .evaluateAll((els) => els.every((e) => (e as HTMLAudioElement).paused)),
    ).toBe(true)
  }
  await verify()
  await button(page, "File").click()
  const expand = "Switch to paged script"
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  await expect(page.locator(".pg-studio")).toBeVisible()
  await verify()
  await button(desk, "Compare with").click()
  await page.getByRole("menuitem", { name: "No comparison" }).click()
  await expect(desk.locator(".wp-player audio")).toHaveCount(1)
  await button(page.locator(".rec-header"), "Close").click()
  const compact = "Switch to full editor"
  await button(page.locator(".pg-head"), compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Recording", exact: true }).click()
  await expect(take(2)).toHaveAttribute("aria-pressed", "true")
  await expect(desk.locator(".wp-player audio")).toHaveCount(1)
  const after = await get()
  expect(after.currentRevision).toBe(3)
  expect(after.logs).toEqual(before.logs)
  expect(after.summary).toEqual(before.summary)
})
