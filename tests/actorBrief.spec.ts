import { readFile } from "node:fs/promises"
import { expect, type Locator, type Page } from "@playwright/test"
import { makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 940 },
})
async function call(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
function script(extra = 0) {
  const project = makeProject("Windward", "Private title")
  project.characters = [
    {
      id: "lead",
      name: "Ada",
      description: "Private description",
      color: "#5a5a66",
      profile: {
        role: "Navigator",
        pronunciation: "AY-duh",
        actor: "Lee",
        voice: "Private tone",
        notes: "Private notes",
        aliases: "Private alias",
        fields: [{ name: "Private key", value: "Private value" }],
      },
    },
    { id: "twin", name: "Ada", description: "", color: "#663399" },
    ...Array.from({ length: extra }, (_, n) => ({
      id: "cast" + n,
      name: "Extra " + n,
      description: "",
      color: "#123456",
    })),
  ]
  const lead = project.scenes[0]
  lead.status = "final"
  lead.blocks = [
    { id: "draft", kind: "dialogue", speaker: "lead", text: "Working line", meta: { status: "draft" } },
    { id: "listener", kind: "dialogue", speaker: "twin", text: "Private reply", meta: { listener: "lead" } },
    { id: "pause", kind: "action", speaker: "", text: "Private action" },
    {
      id: "first",
      kind: "dialogue",
      speaker: "lead",
      text: "Weather?",
      meta: {
        voice: "pickup",
        direction: "Private line",
        translations: { fr: { text: "Private version", status: "final" } },
      },
    },
  ]
  const sample = ["海の向こう。", "Wind & rain", "Море", "e\u0301cho", "هل نعود؟", "ภาษาไทย", "바람과 파도"]
  for (let n = 1; n <= 516; n++)
    lead.blocks.push({
      id: "q" + n,
      speaker: "lead",
      kind: "dialogue",
      text: "Cue " + n + " · " + sample[n % sample.length].repeat(1 + ((n * 11) % 13)),
    })
  const omitted = makeScene("Unseen")
  omitted.productionNumber = "2A"
  omitted.omitted = true
  omitted.status = "final"
  omitted.blocks = [{ id: "cut", kind: "dialogue", speaker: "lead", text: "Private cut" }]
  const end = makeScene("Private ending")
  end.blocks = [
    {
      id: "last",
      kind: "dialogue",
      speaker: "lead",
      text: "Safe harbor.",
      meta: { status: "final", voice: "recorded" },
    },
  ]
  project.scenes.push(omitted, end)
  return project
}
async function enter(page: Page, paged: boolean) {
  await button(page, "Refresh projects").click()
  await button(page, "Windward").click()
  if (paged) {
    await button(page.locator(".pg-head"), "Characters").click()
    await expect(page.locator(".sk-identity")).toContainText("Navigator")
  } else {
    await page.locator(".workbench-bar").getByRole("tab", { name: "Characters", exact: true }).click()
    await expect(page.locator(".cast-name")).toHaveValue("Ada")
  }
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
async function save(page: Page, control: Locator) {
  const download = page.waitForEvent("download")
  await control.click()
  return readFile(await (await download).path(), "utf8")
}
async function open(page: Page) {
  await button(page, "Actor brief").click()
  const modal = page.getByRole("dialog", { name: "Actor brief · Ada" })
  await expect(modal.getByRole("checkbox", { name: "Only final lines" })).toBeChecked()
  await expect(modal.locator(".cast-preview")).toContainText("[4] Weather?")
  await expect(modal.locator(".cast-preview")).not.toContainText("Working line")
  await modal.getByText("Name pronunciation", { exact: true }).click()
  await expect(modal.locator(".cast-preview")).toContainText("AY-duh")
  return modal
}
async function compare(page: Page, picture?: string) {
  const modal = await open(page)
  await expect(modal.locator(".cast-approval")).toContainText("518 / 519")
  await button(modal, "Next page").focus()
  await page.keyboard.press("Enter")
  await expect(modal.locator(".cast-preview")).toContainText("[44] Cue 40 ·")
  await expect(button(modal, "Next page")).toBeFocused()
  await button(modal, "Previous page").click()
  await expect(modal.locator(".cast-preview")).toContainText("Weather?")
  if (picture) await shot(page, "actor-" + picture)
  const brief = await save(page, button(modal, "Export .txt"))
  expect(brief).toMatch(/^Ada\n\nName pronunciation\nAY-duh\n\nScene 01\n\[4\] Weather\?/)
  expect(brief).toMatch(/\n\nScene 03\n\[1\] Safe harbor\.\n$/)
  expect(brief.match(/^Scene /gm)).toHaveLength(2)
  expect(brief.match(/^\[/gm)).toHaveLength(518)
  expect(brief).not.toMatch(/Working|Private|Lee|Navigator/)
  await expect(modal).toHaveCount(0)
  await button(page, "Cast breakdown").click()
  const desk = page.locator(".cast-breakdown")
  await expect(desk.getByRole("grid")).toContainText("Lee")
  await desk.getByLabel("Voice actor", { exact: true }).fill("Lee")
  await expect(desk.getByRole("row")).toHaveCount(2)
  if (picture) await shot(page, "breakdown-" + picture)
  const csv = await save(page, button(desk, "Export results · CSV"))
  expect(csv).toMatch(/"lead","Ada","Lee","2","519","\d+","517","1","1"/)
  expect(csv).not.toMatch(/Private|twin|Weather|cast1/)
  await button(desk, "Profile · Ada").click()
  await expect(desk).toHaveCount(0)
  return { brief, csv }
}

test("actor files and multilingual breakdowns agree across growth and return on the same project", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(100000)
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await signIn(page, "editor")
  const project = await call(page, "save", { project: script(518) })
  const { id } = project
  await enter(page, false)
  const before = await compare(page)
  await page.reload()
  let seed = 41
  for (let n = 0; n < 520; n++) {
    const scene = makeScene("Archive " + n)
    scene.notes = Array.from({ length: 1500 }, () => {
      seed = (48271 * seed) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 潮"
    }).join("")
    project.scenes.push(scene)
  }
  expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
  await call(page, "expandScript", { id, revision: 1, project })
  const reads: string[] = [],
    offsets: number[] = []
  page.on("request", (r) => {
    if (!r.url().endsWith("/api/call")) return
    const { action, payload } = r.postDataJSON()
    reads.push(action)
    if (action === "scriptCastTable" && payload.breakdown) offsets.push(payload.offset)
  })
  await enter(page, true)
  expect(await compare(page, browserName)).toEqual(before)
  expect(offsets).toEqual([0, 512, 520])
  expect(reads).not.toContain("get")
  expect(reads).not.toContain("openProject")
  await page.reload()
  await call(page, "restoreScriptRevision", { id, revision: 2, fromRevision: 1 })
  const restored = await call(page, "compactScript", { id, revision: 3 })
  expect(restored.id).toBe(id)
  await enter(page, false)
  expect(await compare(page)).toEqual(before)
  expect(errors).toEqual([])
})

test("a profile-only brief respects the draft, explicit approval scope and narrow keyboard navigation", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  await call(page, "createPagedScript", { project: script() })
  await enter(page, true)
  const role = page.locator(".sk-sheet").getByLabel("Story role", { exact: true })
  await role.fill("Relief navigator")
  await page.setViewportSize({ width: 390, height: 844 })
  const modal = await open(page)
  await modal.getByText("Only final lines", { exact: true }).click()
  await expect(modal.locator(".cast-preview")).toContainText("Working line")
  await expect(modal.locator(".cast-approval")).toContainText("519 / 519")
  await shot(page, "narrow-" + browserName)
  expect(await modal.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await modal.getByText("Lines", { exact: true }).click()
  await modal.getByText("Story role", { exact: true }).click()
  await expect(modal.locator(".cast-preview")).toHaveText(
    "Ada\n\nStory role\nRelief navigator\n\nName pronunciation\nAY-duh",
  )
  const txt = await save(page, button(modal, "Export .txt"))
  expect(txt).toBe("Ada\n\nStory role\nRelief navigator\n\nName pronunciation\nAY-duh\n")
  await expect(role).toHaveValue("Relief navigator")
  await expect(button(page, "Actor brief")).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(modal).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(modal).toHaveCount(0)
  await expect(role).toHaveValue("Relief navigator")
})
test("a concurrent script revision during the second chunk never downloads a partial brief", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { id } = await call(page, "createPagedScript", { project: script() })
  await enter(page, true)
  const modal = await open(page)
  const downloads: string[] = []
  page.on("download", (d) => downloads.push(d.suggestedFilename()))
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptActorBrief" && payload.offset === 512)
      await call(page, "applyScriptDialogue", {
        id,
        revision: 1,
        lineIds: ["draft"],
        change: { status: "final" },
      })
    await route.continue()
  })
  await button(modal, "Export .txt").click()
  await expect(modal.getByRole("alert")).toContainText("The script changed")
  await expect(modal.getByRole("checkbox", { name: "Name pronunciation" })).toBeChecked()
  await expect(button(modal, "Export .txt")).toBeDisabled()
  expect(downloads).toEqual([])
})

test("cancel a partial export and recover from a failed preview without losing the selected fields", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await call(page, "createPagedScript", { project: script() })
  await enter(page, true)
  const modal = await open(page)
  const downloads: string[] = []
  page.on("download", (d) => downloads.push(d.suggestedFilename()))
  let retry = true
  let release!: () => void
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptActorBrief") {
      if (payload.offset === 40 && retry) {
        retry = false
        return route.abort("failed")
      }
      if (payload.offset === 512) await barrier
    }
    await route.continue()
  })
  await button(modal, "Next page").click()
  await expect(modal.getByRole("alert")).toBeVisible()
  await expect(button(modal, "Export .txt")).toBeDisabled()
  await button(modal, "Try again").click()
  await expect(modal.locator(".cast-preview")).toContainText("Cue 40 ·")
  await expect(modal.locator(".cast-preview")).toContainText("AY-duh")
  try {
    await button(modal, "Export .txt").click()
    await expect(modal.getByText("512 / 518", { exact: true })).toBeVisible()
    await button(modal, "Cancel").click()
    await expect(modal).toHaveCount(0)
  } finally {
    release()
  }
  await open(page)
  expect(downloads).toEqual([])
})
