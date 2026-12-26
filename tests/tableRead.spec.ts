import { expect, type Page, type Locator } from "@playwright/test"
import { wave } from "./wave"
import { example } from "../src/example"
import { makeProject, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off" })

async function call(page: Page, action: string, payload: object) {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}
async function enter(page: Page, project: Project) {
  const saved = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  return saved
}
async function reader(page: Page) {
  await button(page, "View").click()
  await page.getByRole("menuitem", { name: "Read", exact: true }).click()
}
async function stage(page: Page) {
  await button(page.locator(".read-bar"), "Table read").click()
  const root = page.getByRole("dialog", { name: "Table read", exact: true })
  await expect(root.locator(".tr-stage")).toBeVisible()
  return root
}
async function dialogueOnly(root: Locator) {
  await root.getByText("Action", { exact: true }).and(root.locator(".tr-setup .label")).click()
  await expect(root.getByRole("checkbox", { name: "Action", exact: true })).not.toBeChecked()
}
const focus = (root: Locator) => root.locator(".tr-line[aria-current=step]")
async function shot(page: Page, id: string) {
  if (!process.env.PLOTEMA_TABLE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/reading-" + id + ".png", animations: "disabled" })
}

test("rehearse a role, reveal only the current line and return to the same visit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page, example())
  await reader(page)
  const root = await stage(page)
  await button(root, "Next cue").click()
  await button(root, "Next cue").click()
  await expect(focus(root)).toContainText("North Point")
  await expect(root.locator(".tr-top")).toBeInViewport({ ratio: 1 })
  await expect(root.locator(".tr-controls")).toBeInViewport({ ratio: 1 })
  for (const tab of ["Playback", "Voices", "Scenes"])
    await expect(root.getByRole("tab", { name: tab, exact: true })).toBeInViewport({ ratio: 1 })
  await shot(page, "start")
  await button(root, "Choose a character").click()
  await button(root, "My role · Eli Ward").click()
  await expect(focus(root)).toContainText("Line hidden")
  await expect(root).not.toContainText("North Point")
  await expect(root).not.toContainText("I need you")
  await shot(page, "mine")
  await button(root, "Show my line").click()
  await expect(focus(root)).toContainText("North Point")
  await button(root, "My next line").click()
  await expect(focus(root)).toContainText("Line hidden")
  await expect(root).not.toContainText("I need you")
  await root.locator(".tr-stage").focus()
  await page.keyboard.press("Enter")
  await expect(focus(root)).toContainText("I need you")
  await page.keyboard.press("Shift+ArrowRight")
  await expect(root.locator(".tr-scene")).toContainText("A Familiar Voice")
  await expect(focus(root)).toContainText("Line hidden")
  await expect(root).not.toContainText("bus fare")
  await button(root, "Back").click()
  await expect(page.locator(".read-sidebar button[aria-current]")).toContainText("A Familiar Voice")
  expect(await call(page, "get", { id: original.id })).toEqual(original)
})

test("only the chosen local voice speaks and a manual role takes precedence over speech", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => {
    const system = Object.assign(new EventTarget(), {
      getVoices: () =>
        ["Local", "Online"].map((name, i) => ({ name, voiceURI: name, lang: "en", localService: i === 0 })),
      speak: (u: { text: string; voice: { name: string }; onend: () => void }) => {
        const spoken = JSON.parse(sessionStorage.getItem("test-voices") || "[]")
        spoken.push([u.voice.name, u.text])
        sessionStorage.setItem("test-voices", JSON.stringify(spoken))
        const ended = u.onend
        setTimeout(ended, 160)
      },
      cancel: () => {},
    })
    Object.defineProperty(window, "speechSynthesis", { value: system })
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: class {
        text: string
        constructor(text: string) {
          this.text = text
        }
      },
    })
  })
  await signIn(page, "editor")
  await enter(page, example())
  await reader(page)
  const root = await stage(page)
  await dialogueOnly(root)
  await expect(focus(root)).toContainText("North Point")
  await root.locator(".tr-voice .select__trigger").first().click()
  await expect(page.getByRole("option", { name: /Online/ })).toHaveCount(0)
  await page.getByRole("option", { name: /Local/ }).click()
  await button(root, "Choose a character").click()
  await button(root, "My role · Mara Vale").click()
  await shot(page, "voices")
  await button(root, "Play").click()
  await expect(button(root, "Continue")).toBeVisible()
  await expect(focus(root)).toContainText("Line hidden")
  const speech = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("test-voices") || "[]"))
  expect(await speech()).toEqual([["Local", example().scenes[0].blocks[2].text]])
  await button(root, "Continue").click()
  await expect(root.locator(".tr-scene")).toContainText("A Familiar Voice")
  expect(await speech()).toHaveLength(2)
  await button(root, "My previous line").click()
  await button(root, "Previous cue").click()
  await button(root, "Play").click()
  await button(root, "Back").click()
  await expect(page.locator(".read-bar")).toBeVisible()
  await page.waitForTimeout(300)
  expect(await speech()).toHaveLength(3)
})

test("follow just the played branch, skip omissions and jump to a specific paragraph", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.scenes[1].omitted = true
  p.scenes[1].productionNumber = "X2"
  await enter(page, p)
  await button(page, "Play").click()
  const player = page.locator(".player")
  await button(player, "Answer the call").click()
  await button(player, "Continue").click()
  await button(player, "Read").click()
  const root = await stage(page)
  await root.getByRole("tab", { name: "Scenes" }).click()
  await expect(root.locator(".tr-list>button")).toHaveCount(2)
  await expect(root).not.toContainText("The Logbook")
  await expect(root).not.toContainText("A Familiar Voice")
  await button(root, "Next scene").click()
  await expect(root.locator(".tr-scene")).toContainText("Footsteps Below")
  await button(root, "Next cue").click()
  const paragraph = await focus(root).locator(".tr-words").innerText()
  await button(root, "Show in script").click()
  await expect(root).toHaveCount(0)
  await expect(page.locator(".scene-title")).toHaveText("Footsteps Below")
  await expect
    .poll(() => page.evaluate(() => (document.activeElement as HTMLTextAreaElement)?.value))
    .toBe(paragraph)
})

test("use translation fallback, silent playback and speaker navigation in a narrow window", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  for (const b of p.scenes[0].blocks) b.timing = { durationMs: 220 }
  p.scenes[0].blocks[2].meta = { translations: { fr: { text: "Vous nous voyez ?", status: "review" } } }
  await enter(page, p)
  await reader(page)
  const root = await stage(page)
  await root.getByRole("button", { name: /Text language/ }).click()
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await expect(root.locator(".tr-content")).toContainText("Lines using source text")
  await root.getByText("Pause after each scene", { exact: true }).click()
  await dialogueOnly(root)
  await expect(focus(root)).toContainText("Vous nous voyez")
  await button(root, "Play").click()
  await expect(root.locator(".tr-scene")).toContainText("A Familiar Voice")
  await expect(button(root, "Play")).toBeVisible()
  await expect(focus(root)).toContainText("Source text")
  await page.setViewportSize({ width: 320, height: 640 })
  await expect(root.locator(".tr-setup")).not.toBeVisible()
  await shot(page, "small")
  for (const s of [".tr-top", ".tr-stage", ".tr-foot", ".tr-controls"]) {
    expect(await root.locator(s).evaluate((e) => e.scrollWidth - e.clientWidth), s).toBeLessThanOrEqual(1)
  }
  await button(root.locator(".tr-top"), "Set up voices and roles").click()
  await expect(root.locator(".tr-main")).toHaveAttribute("inert", "")
  expect(
    await root.locator(".slider__thumb").evaluate((el) => {
      const b = el.getBoundingClientRect()
      return !!document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest(".tr-setup")
    }),
  ).toBe(true)
  await button(root, "Choose a character").click()
  await button(root, "My role · Eli Ward").click()
  await expect(root.locator(".tr-setup")).not.toBeVisible()
  await button(root, "My next line").click()
  await expect(focus(root)).toContainText("Line hidden")
  await button(root, "Show my line").click()
  await expect(focus(root)).toContainText("bus fare")
})
test("play linked audio from the trim point, stop on a bad offset and keep it out of another language", async ({
  page,
  signIn,
}) => {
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
  const clip = await call(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  const p = example()
  p.assets = [{ ...clip, id: "audition", description: "", name: "Signal.wav" }]
  const blocks = p.scenes[0].blocks
  blocks[2].timing = { audioId: "audition", offsetMs: 1200, durationMs: 420 }
  blocks[4].timing = { audioId: "audition", offsetMs: 7000, durationMs: 300 }
  blocks[4].meta = { translations: { fr: { text: "Qui parle ?", status: "review" } } }
  await enter(page, p)
  await reader(page)
  const root = await stage(page)
  await dialogueOnly(root)
  await expect(focus(root)).toContainText("North Point")
  await expect(root.locator(".tr-output")).toContainText("Audio clip")
  await button(root, "Play").click()
  await expect(root.getByRole("alert")).toContainText("Cannot play this recording")
  expect(Number(await page.evaluate(() => sessionStorage.getItem("played")))).toBeGreaterThanOrEqual(1.19)
  await expect(focus(root)).toContainText("Eli?")
  await root.getByRole("button", { name: /Text language/ }).click()
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await expect(focus(root)).toContainText("Qui parle ?")
  await expect(root.locator(".tr-output")).toContainText("Silent timing")
  await button(root, "Play").click()
  await expect(focus(root)).toContainText("turn off the light")
  await button(root, "Pause").click()
  await expect(root.getByRole("alert")).toHaveCount(0)
})

test("play only the exact translated take in full and stop it when playback settings change", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => {
    class MutedClip extends Audio {
      constructor() {
        super()
        this.muted = true
      }
      async play() {
        const start = this.currentTime
        await super.play()
        sessionStorage.setItem("start", String(start))
      }
      pause() {
        sessionStorage.setItem("stop", String(this.currentTime))
        super.pause()
      }
    }
    Object.defineProperty(window, "Audio", { value: MutedClip })
  })
  await signIn(page, "editor")
  const source = Buffer.from(wave(), "base64")
  // Change one PCM sample so the source and dub have distinct hashes.
  source[44] ^= 1
  const asset = async (id: string, base64: string) => ({
    ...(await call(page, "putAsset", { base64, mime: "audio/wav" })),
    id,
    name: id + ".wav",
    description: "",
  })
  const p = example()
  const take = await asset("brazil", wave())
  p.assets = [await asset("source", source.toString("base64")), take]
  const blocks = p.scenes[0].blocks
  for (const i of [2, 4, 6]) blocks[i].timing = { audioId: "source", offsetMs: 1200, durationMs: 300 }
  blocks[2].meta = {
    translations: {
      "pt-BR": { text: "Vocês conseguem nos ver?", status: "final" },
      pt: { text: "Conseguem ver-nos?", status: "final" },
    },
    voiceTracks: { "pt-br": { voice: "recorded", audioId: "brazil" } },
  }
  blocks[4].meta = {
    translations: { "pt-BR": { text: "É você?", status: "final" } },
    voiceTracks: { "pt-br": { voice: "pickup", audioId: "source" } },
  }
  blocks[6].meta = { voiceTracks: { "pt-br": { voice: "recorded", audioId: "source" } } }
  p.scenes[1].blocks[0].meta = {
    translations: { "pt-BR": { text: "O que deixou no meu casaco?", status: "review" } },
    voiceTracks: { "pt-br": { voice: "recorded", audioId: "source" } },
  }
  await enter(page, p)
  await reader(page)
  const root = await stage(page)
  await dialogueOnly(root)
  const language = async (name: string) => {
    await root.getByRole("button", { name: /Text language/ }).click()
    await page.getByRole("option", { name, exact: true }).click()
  }
  const linked = root.getByText("Play linked audio first · 1", { exact: true })
  await expect(root.getByText("Play linked audio first · 3", { exact: true })).toBeVisible()
  await language("pt-BR")
  await expect(focus(root)).toContainText("Vocês conseguem nos ver?")
  await expect(linked).toBeVisible()
  await expect(root.getByText(/Dubs play in full/)).toBeVisible()
  await shot(page, "dub")
  const requested: string[] = []
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/call")) return
    const body = request.postDataJSON()
    if (body.action === "getAsset") requested.push(body.payload.hash)
  })
  const stopped = () => page.evaluate(() => Number(sessionStorage.getItem("stop") ?? -1))
  const interrupted = async () => {
    await expect.poll(stopped).toBeGreaterThanOrEqual(0)
    expect(await stopped()).toBeLessThan(3)
    await expect(button(root, "Play")).toBeVisible()
  }
  const play = async () => {
    await page.evaluate(() => {
      sessionStorage.removeItem("start")
      sessionStorage.removeItem("stop")
    })
    await expect(root.locator(".tr-output")).toContainText("Audio clip")
    await button(root, "Play").click()
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("start"))).toBe("0")
  }
  await play()
  await linked.click()
  await interrupted()
  await expect(root.locator(".tr-output")).toContainText("Silent timing")
  await linked.click()
  await play()
  await language("pt")
  await interrupted()
  await expect(focus(root)).toContainText("Conseguem ver-nos?")
  await expect(root.locator(".tr-output")).toContainText("Silent timing")
  await expect(root.getByText(/Play linked audio first/)).toHaveCount(0)
  await root.getByText("Pause after each scene", { exact: true }).click()
  await button(root, "Play").click()
  await expect(root.locator(".tr-scene")).toContainText("A Familiar Voice")
  await button(root, "Previous scene").click()
  await language("pt-BR")
  await expect(focus(root)).toContainText("Vocês conseguem nos ver?")
  await play()
  await expect.poll(stopped, { timeout: 10000 }).toBeGreaterThan(2.9)
  await expect(root.locator(".tr-scene")).toContainText("A Familiar Voice")
  await expect(focus(root)).toContainText("O que deixou no meu casaco?")
  await expect(root.locator(".tr-output")).toContainText("Silent timing")
  await expect(button(root, "Play")).toBeVisible()
  expect(requested).toEqual([take.hash, take.hash, take.hash])
  await page.setViewportSize({ width: 320, height: 640 })
  await button(root.locator(".tr-top"), "Set up voices and roles").click()
  await linked.scrollIntoViewIfNeeded()
  await shot(page, "dub-small")
  expect(await root.locator(".tr-setup").evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  const toggle = root.getByRole("checkbox", { name: /Play linked audio first/ })
  await toggle.press("Space")
  await expect(toggle).not.toBeChecked()
  await expect(root.getByText(/Dubs play in full/)).toHaveCount(0)
})

test("keep the recording count with its label in a Czech rehearsal", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  const file = await call(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  project.assets = [{ ...file, id: "take", name: "Signal.wav", description: "" }]
  project.scenes[0].blocks[2].meta = {
    translations: {
      fr: { text: "On se retrouve une dernière fois sous l’horloge avant minuit. ".repeat(9), status: "final" },
    },
    voiceTracks: { fr: { voice: "recorded", audioId: "take" } },
  }
  await call(page, "save", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.setViewportSize({ width: 1366, height: 840 })
  await page.reload()
  await button(page, project.title).click()
  await button(page, "Zobrazení").click()
  await page.getByRole("menuitem", { name: "Číst", exact: true }).click()
  await button(page.locator(".read-bar"), "Čtená zkouška").click()
  const root = page.locator(".tr-reader")
  await root.getByRole("button", { name: /Jazyk textu/ }).click()
  await page.getByRole("option", { name: "fr", exact: true }).click()
  const label = root.locator(".tr-setup .label").filter({ hasText: /nahrávky\s*·\s*1/ })
  await expect(label).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const labelLines = () => label.evaluate((el) => {
    const text = el.firstChild!
    const range = document.createRange()
    range.setStart(text, text.textContent!.lastIndexOf("nahrávky"))
    range.setEnd(text, text.textContent!.length)
    return Math.round(range.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))
  })
  expect(await labelLines()).toBe(1)
  await shot(page, "dub-cs")
  await page.setViewportSize({ width: 320, height: 640 })
  await button(root.locator(".tr-top"), "Nastavit hlasy a role").click()
  const toggle = root.getByRole("checkbox", { name: /nahrávky/ })
  await toggle.press("Space")
  await expect(toggle).toBeFocused()
  await expect(root.getByText(/Dabing se přehraje celý/)).toHaveCount(0)
  await toggle.press("Space")
  await expect(root.getByText(/Dabing se přehraje celý/)).toBeVisible()
  expect(await labelLines()).toBe(1)
  await shot(page, "dub-cs-small")
})

test("recover a scene with narration only and loop its single cue until paused", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const small = makeProject("One scene", "The Night Watch")
  small.scenes[0].blocks = [
    { id: "sole", kind: "action", speaker: "", text: "A clock ticks.", timing: { durationMs: 220 } },
  ]
  await enter(page, small)
  await reader(page)
  const root = await stage(page)
  await dialogueOnly(root)
  await expect(root.locator(".tr-blank")).toContainText("No cues to read")
  await root
    .locator(".tr-setup .label")
    .filter({ hasText: /^Action$/ })
    .click()
  await expect(focus(root)).toContainText("A clock ticks.")
  await button(root, "Loop scene").click()
  await button(root, "Play").click()
  await page.waitForTimeout(730)
  await expect(button(root, "Pause")).toBeVisible()
  await button(root, "Loop off").click()
  await expect(root.locator(".tr-output")).toContainText("End of reading")
  await button(root.locator(".tr-controls"), "Restart").click()
  await expect(button(root, "Pause")).toBeVisible()
})
