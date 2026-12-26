import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { expect, type Page, type Locator } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Project, type Scene } from "../src/model"
import { releaseDefaults, type Build } from "../src/deliveryModel"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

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
  const project = await invoke(page, "save", { project: sample() })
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
  await button(modal.locator(".dl-tags"), "fr").click()
  const link = button(modal, "Download JSON")
  await expect(modal.locator(".dl-coverage")).toContainText("fr")
  const data = await download(page, link)
  const pkg = JSON.parse(data.toString())
  expect(pkg).toEqual({ ...JSON.parse(full.content!), revision: 2 })
  expect(data.toString()).not.toContain("PRIVATE")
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
    await button(reader, "Feedback").click()
    await button(reader, "Add comment · Line 1").click()
    const form = reader.getByRole("dialog")
    await form.getByRole("textbox").fill(body)
    await button(form, "Save").click()
    const result = await download(reader, reader.getByLabel("Save route", { exact: true }))
    await button(modal, "Run test").click()
    await modal
      .locator(".dl-debug input[type=file]")
      .setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: result })
    const note = modal.locator(".dl-feedback-item")
    await expect(note).toContainText(body)
    await button(note, "Replay visit").click()
    await expect(modal.locator(".dl-transcript [data-note]")).toContainText(response)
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
