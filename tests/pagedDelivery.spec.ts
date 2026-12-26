import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { expect, type Page, type Locator } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Asset, type Project, type Scene } from "../src/model"
import { releaseDefaults, type Build } from "../src/deliveryModel"
import type { Check } from "../src/localization"
import type { Arrival } from "../src/pathComparison"
import type { Rehearsal } from "../src/responseDeskModel"
import type { ReviewList } from "../src/reviewModel"
import { versionOf, type Run, type StoryTest } from "../src/storyTests"
import { blankEntry } from "../src/worldModel"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"
import { wave } from "./wave"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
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
async function download(page: Page, link: Locator) {
  const request = page.waitForEvent("download")
  await link.click()
  return readFile(await (await request).path())
}
const title = "Night service"
const source = "The train is arriving."
const question = "Stay until dawn"
const response = "The last ferry left without us."
const target = "Attendre le matin"
const translation = "Le dernier ferry est parti sans nous."
function sample() {
  const p = makeProject(title, "Signal box")
  p.characters = [{ id: "keeper", name: "Lee", description: "PRIVATE biography", color: "#87aa99" }]
  const hub = p.scenes[0]
  hub.notes = "PRIVATE instructions"
  const first = makeBlock("dialogue", source, "keeper")
  first.meta = { translations: { fr: { text: "Le train arrive.", status: "final" } } }
  hub.blocks = [makeBlock("action", "PRIVATE movement"), first]
  const end = makeScene("After midnight")
  const reply = makeBlock("dialogue", response, "keeper")
  reply.meta = { translations: { fr: { text: translation, status: "final" } } }
  end.blocks = [reply]
  hub.choices = [{ ...makeChoice(end.id, question), translations: { fr: { text: target, status: "final" } } }]
  p.scenes.push(end)
  p.outline = p.scenes.map((s) => ({ type: "scene" as const, id: s.id }))
  return p
}
async function open(page: Page) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await button(page.locator(".pg-head"), "Delivery").click()
  const modal = page.getByRole("dialog", { name: "Delivery", exact: true })
  await expect(modal.locator(".dl-hash code")).toBeVisible()
  return modal
}
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

test("deliver the same reachable story and a playable update across in-place growth and return", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const draft = sample()
  const clip = await invoke<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  draft.assets = [{ ...clip, id: "dub", name: "PRIVATE studio.wav", description: "" }]
  draft.scenes[0].blocks[1].meta!.voiceTracks = { fr: { voice: "pickup", audioId: "dub" } }
  draft.scenes[1].blocks[0].meta!.voiceTracks = { fr: { voice: "recorded", audioId: "dub" } }
  const project = await invoke(page, "save", { project: draft })
  const { id } = project
  const options = { ...releaseDefaults, locales: ["fr"] }
  const full = await invoke<Build>(page, "runtimeBuild", { project, options, emit: true })
  const notes = growCastProject(project)
  // The second playable scene lands after two full directory pages.
  project.scenes.push(...project.scenes.splice(1, 1))
  project.outline!.push(...project.outline!.splice(1, 1))
  await invoke(page, "expandScript", { id, revision: 1, project })
  const calls: string[] = []
  const sizes: number[] = []
  page.on("request", (r) => {
    if (!r.url().endsWith("/api/call")) return
    const { action } = r.postDataJSON()
    calls.push(action)
    if (action.startsWith("scriptRuntime")) sizes.push(r.postDataBuffer()!.length)
  })
  const modal = await open(page)
  const audio = modal.getByTitle("Include audio references")
  const dubs = modal.locator(".dl-voice .dl-dubs")
  await audio.click()
  await expect(modal.locator(".dl-voice")).toBeVisible()
  await expect(dubs).toHaveCount(0)
  await button(modal.locator(".dl-tags"), "fr").click()
  // Only the line on the last page is ready. The pickup still has a linked WAV.
  await expect(dubs.locator("dl > div > dt")).toHaveText(["fr"])
  await expect(dubs.locator("dl > div > dd")).toHaveText(["1 / 2"])
  await audio.click()
  const link = button(modal, "Download JSON")
  await expect(modal.locator(".dl-coverage")).toContainText("fr")
  await expect(dubs).toHaveCount(0)
  const data = await download(page, link)
  const pkg = JSON.parse(data.toString())
  expect(pkg).toEqual({ ...JSON.parse(full.content!), revision: 2 })
  expect(data.toString()).not.toContain("PRIVATE")
  expect(data.toString()).not.toContain(clip.hash)
  expect(data.toString()).not.toContain("Late station")
  expect(await modal.locator(".dl-hash code").textContent()).toBe(digest(data))
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/delivery-" + browserName + ".png" })
  for (const engine of ["Unreal Engine", "Unity"]) {
    await button(modal, "Game engine").click()
    const bytes = await download(page, page.getByRole("menuitem", { name: new RegExp(engine) }))
    expect(bytes).toEqual(data)
  }
  await button(modal, "Game engine").click()
  await page.getByRole("menuitem", { name: "Story update" }).click()
  const update = page.getByRole("dialog", { name: "Story update" })
  await expect(update.locator(".dl-update-checks code")).toHaveText([full.report.sha256, digest(data)])
  const file = await download(page, button(update, "Download update"))
  expect(JSON.parse(file.toString()).format).toBe("plotema-update-1")
  await expect(update).toHaveCount(0)
  await button(modal, "Run test").click()
  await button(modal.locator(".dl-test"), "Language").click()
  await page.getByRole("menuitem", { name: "fr", exact: true }).click()
  await button(modal, target).click()
  await expect(modal.locator(".dl-transcript")).toContainText(translation)
  if (out) await page.screenshot({ path: out + "/play-" + browserName + ".png" })
  await button(modal, "Back").click()
  await expect(button(modal, target)).toBeEnabled()
  expect(calls.filter((s) => ["get", "save", "runtimeBuild", "runtimePlay"].includes(s))).toEqual([])
  expect(calls.filter((s) => s === "scriptCards").length).toBeGreaterThanOrEqual(3)
  expect(calls).toContain("scriptRuntimePlay")
  expect(Math.max(...sizes)).toBeLessThan(1024)
  await button(modal.locator("header").first(), "Close").click()
  await invoke(page, "saveScriptCards", { id, revision: 2, notes })
  const returned = await invoke(page, "compactScript", { id, revision: 3 })
  expect(returned.id).toBe(id)
  const after = await invoke<Build>(page, "runtimeBuild", { project: returned, options, emit: true })
  expect(JSON.parse(after.content!)).toEqual({ ...pkg, revision: 4 })
})

test("repair a final translation across script growth and return with only its dub marked for pickup", async ({
  page, signIn,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const draft = sample()
  const clip = await invoke<Asset>(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  draft.assets = [{ ...clip, id: "dub", name: "PRIVATE studio.wav", description: "" }]
  const reply = draft.scenes[1].blocks[0]
  reply.text = source
  reply.meta = {
    voice: "recorded",
    translations: {
      fr: { text: "Le train entre en gare.", status: "final" },
      it: { text: "Il treno arriva.", status: "final" },
    },
    voiceTracks: {
      fr: { voice: "recorded", audioId: "dub" },
      it: { voice: "recorded", audioId: "dub" },
    },
  }
  const project = await invoke(page, "save", { project: draft })
  const { id } = project
  const [partner, last] = project.scenes
  const approved = partner.blocks[1].meta!.translations!.fr
  const check = async (project: Project) => {
    const report = await invoke<Check>(page, "localizationCheck", { project, locale: "fr" })
    expect(report.truncated).toBe(false)
    return report.issues.filter((issue) => issue.code === "inconsistent").map((issue) => issue.id)
  }
  expect(await check(project)).toEqual([partner.blocks[1].id, reply.id])
  const notes = growCastProject(project)
  project.scenes.push(...project.scenes.splice(1, 1))
  project.outline!.push(...project.outline!.splice(1, 1))
  await invoke(page, "expandScript", { id, revision: 1, project })
  const calls: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) calls.push(r.postDataJSON().action)
  })
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await page.getByRole("tab", { name: "Script text" }).click()
  const directory = page.locator(".pg-directory")
  await button(directory, "Paragraph filters").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filters.getByRole("combobox", { name: "Target language" }).fill("fr")
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await filters.getByRole("button", { name: /Quality checks/ }).click()
  await page.getByRole("option", { name: "Inconsistent final translations", exact: true }).click()
  await button(filters, "Show results").click()
  const rows = directory.getByRole("option")
  await expect(rows).toHaveCount(2)
  await rows.filter({ hasText: last.title }).click()
  await button(page.locator(".pg-right"), "Compare translations").click()
  const compare = page.getByRole("dialog", { name: "Compare translations", exact: true })
  await expect(compare).toContainText(approved.text)
  await button(compare, "Use as draft").click()
  const edit = page.getByRole("dialog", { name: "Translate scene", exact: true })
  const status = button(edit, "Translation status · " + reply.id)
  await expect(status).toContainText("Draft")
  await status.click()
  await page.getByRole("menuitem", { name: "Final", exact: true }).click()
  await button(edit, "Save changes · 1").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  await expect(directory).toContainText("All checked final translations are consistent.")
  expect(calls.filter((s) => ["get", "save", "openProject", "scriptTransfer"].includes(s))).toEqual([])

  const options = { ...releaseDefaults, locales: ["fr"] }
  const paged = await invoke<Build>(page, "scriptRuntimeBuild", { id, revision: 3, options, emit: true })
  const pkg = JSON.parse(paged.content!)
  expect(pkg.translations.fr).toEqual({
    [partner.blocks[1].id]: approved.text,
    [partner.choices[0].id]: target,
    [reply.id]: approved.text,
  })
  const expected = structuredClone(last)
  expected.blocks[0].meta!.translations!.fr = approved
  expected.blocks[0].meta!.voiceTracks!.fr.voice = "pickup"
  const saved = await invoke<{ scene: Scene }>(page, "scriptScene", {
    id, revision: 3, sceneId: last.id, position: project.scenes.length - 1,
  })
  expect(saved.scene).toEqual(expected)
  await invoke(page, "saveScriptCards", { id, revision: 3, notes })
  await invoke(page, "compactScript", { id, revision: 4 })
  const reopened = await invoke(page, "get", { id })
  expect(reopened.revision).toBe(5)
  expect(reopened.scenes[0]).toEqual(partner)
  expect(reopened.scenes.at(-1)).toEqual(expected)
  expect(reopened.assets).toEqual(project.assets)
  expect(await check(reopened)).toEqual([])
  const full = await invoke<Build>(page, "runtimeBuild", { project: reopened, options, emit: true })
  expect(JSON.parse(full.content!)).toEqual({ ...pkg, revision: 5 })
})

test("edit the last page of a full glossary from a delivery issue beyond the first page of scenes", async ({
  page, signIn,
}) => {
  test.setTimeout(45000)
  await signIn(page, "editor")
  const project = sample()
  const block = project.scenes[1].blocks[0]
  block.meta!.translations!.fr.status = "review"
  project.scenes.splice(1, 0, ...Array.from({ length: 257 }, (_, i) => makeScene("Waiting " + i)))
  project.outline = project.scenes.map(({ id }) => ({ type: "scene", id }))
  const last = "z".repeat(220)
  project.glossary = Array.from({ length: 2000 }, (_, i) => ({
    id: "term" + i, locale: i < 21 ? "fr" : "it", source: i === 20 ? last : "Source " + i,
    target: "Term " + i, alternatives: [], notes: "", caseSensitive: false,
  }))
  const { id } = await invoke(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "en", theme: "dark" })))
  await page.reload()
  const modal = await open(page)
  await button(modal.locator(".dl-tags"), "fr").click()
  const issue = modal.locator(".dl-issue").filter({ hasText: response })
  await button(issue, "Localize").click()
  const edit = page.getByRole("dialog", { name: "Translate scene" })
  const launch = button(edit, "Glossary")
  await launch.press("Enter")
  const list = page.getByRole("dialog", { name: "Glossary · fr", exact: true })
  await expect(button(list, "Add term")).toBeDisabled()
  await expect(list).toContainText("This project already has 2,000 terms.")
  await page.setViewportSize({ width: 320, height: 720 })
  await button(list, "Glossary · 21–21").press("Enter")
  const row = list.locator(".lz-dictionary button").filter({ hasText: last })
  await expect(row).toBeVisible()
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  if (process.env.PLOTEMA_GLOSSARY_SHOTS)
    await page.screenshot({ path: "target/glossary-long.png", animations: "disabled" })
  await row.press("Enter")
  const form = page.getByRole("dialog", { name: "Edit term · fr", exact: true })
  await form.getByLabel("Source term").fill("ferry")
  await form.getByLabel("Preferred translation").fill("traversier")
  await button(form, "Save").press("Enter")
  await expect(edit).toHaveCount(0)
  await page.setViewportSize({ width: 1510, height: 950 })
  await expect(issue).toContainText("Translation needs approval")
  await button(issue, "Localize").click()
  await button(edit, "Translation memory · " + block.id).click()
  const memory = page.getByRole("dialog", { name: "Translation memory", exact: true })
  const warning = memory.getByRole("status").filter({ hasText: "Expected term" })
  await expect(warning).toContainText("ferry → traversier")
  await button(memory, "Cancel").click()
  await edit.getByLabel("Translation · " + block.id, { exact: true }).fill("Le dernier traversier est parti.")
  await expect(launch).toBeDisabled()
  const result = await invoke<{ total: number; terms: unknown[] }>(page, "scriptGlossary", { id, revision: 2, locale: "fr" })
  expect(result.total).toBe(2000)
  expect(result.terms).toHaveLength(21)
  expect(result.terms.at(-1)).toEqual({ ...project.glossary[20], source: "ferry", target: "traversier" })

  // Delivery has revision 2 while the reader behind it still has revision 1.
  await button(edit, "Undo · " + block.id).click()
  await button(edit, "Translation memory · " + block.id).click()
  await button(memory, "Show matching entries · ferry").press("Enter")
  await expect(modal).toHaveCount(0)
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  await expect(page.locator(".pg-active-filter")).toContainText("ferry")
  const rows = page.locator(".pg-list [role=option]")
  await expect(rows).toHaveCount(1)
  await expect(rows.locator("mark")).toHaveText("ferry")
})

test("resolve an unapproved line in place and stop exporting if another writer saves", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "editor")
  const p = sample()
  const block = p.scenes[1].blocks[0]
  block.meta = { translations: { fr: { text: "PRIVATE draft", status: "draft" } } }
  const { id } = await invoke(page, "createPagedScript", { project: p })
  const modal = await open(page)
  const link = button(modal, "Download JSON")
  await button(modal.locator(".dl-tags"), "fr").click()
  const issue = modal.locator(".dl-issue").filter({ hasText: response })
  await expect(issue).toContainText("Translation needs approval")
  await expect(link).toBeDisabled()
  await button(issue, "Localize").click()
  const edit = page.getByRole("dialog", { name: "Translate scene" })
  const field = edit.getByLabel("Translation · " + block.id, { exact: true })
  await expect(field).toHaveValue("PRIVATE draft")
  await field.fill(translation)
  await button(edit, "Translation status · " + block.id).click()
  await page.getByRole("menuitem", { name: "Final", exact: true }).click()
  await button(edit, "Save changes · 1").click()
  await expect(edit).toHaveCount(0)
  await expect(modal.locator(".dl-hash code")).toBeVisible()
  await expect(button(modal.locator(".dl-tags"), "fr")).toHaveAttribute("aria-pressed", "true")
  const data = await download(page, link)
  expect(JSON.parse(data.toString()).translations.fr[block.id]).toBe(translation)
  expect(data.toString()).not.toContain("PRIVATE")
  const { version } = await invoke<{ version: number }>(page, "projectAccess", { id })
  await invoke(page, "updateProjectAccess", {
    id,
    version,
    owner: users.editor.username,
    members: [{ username: users.successor.username, access: "reviewer" }],
  })
  const peer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    const { origin } = new URL(peer.url())
    const options = { ...releaseDefaults, locales: ["fr"] }
    const approval = { locale: "fr", filter: { query: "", kind: "", status: "" } }
    for (const [action, extra] of [
      ["scriptRuntimeBuild", { options, emit: true }],
      ["scriptRuntimePlay", { options, path: [], locale: "fr" }],
      ["previewScriptApproval", approval],
      ["applyScriptApproval", { ...approval, expected: 1, requestId: crypto.randomUUID() }],
    ] as const) {
      const res = await peer.request.post(origin + "/api/call", {
        headers: { Origin: origin },
        data: {
          username: users.successor.username,
          action,
          payload: { id, revision: 2, ...extra },
        },
      })
      expect([403, 404]).toContain(res.status())
      expect(await res.text()).not.toContain(translation)
    }
  } finally {
    await peer.close()
  }
  await page.bringToFront()
  await invoke(page, "saveScriptCards", {
    id,
    revision: 2,
    notes: [{ id: p.scenes[0].id, before: p.scenes[0].notes, after: "Editorial note" }],
  })
  const files: string[] = []
  page.on("download", (f) => files.push(f.suggestedFilename()))
  await link.click()
  await expect(modal.getByText("A newer revision is available.")).toBeVisible()
  await expect(modal.locator(".dl-hash")).toHaveCount(0)
  await button(modal, "Load latest").click()
  await expect(modal).toHaveCount(0)
  await button(page.locator(".pg-head"), "Delivery").click()
  await expect(modal.locator(".dl-hash code")).toBeVisible()
  expect(files).toEqual([])
  expect(JSON.parse((await download(page, link)).toString()).revision).toBe(3)
})

function platform(n: number, text = `Quai ${n} · {train}`) {
  const line = makeBlock("dialogue", `Platform ${n} · {train}`, "keeper")
  line.meta = {
    translations: {
      fr: { text, status: "draft" },
      de: { text: `Gleis ${n} · {train}`, status: "review" },
    },
  }
  return line
}

function approvalProject() {
  const project = sample()
  const first = project.scenes[0]
  first.blocks = Array.from({ length: 40 }, (_, i) => platform(i + 1))
  first.choices[0].translations = { fr: { text: target, status: "review" } }
  return project
}

async function approvals(page: Page, project: Project) {
  const { id } = await invoke(page, "createPagedScript", { project })
  const delivery = await open(page)
  await button(delivery.locator(".dl-tags"), "fr").click()
  await button(delivery, "Approve results").click()
  const dialog = page.getByRole("dialog", {
    name: "Approve results",
    exact: true,
  })
  const rows = dialog.getByRole("article")
  const preview = page.getByRole("dialog", {
    name: "Approve as final",
    exact: true,
  })
  async function saved(position: number) {
    const { scene } = await invoke<{ scene: Scene }>(page, "scriptScene", {
      id,
      revision: 2,
      position,
      sceneId: project.scenes[position].id,
    })
    return scene
  }
  return { id, delivery, dialog, rows, preview, saved }
}

for (const from of ["delivery", "approval"] as const) {
  test("recheck editing access when repairing a translation from " + from, async ({ page, browser, signIn }) => {
    await signIn(page, "editor")
    const project = sample()
    const scene = project.scenes[1]
    const line = platform(2, "Ancien quai")
    scene.blocks = [line]
    const { id } = await invoke(page, "createPagedScript", { project })
    async function grant(access: "editor" | "reviewer") {
      const { version } = await invoke<{ version: number }>(page, "projectAccess", { id })
      await invoke(page, "updateProjectAccess", {
        id, version, owner: users.editor.username, members: [{ username: users.successor.username, access }],
      })
    }
    await grant("editor")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "successor")
      const delivery = await open(peer)
      await button(delivery.locator(".dl-tags"), "fr").click()
      let edit: Locator
      if (from === "approval") {
        await button(delivery, "Approve results").click()
        const entries = peer.getByRole("dialog", { name: "Approve results" }).getByRole("article")
        edit = button(entries.filter({ hasText: line.text }), "Translate scene · " + scene.title)
      } else {
        edit = button(delivery.locator(".dl-issue").filter({ hasText: line.text }), "Localize")
      }
      await expect(edit).toBeEnabled()
      const writes: string[] = []
      let downgraded = false
      await peer.route("**/api/call", async (route) => {
        const { action, payload } = route.request().postDataJSON()
        if (action.startsWith("save") || action === "applyScriptApproval") writes.push(action)
        if (!downgraded && action === "scriptScene" && payload.sceneId === scene.id) {
          downgraded = true
          await grant("reviewer")
        }
        await route.continue()
      })
      const request = peer.waitForResponse((response) =>
        response.url().endsWith("/api/call") && response.request().postDataJSON().action === "scriptScene",
      )
      await edit.click()
      const reply = await request
      expect(reply.status()).toBe(403)
      expect(reply.request().postDataJSON().payload).toMatchObject({ editorOnly: true, sceneId: scene.id, revision: 1 })
      await expect(delivery).toHaveCount(0)
      await expect(peer.getByRole("dialog", { name: "Translate scene" })).toHaveCount(0)
      await expect(peer.locator('.p-access [data-access="reviewer"]')).toBeVisible()
      await expect(peer.locator("td.p-revision")).toHaveText("1")
      await button(peer, title).click()
      await expect(peer.locator(".read-chapter")).toContainText(source)
      await expect(button(peer.locator(".pg-head"), "Delivery")).toHaveCount(0)
      expect(writes).toEqual([])
    } finally {
      await peer.close()
    }
  })
}

test("retry a failed approval repair on a narrow screen and refuse to edit a stale scene", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = sample()
  const scene = project.scenes[1]
  const line = platform(2, "Ancien quai")
  scene.blocks = [line]
  project.scenes.push({ ...makeScene("Closed"), omitted: true, productionNumber: "3", blocks: [platform(3, " ")] })
  project.outline!.push({ type: "scene", id: project.scenes[2].id })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
  await page.reload()
  const { id, dialog, rows, delivery } = await approvals(page, project)
  await page.setViewportSize({ width: 360, height: 740 })
  const broken = rows.filter({ hasText: line.text })
  await expect(broken).toContainText("Placeholder mismatch")
  await expect(rows.filter({ hasText: "Platform 3" })).toContainText("Omitted")
  await expect(rows.filter({ hasText: "Platform 3" }).getByRole("button")).toHaveCount(0)
  const edit = button(broken, "Translate scene · " + scene.title)
  if (process.env.PLOTEMA_GLOSSARY_SHOTS)
    await page.screenshot({ path: "target/approval-narrow.png", animations: "disabled" })
  const actions: string[] = []
  let offline = true
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "scriptScene" && payload.sceneId === scene.id) {
      expect(payload).toMatchObject({ id, revision: 1, position: 1 })
      if (offline) return route.abort("failed")
    }
    await route.continue()
  })
  await expect(edit).toBeInViewport()
  await edit.click()
  await expect(dialog.getByRole("alert")).toBeVisible()
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  offline = false
  await edit.click()
  const translation = page.getByRole("dialog", { name: "Translate scene", exact: true })
  await expect(translation.getByLabel("Translation · " + line.id, { exact: true })).toHaveValue("Ancien quai")
  await button(translation, "Cancel").click()
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  await invoke(page, "saveScriptCards", {
    id, revision: 1, notes: [{ id: scene.id, before: scene.notes, after: "Edited elsewhere" }],
  })
  await edit.click()
  await expect(delivery.getByText("A newer revision is available.")).toBeVisible()
  await button(delivery, "Load latest").click()
  await expect(delivery).toHaveCount(0)
  await expect(translation).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  expect(actions.filter((s) => ["get", "openProject", "saveScriptTranslations", "applyScriptApproval"].includes(s))).toEqual([])
})

test("paged approval keeps a line and a choice selected across pages and retries one lost reply", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = approvalProject()
  const { delivery, dialog, rows, preview, saved } = await approvals(page, project)
  const attempts: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "applyScriptApproval") {
      attempts.push(payload.requestId)
      if (attempts.length === 1) {
        expect((await route.fetch()).status()).toBe(200)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  await expect(rows).toHaveCount(40)
  await expect(rows.first()).toContainText("Quai 1")
  await rows.first().getByRole("checkbox").press("Space")
  await button(dialog, "Next page").press("Enter")
  const choice = rows.filter({ hasText: question }).getByRole("checkbox")
  await expect(choice).toBeFocused()
  await page.keyboard.press("Space")
  await button(dialog, "Previous page").press("Enter")
  await expect(rows).toHaveCount(40)
  await expect(rows.first().getByRole("checkbox")).toBeFocused()
  await expect(rows.first().getByRole("checkbox")).toBeChecked()
  await button(dialog, "Mark final").click()
  await expect(preview.locator(".pa-count")).toHaveText("fr · 2")
  await page.keyboard.press("Escape")
  await expect(preview).toHaveCount(0)
  expect(attempts).toEqual([])
  await button(dialog, "Next page").click()
  await expect(choice).toBeChecked()
  await button(dialog, "Mark final").click()
  await button(preview, "Confirm").click()
  await expect(delivery.getByText("Revision 2", { exact: true })).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(button(delivery.locator(".dl-tags"), "fr")).toHaveAttribute("aria-pressed", "true")
  expect(attempts).toHaveLength(2)
  expect(attempts[0]).toBeTruthy()
  expect(attempts[1]).toBe(attempts[0])
  const first = await saved(0)
  expect(first.choices[0].translations).toEqual({
    fr: { text: target, status: "final" },
  })
  expect(first.blocks[0].meta?.translations).toEqual({
    fr: { text: "Quai 1 · {train}", status: "final" },
    de: { text: "Gleis 1 · {train}", status: "review" },
  })
  expect(first.blocks.slice(1).map((b) => b.meta?.translations)).toEqual(
    project.scenes[0].blocks.slice(1).map((b) => b.meta?.translations),
  )
})

test("paged approval applies the filter across scenes and skips every exception", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = approvalProject()
  const end = project.scenes[1]
  const ready = platform(44)
  ready.meta!.translations!.fr.status = "final"
  end.blocks.push(platform(41), platform(42, " "), platform(43, "Quai sans numéro"), ready)
  const omitted = {
    ...makeScene("Closed station"),
    productionNumber: "3",
    omitted: true,
    blocks: [platform(45)],
  }
  project.scenes.push(omitted)
  project.outline!.push({ type: "scene", id: omitted.id })
  const { delivery, dialog, rows, preview, saved } = await approvals(page, project)
  const actions: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
  })
  await rows.first().getByRole("checkbox").press("Space")
  await button(dialog, "Translation language").click()
  await page.getByRole("menuitem", { name: /Deutsch/ }).click()
  await expect(rows.first()).toContainText("Gleis 1")
  await expect(rows.first().getByRole("checkbox")).not.toBeChecked()
  await button(dialog, "Translation language").click()
  await page.getByRole("menuitem", { name: /Français/ }).click()
  await expect(rows.first()).toContainText("Quai 1")
  await button(dialog, "Next page").click()
  await expect(rows).toHaveCount(7)
  await dialog.getByRole("textbox", { name: "Find text, scene, speaker or ID" }).fill("Platform")
  await expect(rows).toHaveCount(40)
  await button(dialog, "Next page").click()
  await expect(rows).toHaveCount(5)
  const exceptions = ["Missing translation", "Placeholder mismatch", "Final", "Omitted"]
  for (const [i, reason] of exceptions.entries()) {
    const row = rows.filter({ hasText: "Platform " + (42 + i) })
    await expect(row).toContainText(reason)
    await expect(row.getByRole("checkbox")).toHaveCount(0)
  }
  await button(dialog, "Approve results").click()
  await expect(preview.locator(".pa-count")).toHaveText("fr · 41")
  await expect(preview).toContainText("Scenes · 2")
  for (const reason of exceptions) {
    await expect(preview.locator(".pa-summary")).toContainText(reason + " · 1")
  }
  await button(preview, "Confirm").click()
  await expect(delivery.getByText("Revision 2", { exact: true })).toBeVisible()
  await expect(dialog).toHaveCount(0)
  expect(actions).toContain("previewScriptApproval")
  expect(actions.filter((s) => ["get", "openProject", "save", "scriptScene"].includes(s))).toEqual([])
  const first = await saved(0)
  expect(first.blocks.map((b) => b.meta?.translations?.fr.status)).toEqual(Array(40).fill("final"))
  expect(first.choices[0].translations).toEqual(project.scenes[0].choices[0].translations)
  const next = await saved(1)
  expect(next.blocks[1].meta?.translations?.fr.status).toBe("final")
  expect(next.blocks.slice(2).map((b) => b.meta?.translations)).toEqual(
    end.blocks.slice(2).map((b) => b.meta?.translations),
  )
  expect((await saved(2)).blocks[0].meta?.translations).toEqual(omitted.blocks[0].meta?.translations)
})

test("paged approval declines a stale preview without changing the translated choice", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const first = project.scenes[0]
  first.choices[0].translations!.fr.status = "review"
  first.blocks[1].meta!.translations!.fr.status = "review"
  const { id, delivery, dialog, rows, preview, saved } = await approvals(page, project)
  await button(dialog, "Status").click()
  await page.getByRole("menuitem", { name: "In review", exact: true }).click()
  await expect(rows).toHaveCount(2)
  await rows.first().getByRole("checkbox").press("Space")
  await button(dialog, "Type").click()
  await page.getByRole("menuitem", { name: "Choices", exact: true }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText(target)
  await button(dialog, "Approve results").click()
  await expect(preview.locator(".pa-count")).toHaveText("fr · 1")
  await invoke(page, "saveScriptCards", {
    id,
    revision: 1,
    notes: [{ id: first.id, before: first.notes, after: "Editorial note" }],
  })
  await button(preview, "Confirm").click()
  const alert = delivery.getByRole("alert")
  await expect(alert).toContainText("A newer revision is available.")
  await expect(button(alert, "Load latest")).toBeVisible()
  await expect(preview).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  await button(alert, "Load latest").click()
  await expect(delivery).toHaveCount(0)
  await button(page.locator(".pg-head"), "Delivery").click()
  await expect(delivery.getByText("Revision 2", { exact: true })).toBeVisible()
  const latest = await saved(0)
  expect(latest.notes).toBe("Editorial note")
  expect(latest.choices[0].translations).toEqual(first.choices[0].translations)
  expect(latest.blocks[1].meta?.translations).toEqual(first.blocks[1].meta?.translations)
})

async function feedback(reader: Page, line: number, body: string) {
  await button(reader, "Feedback").click()
  await button(reader, "Add comment · Line " + line).click()
  const form = reader.getByRole("dialog")
  await form.getByRole("textbox").fill(body)
  await button(form, "Save").click()
  return download(reader, reader.getByLabel("Save route", { exact: true }))
}

async function replayFeedback(delivery: Locator, result: Buffer, body: string) {
  await button(delivery, "Run test").click()
  await delivery.locator(".dl-debug input[type=file]").setInputFiles({
    name: "notes.json", mimeType: "application/json", buffer: result,
  })
  const note = delivery.locator(".dl-feedback-item")
  await expect(note).toContainText(body)
  await button(note, "Replay visit").click()
  await expect(delivery.locator(".dl-transcript [data-note]")).toContainText(response)
  return note
}

test("deliver an offline reader and turn returned feedback into an unsent discussion at the exact line", async ({
  page,
  browser,
  signIn,
}, info) => {
  await signIn(page, "editor")
  const project = sample()
  await invoke(page, "createPagedScript", { project })
  const modal = await open(page)
  const html = await download(page, button(modal, "Download HTML"))
  const file = info.outputPath("story.html")
  await writeFile(file, html)
  const offline = await browser.newContext({ offline: true })
  const reader = await offline.newPage()
  const body = "Can the keeper see the pier from here?"
  try {
    await reader.goto(pathToFileURL(file).href)
    await button(reader, question).click()
    await expect(reader.locator("article")).toContainText(response)
    const note = await replayFeedback(modal, await feedback(reader, 1, body), body)
    const posts: string[] = []
    page.on("request", (r) => {
      if (r.url().endsWith("/api/call")) posts.push(r.postDataJSON().action)
    })
    await button(note, "Draft comment").click()
    const draft = page.getByRole("dialog").last()
    await expect(draft.getByLabel("Comment", { exact: true })).toHaveValue(
      new RegExp("last ferry.*" + body.slice(0, 20), "s"),
    )
    await expect(draft).toContainText(response)
    expect(posts).not.toContain("reviewCreate")
  } finally {
    await offline.close()
  }
})

function nightMail() {
  const project = sample()
  const [start, end] = project.scenes
  const office = makeScene("Post office")
  const platform = makeScene("Platform")
  const letter = makeBlock("dialogue", "The ferry now leaves from the west pier.", "keeper")
  const wait = makeBlock("dialogue", "No word from the harbour.", "keeper")
  office.blocks = [letter]
  platform.blocks = [wait]
  const read = makeChoice(office.id, "Open the letter")
  read.logic = { mode: "all", tests: [], effects: [{ variable: "opened", op: "set", value: 1 }] }
  start.choices = [read, makeChoice(platform.id, "Leave the letter sealed")]
  const leave = makeChoice(end.id, "Take the west road")
  leave.logic = { mode: "all", tests: [{ variable: "opened", op: "eq", value: 1 }], effects: [] }
  office.choices = [leave]
  platform.choices = [makeChoice(end.id, "Take the station road")]
  end.blocks.unshift(makeBlock("dialogue", "The pier is empty.", "keeper"))
  const unused = Array.from({ length: 37 }, (_, i) => makeScene("PRIVATE siding " + i))
  project.scenes = [start, office, platform, ...unused, end]
  project.outline = project.scenes.map(({ id }) => ({ type: "scene", id }))
  project.variables = [{ id: "opened", name: "Read the letter", kind: "switch", description: "", initial: 0 }]
  project.facts = [{
    id: "pier", title: "Departure moved west", initial: [], notes: "PRIVATE reveal",
    events: [{ id: "learn", blockId: letter.id, kind: "learn", characterId: "keeper" }],
  }]
  project.world = {
    templates: [{ id: "prop", name: "Props", fields: [], color: "#467799" }],
    entries: [blankEntry("letter", "prop", "Letter")],
  }
  project.worldTracks = [{
    id: "seal", entryId: "letter", title: "Seal", notes: "", initial: "intact",
    states: [{ id: "intact", label: "Intact" }, { id: "broken", label: "Broken" }],
    events: [{ id: "open", blockId: letter.id, next: "broken", note: "PRIVATE prop note" }],
  }]
  project.objectives = [{
    id: "mail", title: "Read the notice", notes: "", published: true,
    stages: [
      { id: "found", title: "Read", text: "West pier confirmed.", notes: "", mode: "all", requires: [],
        trigger: { kind: "scene", target: office.id }, outcome: "completed" },
      { id: "missed", title: "Unopened", text: "Letter left behind.", notes: "", mode: "all", requires: [],
        trigger: { kind: "scene", target: platform.id }, outcome: "failed" },
    ],
  }]
  project.responses = [{
    id: "report", key: "Station.Report", description: "PRIVATE event", policy: "ordered", cooldownMs: 0,
    variants: [
      { id: "informed", lineIds: [letter.id], priority: 1, cooldownMs: 0, once: false, logic: leave.logic },
      { id: "waiting", lineIds: [wait.id], priority: 0, cooldownMs: 0, once: false },
    ],
  }]
  return { project, start, office, platform, end }
}

test("repair a locked route, compare two arrivals and trace offline feedback to the shared ending", async ({
  page, browser, signIn,
}, info) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const { project, start, office, platform, end } = nightMail()
  const { id } = await invoke(page, "createPagedScript", { project })
  const routes = [office, platform].map((scene, i) => [start.choices[i], scene.choices[0]])
  const saved = await Promise.all(routes.map((choices) =>
    invoke<StoryTest>(page, "storyTestSave", {
      id, revision: 1, name: choices[0].label, notes: "",
      route: { start: "", initial: [], initialValues: {}, path: choices.map((c) => c.id) },
    }),
  ))
  const tests = saved.map(versionOf)
  const run = async (revision: number) => (await invoke<Run>(page, "storyTestRun", { id, revision, tests })).results
  const { id: choiceId, ...fields } = office.choices[0]
  const requireOpened = (revision: number, value: number) => invoke(page, "saveScriptChoice", {
    id, revision, position: 1, sceneId: office.id,
    change: { kind: "update", id: choiceId, index: 0, fields: {
      ...fields, logic: { ...fields.logic, tests: [{ variable: "opened", op: "eq", value }] },
    } },
  })
  const baseline = await run(1)
  expect(baseline.map((r) => [r.passed, r.sceneId])).toEqual([[true, end.id], [true, end.id]])
  await requireOpened(1, 0)
  const broken = await run(2)
  expect(broken[0]).toMatchObject({ passed: false, first: { code: "locked", at: 1, key: choiceId } })
  expect(broken[1]).toEqual(baseline[1])

  const play = page.locator(".script-playback")
  const suite = page.locator(".script-tests")
  async function openTests() {
    await button(page, "Play from here").click()
    await button(play, "Story tests").click()
  }
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await openTests()
  await suite.locator(".st-case").filter({ hasText: saved[0].name }).getByRole("button").click()
  await expect(suite.locator(".st-diff")).toContainText("Choice locked")
  await expect(suite.locator(".st-diff")).toContainText(office.choices[0].label)
  await expect(button(suite, "Accept new result")).toHaveCount(0)
  await requireOpened(2, 1)
  expect(await run(3)).toEqual(baseline)
  await button(suite, "Run all").click()
  await button(suite, "Load latest").click()
  await expect(play).toHaveCount(0)

  // The host passes the actual arrival state to the separate response bank.
  for (const [side, variant] of ["informed", "waiting"].entries()) {
    const { menu } = await invoke<{ menu: Arrival }>(page, "scriptComparePaths", {
      id, revision: 3, tests, side, visit: 2,
    })
    const result = await invoke<Rehearsal>(page, "responseRehearse", {
      id, revision: 3, eventId: "report", seed: 1, steps: [{ atMs: 0, values: menu.values }],
    })
    expect(result.before.opened).toBe(side ? 0 : 1)
    expect(result.decision.selected).toBe(variant)
  }

  await openTests()
  await expect(suite.locator(".st-case .st-good")).toHaveCount(2)
  for (const { name } of saved) {
    await suite.getByRole("checkbox", { name: "Select test · " + name }).press("Space")
  }
  await button(suite, "Compare paths").click()
  const comparison = page.getByRole("dialog", { name: "Compare paths", exact: true })
  await button(comparison, "Last visits").click()
  await expect(comparison.locator(".pd-side h2")).toHaveText([end.title, end.title])
  const journal = comparison.getByRole("region", { name: "Journal" })
  await expect(journal.locator(".pd-value span:last-child")).toHaveText([
    "Completed", "Not reached", "Not reached", "Failed",
  ])
  await button(comparison, "Continuity").click()
  const difference = (name: string) =>
    comparison.locator(".pd-continuity .pd-row").filter({ hasText: name }).locator(".pd-before")
  await expect(difference("Departure moved west")).toHaveText(["Knows", "Unaware"])
  await expect(difference("Seal")).toHaveText(["Broken", "Intact"])
  await button(comparison, "Close").click()
  await button(suite, "Close").click()
  await button(play, "Back").click()
  await button(page.locator(".pg-head"), "Delivery").click()
  const delivery = page.getByRole("dialog", { name: "Delivery", exact: true })
  const release = await download(page, button(delivery, "Download JSON"))
  expect(JSON.parse(release.toString()).revision).toBe(3)
  expect(release.toString()).not.toContain("PRIVATE")
  const html = await download(page, button(delivery, "Download HTML"))
  const file = info.outputPath("mail.html")
  await writeFile(file, html)
  const offline = await browser.newContext({ offline: true })
  const body = "How did Lee know which pier to visit without opening the letter?"
  try {
    const reader = await offline.newPage()
    await reader.goto(pathToFileURL(file).href)
    for (const [side, choices] of routes.entries()) {
      if (side) await button(reader, "Restart test").click()
      await button(reader, choices[0].label).click()
      await expect(reader.locator("article .script p")).toHaveText([office, platform][side].blocks[0].text)
      await button(reader, choices[1].label).click()
      await expect(reader.locator("article .script p")).toHaveText(end.blocks.map((b) => b.text))
      await expect(reader.locator("footer")).toContainText("Revision 3")
      await button(reader, "Journal").click()
      const journal = reader.locator("aside section")
      await expect(journal.locator("small")).toHaveText(side ? "Failed" : "Completed")
      await expect(journal.locator("p")).toHaveText(project.objectives![0].stages[side].text)
      await button(reader, "Journal").click()
    }
    const result = await feedback(reader, 2, body)
    const lineId = end.blocks[1].id
    expect(JSON.parse(result.toString()).notes).toMatchObject([
      { kind: "line", body, path: saved[1].route.path, target: lineId },
    ])
    const note = await replayFeedback(delivery, result, body)
    await expect(delivery.locator(".dl-debug > section").first()).toContainText(platform.title)
    await expect(delivery.locator(".dl-transcript [data-note] time")).toHaveAttribute("title", lineId)
    await button(note, "Draft comment").click()
    const draft = page.getByRole("dialog").last()
    expect(await draft.getByLabel("Comment", { exact: true }).inputValue()).toContain(body)
    await button(draft, "Add comment").click()
    await expect(page.locator(".review-panel")).toContainText(body)
    const review = await invoke<ReviewList>(page, "reviewList", { id, sceneId: end.id })
    expect(review).toMatchObject({ revision: 3, threads: [{
      anchor: { revision: 3, sceneId: end.id, position: 40, kind: "block", targetId: lineId, text: response },
    }] })
  } finally {
    await offline.close()
  }
})

test("paged approval returns to the selected page on cancel and repairs a choice without approving other rows", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = approvalProject()
  const first = project.scenes[0]
  const choice = first.choices[0]
  choice.label = "Wait for {train} until dawn"
  choice.translations!.de = { text: "Bis zum Morgen auf {train} warten", status: "review" }
  const missing = makeBlock("dialogue", "When is {train} due?", "keeper")
  project.scenes[1].blocks.push(missing)
  const { delivery, dialog, rows, saved } = await approvals(page, project)
  const search = dialog.getByRole("textbox", { name: "Find text, scene, speaker or ID" })
  await search.fill("{train}")
  await expect(dialog).toContainText("1–40 / 42")
  const selected = rows.first().getByRole("checkbox")
  await selected.press("Space")
  await expect(selected).toBeChecked()
  const next = button(dialog, "Next page")
  await next.press("Enter")
  const broken = rows.filter({ hasText: choice.label })
  const absent = rows.filter({ hasText: missing.text })
  await expect(broken).toContainText("Placeholder mismatch")
  await expect(broken.getByRole("checkbox")).toHaveCount(0)
  await expect(absent).toContainText("Missing translation")
  const repair = button(broken, "Translate scene · " + first.title)
  const edit = page.getByRole("dialog", { name: "Translate scene", exact: true })
  const active = edit.locator('.pg-loc-unit[data-highlight="true"]')
  const field = active.getByLabel("Translation · " + choice.id, { exact: true })
  await expect(dialog).toContainText("clears the selection without approving it")
  await repair.focus()
  if (process.env.PLOTEMA_GLOSSARY_SHOTS)
    await page.screenshot({ path: "target/approval-repair.png", animations: "disabled" })
  await repair.press("Enter")
  await expect(edit.getByRole("combobox", { name: "Target language" })).toHaveValue("fr")
  await expect(edit.locator("footer")).toContainText("41–41 / 41")
  await expect(field).toHaveValue(target)
  await button(edit, "Cancel").click()
  await expect(repair).toBeFocused()
  await expect(search).toHaveValue("{train}")
  await expect(dialog).toContainText("41–42 / 42")
  await expect(button(dialog, "Mark final")).toContainText("Mark final · 1")

  const add = button(absent, "Translate scene · " + project.scenes[1].title)
  await add.press("Enter")
  await expect(edit.locator("header")).toContainText(project.scenes[1].title)
  await expect(active.getByLabel("Translation · " + missing.id, { exact: true })).toHaveValue("")
  await button(edit, "Cancel").press("Enter")
  await expect(add).toBeFocused()
  await button(dialog, "Previous page").press("Enter")
  await expect(selected).toBeChecked()
  await next.press("Enter")
  await repair.press("Enter")
  await expect(field).toHaveValue(target)
  const fixed = "Attendre {train} jusqu’à l’aube"
  await field.fill(fixed)
  await button(edit, "Save changes · 1").click()
  await expect(edit).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  await expect(delivery.getByText("Revision 2", { exact: true })).toBeVisible()
  await button(delivery, "Approve results").click()
  await expect(rows).toHaveCount(40)
  await expect(selected).not.toBeChecked()
  await next.click()
  await expect(broken).toContainText(fixed)
  await expect(broken.getByRole("checkbox")).toBeEnabled()
  await expect(repair).toHaveCount(0)
  await expect(add).toBeVisible()
  const scene = await saved(0)
  expect(scene.choices[0].translations).toEqual({ ...choice.translations, fr: { text: fixed, status: "draft" } })
  expect(scene.blocks.map((b) => b.meta?.translations)).toEqual(first.blocks.map((b) => b.meta?.translations))
  expect((await saved(1)).blocks.at(-1)?.meta?.translations).toBeUndefined()
})
