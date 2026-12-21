import { expect, type Locator, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import type { Asset, Character, Project } from "../src/model"
import { readFile } from "node:fs/promises"
import { probeWave, wave } from "./wave"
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

async function image(page: Page, id: string, color: string) {
  const base64 = await page.evaluate((fill) => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 16
    const brush = canvas.getContext("2d")!
    brush.fillStyle = fill
    brush.fillRect(0, 0, 16, 16)
    return canvas.toDataURL().split(",")[1]
  }, color)
  const data = await request<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", {
    mime: "image/png",
    base64,
  })
  return { ...data, id, name: id + ".png", description: "" }
}

const tab = (panel: Locator, name: string) => panel.getByRole("tab", { name, exact: true }).click()
const input = (panel: Locator, name: string) => panel.getByRole("textbox", { name, exact: true })
async function open(page: Page, title: string, paged: boolean) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  if (paged) {
    await button(page.locator(".pg-head"), "Characters").click()
    const panel = page.locator(".sk-catalog")
    await panel.locator(".sk-list").getByText("Mara Vale", { exact: true }).click()
    await expect(panel.locator(".sk-identity")).toContainText("Mara Vale")
    await expect(panel.locator(".sk-identity img")).toHaveJSProperty("naturalWidth", 16)
    return panel
  }
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  await expect(page.locator(".cast-name")).toHaveValue("Mara Vale")
  return page.locator(".cast-sheet")
}

async function checkProfile(panel: Locator, c: Character, audio: number, supported = true) {
  const p = c.profile!
  const fields = async (name: string, values: Record<string, string | undefined>) => {
    await tab(panel, name)
    for (const [label, value] of Object.entries(values)) await expect(input(panel, label)).toHaveValue(value!)
  }
  await fields("Profile", {
    "Story role": p.role,
    Aliases: p.aliases,
    Age: p.age,
    Gender: p.gender,
    Occupation: p.occupation,
    Description: c.description,
    "Character arc": p.arc,
    "Name 1": p.fields![0].name,
    "Value 1": p.fields![0].value,
  })
  await fields("Biography", {
    "Goals and motivation": p.goals,
    Conflict: p.conflict,
    Personality: p.personality,
    Backstory: p.backstory,
    "Private notes": p.notes,
  })
  await fields("Voice", {
    "Name pronunciation": p.pronunciation,
    "Voice actor": p.actor,
    "Voice and delivery": p.voice,
  })
  await expect(panel.getByText("Voice references · " + audio, { exact: true })).toBeVisible()
  await expect(panel.locator(".asset-entry")).toHaveCount(2 + audio)
  if (audio && !supported) await expect(button(panel, "Download original WAV")).toBeVisible()
  await expect(panel.locator(".asset-entry audio")).toHaveCount(supported ? audio : 0)
}

async function attach(page: Page, panel: Locator) {
  await button(panel, "Choose from library").click()
  const library = page.getByRole("dialog", { name: "Choose from library" })
  await library.getByRole("searchbox").fill("Reference")
  await library.getByRole("button", { name: /Reference\.wav/ }).click()
  await expect(panel.getByText("Voice references · 1", { exact: true })).toBeVisible()
}

test("edit the same profile and voice references through growth and compaction", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(110000)
  await signIn(page, "editor")
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const codec = await probeWave(page, wave())
  expect([0, 4]).toContain(codec)
  console.log("Independent WAV control", browserName, codec)
  const p = example()
  const voice = await request<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", {
    mime: "audio/wav",
    base64: wave(),
  })
  p.assets = [
    await image(page, "portrait", "#b39a75"),
    await image(page, "guide", "#463820"),
    { ...voice, id: "voice", name: "Reference.wav", description: "" },
  ]
  const mara = p.characters[0]
  Object.assign(mara.profile!, {
    actor: "Riley Chen",
    notes: "Private casting notes",
    portrait: "portrait",
    assetIds: ["portrait", "guide"],
  })
  const saved = await request(page, "save", { project: p })
  const { id, title } = saved
  await checkProfile(await open(page, title, false), mara, 0)
  await page.reload()
  const notes = growCastProject(saved)
  saved.scenes[518].castIds = ["mara"]
  await request(page, "expandScript", { id, revision: 1, project: saved })
  await page.reload()
  const panel = await open(page, title, true)
  await checkProfile(panel, mara, 0)
  const updated = {
    ...mara,
    profile: {
      ...mara.profile!,
      arc: "Starts to trust the caller.",
      notes: "Private session detail.",
      voice: "Pause before the call sign.",
      fields: [{ name: "Keepsake", value: "Three tickets" }],
      assetIds: ["portrait", "guide", "voice"],
    },
  }
  await input(panel, "Voice and delivery").fill(updated.profile.voice)
  await attach(page, panel)
  await tab(panel, "Assets")
  await expect(panel.locator(".asset-entry")).toHaveCount(3)
  await button(panel, "Detach · Reference.wav").click()
  await tab(panel, "Voice")
  await expect(panel.getByText("Voice references · 0", { exact: true })).toBeVisible()
  await attach(page, panel)
  await tab(panel, "Profile")
  await input(panel, "Character arc").fill(updated.profile.arc)
  await input(panel, "Value 1").fill(updated.profile.fields[0].value)
  await tab(panel, "Biography")
  await input(panel, "Private notes").fill(updated.profile.notes)
  await button(panel, "Save").click()
  await expect(panel.locator(".sk-identity")).toContainText("Revision 3")
  await page.reload()
  const reopened = await open(page, title, true)
  await checkProfile(reopened, updated, 1, codec === 0)
  if (codec === 0) {
    const clip = reopened.locator(".asset-entry audio")
    await clip.evaluate((a: HTMLAudioElement) => a.load())
    await expect.poll(() => clip.evaluate((a: HTMLAudioElement) => a.duration)).toBeCloseTo(3, 1)
    await shot(page, "voice-" + browserName)
    // Also cover a decoder rejecting this clip on an otherwise capable device.
    await clip.dispatchEvent("error")
  }
  await expect(reopened.getByText("Could not play an audio clip.")).toBeVisible()
  await expect(reopened.getByText("Original WAV files may include private recording metadata.")).toBeVisible()
  await shot(page, "fallback-" + browserName)
  const pending = page.waitForEvent("download")
  await button(reopened, "Download original WAV").click()
  const file = await pending
  expect(file.suggestedFilename()).toBe("Reference.wav")
  expect((await readFile(await file.path())).equals(Buffer.from(wave(), "base64"))).toBe(true)
  await expect(button(reopened, "Download original WAV")).toBeFocused()
  await button(reopened, "Actor brief").click()
  const preview = page.locator(".cast-preview")
  await expect(preview).toContainText("Mara Vale")
  await expect(preview).not.toContainText(updated.profile.notes)
  await page.keyboard.press("Escape")
  await tab(reopened, "Relationships")
  await expect(reopened.locator(".sr-timeline")).toContainText("Believes him")
  await tab(reopened, "Character arcs")
  await expect(reopened.getByRole("combobox", { name: "Arc name" })).toHaveValue("Trust in the caller")
  await expect(reopened.locator(".sk-arcs")).toContainText("The bus fare")
  await tab(reopened, "Appearances")
  await reopened.locator(".sk-credits").getByText("Late station 518").click()
  await expect(page.locator(".read-chapter")).toContainText("Passing place 518")

  const pin = { id, revision: 3 }
  for (const assetId of updated.profile.assetIds) {
    const links = await request<{
      matches: number
      rows: { ref: { kind: string; id: string; owner: string | null }; primary: string | null }[]
    }>(page, "scriptLinkPage", {
      ...pin,
      assetId,
      replace: true,
      selection: { groups: [], picks: [] },
      filter: { query: "" },
      only: false,
      offset: 0,
    })
    expect(links.matches).toBe(1)
    expect(links.rows[0].ref).toEqual({ kind: "character", id: "mara", owner: null })
    expect(links.rows[0].primary).toBe(assetId === "portrait" ? "cmPortrait" : null)
  }
  await request(page, "saveScriptCards", { ...pin, notes })
  const full = await request(page, "compactScript", { id, revision: 4 })
  expect(full.id).toBe(id)
  expect(full.characters).toEqual([updated, ...saved.characters.slice(1)])
  expect(full.assets).toEqual(saved.assets)
  expect(full.characterArcs).toEqual(saved.characterArcs)
  expect(full.relationships).toEqual(saved.relationships)
  expect(full.scenes.slice(0, p.scenes.length)).toEqual(saved.scenes.slice(0, p.scenes.length))
  expect(full.scenes[518].castIds).toEqual(["mara"])
  await page.reload()
  await checkProfile(await open(page, title, false), updated, 1, codec === 0)
  expect(errors).toEqual([])
})
