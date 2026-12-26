import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { gunzipSync } from "node:zlib"
import { expect, type Page } from "@playwright/test"
import { releaseDefaults } from "../src/deliveryModel"
import { example } from "../src/example"
import { makeBlock, makeChoice, makeProject, makeScene, uid, type Asset, type Project } from "../src/model"
import { blankDraft, type Session } from "../src/recordingModel"
import { wave } from "./wave"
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
  expect(res.status(), action).toBe(200)
  return res.json()
}

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true })
async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await tab(page, "Delivery").click()
  await expect(page.locator(".dl-hash code")).toBeVisible()
  return saved
}

async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_DELIVERY_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/delivery-" + name + ".png", animations: "disabled" })
}
async function download(page: Page, name: string) {
  const request = page.waitForEvent("download")
  await button(page, name).click()
  return readFile(await (await request).path())
}

test("deliver a translated branch, revise the source and replace its studio take", async ({
  page,
  signIn,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const project = makeProject("Harbour Watch", "The Night Watch")
  project.characters = [{ id: "lea", name: "Lea", color: "#57aa91", description: "" }]
  const line = makeBlock("dialogue", "The ferry leaves at dawn.", "lea")
  line.meta = { status: "final", translations: { fr: { status: "final", text: "Le ferry part à l’aube." } } }
  const pier = makeScene("The pier")
  const road = makeScene("The coast road")
  const choices = [makeChoice(pier.id, "Board the ferry"), makeChoice(road.id, "Take the road")]
  choices.forEach((choice, n) => {
    choice.translations = { fr: { text: n ? "Prendre la route" : "Embarquer", status: "final" } }
  })
  project.scenes[0].blocks = [line]
  project.scenes[0].choices = choices
  project.scenes.push(pier, road)
  const { id } = project
  const read = () => invoke(page, "get", { id })
  async function record(p: Project, second = false) {
    const sessionId = uid()
    const plan = blankDraft("lea", "", [line.id]).plan
    plan.alias = second ? "Second pass" : "Original"
    plan.role = "Keeper"
    const key = { id, sessionId }
    const packet = await invoke<Session>(page, "recordingIssue", { ...key, plan, revision: p.revision })
    const readId = plan.reads[0].readId,
      takeId = uid()
    const bytes = Buffer.from(wave(), "base64")
    if (second) bytes.writeInt16LE(100, 1200)
    const add = await invoke<Session>(page, "recordingAudioAdd", {
      ...key,
      readId,
      takeId,
      version: packet.summary.version,
      note: "Private studio note",
      base64: bytes.toString("base64"),
    })
    const chosen = await invoke<Session>(page, "recordingLog", {
      ...key,
      readId,
      takeId,
      version: add.summary.version,
      action: "choose",
    })
    if (second) {
      await page.reload()
      await button(page, project.title).click()
      await tab(page, "Recording").click()
      await button(page, "Second pass · Keeper").click()
      await button(page.locator(".recording-workspace"), "More actions").click()
      await page.getByRole("menuitem", { name: "Update dialogue status" }).click()
      const status = page.getByRole("dialog", { name: "Update dialogue status" })
      await expect(status).toContainText("Link a chosen take")
      await expect(button(status, "Apply changes")).toBeDisabled()
      await page.keyboard.press("Escape")
    }
    const linked = await invoke(page, "recordingAudioLink", {
      ...key,
      version: chosen.summary.version,
      revision: p.revision,
      readIds: [readId],
      fit: true,
    })
    return invoke(page, "recordingApply", {
      ...key,
      version: chosen.summary.version,
      revision: linked.revision,
      lineIds: [line.id],
    })
  }
  const first = await record(await invoke(page, "save", { project }))
  const old = first.assets![0].hash
  const exportButton = button(page, "Download JSON")
  const build = async () => {
    await button(page, project.title).click()
    await tab(page, "Delivery").click()
    await page.getByTitle("Include audio references").click()
    await expect(page.locator(".dl-config .select__trigger")).toContainText("Recorded lines only")
    await button(page.locator(".dl-tags"), "fr").click()
  }
  const policy = async (label: string) => {
    await page.locator(".dl-config .select__trigger").click()
    await page.getByRole("option", { name: label, exact: true }).click()
  }
  const voice = page.locator(".dl-voice")
  const source = voice.locator(".dl-row strong")
  const dubs = voice.locator(".dl-dubs")
  await button(page, "Refresh projects").click()
  await build()
  await expect(source).toHaveText("1 / 1")
  await expect(dubs.locator("dt")).toHaveText(["fr"])
  await expect(dubs.locator("dd")).toHaveText(["0 / 1"])
  await expect(page.locator(".dl-config")).toContainText("All languages use the source audio references")
  await policy("Require every line")
  const release = JSON.parse((await download(page, "Download JSON")).toString())
  expect(release.scenes[0].lines[0].audio.hash).toBe(old)
  expect(release.translations.fr[line.id]).toBe("Le ferry part à l’aube.")
  const settings = await download(page, "Export build settings")
  expect(JSON.parse(settings.toString()).audioPolicy).toBe("complete")
  await tab(page, "Script").click()
  const replacement = "The ferry leaves at midnight."
  await page.locator(".manuscript .paragraph textarea").first().fill(replacement)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).scenes[0].blocks[0].meta?.voice).toBe("pickup")
  await tab(page, "Delivery").click()
  await expect(source).toHaveText("0 / 1")
  await expect(page.locator(".dl-issue").filter({ hasText: "Pickup needed" })).toContainText(replacement)
  await expect(page.locator(".dl-issue").filter({ hasText: "Translation needs approval" })).toContainText(
    replacement,
  )
  await page.getByTitle("Fall back to source text").click()
  await expect(voice).toBeVisible()
  await expect(exportButton).toBeDisabled()
  await expect(button(page, "Download HTML")).toBeDisabled()
  await expect(button(page, "Run test")).toBeDisabled()
  await shot(page, "voice-blocked")
  await policy("Recorded lines only")
  const draft = JSON.parse((await download(page, "Download JSON")).toString())
  expect(draft.strings[line.id]).toBe(replacement)
  expect(draft.translations.fr[line.id]).toBeUndefined()
  expect(draft.scenes[0].lines[0]).not.toHaveProperty("audio")
  expect(JSON.stringify(draft)).not.toContain(old)
  expect(draft.scenes[0].lines[0].durationMs).toBe(release.scenes[0].lines[0].durationMs)
  await policy("All linked clips")
  await expect(voice).toContainText("All linked clips will be included")
  expect(JSON.parse((await download(page, "Download JSON")).toString()).scenes[0].lines[0].audio.hash).toBe(
    old,
  )
  const revised = await read()
  const meta = revised.scenes[0].blocks[0].meta!
  expect(meta.translations!.fr.status).toBe("review")
  meta.translations!.fr = { text: "Le ferry part à minuit.", status: "final" }
  await record(await invoke(page, "save", { project: revised }), true)
  await page.reload()
  await build()
  await page
    .locator(".dl-config input[type=file]")
    .setInputFiles({ name: "options.json", mimeType: "application/json", buffer: settings })
  await expect(page.locator(".dl-config .select__trigger")).toContainText("Require every line")
  await expect(source).toHaveText("1 / 1")
  await expect(dubs.locator("dd")).toHaveText(["0 / 1"])
  const data = await download(page, "Download JSON")
  const result = JSON.parse(data.toString())
  expect(result.translations.fr[line.id]).toBe("Le ferry part à minuit.")
  expect(result.scenes[0].lines[0].audio.hash).toMatch(/^[0-9a-f]{64}$/)
  expect(data.toString()).not.toContain(old)
  expect(data.toString()).not.toContain("Private studio note")
  expect(createHash("sha256").update(data).digest("hex")).toBe(
    await page.locator(".dl-hash code").textContent(),
  )
  await shot(page, "voice-complete")
  await button(page, "Run test").click()
  await button(page, "Embarquer").click()
  await expect(page.locator(".dl-transcript")).toContainText("The pier")
  await button(page, "Restart test").click()
  await button(page, "Prendre la route").click()
  await expect(page.locator(".dl-transcript")).toContainText("The coast road")
})

test("update the dub counts by language and scene selection in the Czech delivery report", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Noční vlak", "Nádraží")
  const file = await invoke<Asset>(page, "putAsset", {
    base64: wave(), mime: "audio/wav",
  })
  project.assets = [{ ...file, id: "take", name: "Signal.wav", description: "" }]
  project.characters = [{ id: "a", name: "Eva", description: "", color: "#77acbf" }]
  const extra = makeScene("Příjezd")
  project.scenes.push(extra)
  project.scenes.forEach((scene, i) => {
    const line = makeBlock("dialogue", i ? "Vystupte." : "Nastupte.", "a")
    line.meta = {
      translations: {
        fr: { text: i ? "Descendez." : "Montez.", status: "final" },
        "pt-BR": { text: i ? "Desçam." : "Entrem.", status: "final" },
      },
      voiceTracks: {
        fr: { voice: i ? "pickup" : "recorded", audioId: "take" },
        "pt-br": { voice: i ? "recorded" : "pending", audioId: "take" },
      },
    }
    scene.blocks = [line]
  })
  await invoke(page, "save", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  await tab(page, "Předání").click()
  await page.getByTitle("Zahrnout odkazy na zvuk").click()
  const tags = page.locator(".dl-tags")
  await button(tags, "pt-BR").click()
  await button(tags, "fr").click()
  const dubs = page.locator(".dl-dubs")
  await expect(dubs.locator("dt")).toHaveText(["fr", "pt-br"])
  await expect(dubs.locator("dd")).toHaveText(["1 / 1", "0 / 1"])
  await expect(page.locator(".dl-voice .dl-row strong")).toHaveText("0 / 1")
  const all = button(page.locator(".dl-scope"), "Všechny scény")
  await all.press("Space")
  await expect(all).toBeFocused()
  await expect(all).toHaveAttribute("aria-pressed", "true")
  await expect(dubs.locator("dd")).toHaveText(["1 / 2", "1 / 2"])
  await shot(page, "dubs-cs")
  await button(tags, "fr").click()
  await expect(dubs.locator("dt")).toHaveText(["pt-br"])
  await page.setViewportSize({ width: 390, height: 812 })
  await dubs.scrollIntoViewIfNeeded()
  await expect(dubs).toBeInViewport()
  expect(await dubs.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await shot(page, "dubs-small")
})

test("resolve a delivery issue, verify exported bytes and play a localized route", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const choice = project.scenes[0].choices[0]
  choice.translations = { FR: { text: "test label", status: "draft" } }
  const saved = await enter(page, project)
  const publish = button(page, "Download JSON")
  await button(page.locator(".dl-tags"), "FR").click()
  const issue = page.locator(".dl-issue").filter({ hasText: choice.label })
  await expect(issue).toContainText("Translation needs approval")
  await expect(publish).toBeDisabled()
  const engines = button(page, "Game engine")
  await engines.click()
  await expect(page.getByRole("menuitem", { name: /Unreal Engine/ })).toBeDisabled()
  await expect(page.getByRole("menuitem", { name: /Unity/ })).toBeDisabled()
  await expect(page.getByRole("menuitem", { name: "Story update" })).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(button(page, "Download HTML")).toBeDisabled()
  await shot(page, "strict")
  await button(issue, "Localize").click()
  const edit = page.getByRole("textbox", { name: "Translation", exact: true })
  await expect(edit).toHaveValue("test label")
  await edit.fill("Répondre à l’appel")
  await button(page.locator(".rs-status"), "Final").click()
  await shot(page, "localize")
  await tab(page, "Build").click()
  await expect(page.locator(".dl-coverage")).toContainText("fr")
  await expect(issue).toHaveCount(0)
  await expect(publish).toBeDisabled()
  await page.getByTitle("Fall back to source text").click()
  await expect(publish).toBeEnabled()
  await shot(page, "build")
  const digest = await page.locator(".dl-hash code").textContent()
  const data = await download(page, "Download JSON")
  expect(createHash("sha256").update(data).digest("hex")).toBe(digest)
  for (const [engine, extension] of [["Unreal Engine", "plotemastory"], ["Unity", "json"]]) {
    await engines.click()
    const request = page.waitForEvent("download")
    await page.getByRole("menuitem", { name: new RegExp(engine) }).click()
    const asset = await request
    expect(asset.suggestedFilename()).toBe(project.title + "." + extension)
    expect(await readFile(await asset.path())).toEqual(data)
  }
  expect(data.toString()).not.toContain(project.scenes[0].notes)
  expect(data.toString()).not.toContain("Fog swallows")
  const pkg = JSON.parse(data.toString())
  expect(pkg.format).toBe("plotema-runtime-1")
  expect(pkg.translations.fr[choice.id]).toBe("Répondre à l’appel")
  const persisted = await invoke(page, "get", { id: saved.id })
  expect(persisted.scenes[0].choices[0].translations).toEqual({
    FR: { text: "Répondre à l’appel", status: "final" },
  })
  await button(page, "Run test").click()
  await button(page, "Répondre à l’appel").click()
  await expect(page.locator(".dl-transcript")).toContainText(project.scenes[1].title)
  await expect(page.locator(".dl-state[data-changed=true]")).not.toHaveCount(0)
  await button(page, "Continue").click()
  await expect(button(page, "Show Ida the page")).toBeDisabled()
  await shot(page, "play")
  await button(page, "Back").click()
  await expect(page.locator(".dl-transcript")).toContainText(project.scenes[1].title)
  await button(page, "Restart test").click()
  await expect(button(page, "Répondre à l’appel")).toBeEnabled()
})

test("engine export stays reachable with a keyboard in the narrow build report", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await enter(page, example())
  await page.setViewportSize({ width: 390, height: 812 })
  const engines = button(page, "Game engine")
  const play = button(page, "Run test")
  await engines.scrollIntoViewIfNeeded()
  await engines.focus()
  await page.keyboard.press("Enter")
  const option = page.getByRole("menuitem", { name: /Unreal Engine/ })
  await expect(option).toBeInViewport({ ratio: 1 })
  await page.keyboard.press("Escape")
  await expect(engines).toBeFocused()
  const left = await engines.boundingBox()
  const right = await play.boundingBox()
  expect(left && right && Math.abs(left.y - right.y)).toBe(0)
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x)
  expect(right!.x + right!.width).toBeLessThanOrEqual(390)
  await engines.click()
  await page.getByRole("menuitem", { name: "Story update" }).click()
  await expect(page.getByRole("dialog", { name: "Story update" })).toContainText("Export the full story first")
  await expect(button(page, "Download update")).toHaveCount(0)
})

test("reuse build settings, change entry scene and protect against invalid imports", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  project.scenes[3].productionNumber = "7B"
  const saved = await enter(page, project)
  await button(page, "Entry scene · 01 " + project.scenes[0].title).click()
  await page.getByRole("dialog").getByRole("textbox").fill("stairs")
  await page.locator(".dl-scenes button").filter({ hasText: "stairs" }).click()
  await page.getByTitle("Include action and directions").click()
  await expect(button(page, "Download JSON")).toBeEnabled()
  const options = await download(page, "Export build settings")
  expect(JSON.parse(options.toString())).toMatchObject({
    directions: true,
    startSceneId: "stairs",
    reachableOnly: true,
  })
  const scoped = JSON.parse((await download(page, "Download JSON")).toString())
  expect(scoped.scenes).toHaveLength(5)
  await button(page, "All scenes").click()
  await expect(button(page, "Download JSON")).toBeEnabled()
  const all = JSON.parse((await download(page, "Download JSON")).toString())
  expect(all.scenes).toHaveLength(project.scenes.length)
  expect(all.strings[saved.scenes[0].blocks[0].id]).toContain("Fog swallows")
  const file = page.locator(".dl-config input[type=file]")
  const load = (buffer: Buffer) =>
    file.setInputFiles({ name: "options.json", mimeType: "application/json", buffer })
  await load(options)
  await expect(button(page, "Connected scenes")).toHaveAttribute("aria-pressed", "true")
  await expect(button(page, "Download JSON")).toBeEnabled()
  expect(JSON.parse((await download(page, "Download JSON")).toString())).toEqual(scoped)
  await load(Buffer.from("{}"))
  await expect(page.getByRole("dialog")).toContainText("These settings are invalid")
  await page.keyboard.press("Escape")
  await expect(button(page, "Entry scene · #7B " + project.scenes[3].title)).toContainText(project.scenes[3].title)
})

test("full approval skips omitted scenes and missing placeholders in bulk and individually", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Night service", "The Night Watch")
  project.characters = [{ id: "lea", name: "Lea", color: "#57aa91", description: "" }]
  const line = makeBlock("dialogue", "The ferry leaves at dawn.", "lea")
  line.meta = { translations: { fr: { text: "Le ferry part à l’aube.", status: "draft" } } }
  const pier = makeScene("The pier")
  const choice = makeChoice(pier.id, "Board the ferry to {city}")
  choice.translations = { fr: { text: "Embarquer vers {city}", status: "review" } }
  const broken = makeBlock("dialogue", "Ask {captain} about the lighthouse.", "lea")
  broken.meta = { translations: { fr: { text: "Parlez du phare.", status: "draft" } } }
  const cut = makeBlock("dialogue", "We should stay here.", "lea")
  cut.meta = { translations: { fr: { text: "Restons ici.", status: "review" } } }
  project.scenes[0].blocks = [line]
  project.scenes[0].choices = [choice]
  pier.blocks = [broken]
  project.scenes.push(pier, {
    ...makeScene("Closed station"),
    productionNumber: "3",
    omitted: true,
    blocks: [cut],
  })
  const { id } = await enter(page, project)
  await tab(page, "Localize").click()
  await button(page, "Translation language").click()
  await page.getByRole("menuitem", { name: /Français/ }).click()
  const approve = button(page, "Approve results")
  await approve.click()
  const preview = page.getByRole("dialog", { name: "Approve results" })
  await expect(preview.locator("strong")).toContainText("Awaiting approval · 2")
  for (const reason of ["Placeholder mismatch", "Omitted"]) {
    await expect(preview.getByText(reason + " · 1", { exact: true })).toBeVisible()
  }
  await button(preview, "Confirm").click()
  await expect(preview).toHaveCount(0)
  await expect(approve).toBeDisabled()
  for (const [row, reason] of [[broken, "Placeholder mismatch"], [cut, "Omitted"]] as const) {
    await page.getByRole("textbox", { name: "Find text, scene, speaker or ID" }).fill(row.id)
    await expect(page.locator(".rs-source")).toHaveText(row.text)
    await expect(page.locator(".rs-fields").getByRole("status")).toHaveText(reason)
    await expect(button(page.locator(".rs-status"), "Final")).toBeDisabled()
  }
  await expect.poll(async () => (await invoke(page, "get", { id })).revision).toBe(2)
  const [watch, dock, omitted] = (await invoke(page, "get", { id })).scenes
  expect(watch.blocks[0].meta?.translations?.fr).toEqual({ text: "Le ferry part à l’aube.", status: "final" })
  expect(watch.choices[0].translations?.fr).toEqual({ text: "Embarquer vers {city}", status: "final" })
  expect(dock.blocks[0].meta?.translations).toEqual(broken.meta.translations)
  expect(omitted.blocks[0].meta?.translations).toEqual(cut.meta.translations)
})

test("full approval waits for a complete check of the filtered results", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = makeProject("Night service", "The Night Watch")
  // The quality report returns at most 5,000 issues. A partial response
  // cannot prove that the following draft is safe to approve.
  const source = Array.from({ length: 5001 }, (_, index) => "{" + index + "}").join(" ")
  const broken = makeBlock("action", source)
  broken.meta = { translations: { fr: { text: "Sans variables.", status: "draft" } } }
  const valid = makeBlock("action", "Platform {number}.")
  valid.meta = { translations: { fr: { text: "Quai {number}.", status: "review" } } }
  project.scenes[0].blocks = [broken, valid]
  const { id } = await enter(page, project)
  await tab(page, "Localize").click()
  await button(page, "Translation language").click()
  await page.getByRole("menuitem", { name: /Français/ }).click()
  const approve = button(page, "Approve results")
  const warning = page.locator(".rs-workspace").getByRole("alert")
  await expect(warning).toContainText("Partial report")
  await expect(approve).toBeDisabled()
  await page.getByRole("textbox", { name: "Find text, scene, speaker or ID" }).fill(valid.id)
  await expect(approve).toBeEnabled()
  await expect(warning).toHaveCount(0)
  await approve.click()
  const preview = page.getByRole("dialog", { name: "Approve results" })
  await expect(preview.locator("strong")).toContainText("Awaiting approval · 1")
  await button(preview, "Confirm").click()
  const read = () => invoke(page, "get", { id })
  await expect.poll(async () => (await read()).revision).toBe(2)
  const { blocks } = (await read()).scenes[0]
  expect(blocks[0].meta!.translations).toEqual(broken.meta.translations)
  expect(blocks[1].meta!.translations!.fr.status).toBe("final")
})

test("review approved choice text after a writer revises the source", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = example()
  const saved = await enter(page, project)
  await tab(page, "Localize").click()
  await button(page, "Add language").click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("textbox").fill("de")
  await button(modal, "Add").click()
  const first = project.scenes[0].choices[0]
  await page.getByRole("textbox", { name: "Find text, scene, speaker or ID" }).fill(first.id)
  await expect(page.locator(".rs-source")).toHaveText(first.label)
  await page.getByRole("textbox", { name: "Translation", exact: true }).fill("Anruf annehmen")
  await button(page.locator(".rs-status"), "Final").click()
  const status = async () =>
    (await invoke(page, "get", { id: saved.id })).scenes[0].choices[0].translations?.de?.status
  await expect.poll(status).toEqual("final")
  await tab(page, "Build").click()
  await button(page, "Run test").click()
  await button(page, "Edit choice · " + first.label).click()
  await modal.getByRole("textbox", { name: "Choice text" }).fill("Answer in a whisper")
  await button(modal, "Save").click()
  await expect.poll(status).toEqual("review")
  await page.reload()
  await button(page, project.title).click()
  await tab(page, "Delivery").click()
  await button(page.locator(".dl-tags"), "de").click()
  await expect(page.locator(".dl-issue").filter({ hasText: "Answer in a whisper" })).toContainText(
    "Translation needs approval",
  )
})

test("a single offline HTML file returns a verified route to the delivery inspector", async ({
  page,
  signIn,
  browser,
}, info) => {
  await signIn(page, "editor")
  const project = example()
  project.scenes[0].notes = "Internal-only note 3405"
  project.characters[0].description = "Internal-only profile 3405"
  const literal = "A </script> <em>signal</em> & a light."
  project.scenes[0].blocks[2].text = literal
  const saved = await enter(page, project)
  const digest = await page.locator(".dl-hash code").textContent()
  const html = await download(page, "Download HTML")
  const content = html.toString()
  expect(content.startsWith("<!doctype html>")).toBe(true)
  expect(content.includes("Internal-only")).toBe(false)
  expect(content.includes(literal)).toBe(false)
  const local = info.outputPath("story.html")
  await writeFile(local, html)
  const reader = await browser.newContext({
    offline: true,
    acceptDownloads: true,
    viewport: { width: 390, height: 780 },
  })
  const opened = await reader.newPage()
  const requests: string[] = []
  opened.on("request", (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url())
  })
  const errors: string[] = []
  opened.on("pageerror", (e) => errors.push(e.message.slice(0, 140)))
  try {
    await opened.goto(pathToFileURL(local).href)
    await expect(opened.locator("h1")).toHaveText("The Night Watch")
    await expect(opened.getByText(literal, { exact: true })).toBeVisible()
    expect(await opened.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await opened.keyboard.press("1")
    await expect(opened.locator("h1")).toHaveText("A Familiar Voice")
    await button(opened, "Continue").click()
    await expect(button(opened, "Ask Eli about the light")).toBeEnabled()
    await expect(button(opened, "Show Ida the page")).toHaveCount(0)
    const route = await download(opened, "Save route")
    const path = [saved.scenes[0].choices[0].id, saved.scenes[1].choices[0].id]
    expect(JSON.parse(route.toString())).toEqual({
      format: "plotema-playtest-1",
      sha256: digest,
      path,
      locale: "",
    })
    await button(opened, "Back").click()
    await button(opened, "Back").click()
    await button(opened, "Check the logbook").click()
    await button(opened, "Continue").click()
    await expect(button(opened, "Show Ida the page")).toBeEnabled()
    await expect(button(opened, "Ask Eli about the light")).toHaveCount(0)
    const file = { name: "route.json", mimeType: "application/json", buffer: route }
    await button(opened, "Settings").click()
    const chooser = opened.waitForEvent("filechooser")
    await opened.getByRole("menuitem", { name: "Load route", exact: true }).click()
    await (await chooser).setFiles(file)
    await expect(button(opened, "Ask Eli about the light")).toBeEnabled()
    await button(opened, "Keep the lamp burning").click()
    await expect(opened.locator(".end")).toContainText("Ending")
    expect(requests).toEqual([])
    expect(errors).toEqual([])

    await button(page, "Run test").click()
    const upload = page.locator(".dl-debug input[type=file]")
    await expect(button(page, "Load route")).toBeEnabled()
    await upload.setInputFiles(file)
    await expect(page.locator(".dl-transcript h2")).toHaveText(saved.scenes[3].title)
    await expect(button(page, "Show Ida the page")).toBeDisabled()
    const invalid = async (changes: object) =>
      upload.setInputFiles({
        ...file,
        buffer: Buffer.from(JSON.stringify({ ...JSON.parse(route.toString()), ...changes })),
      })
    await invalid({ sha256: "0".repeat(64) })
    await expect(page.locator(".dl-debug [role=alert]")).toContainText("different build")
    await invalid({ path: [path[1]] })
    await expect(page.locator(".dl-debug [role=alert]")).toContainText("Cannot read")
    await expect(button(page, "Ask Eli about the light")).toBeEnabled()
    await button(page, "Back").click()
    await expect(page.locator(".dl-transcript h2")).toHaveText("A Familiar Voice")
  } finally {
    await reader.close()
  }
})

test("offline reading supports translated choices, journal history, theme and the matching source archive", async ({
  page,
  signIn,
  browser,
}, info) => {
  await signIn(page, "editor")
  const project = example()
  project.objectives![0].published = true
  project.scenes[0].choices[0].translations = { fr: { text: "Répondre à l’appel", status: "final" } }
  await enter(page, project)
  await button(page.locator(".dl-tags"), "fr").click()
  await page.getByTitle("Fall back to source text").click()
  const local = info.outputPath("translated.html")
  await writeFile(local, await download(page, "Download HTML"))
  const ctx = await browser.newContext({ offline: true, viewport: { width: 360, height: 716 } })
  const reader = await ctx.newPage()
  try {
    await reader.goto(pathToFileURL(local).href)
    await button(reader, "Language").click()
    await reader.getByRole("menuitem", { name: /français/i }).click()
    await button(reader, "Répondre à l’appel").click()
    await expect(reader.locator("article")).toHaveAttribute("lang", "fr")
    await expect(reader.locator(".original").first()).toHaveText("Source text")
    await button(reader, "Journal").click()
    await expect(reader.locator("aside")).toContainText("Eli wants me to turn off the light")
    await reader.locator("aside").getByRole("button", { name: "Back · 1" }).click()
    await expect(button(reader, "Répondre à l’appel")).toBeVisible()
    await button(reader, "Settings").click()
    await reader.getByRole("menuitem", { name: "Light", exact: true }).click()
    await expect(reader.locator("html")).toHaveClass("light")
    await button(reader, "Settings").click()
    await reader.getByRole("menuitem", { name: "Larger text", exact: true }).click()
    await expect(reader.locator("article")).toHaveAttribute("data-large", "true")
    expect(await reader.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await button(reader, "Settings").click()
    const pending = reader.waitForEvent("download")
    await reader.getByRole("menuitem", { name: /Source code/ }).click()
    const source = await readFile(await (await pending).path())
    const archive = gunzipSync(source).toString("utf8")
    for (const path of [
      "crates/reader/src/lib.rs",
      "src/reader/main.tsx",
      "scripts/build-reader.mjs",
      "LICENSE",
      "NOTICES.txt",
    ])
      expect(archive.includes(path)).toBe(true)
    expect(archive.includes("Répondre à l’appel")).toBe(false)
    const bad = { format: "plotema-playtest-1", sha256: "wrong", locale: "", path: [] }
    await reader
      .locator("input")
      .setInputFiles({
        name: "bad.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(bad)),
      })
    await expect(reader.getByRole("alert")).toContainText("different build")
    await expect(button(reader, "Répondre à l’appel")).toBeEnabled()
  } finally {
    await ctx.close()
  }
})

test("return feedback on a different branch and draft a discussion on its exact choice", async ({
  page,
  signIn,
  browser,
}, info) => {
  await signIn(page, "editor")
  const project = example()
  project.objectives![0].published = true
  project.scenes[3].choices[0].translations = { fr: { text: "Interroger Eli", status: "final" } }
  const saved = await enter(page, project)
  await button(page.locator(".dl-tags"), "fr").click()
  await page.getByTitle("Fall back to source text").click()
  const local = info.outputPath("comments.html")
  await writeFile(local, await download(page, "Download HTML"))
  const ctx = await browser.newContext({ offline: true, viewport: { width: 1360, height: 930 } })
  const reader = await ctx.newPage()
  const dialog = reader.getByRole("dialog")
  const side = reader.getByRole("complementary", { name: "Feedback" })
  const errors: string[] = []
  reader.on("pageerror", (error) => errors.push(error.message))
  const body = "Why would Mara trust Eli after the storm?"
  const file = (buffer: Buffer) => ({ name: "test.json", mimeType: "application/json", buffer })
  try {
    await reader.goto(pathToFileURL(local).href)
    await button(reader, "Answer the call").click()
    await button(reader, "Continue").click()
    await button(reader, "Language").click()
    await reader.getByRole("menuitem", { name: /français/i }).click()
    await expect(button(reader, "Interroger Eli")).toBeVisible()
    await button(reader, "Feedback").click()
    await button(reader, "Add comment · Choice 1").click()
    await button(dialog, "Question").click()
    const field = dialog.getByRole("textbox")
    await field.fill(body)
    await field.press("1")
    await expect(field).toHaveValue(body + "1")
    await field.press("Backspace")
    await button(dialog, "Save").click()
    await expect(side).toContainText(body)
    await shot(reader, "feedback")
    await button(reader, "Back").click()
    await button(reader, "Back").click()
    await button(reader, "Language").click()
    await reader.getByRole("menuitem", { name: "Source text" }).click()
    await button(reader, "Check the logbook").click()
    await button(reader, "Continue").click()
    await expect(button(reader, "Show Ida the page")).toBeVisible()
    await button(reader, "Feedback").click()
    await button(reader, "Add comment · Line 1").click()
    await field.fill("I like the callback to the page.")
    await field.press("Control+Enter")
    await expect(side.locator("section")).toHaveCount(2)
    const result = await download(reader, "Save route")
    const route = JSON.parse(result.toString())
    expect(route.format).toBe("plotema-playtest-2")
    expect(route.locale).toBe("")
    expect(route.notes[0]).toEqual({
      body,
      kind: "choice",
      tag: "question",
      target: saved.scenes[3].choices[0].id,
      locale: "fr",
      path: [saved.scenes[0].choices[0].id, saved.scenes[1].choices[0].id],
    })
    expect(route.notes[1].path).toEqual(route.path)
    expect(route.notes[1].kind).toBe("line")
    await reader.reload()
    await reader.locator("input[type=file]").setInputFiles(file(result))
    await expect(side).toContainText(body)
    await button(side, "Replay visit").first().click()
    await expect(reader.locator("[data-feedback-focus]")).toContainText("Interroger Eli")
    await expect(button(reader, "Show Ida the page")).toHaveCount(0)
    const forged = structuredClone(route)
    forged.notes[0].path = route.path
    const wrong = file(Buffer.from(JSON.stringify(forged)))
    await reader.locator("input[type=file]").setInputFiles(wrong)
    await expect(reader.getByRole("alert")).toContainText("Cannot read")
    await expect(reader.locator("[data-feedback-focus]")).toContainText("Interroger Eli")
    await button(page, "Run test").click()
    const upload = page.locator(".dl-debug input[type=file]")
    await upload.setInputFiles(file(result))
    const panel = page.locator(".dl-feedback")
    const items = panel.locator(".dl-feedback-item")
    await expect(items).toHaveCount(2)
    await expect(button(page, "Show Ida the page")).toBeEnabled()
    await panel.getByRole("textbox").fill("storm")
    await expect(items).toHaveCount(1)
    await button(items, "Replay visit").click()
    await expect(page.locator(".dl-transcript [data-note]")).toContainText("Interroger Eli")
    await expect(button(page, "Show Ida the page")).toBeDisabled()
    await shot(page, "feedback-author")
    await upload.setInputFiles(wrong)
    await expect(page.locator(".dl-debug [role=alert]")).toContainText("Cannot read")
    await expect(items).toContainText(body)
    await button(panel, "Return to saved route").click()
    await expect(button(page, "Show Ida the page")).toBeEnabled()
    await button(items, "Draft comment").click()
    const draft = page.getByRole("dialog")
    await expect(draft.getByLabel("Comment", { exact: true })).toHaveValue(
      /Interroger Eli.*\n\nWhy would Mara/s,
    )
    await expect(draft).toContainText("Ask Eli about the light")
    await button(draft, "Add comment").click()
    await expect(page.locator(".review-panel")).toContainText(body)
    await tab(page, "Delivery").click()
    await button(page, "Run test").click()
    await expect(items).toHaveCount(2)
    await expect(button(page, "Show Ida the page")).toBeEnabled()
    expect((await invoke(page, "get", { id: saved.id })).revision).toBe(saved.revision)
    expect(errors).toEqual([])
  } finally {
    await ctx.close()
  }
})

test("a reader can revise feedback after rewinding, protect unsaved notes and remove the final one", async ({
  page,
  signIn,
  browser,
}, info) => {
  await signIn(page, "editor")
  const project = example()
  project.objectives![0].published = true
  const saved = await enter(page, project)
  const local = info.outputPath("feedback.html")
  await writeFile(local, await download(page, "Download HTML"))
  const ctx = await browser.newContext({ offline: true, viewport: { width: 320, height: 690 } })
  const reader = await ctx.newPage()
  const dialog = reader.getByRole("dialog")
  const panel = reader.getByRole("complementary", { name: "Feedback" })
  const field = dialog.getByRole("textbox")
  const fits = () => reader.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  try {
    await reader.goto(pathToFileURL(local).href)
    const original = await download(reader, "Save route")
    const load = () =>
      reader
        .locator("input[type=file]")
        .setInputFiles({ name: "original.json", mimeType: "application/json", buffer: original })
    await button(reader, "Settings").click()
    await reader.getByRole("menuitem", { name: "Light", exact: true }).click()
    await button(reader, "Answer the call").click()
    await button(reader, "Feedback").click()
    await button(reader, "Add comment · Scene").click()
    await button(dialog, "Highlight").click()
    await expect(button(dialog, "Save")).toBeDisabled()
    await field.fill("x".repeat(2001))
    await expect(button(dialog, "Save")).toBeDisabled()
    await field.fill("This works.")
    await shot(reader, "feedback-mobile-form")
    expect(await fits()).toBe(true)
    await button(dialog, "Save").click()
    await expect(panel).toContainText("This works.")
    await button(reader, "Back").click()
    await button(reader, "Feedback").click()
    await button(panel, "Edit").click()
    await expect(dialog).toContainText("A Familiar Voice")
    await expect(button(dialog, "Highlight")).toHaveAttribute("aria-pressed", "true")
    await field.fill("The voice on the radio gave me chills.")
    await button(dialog, "Save").click()
    await expect(panel).toContainText("The voice on the radio gave me chills.")
    await load()
    await expect(dialog).toContainText("unsaved feedback")
    await button(dialog, "Cancel").click()
    await expect(panel).toContainText("The voice on the radio gave me chills.")
    expect(await fits()).toBe(true)
    await shot(reader, "feedback-mobile")
    const updated = JSON.parse((await download(reader, "Save route")).toString())
    expect(updated.path).toEqual([])
    expect(updated.notes).toEqual([
      {
        kind: "scene",
        target: saved.scenes[1].id,
        body: "The voice on the radio gave me chills.",
        tag: "highlight",
        path: [saved.scenes[0].choices[0].id],
        locale: "",
      },
    ])
    await button(panel, "Replay visit").click()
    await expect(reader.locator("h1")).toHaveText("A Familiar Voice")
    await button(reader, "Feedback").click()
    await button(panel, "Delete").click()
    await button(dialog, "Cancel").click()
    await button(panel, "Delete").click()
    await button(dialog, "Delete").click()
    await expect(panel.locator("section")).toHaveCount(0)
    await load()
    await button(dialog, "Load route").click()
    await expect(reader.locator("h1")).toHaveText("The Night Watch")
    expect(await download(reader, "Save route")).toEqual(original)
  } finally {
    await ctx.close()
  }
})

test("replaying a note returns to its page in a long scene and a new report resets the filters", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const scene = project.scenes[0]
  scene.blocks = Array.from({ length: 170 }, (_, i) => ({
    id: "signal-" + i,
    kind: "dialogue" as const,
    speaker: project.characters[0].id,
    text: "Signal " + i,
  }))
  await enter(page, project)
  const sha256 = await page.locator(".dl-hash code").textContent()
  await button(page, "Run test").click()
  const upload = page.locator(".dl-debug input[type=file]")
  const load = (body: string) =>
    upload.setInputFiles({
      name: "notes.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          format: "plotema-playtest-2",
          sha256,
          path: [],
          locale: "",
          notes: [{ kind: "line", target: "signal-162", tag: "problem", body, path: [], locale: "" }],
        }),
      ),
    })
  await load("The transmission cuts short.")
  const panel = page.locator(".dl-feedback")
  const current = page.locator(".dl-cue[data-note]")
  await panel.getByRole("textbox").fill("cuts")
  await button(panel, "Replay visit").click()
  await expect(current).toContainText("Signal 162")
  await expect(current).toBeInViewport()
  await page
    .locator(".dl-transcript .play-pages")
    .first()
    .getByRole("button", { name: /81–160/ })
    .click()
  await expect(page.locator(".dl-cue").first()).toContainText("Signal 80")
  await button(panel, "Replay visit").click()
  await expect(current).toBeInViewport()
  await load("This needs a pause.")
  await expect(panel.getByRole("textbox")).toHaveValue("")
  await expect(panel).toContainText("This needs a pause.")
})

test("a story update rebuilds the exact engine export from a selected saved revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const first = await invoke(page, "save", { project: example() })
  const { content } = await invoke<{ content: string }>(page, "runtimeBuild", {
    project: first, options: releaseDefaults, emit: true,
  })
  const before = Buffer.from(content)
  first.scenes[0].choices[0].label = "Walk to the lighthouse"
  const middle = await invoke(page, "save", { project: first })
  middle.scenes[0].choices[0].label = "Wait for the last ferry ⛴"
  const latest = await enter(page, middle)
  const after = await download(page, "Download JSON")
  const open = async () => {
    await button(page, "Game engine").click()
    await page.getByRole("menuitem", { name: "Story update" }).click()
    await expect(page.locator(".dl-update-head strong")).toHaveText("#2 #3")
  }
  await open()
  const dialog = page.getByRole("dialog", { name: "Story update" })
  const search = dialog.getByRole("combobox", { name: "Earlier revision" })
  await search.fill("#1")
  await page.getByRole("option").filter({ hasText: "#1" }).click()
  await expect(dialog.locator(".dl-update-checks code")).toHaveText([before, after].map(
    (data) => createHash("sha256").update(data).digest("hex"),
  ))
  await shot(page, "update")
  await page.setViewportSize({ width: 390, height: 812 })
  const save = button(dialog, "Download update")
  await expect(save).toBeInViewport({ ratio: 1 })
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await shot(page, "update-narrow")
  const request = page.waitForEvent("download")
  await save.click()
  const file = await request
  expect(file.suggestedFilename()).toBe(latest.title + "-r1-r3.plotemaupdate")
  const data = await readFile(await file.path())
  expect(data.length).toBeLessThan(after.length)
  const patch = JSON.parse(data.toString())
  expect(patch.format).toBe("plotema-update-1")
  const restored = Buffer.concat(patch.parts.map((part: { copy?: [number, number]; insert?: string }) =>
    part.copy ? before.subarray(part.copy[0], part.copy[0] + part.copy[1]) : Buffer.from(part.insert!),
  ))
  expect(restored).toEqual(after)
  await open()
  latest.scenes[0].choices[0].label = "A concurrent change"
  await invoke(page, "save", { project: latest })
  await save.click()
  await expect(dialog.getByRole("alert")).toBeVisible()
})
