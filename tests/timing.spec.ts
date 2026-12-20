import { readFile } from "node:fs/promises"
import { expect, type Page, type Locator } from "@playwright/test"
import { wave } from "./wave"
import { example } from "../src/example"
import type { Asset, Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1540, height: 1010 },
})

async function invoke<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}
const timing = (page: Page) => page.getByRole("tab", { name: "Timing", exact: true })
async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await timing(page).click()
  await expect(page.locator(".tc-monitor")).toContainText("Fog swallows")
  return saved
}

async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_TIMING_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/timing-" + name + ".png", animations: "disabled" })
}
async function numeric(input: Locator, value: number) {
  await input.fill(String(value))
  await input.press("Tab")
}
test("time an interruption, bind a sound, check playback and reopen the saved cues", async ({
  page,
  signIn,
}) => {
  test.setTimeout(60000)
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  const clip = await invoke<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", {
    base64: wave(),
    mime: "audio/wav",
  })
  const project = example()
  project.assets = [{ ...clip, id: "audition", description: "", name: "Signal.wav" }]
  const saved = await enter(page, project)
  await expect(page.locator(".tc-in-head")).toContainText("Cue 01")
  await shot(page, "base")
  await button(page, "Cue 3 · Eli Ward").click()
  const inspector = page.locator(".tc-inspector")
  const duration = inspector.getByRole("textbox", { name: "Duration (ms)", exact: true })
  await numeric(duration, 4200)
  await numeric(inspector.getByRole("textbox", { name: "Gap before (ms)", exact: true }), -550)
  await expect(page.locator(".tc-monitor")).toContainText("North Point")
  await expect(page.locator(".tc-monitor")).toContainText("needle trembles")
  await inspector.getByRole("combobox").fill("Signal")
  await page.getByRole("option", { name: "Signal.wav" }).click()
  await expect(inspector.getByRole("button", { name: /^Fit to audio/ })).toBeEnabled()
  await expect(inspector.locator(".tim-audio-wave path").last()).toHaveAttribute("d", /.{256}/)
  await numeric(inspector.getByRole("textbox", { name: "Start offset (ms)" }), 500)
  await expect(button(inspector, "Fit to audio 00:02.500")).toContainText("00:02.500")
  await button(inspector, "Fit to audio 00:02.500").click()
  await expect(duration).toHaveValue("2500")
  await shot(page, "audio")
  const bar = page.locator(".tc-transport")
  const before = await bar.locator("time").first().innerText()
  await button(bar, "Play").click()
  await expect(bar.locator("time").first()).not.toHaveText(before)
  await button(bar, "Pause").click()
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const loaded = await invoke(page, "get", { id: saved.id })
  expect(loaded.scenes[0].blocks[2].timing).toEqual({
    durationMs: 2500,
    gapMs: -550,
    audioId: "audition",
    offsetMs: 500,
  })
  await page.reload()
  await button(page, project.title).click()
  await timing(page).click()
  await button(page, "Cue 3 · Eli Ward").click()
  await expect(duration).toHaveValue("2500")
  await expect(inspector.getByRole("combobox")).toHaveValue("Signal.wav")
  await button(inspector, "Show in script").click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await button(page, "More actions 3").click()
  await page.getByRole("menuitem", { name: "Scene timing", exact: true }).click()
  await expect(page.locator(".tc-in-head")).toContainText("Cue 03")
  const position = await bar.locator("time").first().innerText()
  await button(bar, "Go to time · " + position).click()
  const jump = page.getByRole("dialog", { name: "Go to time" })
  await jump.getByRole("textbox").fill("99:99")
  await expect(button(jump, "Go to time")).toBeDisabled()
  await jump.getByRole("textbox").fill("12.125")
  await button(jump, "Go to time").click()
  await expect(bar.locator("time").first()).toHaveText("00:12.125")
  await expect(page.locator(".tc-monitor")).toContainText("North Point")
  await expect(page.locator(".tc-monitor")).not.toContainText("needle trembles")
})
test("export only spoken words with source timecodes and block an incomplete translation", async ({
  page,
  signIn,
}) => {
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  const script = example(),
    scene = script.scenes[0]
  for (const b of scene.blocks) b.timing = { durationMs: 2000 }
  scene.blocks[2].meta = { translations: { fr: { text: "Vous nous voyez ?", status: "review" } } }
  await enter(page, script)
  await button(page, "Export subtitles").click()
  const modal = page.getByRole("dialog").last()
  await modal.getByText("Include speaker names").click()
  const waiting = page.waitForEvent("download")
  await button(modal, "Export").click()
  const output = await waiting
  expect(output.suggestedFilename()).toMatch(/\.vtt$/)
  const vtt = await readFile(await output.path(), "utf8")
  expect(vtt).toContain("WEBVTT\n\n00:00:04.000 --> 00:00:06.000\nEli Ward: North Point")
  expect(vtt).not.toContain("Fog swallows")
  expect(vtt).not.toContain("Vous")
  await button(page, "Subtitle language · Original text").click()
  await page.getByRole("menuitem", { name: "fr", exact: true }).click()
  await button(page, "Cue 3 · Eli Ward").click()
  await expect(page.locator(".tc-monitor")).toContainText("Vous nous voyez")
  await button(page, "Export subtitles").click()
  await expect(button(modal, "Export")).toBeDisabled()
  await expect(modal.getByRole("alert")).toContainText("Translate every spoken line")
  await button(modal, "Cancel").click()
  await page.setViewportSize({ width: 390, height: 745 })
  const inspector = page.getByRole("radio", { name: "Inspector", exact: true })
  await inspector.click()
  await expect(inspector).toBeChecked()
  await expect(page.locator(".tc-inspector")).toBeVisible()
  await shot(page, "small")
})
test("readthrough exports multi-scene SubRip without omitted scenes or their time", async ({
  page,
  signIn,
}) => {
  page.setDefaultTimeout(7500)
  await signIn(page, "editor")
  const story = example()
  story.scenes[1].omitted = true
  story.scenes[1].productionNumber = "X2"
  for (const s of story.scenes) for (const b of s.blocks) b.timing = { durationMs: 1000 }
  story.scenes[1].blocks[0].text = "Omitted words"
  await enter(page, story)
  await button(page, "View").click()
  await page.getByRole("menuitem", { name: "Read", exact: true }).click()
  await button(page.locator(".read-bar"), "Export").click()
  await page.getByRole("menuitem", { name: "Export subtitles", exact: true }).click()
  const form = page.getByRole("dialog", { name: "Export subtitles" })
  await form.getByRole("button", { name: /File format/ }).click()
  await page.getByRole("option", { name: "SubRip (.srt)" }).click()
  const waiting = page.waitForEvent("download")
  await button(form, "Export").click()
  const file = await waiting
  expect(file.suggestedFilename()).toMatch(/\.srt$/)
  const content = await readFile(await file.path(), "utf8")
  expect(content).toContain("1\r\n00:00:02,000 --> 00:00:03,000")
  expect(content).toContain("4\r\n00:00:10,000 --> 00:00:11,000")
  expect(content).not.toContain("Omitted words")
  expect(content).not.toContain("Fog swallows")
  await expect(page.locator(".read-bar")).toBeVisible()
})

test("a missing playback decoder still allows trimming a measured WAV without reloading the file", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await page.evaluate(() => {
    window.Audio = class extends Audio {
      override set src(_url: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("error")))
      }
    }
  })
  const file = await invoke<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", {
    base64: wave(),
    mime: "audio/wav",
  })
  const project = example()
  project.assets = [{ ...file, id: "take", description: "", name: "Guide.wav" }]
  project.scenes[0].blocks[2].timing = { audioId: "take", offsetMs: 200, durationMs: 4250 }
  const reads: unknown[] = []
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/call")) return
    const data = request.postDataJSON()
    if (data?.action === "getAsset" && data.payload.hash === file.hash) reads.push(data.payload)
  })
  const saved = await enter(page, project)
  await button(page, "Cue 3 · Eli Ward").click()
  const inspector = page.locator(".tc-inspector")
  const fit = inspector.getByRole("button", { name: /^Fit to audio/ })
  await expect(inspector.getByRole("alert")).toContainText("Could not play an audio clip")
  await expect(button(inspector, "Play audio clip")).toBeDisabled()
  await expect(inspector.locator(".tim-audio-wave path").last()).toHaveAttribute("d", /.{256}/)
  await expect(fit).toContainText("00:02.800")
  await numeric(inspector.getByRole("textbox", { name: "Start offset (ms)" }), 750)
  await expect(fit).toHaveAccessibleName("Fit to audio 00:02.250")
  await expect(fit).toContainText("00:02.250")
  await fit.click()
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const loaded = await invoke(page, "get", { id: saved.id })
  expect(loaded.scenes[0].blocks[2].timing).toEqual({ audioId: "take", offsetMs: 750, durationMs: 2250 })
  expect(reads).toEqual([{ hash: file.hash, waveform: true }])
})

test("the selected timing cue stays visible as the transport resizes", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await enter(page, example())
  const cue = button(page, "Cue 3 · Eli Ward")
  await cue.click()
  await expect(cue).toHaveAttribute("aria-current", "true")
  await expect(cue).toBeInViewport({ ratio: 0.99 })
  await page.setViewportSize({ width: 1024, height: 760 })
  await expect(cue).toBeInViewport({ ratio: 0.99 })
  await button(page, "Cue 5 · Mara Vale").click()
  const next = page.locator('.tc-select[aria-current="true"]')
  await expect(next).toHaveAccessibleName("Cue 5 · Mara Vale")
  await page.setViewportSize({ width: 1024, height: 680 })
  await expect(next).toBeInViewport({ ratio: 0.99 })
  await expect(page.locator(".tc-row").filter({ has: next })).toBeInViewport({ ratio: 0.99 })
})

test("cue descriptions follow the script through filtering and distinguish reading warnings", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const blocks = project.scenes[0].blocks
  for (const block of blocks) block.timing = { durationMs: 4000 }
  const prefix = "Fog swallows " + "x".repeat(236)
  blocks[0].text = prefix + "\u{1F30A} At sea."
  const line = blocks[2]
  line.text = "North Point — 漂流. Can you see us now?"
  line.timing = { durationMs: 500 }
  await enter(page, project)
  const cue = button(page, "Cue 3 · Eli Ward")
  const warnings = button(page, "Timing warnings · 1")
  const first = page.locator('.tt-clip[aria-posinset="1"]')
  await expect(first).toHaveAccessibleName(new RegExp(prefix + "…"))
  await expect(button(page, "Cue 1 · Action")).toHaveAccessibleDescription("00:00.000 " + blocks[0].text)
  await expect(cue).toHaveAccessibleDescription("00:08.000 Above reading speed limit " + line.text)
  await warnings.press("Enter")
  await expect(warnings).toHaveAttribute("aria-pressed", "true")
  await expect(page.locator(".tc-rows button")).toHaveCount(1)
  await expect(cue).toHaveAccessibleDescription("00:08.000 Above reading speed limit " + line.text)
  await cue.press("Enter")
  await expect(cue).toHaveAttribute("aria-current", "true")
  await expect(page.locator(".tc-in-head")).toContainText("Cue 03")
  await warnings.click()
  const list = page.locator(".tc-rows")
  await expect(list.locator(".tc-row")).toHaveCount(blocks.length)
  const row = list.locator(".tc-row").filter({ has: cue })
  // Aim at the time and the words themselves, outside the speaker label.
  const clickAt = async (target: Locator) => {
    await target.scrollIntoViewIfNeeded()
    const box = (await target.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await clickAt(list.locator(".tc-row time").first())
  await expect(page.locator(".tc-in-head")).toContainText("Cue 01")
  await clickAt(row.getByText(line.text))
  await expect(cue).toHaveAttribute("aria-current", "true")
  const option = page.locator('.tt-clip[aria-selected="true"]')
  await expect(option).toHaveAccessibleName(/Cue 3 .*Eli Ward/)
  await expect(option).toHaveAccessibleDescription(/00:08\.000 .* 00:08\.500/)
  const duration = page.getByRole("textbox", { name: "Duration (ms)", exact: true })
  await numeric(duration, 4000)
  await expect(button(page, "Timing warnings · 0")).toBeVisible()
  await expect(cue).toHaveAccessibleDescription("00:08.000 " + line.text)
  await expect(option).toHaveAccessibleDescription("00:08.000 – 00:12.000")
  await expect(option).toHaveAccessibleName("Cue 3 00:04.000 " + line.text + " · Eli Ward")
})

test("paged timing searches a large audio catalog, trims a late cue and reopens its waveform", async ({
  page,
  signIn,
}) => {
  test.setTimeout(80000)
  await signIn(page, "editor")
  const clip = await invoke<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", {
    base64: wave(), mime: "audio/wav",
  })
  const project = example()
  const scene = project.scenes[0]
  project.assets = Array.from({ length: 4096 }, (_, index) => ({
    ...clip, id: "audio-" + index, name: "Harbour " + index + ".wav", description: "",
  }))
  for (let i = scene.blocks.length; i < 128; i++) {
    scene.blocks.push({
      id: "extra-" + i, kind: "dialogue", speaker: "eli",
      text: "Stand by " + i + " — " + ["光", "الساحل", "Fußweg", "e\u0301"][i % 4].repeat(i % 23 + 1),
    })
  }
  const { id } = await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const open = () => button(page, "Scene timing").click()
  const modal = page.getByRole("dialog", { name: "Scene timing", exact: true })
  const reads: string[] = []
  const clocks: number[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    reads.push(action)
    if (action === "sceneTiming") clocks.push(payload.project.assets?.length ?? 0)
  })
  await open()
  await modal.getByLabel("Find a cue or speaker").fill("Stand by 127")
  await button(modal, "Cue 128 · Eli Ward").click()
  await button(modal, "Audio clip").click()
  const picker = page.getByRole("dialog", { name: "Audio clip", exact: true })
  await expect(button(picker, "Harbour 0.wav")).toBeVisible()
  await expect(button(picker, "Harbour 4095.wav")).toHaveCount(0)
  await picker.getByLabel("Find files or uses").fill("Harbour 4095")
  await button(picker, "Harbour 4095.wav").click()
  await expect(button(modal, "Audio clip · Harbour 4095.wav")).toBeVisible()
  await button(modal, "Undo").click()
  await expect(button(modal, "Audio clip")).toBeVisible()
  await button(modal, "Redo").click()
  await expect(button(modal, "Audio clip · Harbour 4095.wav")).toBeVisible()
  await numeric(modal.getByRole("textbox", { name: "Start offset (ms)", exact: true }), 750)
  await button(modal, "Fit to audio 00:02.250").click()
  await expect(modal.getByRole("textbox", { name: "Duration (ms)", exact: true })).toHaveValue("2250")
  await button(modal, "Save").click()
  await expect(modal).toHaveCount(0)
  const { scene: updated } = await invoke<{ scene: typeof scene }>(page, "scriptScene", {
    id, sceneId: scene.id, revision: 2, position: 0,
  })
  expect(updated.blocks[127].timing).toEqual({ audioId: "audio-4095", offsetMs: 750, durationMs: 2250 })
  expect(updated.blocks[127].text).toBe(scene.blocks[127].text)
  await open()
  await expect(button(modal, "Cue 128 · Eli Ward")).toHaveAttribute("aria-current", "true")
  await expect(modal.locator(".tim-audio-wave path").last()).toHaveAttribute("d", /.{256}/)
  expect(reads).toContain("scriptAssets")
  expect(reads.filter((a) => ["scriptMediaPage", "get", "save", "putAsset", "compactScript"].includes(a))).toEqual([])
  expect(Math.max(...clocks)).toBe(1)
})

for (const paged of [false, true]) {
  test((paged ? "paged" : "full") + " timing keeps the active inspector across scenes in a narrow window", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    const project = example()
    if (paged) {
      await invoke(page, "createPagedScript", { project })
      await button(page, "Refresh projects").click()
      await button(page, project.title).click()
      await button(page, "Scene timing").click()
    } else await enter(page, project)
    const panel = page.locator(".tc")
    await expect(panel.locator(".tc-main")).toBeVisible()
    await page.setViewportSize({ width: 390, height: 740 })
    const inspector = panel.getByRole("radio", { name: "Inspector", exact: true })
    await inspector.click()
    const duration = panel.getByRole("textbox", { name: "Duration (ms)", exact: true })
    await expect(duration).toBeVisible()
    const nav = paged ? page.locator(".pg-timing-scenes") : panel.locator(".tc-nav")
    await expect(button(nav, "Previous scene")).toBeDisabled()
    await button(nav, "Next scene").press("Enter")
    await expect(button(nav, "Previous scene")).toBeEnabled()
    await expect(inspector).toBeChecked()
    await expect(duration).toBeVisible()
    await button(nav, "Previous scene").press("Enter")
    await expect(button(nav, "Previous scene")).toBeDisabled()
    await expect(inspector).toBeChecked()
    await expect(duration).toBeVisible()
  })
}

for (const paged of [false, true]) {
  test((paged ? "paged" : "full") + " timing previews namesakes across pages without changing the cue", async ({
    page, signIn, browserName,
  }) => {
    await signIn(page, "editor")
    const project = example()
    const scene = project.scenes[0]
    scene.blocks[0].timing = { durationMs: 1325, gapMs: 150 }
    const original = await invoke<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
    const alternate = Buffer.from(wave(), "base64")
    for (let i = 0; i < 24000; i++) {
      alternate.writeInt16LE(Math.round(600 * Math.sin(882 * Math.PI * i / 8000)), 44 + i * 2)
    }
    const other = await invoke<Asset>(page, "putAsset", { base64: alternate.toString("base64"), mime: "audio/wav" })
    expect(other.hash).not.toBe(original.hash)
    const name = "Signal 127.wav"
    project.assets = Array.from({ length: 42 }, (_, i) => ({
      ...(i === 41 ? other : original), id: "take-" + i, name: i === 0 || i === 41 ? name : "Wild " + i + ".wav",
      description: i === 41 ? "Alternate wording in the booth" : "Rehearsal " + i,
    }))
    let id: string
    if (paged) {
      id = (await invoke(page, "createPagedScript", { project })).id
      await button(page, "Refresh projects").click()
      await button(page, project.title).click()
      await button(page, "Scene timing").click()
    } else {
      id = (await enter(page, project)).id
    }
    const downloads: string[] = []
    const saves: string[] = []
    page.on("request", (req) => {
      if (!req.url().endsWith("/api/call")) return
      const { action, payload } = req.postDataJSON()
      if (action === "getAsset") downloads.push(payload.hash)
      if (action.startsWith("save")) saves.push(action)
    })
    const inspector = page.locator(".tc-inspector")
    const modal = page.getByRole("dialog", { name: "Scene timing", exact: true })
    const picker = page.getByRole("dialog", { name: "Audio clip", exact: true })
    const open = button(inspector, paged ? "Audio clip" : "Browse and preview audio")
    if (!paged) {
      const field = inspector.getByRole("combobox")
      await field.fill("Signal 127")
      await expect(page.getByRole("option", { name: name + " · #1 Rehearsal 0", exact: true })).toContainText("Rehearsal 0")
      await expect(page.getByRole("option", { name: name + " · #42 Alternate wording in the booth", exact: true })).toContainText("Alternate wording")
      await field.press("Escape")
    }
    await open.click()
    const query = picker.getByLabel("Find files or uses")
    const first = button(picker, name + " · #1")
    const last = button(picker, name + " · #42")
    await expect(first).toHaveAccessibleDescription("Rehearsal 0")
    await expect(last).toHaveCount(0)
    await button(picker, "Next page of matches").click()
    await expect(last).toHaveAccessibleDescription("Alternate wording in the booth")
    await query.fill("Signal")
    await expect(first).toBeVisible()
    await expect(last).toBeVisible()
    expect(downloads).toEqual([])
    const preview = picker.locator(".tim-clip-preview")
    await button(picker, "Preview audio · " + name + " · #1").press("Enter")
    await expect(preview).toBeFocused()
    const wavePath = preview.locator(".tim-audio-wave path").last()
    await expect(wavePath).toHaveAttribute("d", /.{256}/)
    const peaks = await wavePath.getAttribute("d")
    await expect(preview.getByRole("textbox")).toHaveCount(0)
    await expect(preview.locator("time")).toContainText("00:03.000")
    expect(downloads).toEqual([original.hash])
    if (browserName === "chromium") {
      await button(preview, "Play audio clip").click()
      await expect(button(preview, "Pause")).toBeVisible()
    }
    await button(picker, "Preview audio · " + name + " · #42").click()
    await expect(preview).toContainText("Alternate wording")
    await expect(wavePath).toHaveAttribute("d", /.{256}/)
    expect(await wavePath.getAttribute("d")).not.toEqual(peaks)
    await expect(button(preview, "Play audio clip")).toBeVisible()
    expect(downloads).toEqual([original.hash, other.hash])
    await page.keyboard.press("Escape")
    await expect(picker).toHaveCount(0)
    await expect(open).toBeVisible()
    await expect(inspector.locator(".tim-audio-wave")).toHaveCount(0)
    if (paged) await expect(button(modal, "Undo")).toBeDisabled()
    expect(saves).toEqual([])
    await open.click()
    await query.fill("booth")
    await button(picker, "Preview audio · " + name + " · #42").click()
    await expect(wavePath).toHaveAttribute("d", /.{256}/)
    await button(preview, "Use this clip").click()
    await expect(picker).toHaveCount(0)
    await expect(inspector.locator(".tim-audio-wave path").last()).toHaveAttribute("d", /.{256}/)
    const reopen = button(inspector, paged ? "Audio clip · " + name : "Browse and preview audio")
    await reopen.click()
    await expect(last).toHaveAttribute("aria-current", "true")
    await expect(last).toBeInViewport()
    await expect(first).toHaveCount(0)
    await last.click()
    await expect(picker).toHaveCount(0)
    let updated
    if (paged) {
      await button(modal, "Undo").click()
      await expect(open).toBeVisible()
      await button(modal, "Redo").click()
      await button(modal, "Save").click()
      await expect(modal).toHaveCount(0)
      updated = (await invoke<{ scene: typeof scene }>(page, "scriptScene", {
        id, sceneId: scene.id, revision: 2, position: 0,
      })).scene
    } else {
      await expect(page.locator(".save-state")).toHaveText("Saved")
      const saved = await invoke(page, "get", { id })
      expect(saved.revision).toBe(2)
      expect(saved.assets).toEqual(project.assets)
      updated = saved.scenes[0]
    }
    expect(updated.blocks[0].timing).toEqual({ durationMs: 1325, gapMs: 150, audioId: "take-41" })
    expect(saves).toEqual([paged ? "saveScriptTiming" : "saveScenes"])
  })
}

test("timing and subtitles submit only the requested cues, recording references and language", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const file = await invoke<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  project.assets = Array.from({ length: 4096 }, (_, index) => ({
    ...file, id: "audio-" + index, name: "Signal " + index + ".wav", description: "Unused take " + index,
  }))
  const scene = project.scenes[0]
  scene.blocks[2].timing = { audioId: "audio-4095", offsetMs: 125, durationMs: 4000, gapMs: -400 }
  scene.notes = "Keep this note local"
  project.characters[0].description = "Private cast details"
  for (const [i, block] of scene.blocks.entries()) {
    if (block.kind === "dialogue") block.meta = {
      direction: "Do not send",
      translations: {
        [i === 4 ? "FR" : "fr"]: { text: "Version française " + i, status: "final" },
        de: { text: "Andere Fassung " + i, status: "draft" },
      },
    }
  }
  const requests: { action: string; project: Project; locale: string; bytes: number }[] = []
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/call")) return
    const { action, payload } = request.postDataJSON()
    if (action === "sceneTiming" || action === "subtitles") {
      requests.push({ action, project: payload.project, locale: payload.locale, bytes: request.postDataBuffer()!.length })
    }
  })
  const saved = await enter(page, project)
  const expectedClock = await invoke(page, "sceneTiming", { project: saved, sceneId: scene.id, locale: "fr" })
  const expectedFile = await invoke<string>(page, "subtitles", {
    project: saved, sceneIds: [scene.id], locale: "fr", speakers: true, format: "vtt",
  })
  const translated = page.waitForResponse((response) =>
    response.url().endsWith("/api/call") &&
    response.request().postDataJSON().action === "sceneTiming" &&
    response.request().postDataJSON().payload.locale === "fr",
  )
  await button(page, "Subtitle language · Original text").click()
  await page.getByRole("menuitem", { name: "fr", exact: true }).click()
  expect(await (await translated).json()).toEqual(expectedClock)
  await button(page, "Export subtitles").click()
  const form = page.getByRole("dialog", { name: "Export subtitles" })
  await form.getByText("Include speaker names").click()
  const fileEvent = page.waitForEvent("download")
  await button(form, "Export").click()
  const output = await readFile(await (await fileEvent).path(), "utf8")
  expect(output).toEqual(expectedFile)
  expect(output).toContain("Version française 2")
  expect(output).toContain("Version française 4")
  expect(requests.map((r) => r.action)).toEqual(["sceneTiming", "sceneTiming", "subtitles"])
  for (const request of requests) {
    const data = request.project
    expect(request.bytes).toBeLessThan(16000)
    expect(data.id).toBe(saved.id)
    expect(data.scenes.map((s) => s.id)).toEqual([scene.id])
    expect(data.assets?.map((a) => a.id)).toEqual(["audio-4095"])
    expect(data.scenes[0].blocks[2].timing).toEqual(scene.blocks[2].timing)
    expect(JSON.stringify(data)).not.toMatch(/Keep this note local|Unused take|Private cast details|Do not send|Andere Fassung/)
    if (!request.locale) expect(JSON.stringify(data)).not.toContain("Version française")
  }
  const after = await invoke(page, "get", { id: saved.id })
  expect(after).toEqual(saved)
})

test("paged timing keeps a regional subtitle track across different tag spellings", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  for (const [index, scene] of project.scenes.slice(0, 2).entries()) {
    for (const [i, block] of scene.blocks.entries()) {
      if (block.kind !== "dialogue") continue
      block.meta = {
        translations: {
          [index || i === 4 ? "PT-br" : "pt-BR"]: { text: `Maré ${index}-${i}`, status: "final" },
          "pt-PT": { text: "Outra versão", status: "draft" },
        },
      }
    }
  }
  const { id } = await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page, "Scene timing").click()
  await button(page, "Subtitle language · Original text").click()
  await page.getByRole("menuitem", { name: "pt-BR", exact: true }).click()
  await expect(page.locator(".tc-rows")).toContainText("Maré 0-4")
  await button(page, "Export subtitles").click()
  const form = page.getByRole("dialog", { name: "Export subtitles", exact: true })
  const waiting = page.waitForEvent("download")
  await button(form, "Export").click()
  const file = await readFile(await (await waiting).path(), "utf8")
  expect(file).toContain("Maré 0-2")
  expect(file).toContain("Maré 0-4")
  expect(file).not.toContain("Outra versão")
  await button(page.locator(".pg-timing-scenes"), "Next scene").click()
  await expect(button(page, "Subtitle language · PT-br")).toBeVisible()
  await expect(page.locator(".tc-rows")).toContainText("Maré 1-")
  await button(page.locator(".pg-timing-scenes"), "Previous scene").click()
  await expect(button(page, "Subtitle language · pt-BR")).toBeVisible()
  const { scene } = await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
    id, sceneId: project.scenes[0].id, revision: 1, position: 0,
  })
  expect(scene.blocks[4].meta?.translations).toEqual(project.scenes[0].blocks[4].meta?.translations)
})
