import { readFile } from "node:fs/promises"
import { expect, type Page, type Locator, type Request } from "@playwright/test"
import { wave } from "./wave"
import { example } from "../src/example"
import { makeBlock, makeScene, type Asset, type Project } from "../src/model"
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

test("full timing and storyboard choose dubbed audio independently of subtitles", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await page.evaluate(() => {
    window.Audio = class extends Audio {
      override async play() {
        this.muted = true
        // Loading can take several frames. Compare both clocks at the instant playback starts.
        const clock = document.querySelector(".tc-position time")!.textContent!
        const position = Number(clock.split(":")[1]) * 1000
        const start = Math.round(position - this.currentTime * 1000)
        const duration = Math.round(this.duration * 1000)
        await super.play()
        const log = JSON.parse(sessionStorage.getItem("timing-audio") ?? "[]")
        log.push([duration, start])
        sessionStorage.setItem("timing-audio", JSON.stringify(log))
      }
      override pause() {
        if (this.played.length || !this.paused) sessionStorage.setItem("timing-stopped", "yes")
        super.pause()
      }
    }
  })
  const played = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("timing-audio") ?? "[]"))
  const asset = async (id: string, base64: string) => ({
    ...(await invoke<Asset>(page, "putAsset", { base64, mime: "audio/wav" })),
    id,
    name: id + ".wav",
    description: "",
  })
  const project = example()
  // The same samples at 12 kHz give the dub a distinct hash and a two-second duration.
  const dub = Buffer.from(wave(), "base64")
  dub.writeUInt32LE(12000, 24)
  dub.writeUInt32LE(24000, 28)
  project.assets = [await asset("source", wave()), await asset("dub", dub.toString("base64"))]
  const { blocks } = project.scenes[0]
  for (const block of blocks) block.timing = { durationMs: 500 }
  blocks[2].timing = { audioId: "source", offsetMs: 750, durationMs: 3000 }
  blocks[2].meta = {
    translations: { fr: { text: "Vous nous voyez ?", status: "final" } },
    voiceTracks: { fr: { voice: "recorded", audioId: "dub" } },
  }
  blocks[4].timing = { audioId: "source", durationMs: 1500 }
  blocks[4].meta = { translations: { fr: { text: "C'est toi ?", status: "final" } } }
  blocks[5].timing = { audioId: "source", offsetMs: 300, durationMs: 2000 }
  const saved = await enter(page, project)
  const bar = page.locator(".tc-transport")
  const position = bar.locator(".tc-position time")
  const choose = async (label: RegExp, name: string) => {
    await page.locator(".tc-head").getByRole("button", { name: label }).click()
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  await choose(/^Subtitle language/, "fr")
  await button(page, "Cue 3 · Eli Ward").click()
  await expect(page.locator(".tc-monitor")).toContainText("Vous nous voyez")
  await button(bar, "Play").click()
  // The dialogue starts at 1 s with a 750 ms source offset.
  await expect.poll(played).toEqual([[3000, 250]])
  await expect(position).not.toHaveText("00:01.000")
  const before = await position.innerText()
  await choose(/^Audio language/, "fr")
  await expect(button(bar, "Play")).toBeEnabled()
  const paused = await position.innerText()
  expect(Number(paused.slice(3))).toBeGreaterThanOrEqual(Number(before.slice(3)))
  expect(await page.evaluate(() => sessionStorage.getItem("timing-stopped"))).toBe("yes")
  await expect(button(page, "Subtitle language · fr")).toBeVisible()
  await choose(/^Subtitle language/, "Original text")
  await expect(page.locator(".tc-monitor")).toContainText("North Point")
  await expect(position).toHaveText(paused)
  await shot(page, "dub")
  await button(page, "Cue 3 · Eli Ward").click()
  await button(bar, "Play").click()
  await expect.poll(played).toEqual([[3000, 250], [2000, 1000]])
  await button(bar, "Pause").click()

  // An independent source preview must also stop if the language changes.
  const inspector = page.locator(".tc-inspector")
  await page.evaluate(() => sessionStorage.removeItem("timing-stopped"))
  await button(inspector, "Play audio clip").click()
  await expect(button(inspector, "Pause")).toBeVisible()
  await choose(/^Audio language/, "Original audio")
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("timing-stopped")), { timeout: 1500 }).toBe("yes")
  await expect(button(inspector, "Play audio clip")).toBeVisible()
  await choose(/^Audio language/, "fr")
  await button(page.locator(".tc-head"), "Storyboard").click()
  await expect(page.locator(".sb")).toBeVisible()
  await shot(page, "dub-board")
  await choose(/^Audio language/, "Original audio")
  await choose(/^Audio language/, "fr")
  await button(bar, "Rewind").click()
  await button(bar, "Play").click()
  // No source voice at 4.5 s for the undubbed line. The action at 6 s keeps its 300 ms trim.
  await expect.poll(played, { timeout: 12000 }).toEqual([
    [3000, 250],
    [2000, 1000],
    [3000, expect.any(Number)],
    [2000, 1000],
    [3000, 5700],
  ])
  await button(bar, "Pause").click()
  expect(await invoke(page, "get", { id: saved.id })).toEqual(saved)
})

test("full timing retries a dub check and fits only the shared cue duration", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const asset = async (id: string, base64: string) => ({
    ...(await invoke<Asset>(page, "putAsset", { base64, mime: "audio/wav" })),
    id,
    name: id + ".wav",
    description: "",
  })
  const project = example()
  // The source is two seconds long. Only the French take should measure three seconds.
  const source = Buffer.from(wave(), "base64")
  source.writeUInt32LE(12000, 24)
  source.writeUInt32LE(24000, 28)
  const dub = await asset("French", wave())
  project.assets = [await asset("Source", source.toString("base64")), dub]
  const line = project.scenes[0].blocks[2]
  line.timing = { gapMs: 120, durationMs: 4600, audioId: "Source", offsetMs: 750 }
  line.meta = {
    voice: "recorded",
    translations: { fr: { text: "Vous nous voyez ?", status: "final" } },
    voiceTracks: { fr: { voice: "recorded", audioId: dub.id } },
  }
  const saved = await enter(page, project)
  const read = () => invoke(page, "get", { id: saved.id })
  const inspector = page.locator(".tc-inspector")
  const duration = inspector.getByRole("textbox", { name: "Duration (ms)", exact: true })
  const offset = inspector.getByRole("textbox", { name: "Start offset (ms)" })
  const menu = page.locator(".tc-head").getByRole("button", { name: /^Audio language/ })
  const fit = button(inspector, "Fit cue to dub 00:03.000")
  let attempts = 0
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "getAsset" && payload.hash === dub.hash && payload.waveform && ++attempts === 1)
      return route.fulfill({ status: 503, json: { code: "storage" } })
    await route.continue()
  })
  await menu.click()
  await page.getByRole("menuitem", { name: "fr", exact: true }).click()
  await button(page, "Cue 3 · Eli Ward").click()
  await expect(duration).toHaveValue("4600")
  await button(inspector, "Check dub").click()
  await expect(inspector.getByRole("alert")).toContainText("Media unavailable")
  await expect(offset).toHaveCount(0)
  await expect(fit).toHaveCount(0)
  await button(inspector, "Try again").press("Enter")
  await expect(inspector.locator(".tim-audio-wave path").last()).toHaveAttribute("d", /.{256}/)
  await expect(inspector.locator(".tim-audio-controls time")).toHaveText("00:00.000 / 00:03.000")
  await expect(inspector.locator(".tim-audio-trim")).toHaveCount(0)
  await expect(inspector).toContainText("Silence after dub")
  await expect(inspector).toContainText("00:01.600")
  await expect(fit).toBeEnabled()
  expect(attempts).toBe(2)
  expect(await read()).toEqual(saved)
  await fit.scrollIntoViewIfNeeded()
  await expect(inspector.getByText("Silence after dub")).toBeInViewport()
  await expect(fit).toBeInViewport()
  await shot(page, "check-dub")
  await fit.click()
  await expect(duration).toHaveValue("3000")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const updated = await read()
  await expect(inspector).toContainText("The take fits the cue exactly.")
  expect(attempts).toBe(2)
  expect(updated.revision).toBe(saved.revision + 1)
  const expected = structuredClone(saved.scenes)
  expected[0].blocks[2].timing!.durationMs = 3000
  expect(updated.scenes).toEqual(expected)

  await button(inspector, "Original audio").click()
  await expect(menu).toHaveAccessibleName(/^Audio language · fr/)
  await expect(inspector.getByRole("combobox")).toHaveValue("Source.wav")
  await expect(offset).toHaveValue("750")
  await expect(button(inspector, "Fit to audio 00:01.250")).toBeEnabled()
  await page.reload()
  await button(page, project.title).click()
  await timing(page).click()
  await button(page, "Cue 3 · Eli Ward").click()
  await expect(duration).toHaveValue("3000")
  await expect(offset).toHaveValue("750")
  expect(await read()).toEqual(updated)
})

test("Czech inspector plays the whole dub past the cue and cancels without changing the script", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  const file = await invoke<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  project.assets = [{ ...file, id: "dub", name: "Dabing.wav", description: "" }]
  const line = project.scenes[0].blocks[2]
  line.timing = { durationMs: 1250 }
  line.meta = {
    translations: { "fr-CA": { status: "final", text: "Vous nous voyez ?" } },
    voiceTracks: { "fr-ca": { voice: "recorded", audioId: "dub" } },
  }
  const saved = await invoke(page, "save", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await page.evaluate(() => {
    window.Audio = class extends Audio {
      constructor() {
        super()
        this.muted = true
      }
    }
  })
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Časování", exact: true }).click()
  await button(page, "Úsek 3 · Eli Ward").click()
  await button(page, "Jazyk zvuku · Původní zvuk").press("Enter")
  await page.getByRole("menuitem", { name: "fr-CA", exact: true }).press("Enter")
  await page.setViewportSize({ width: 360, height: 812 })
  await page.getByRole("radio", { name: "Vlastnosti", exact: true }).click()
  const inspector = page.locator(".tc-inspector")
  const check = button(inspector, "Zkontrolovat dabing")
  await check.press("Enter")
  await expect(inspector).toContainText("Na konci úseku se ořízne")
  await expect(inspector).toContainText("00:01.750")
  const fit = button(inspector, "Přizpůsobit dabingu 00:03.000")
  await fit.focus()
  await fit.scrollIntoViewIfNeeded()
  await expect(fit).toBeFocused()
  await shot(page, "check-dub-small")
  await button(inspector, "Přehrát zvukový klip").press("Enter")
  await expect(inspector.locator(".tim-audio-controls time")).toHaveText("00:03.000 / 00:03.000")
  await button(inspector, "Původní zvuk").press("Enter")
  await expect(check).toBeFocused()
  await expect(inspector.locator(".tim-audio-wave")).toHaveCount(0)
  expect(await invoke(page, "get", { id: saved.id })).toEqual(saved)
})

test("full timing skips dubbed dialogue in an omitted scene and restores it on return", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  const file = await invoke<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  project.assets = [{ ...file, id: "dub", name: "Dub.wav", description: "" }]
  const [first, cut] = project.scenes
  cut.productionNumber = "2B"
  cut.omitted = true
  const borrowed = makeBlock("dialogue", "Check the light.", first.blocks[2].speaker)
  borrowed.meta = first.blocks[2].meta = {
    translations: { fr: { text: "La lumière.", status: "final" } },
    voiceTracks: { fr: { voice: "recorded", audioId: "dub" } },
  }
  cut.blocks.unshift(borrowed)
  const reads: string[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    if (action === "sceneTiming" && payload.dubLocale) reads.push(payload.sceneId)
  })
  await enter(page, project)
  const bar = page.locator(".tc-head")
  await button(bar, "Audio language · Original audio").click()
  await page.getByRole("menuitem", { name: "fr", exact: true }).click()
  await expect(button(bar, "Audio language · fr · 1/3")).toBeVisible()
  await button(bar, "Next scene").click()
  const cue = button(page, "Cue 1 · Eli Ward")
  await expect(cue).toBeVisible()
  await expect(button(bar, "Audio language · fr · Omitted")).toBeVisible()
  await expect(cue).not.toHaveAccessibleDescription(/\bAudio\b/)
  await button(bar, "Previous scene").click()
  await expect(button(bar, "Audio language · fr · 1/3")).toBeVisible()
  expect(reads).toEqual([first.id, first.id])
})

test("Czech timing keeps the audio selection on a failed read and retries from the keyboard", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  const tag = "zh-Hant-HK-x-studio-revision-v2"
  project.scenes[0].blocks[2].meta = { translations: { [tag]: { text: "過來。", status: "draft" } } }
  await invoke(page, "save", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Časování", exact: true }).click()
  const menu = page.locator(".tc-head").getByRole("button", { name: /^Jazyk zvuku/ })
  const play = button(page.locator(".tc-play"), "Přehrát")
  let queries = 0
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "sceneTiming" && payload.dubLocale === tag && ++queries === 1)
      return route.fulfill({ status: 503, json: { code: "storage" } })
    await route.continue()
  })
  await menu.press("Enter")
  await page.getByRole("menuitem", { name: tag }).press("Escape")
  await expect(menu).toBeFocused()
  await expect(menu).toHaveAccessibleName("Jazyk zvuku · Původní zvuk")
  expect(queries).toBe(0)
  await menu.press("Enter")
  await page.getByRole("menuitem", { name: tag }).press("Enter")
  const error = page.locator(".tc").getByRole("alert")
  await expect(error).toBeVisible()
  await expect(play).toBeDisabled()
  await button(error, "Zkusit znovu").press("Space")
  await expect(error).toHaveCount(0)
  await expect(play).toBeEnabled()
  await expect(menu).toHaveAccessibleName(/^Jazyk zvuku · zh-Hant-HK-.* · 0\/[1-9]/)
  await expect(button(page, "Jazyk titulků · Původní text")).toBeVisible()
  expect(queries).toBe(2)
  await menu.press("Enter")
  await page.keyboard.press("Escape")
  await expect(menu).toBeFocused()
  await shot(page, "dub-cs")
  for (const width of [1120, 960, 390, 320]) {
    await page.setViewportSize({ width, height: 812 })
    const head = page.locator(".tc-head")
    await expect.poll(() => head.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(menu).toBeInViewport()
    if (width <= 390) await expect(page.locator(".tc-dub-status")).toContainText(tag)
  }
  await shot(page, "dub-cs-small")
  await menu.press("Enter")
  await page.getByRole("menuitem", { name: "Původní zvuk" }).press("Enter")
  await expect(menu).toHaveAccessibleName("Jazyk zvuku · Původní zvuk")
  await expect(menu).toBeFocused()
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
  const timing = page.getByRole("dialog", { name: "Scene timing", exact: true })
  await button(timing, "Export subtitles").click()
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

test("paged subtitles preserve every visit in the played route and return to the same decision", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const [first, second] = project.scenes
  second.choices[0].target = first.id
  second.choices[0].label = "Check the receiver again"
  for (const scene of project.scenes) for (const block of scene.blocks) block.timing = { durationMs: 1000 }
  const { id } = await invoke(page, "createPagedScript", { project })
  const sceneIds = [first.id, second.id, first.id]
  const expected = await invoke<string>(page, "subtitles", {
    project: { ...project, id, revision: 1 }, sceneIds, locale: "", format: "vtt", speakers: true,
  })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page, "Play from here").click()
  const player = page.locator(".script-playback")
  await button(player, "Answer the call").click()
  await button(player, "Check the receiver again").click()
  await expect(button(player, "Answer the call")).toBeEnabled()
  const requests: { action: string; payload: unknown }[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    requests.push({ action, payload })
  })
  await button(player, "Export subtitles").click()
  const form = page.getByRole("dialog", { name: "Export subtitles", exact: true })
  await expect(form).toContainText("Path · 3")
  await expect(form).toContainText(/Scenes 3.*Lines 8/i)
  await form.getByText("Include speaker names").click()
  const waiting = page.waitForEvent("download")
  await button(form, "Export").click()
  const content = await readFile(await (await waiting).path(), "utf8")
  expect(content).toEqual(expected)
  expect(content.match(/North Point, this is/g)).toHaveLength(2)
  expect(content).toContain("00:00:12.000 --> 00:00:13.000")
  const payload = { id, revision: 1, scope: { kind: "path", sceneIds } }
  expect(requests.filter((r) => r.action === "scriptSubtitles")).toEqual([
    { action: "scriptSubtitles", payload },
    { action: "scriptSubtitles", payload: { ...payload, output: { format: "vtt", locale: "", speakers: true } } },
  ])
  expect(requests.map((r) => r.action)).not.toContain("scriptScene")
  await expect(form).toHaveCount(0)
  await expect(button(player, "Answer the call")).toBeEnabled()
  await button(player, "Undo").click()
  await expect(button(player, "Check the receiver again")).toBeEnabled()
  await button(player, "Export subtitles").click()
  await expect(form).toContainText(/Scenes 2.*Lines 5/i)
  await page.keyboard.press("Escape")
  await expect(form).toHaveCount(0)
  await expect(button(player, "Check the receiver again")).toBeEnabled()
})

test("paged subtitles export all or a range across pages, omit cuts and keep language choices explicit", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  delete project.outline
  const [first, omitted] = project.scenes
  omitted.omitted = true
  omitted.productionNumber = "X2"
  omitted.blocks[0].text = "Do not export this"
  for (const scene of project.scenes) for (const b of scene.blocks) b.timing = { durationMs: 1000 }
  for (const [i, block] of first.blocks.entries()) {
    if (block.kind === "dialogue") {
      block.meta = { translations: { [i === 4 ? "FR" : "fr"]: { text: "Départ " + i, status: "review" } } }
    }
  }
  for (let i = 0; i < 44; i++) project.scenes.push({ ...makeScene("Rest " + i), blocks: [] })
  const last = makeScene("Final harbour")
  last.blocks = [makeBlock("dialogue", "The last ship.", "eli")]
  project.scenes.push(last)
  const { id } = await invoke(page, "createPagedScript", { project })
  const expected = await invoke<string>(page, "subtitles", {
    project: { ...project, id, revision: 1 }, sceneIds: project.scenes.filter((s) => !s.omitted).map((s) => s.id),
    locale: "", format: "srt", speakers: false,
  })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const open = button(page.locator(".pg-head"), "Export subtitles")
  const form = page.getByRole("dialog", { name: "Export subtitles", exact: true })
  async function pick(label: string, value: string) {
    await form.getByRole("button", { name: new RegExp(label) }).click()
    await page.getByRole("option", { name: value, exact: true }).click()
  }
  async function file() {
    const waiting = page.waitForEvent("download")
    await button(form, "Export").click()
    const result = await readFile(await (await waiting).path(), "utf8")
    await expect(form).toHaveCount(0)
    return result
  }
  await open.click()
  await pick("File format", "SubRip (.srt)")
  const all = await file()
  expect(all).toEqual(expected)
  expect(all).toContain("00:00:10,000 --> 00:00:11,000")
  expect(all).not.toContain("Do not export this")
  await open.click()
  await pick("Subtitle language", "fr")
  await expect(button(form, "Export")).toBeDisabled()
  await expect(form.getByRole("alert")).toContainText("Translate every spoken line")
  await pick("Reading range", "Custom range")
  await expect(form).toContainText("Check translation status")
  await expect(form.locator(".subtitle-endpoint bdi")).toHaveText(["01 · The Night Watch", "01 · The Night Watch"])
  await expect(button(form, "Export")).toBeEnabled()
  const translated = await file()
  expect(translated).toContain("Départ 4")
  expect(translated).not.toContain("The last ship.")
  await open.click()
  await pick("Reading range", "Custom range")
  await pick("Subtitle language", "fr")
  await form.getByRole("button", { name: /From scene/ }).click()
  const lookup = page.getByRole("dialog", { name: "From scene", exact: true })
  await lookup.getByLabel("Find a scene, heading or number").fill(last.title)
  await lookup.getByRole("option").filter({ hasText: last.title }).click()
  await expect(form.getByRole("alert")).toContainText("Translate every spoken line")
  await expect(button(form, "Export")).toBeDisabled()
  await pick("Subtitle language", "Original text")
  const end = await file()
  expect(end).toContain("00:00:00.000 -->")
  expect(end).toContain("The last ship.")
  expect(end).not.toContain("North Point")
  await expect(page.locator(".pg-head")).toContainText(project.title)
})

test("paged subtitles discard earlier pages when the script changes before the next response", async ({
  page, signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const project = example()
  const last = makeScene("Credits")
  // The text fits in a single scene. Escaping markup pushes the subtitle
  // file over the response size, including a page break inside this scene.
  last.blocks = Array.from({ length: 950 }, (_, index) => ({
    ...makeBlock("dialogue", index + " " + "&".repeat(900), "eli"),
    timing: { durationMs: 1250 },
  }))
  delete project.outline
  project.scenes.push(last)
  const { id } = await invoke(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const files: string[] = []
  page.on("download", (file) => files.push(file.suggestedFilename()))
  const form = page.getByRole("dialog", { name: "Export subtitles", exact: true })
  await button(page.locator(".pg-head"), "Export subtitles").click()
  await expect(button(form, "Export")).toBeEnabled()
  let changed = false
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptSubtitles" && payload.cursor && !changed) {
      changed = true
      expect(payload.cursor.line).toBeGreaterThan(0)
      await invoke(page, "saveScriptTiming", {
        id, revision: 1, position: 0, sceneId: project.scenes[0].id,
        changes: [{ lineId: project.scenes[0].blocks[0].id, timing: { durationMs: 456 } }],
      })
    }
    await route.continue()
  })
  const refusal = page.waitForResponse((response) =>
    response.url().endsWith("/api/call") && response.request().postDataJSON().action === "scriptSubtitles" &&
    !!response.request().postDataJSON().payload.cursor,
  )
  await button(form, "Export").click()
  expect((await refusal).status()).toBe(409)
  await expect(form.getByRole("alert")).toBeVisible()
  expect(changed).toBe(true)
  expect(files).toEqual([])
  await button(form, "Cancel").click()
  await expect(form).toHaveCount(0)
})

for (const paged of [false, true]) {
  test((paged ? "paged" : "full") + " timing retains an edit and selection during a delayed clock refresh", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    const project = example()
    project.scenes[0].blocks[0].timing = { durationMs: 1200 }
    if (paged) {
      await invoke(page, "createPagedScript", { project })
      await button(page, "Refresh projects").click()
      await button(page, project.title).click()
      await button(page, "Scene timing").click()
    } else await enter(page, project)
    const panel = page.locator(".tc-inspector")
    const duration = panel.getByRole("textbox", { name: "Duration (ms)", exact: true })
    await expect(duration).toHaveValue("1200")
    const clock = (request: Request, ms: number) => {
      if (!request.url().endsWith("/api/call")) return false
      const { action, payload } = request.postDataJSON()
      return action === "sceneTiming" && payload.project.scenes[0].blocks[0].timing?.durationMs === ms
    }
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route("**/api/call", async (route) => {
      if (clock(route.request(), 4150)) await held
      await route.continue()
    })
    try {
      const requested = page.waitForRequest((req) => clock(req, 4150))
      await numeric(duration, 4150)
      await requested
      // The inspector must reflect the edit before the new clock arrives.
      await expect(duration).toHaveValue("4150")
      await duration.selectText()
      release()
      await expect(panel.locator(".tc-bounds")).toContainText("00:04.150")
      expect(await duration.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, 4])
      const fresh = page.waitForResponse((response) => clock(response.request(), 5500))
      await page.keyboard.insertText("5500")
      await duration.press("Tab")
      expect((await fresh).ok()).toBe(true)
      await expect(duration).toHaveValue("5500")
      await expect(panel.locator(".tc-bounds")).toContainText("00:05.500")
    } finally {
      release()
    }
  })
}

test("full timing keeps a scrolled audio choice under the pointer through autosave", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  const sound = await invoke<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  project.assets = Array.from({ length: 38 }, (_, i) => ({
    ...sound, id: "take-" + i, name: "Bridge " + i + ".wav", description: "At the bridge",
  }))
  project.scenes[0].blocks[0].timing = { durationMs: 1200, audioId: "take-1" }
  await enter(page, project)
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const saving = (req: Request) => req.url().endsWith("/api/call") && req.postDataJSON().action === "saveScenes"
  await page.route("**/api/call", async (route) => {
    if (saving(route.request())) await held
    await route.continue()
  })
  const inspector = page.locator(".tc-inspector")
  const picker = page.getByRole("dialog", { name: "Audio clip", exact: true })
  try {
    const pending = page.waitForRequest(saving)
    await numeric(inspector.getByRole("textbox", { name: "Duration (ms)", exact: true }), 1550)
    await pending
    await button(inspector, "Browse and preview audio").click()
    const attached = button(picker, "Bridge 1.wav")
    const choice = button(picker, "Bridge 37.wav")
    await expect(attached).toHaveAttribute("aria-current", "true")
    await choice.hover()
    await expect(attached).not.toBeInViewport()
    await page.mouse.down()
    release()
    await expect(page.locator(".save-state")).toHaveText("Saved")
    await page.mouse.up()

    await expect(picker).toHaveCount(0)
    await expect(inspector.getByRole("combobox")).toHaveValue("Bridge 37.wav")
    await expect(inspector.getByRole("textbox", { name: "Duration (ms)", exact: true })).toHaveValue("1550")
  } finally {
    release()
  }
})
