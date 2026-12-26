import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"
import { probeWave, wave } from "./wave"
import { makeBlock, makeProject, type Asset, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.editor.username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function begin(page: Page, sound: boolean | "translated" = false) {
  const project = makeProject("Night service", "Signal box")
  project.characters = [
    { id: "ada", name: "Ada Kent", description: "Private biography", color: "#77acbf" },
    { id: "jo", name: "Jo Reed", description: "", color: "#aaaabb" },
  ]
  const scene = project.scenes[0]
  scene.blocks = [
    {
      ...makeBlock("dialogue", "The last train.", "ada"),
      timing: { durationMs: 480 },
      meta: { direction: "Private direction", translations: { fr: { text: "Le dernier train.", status: "final" } } },
    },
    { ...makeBlock("dialogue", "Wait for me!", "jo"), timing: { durationMs: 2500 } },
  ]
  if (sound) {
    const file = await call<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
    project.assets = [{ ...file, id: "take", name: "Signal.wav", description: "Private session" }]
    scene.blocks[0].timing = { durationMs: 480, offsetMs: 1200, audioId: "take" }
  }
  if (sound === "translated") {
    const french = Buffer.from(wave(), "base64")
    french.writeInt16LE(324, 44)
    const file = await call<Asset>(page, "putAsset", { base64: french.toString("base64"), mime: "audio/wav" })
    project.assets!.push({ ...file, id: "french", name: "Quai.wav", description: "" })
  }
  project.outline = [{ type: "scene", id: scene.id }]
  const saved = await call(page, "save", { project })
  const { id } = saved
  const notes = growCastProject(saved)
  saved.scenes[517].blocks[0].timing = { durationMs: 480 }
  const late = saved.scenes.at(-1)!
  late.blocks = [
    makeBlock("action", "A short pause."),
    makeBlock("dialogue", "The bridge is clear.", "ada"),
    makeBlock("action", "The gates close."),
  ]
  if (sound === "translated") {
    const timing = { durationMs: 1200, offsetMs: 1200, audioId: "take" }
    late.blocks[1].timing = timing
    late.blocks[1].meta = {
      voice: "recorded",
      translations: { fr: { text: "Le pont est libre.", status: "final" } },
      voiceTracks: { fr: { voice: "recorded", audioId: "french" } },
    }
    late.blocks.splice(2, 0,
      {
        ...makeBlock("dialogue", "Hold the signal.", "jo"),
        timing,
        meta: {
          voice: "recorded",
          translations: { fr: { text: "Attendez le signal.", status: "final" } },
          voiceTracks: { fr: { voice: "pickup", audioId: "french" } },
        },
      },
      { ...makeBlock("dialogue", "Run!", "jo"), timing, meta: { voice: "recorded" } },
    )
    late.blocks.at(-1)!.timing = { durationMs: 8000 }
  }
  await call(page, "expandScript", { id, revision: 1, project: saved })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await button(page.locator(".pg-head"), "File").click()
  await page.getByRole("menuitem", { name: "Read", exact: true }).click()
  const reader = page.locator(".readthrough")
  await expect(reader.locator(".read-chapter").first()).toContainText("The last train.")
  const actions: string[] = []
  const scenes = new Set<string>()
  const offsets = new Set<number>()
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    actions.push(action)
    if (action !== "scriptTableRead") return
    expect(payload.project).toBeUndefined()
    if (payload.sceneId) scenes.add(payload.sceneId)
    else offsets.add(payload.offset)
  })
  const root = page.locator(".tr-reader")
  const line = root.locator(".tr-line[aria-current=step]")
  await button(reader, "Table read").click()
  await expect(line).toContainText("The last train.")
  return { id, notes, scene, late, root, line, reader, actions, scenes, offsets, assets: saved.assets }
}

test("rehearse a role across catalog pages, resume reading and edit its exact line", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { root, line, reader, actions, scenes, offsets, scene, late } = await begin(page)
  expect(offsets.size).toBeGreaterThan(4)
  expect(scenes).toEqual(new Set([scene.id]))
  await button(root, "Choose a character").click()
  await button(root, "My role · Ada Kent").click()
  await expect(line).toContainText("Line hidden")
  await button(root, "My next line").click()
  await expect(root.locator(".tr-scene")).toContainText("Late station 518")
  await expect(line).toContainText("Line hidden")
  await expect(root).not.toContainText("The bridge is clear.")
  await button(root, "Show my line").click()
  await expect(line).toContainText("The bridge is clear.")
  expect(scenes).toEqual(new Set([scene.id, late.id]))
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/" + browserName + "-rehearsal.png" })
  await button(root, "Back").click()
  await expect(reader.locator(".read-sidebar [aria-current=location]")).toContainText("Late station 518")
  scenes.clear()
  await button(reader, "Table read").click()
  await expect(line).toContainText("A short pause.")
  expect(scenes).toEqual(new Set([late.id]))
  await button(root, "Next cue").click()
  await expect(line).toContainText("The bridge is clear.")
  await button(root, "Show in script").click()
  await expect(page.locator(".sw-head")).toContainText("Late station 518")
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLTextAreaElement)?.value))
    .toBe("The bridge is clear.")
  for (const action of ["get", "tableRead", "save", "compactScript", "copyScript"]) expect(actions).not.toContain(action)
})

test("play the linked take, switch to translated text and reject the next scene after a concurrent save", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await page.addInitScript(() => {
    class MutedClip extends Audio {
      constructor() {
        super()
        this.muted = true
        this.addEventListener("playing", () => sessionStorage.setItem("played", String(this.currentTime)))
      }
    }
    Object.defineProperty(window, "Audio", { value: MutedClip })
  })
  await signIn(page, "editor")
  const { root, line, id, notes, actions } = await begin(page, true)
  const support = await probeWave(page, wave())
  await expect(root.locator(".tr-output")).toContainText("Audio clip")
  await button(root, "Play").click()
  if (browserName === "webkit" && support === 4) {
    // This port cannot decode the same PCM outside Plotema either.
    await expect(root.getByRole("alert")).toContainText("Cannot play this recording")
    await expect(line).toContainText("The last train.")
    await expect(button(root, "Play")).toBeEnabled()
    expect(actions).toContain("getAsset")
  } else {
    expect(support).toBe(0)
    await expect(line).toContainText("Wait for me!")
    await button(root, "Pause").click()
    expect(Number(await page.evaluate(() => sessionStorage.getItem("played")))).toBeGreaterThanOrEqual(1.19)
    await button(root, "Previous cue").click()
  }
  await root.getByRole("button", { name: /Text language/ }).click()
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await expect(line).toContainText("Le dernier train.")
  await expect(root.getByRole("alert")).toHaveCount(0)
  await expect(root.locator(".tr-output")).toContainText("Silent timing")
  const reads = actions.filter((a) => a === "getAsset").length
  await button(root, "Play").click()
  await expect(line).toContainText("Wait for me!")
  await button(root, "Pause").click()
  expect(actions.filter((a) => a === "getAsset")).toHaveLength(reads)
  await call(page, "saveScriptCards", { id, revision: 2, notes })
  await button(root, "Next scene").click()
  await expect(root.getByRole("alert")).toContainText("The script changed")
  await expect(root.locator(".tr-stage")).toHaveCount(0)
  expect((await call(page, "compactScript", { id, revision: 3 })).id).toBe(id)
})

test("play only the approved translation across catalog pages and preserve the rehearsal cursor", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await page.addInitScript(() => {
    class MutedClip extends Audio {
      constructor() {
        super()
        this.muted = true
        this.addEventListener("playing", () => {
          const starts = JSON.parse(sessionStorage.getItem("starts") ?? "[]")
          sessionStorage.setItem("starts", JSON.stringify([...starts, this.currentTime]))
        })
      }
    }
    Object.defineProperty(window, "Audio", { value: MutedClip })
  })
  await signIn(page, "editor")
  const { root, line, id, late, scene, actions, scenes, offsets, assets } = await begin(page, "translated")
  const hashes: string[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    if (action === "getAsset") hashes.push(payload.hash)
  })
  const starts = (): Promise<number[]> => page.evaluate(() => JSON.parse(sessionStorage.getItem("starts") ?? "[]"))
  const stored = () => call<{ scene: typeof late }>(page, "scriptScene", {
    id, revision: 2, sceneId: late.id, position: 518,
  })
  const before = await stored()
  const support = await probeWave(page, wave())
  const output = root.locator(".tr-output")
  expect(offsets.size).toBeGreaterThan(4)
  await button(root, "Choose a character").click()
  await button(root, "My role · Ada Kent").click()
  await button(root, "My next line").click()
  await expect(root.locator(".tr-scene")).toContainText("Late station 518")
  await button(root, "Listen to all roles").click()
  await root.getByRole("tab", { name: "Playback", exact: true }).click()
  await expect(line).toContainText("The bridge is clear.")
  const cursor = root.locator(".tr-progress > span").first()
  const position = await cursor.innerText()
  for (const language of ["fr", "Source text", "fr"]) {
    await root.getByRole("button", { name: /Text language/ }).click()
    await page.getByRole("option", { name: language, exact: true }).click()
    await expect(line).toContainText(language === "fr" ? "Le pont est libre." : "The bridge is clear.")
    await expect(cursor).toHaveText(position)
    await expect(output).toContainText("Audio clip")
  }
  const clips = root.getByText("Play linked audio first · 1", { exact: true })
  await clips.click()
  await expect(output).toContainText("Silent timing")
  await button(root, "Play").click()
  await expect(line).toContainText("Attendez le signal.")
  await button(root, "Pause").click()
  expect(hashes).toEqual([])
  expect(await starts()).toEqual([])
  await button(root, "Previous cue").click()
  await clips.click()
  await expect(output).toContainText("Audio clip")
  await button(root, "Play").click()
  if (browserName === "webkit" && support === 4) {
    await expect(root.getByRole("alert")).toContainText("Cannot play this recording")
    await button(root, "Next cue").click()
    await button(root, "Play").click()
  } else {
    expect(support).toBe(0)
    await expect(line).toContainText("Attendez le signal.")
    const times = await starts()
    expect(times).toHaveLength(1)
    expect(times[0]).toBeLessThan(1.19) // The source offset does not apply to the French recording.
  }
  await expect(output).toContainText("Silent timing")
  await expect(line).toContainText("Run!")
  await expect(line).toContainText("Source text")
  await expect(output).toContainText("Silent timing")
  await expect(line).toContainText("The gates close.")
  await button(root, "Pause").click()
  expect(hashes).toEqual([assets!.find((a) => a.id === "french")!.hash])
  expect(await starts()).toHaveLength(support === 4 ? 0 : 1)
  expect(scenes).toEqual(new Set([scene.id, late.id]))
  for (const action of ["get", "tableRead", "save", "compactScript", "copyScript"]) expect(actions).not.toContain(action)
  expect(await stored()).toEqual(before)
})

test("rehearse a custom range and play through the scene boundary without loading other dialogue", async ({
  page, signIn,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { root, line, reader, offsets, scenes, late } = await begin(page)
  await button(root, "Back").click()
  await reader.getByRole("button", { name: /Reading range/ }).click()
  await page.getByRole("option", { name: "Custom range", exact: true }).click()
  await reader.getByRole("combobox", { name: "From scene" }).fill("Late station 517")
  await page.getByRole("option").filter({ hasText: "Late station 517" }).click()
  await expect(reader.locator(".read-count")).toHaveText(/2$/)
  scenes.clear()
  offsets.clear()
  await button(reader, "Table read").click()
  await expect(line).toContainText("Passing place 517")
  expect(offsets).toEqual(new Set([517]))
  expect(scenes.size).toBe(1)
  await button(root, "Play").click()
  await expect(root.locator(".tr-scene")).toContainText("Late station 518")
  await button(root, "Pause").click()
  expect(scenes.size).toBe(2)
  expect(scenes.has(late.id)).toBe(true)
  await button(root, "Back").click()
  await expect(reader.locator(".read-sidebar [aria-current=location]")).toContainText("Late station 518")
  await expect(reader.locator(".read-count")).toHaveText(/2$/)
})
