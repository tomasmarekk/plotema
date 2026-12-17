import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import type { Project } from "../src/model"

test.use({ trace: "off", screenshot: "off", video: "off" })
const title = "Workspace backups"
const digest = "8f".repeat(32)
const dialog = (page: Page) => page.getByRole("dialog", { name: title })
const menu = (page: Page) => page.getByRole("menuitem", { name: title, exact: true })
const events = (page: Page) =>
  page.evaluate(() => JSON.parse(sessionStorage.getItem("requests") ?? "[]") as Record<string, unknown>[])

// Keep real project and session traffic on an isolated server. Stand in only
// for the native command boundary, file pickers and window lifecycle.
async function desktop(page: Page, mode: "ready" | "damaged" | "copy" = "ready") {
  await page.addInitScript(
    ({ username, mode, digest }) => {
      const report = {
        createdAt: 1761412345678,
        bytes: 18248000,
        projects: 14,
        archived: 3,
        revisions: 210,
        media: 6,
        threads: 2,
        recordings: 7,
        managed: false,
        sha256: digest,
      }
      const path = "/Volumes/B/Studio/Season 3.plotema-backup"
      const schedule = {
        enabled: false,
        minutes: 60,
        keep: 7,
        folder: "",
        entries: [] as (typeof report)[],
        error: "",
      }
      const status = {
        available: mode !== "damaged",
        workspace: "/Studio/Room",
        recovered: mode === "copy",
        schedule,
      }
      let checks = 0,
        creates = 0,
        restores = 0
      Object.defineProperty(window, "isTauri", { value: true })
      Object.defineProperty(window, "__TAURI_EVENT_PLUGIN_INTERNALS__", {
        value: { unregisterListener: () => {} },
      })
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        value: {
          metadata: {
            currentWindow: { label: "main" },
            currentWebview: { label: "main", windowLabel: "main" },
          },
          transformCallback: () => 1,
          unregisterCallback: () => {},
          async invoke(command: string, args: Record<string, unknown>) {
            if (command.startsWith("plugin:event|")) return 1
            if (command === "plugin:window|destroy") {
              sessionStorage.setItem("closed", String(Number(sessionStorage.getItem("closed")) + 1))
              return
            }
            if (command === "call") {
              if (mode === "damaged") throw { code: "storage" }
              const res = await fetch("/api/call", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...args, username }),
              })
              if (!res.ok) throw await res.json()
              return res.json()
            }
            if (command === "draft_recovery") {
              const { kind, token } = args.request as { kind: string; token?: string }
              const rows = JSON.parse(sessionStorage.getItem("draftFixture") ?? "[]") as {
                row: { token: string }
                project: Project
                latest: number
              }[]
              if (kind === "list") return { entries: rows.map((d) => d.row), damaged: 0 }
              if (kind === "clear" && sessionStorage.getItem("draftLocked")) throw { code: "drUnavailable" }
              if (kind === "inspect" || kind === "resume") {
                const found = rows.find((r) => r.row.token === token)
                if (!found) throw { code: "drInvalid" }
                if ("script" in found) return found
                const latest = Number(sessionStorage.getItem("draftHead")) || found.latest
                return { ...found, latest, valid: true, saved: false }
              }
              if (kind === "discard" || kind === "clear") {
                sessionStorage.setItem(
                  "draftFixture",
                  JSON.stringify(rows.filter((d) => d.row.token !== token)),
                )
                return null
              }
              if (kind === "write") return null
              throw Error(kind)
            }
            if (command !== "workspace_backup") throw Error(command)
            const request = args.request as { kind: string; minutes: number; keep: number; digest?: string }
            const log = JSON.parse(sessionStorage.getItem("requests") ?? "[]")
            if (request.kind !== "status")
              sessionStorage.setItem("requests", JSON.stringify([...log, request]))
            switch (request.kind) {
              case "status":
                if (sessionStorage.getItem("disconnected")) schedule.error = "backupMissing"
                break
              case "create":
                return ++creates === 1 ? null : { path, report }
              case "inspect":
                if (request.digest && request.digest !== digest) throw { code: "backupChanged" }
                return {
                  path,
                  report: { ...report, managed: !request.digest && mode === "damaged" && ++checks === 1 },
                }
              case "restore":
                if (mode === "ready" && ++restores === 1) throw { code: "backupChanged" }
                return { path: "/Other/Plotema Recovery" }
              case "launch":
                return { path: "/Other/Plotema Recovery" }
              case "browse":
                throw { code: "backupNotCopy" }
              case "configure":
                Object.assign(schedule, {
                  enabled: true,
                  minutes: request.minutes,
                  keep: request.keep,
                  folder: "/Media/" + "Series".repeat(27),
                  entries: [report],
                })
                break
              case "run":
                schedule.error = "backupMissing"
                throw { code: "backupMissing" }
              case "disable":
                schedule.enabled = false
                schedule.error = ""
                break
              default:
                throw Error(request.kind)
            }
            return structuredClone(status)
          },
        },
      })
    },
    { username: users.editor.username, mode, digest },
  )
  await page.reload()
}

test("browser sessions cannot request a workspace snapshot", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "File").click()
  await expect(page.getByRole("menuitem", { name: "Projects", exact: true })).toBeVisible()
  await expect(menu(page)).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Recover drafts" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Quit Plotema" })).toHaveCount(0)
  const response = await page.evaluate(async (username) => {
    const r = await fetch("/api/call", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, action: "workspace_backup", payload: { kind: "status" } }),
    })
    return { status: r.status, text: await r.text() }
  }, users.editor.username)
  expect([400, 403, 422]).toContain(response.status)
  expect(response.text).not.toContain("workspace.sqlite3")
})

test("desktop quit keeps a failed draft open and waits for the retry before closing once", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const line = page.locator(".manuscript .paragraph textarea").first()
  await line.waitFor()
  const shortcut = () =>
    page.evaluate(() => {
      const event = new KeyboardEvent("keydown", { key: "q", ctrlKey: true, cancelable: true, bubbles: true })
      return !window.dispatchEvent(event)
    })
  expect(await shortcut()).toBe(false)
  await desktop(page)
  await line.waitFor()
  const closed = () => page.evaluate(() => Number(sessionStorage.getItem("closed")))
  const saving = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let failing = true
  await page.route("**/api/call", async (route) => {
    if (!["save", "saveScenes"].includes(route.request().postDataJSON().action)) return route.continue()
    if (failing) return route.fulfill({ status: 500, json: { code: "storage" } })
    saving.resolve()
    await resume.promise
    await route.continue()
  })
  const draft = "Three turns before the final bell."
  await line.fill(draft)
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Quit Plotema" }).click()
  await expect(page.locator(".problem[role=alert]")).toBeVisible()
  expect(await closed()).toBe(0)
  await expect(line).toHaveValue(draft)
  failing = false
  try {
    expect(await shortcut()).toBe(true)
    await saving.promise
    await line.fill(draft + " One more turn.")
    expect(await shortcut()).toBe(true)
    expect(await closed()).toBe(0)
  } finally {
    resume.resolve()
  }
  await expect.poll(closed).toBe(1)
  await page.reload()
  await expect(line).toHaveValue(draft + " One more turn.")
})

test("manual backup honours cancellation and pins restoration to the last verified digest", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "File").waitFor()
  await desktop(page)
  await button(page, "File").click()
  await menu(page).click()
  const modal = dialog(page)
  await expect(modal).toContainText("Backups are not encrypted")
  await button(modal, "Back up now").click()
  await expect(modal).toContainText("Automatic backups are off")
  await button(modal, "Back up now").click()
  await expect(modal).toContainText("Backup created")
  await expect(modal).toContainText(digest)
  await expect(modal.locator("dd")).toHaveText(["14", "3", "210", "6", "2", "7"])
  await button(modal, "Restore a copy").click()
  await expect(modal.getByRole("alert")).toContainText("The backup has changed")
  await expect(button(modal, "Open this copy")).toHaveCount(0)
  await button(modal, "Back").click()
  await button(modal, "Check a backup").click()
  await expect(modal).toContainText("Backup verified")
  await button(modal, "Restore a copy").click()
  await expect(modal).toContainText("/Other/Plotema Recovery")
  await button(modal, "Open this copy").click()
  await expect(modal).toHaveCount(0)
  expect(await events(page)).toEqual([
    { kind: "create" },
    { kind: "create" },
    { kind: "restore", digest },
    { kind: "inspect" },
    { kind: "restore", digest },
    { kind: "launch" },
  ])
})

test("recovery stays accessible after startup failure and blocks managed restores", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await desktop(page, "damaged")
  await button(page, title).click()
  const modal = dialog(page)
  await expect(modal).toContainText("The workspace could not be opened")
  await page.evaluate(() => sessionStorage.setItem("disconnected", "yes"))
  await button(modal, "Refresh backup history").click()
  await expect(modal.getByRole("alert")).toContainText("Reconnect the drive")
  await expect(button(modal, "Back up now")).toHaveCount(0)
  await expect(button(modal, "Set up automatic backups")).toHaveCount(0)
  await button(modal, "Open a recovered folder").click()
  await expect(modal.getByRole("alert")).toContainText("Select a workspace folder")
  await button(modal, "Check a backup").click()
  await expect(modal).toContainText("server administrator")
  await expect(button(modal, "Restore a copy")).toHaveCount(0)
  await button(modal, "Back").click()
  await button(modal, "Check a backup").click()
  await button(modal, "Restore a copy").click()
  await expect(modal).toContainText("Copy restored")
})

test("recovered copies have their own schedule, history and storage alerts", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "File").waitFor()
  await desktop(page, "copy")
  await button(page, "Recovered workspace").click()
  const modal = dialog(page)
  await button(modal, "Set up automatic backups").click()
  await modal.getByRole("button", { name: /Check for changes/ }).click()
  await page.getByRole("option", { name: "Every 15 minutes" }).click()
  await modal.getByRole("button", { name: /Copies to keep/ }).click()
  await page.getByRole("option", { name: "14", exact: true }).click()
  await button(modal, "Choose backup folder").click()
  await expect(modal).toContainText("Automatic backups are on")
  await expect(modal).toContainText("Every 15 minutes")
  await expect(modal).toContainText("Copies to keep 14")
  expect(await modal.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await modal.getByRole("button", { name: /Check a backup ·/ }).click()
  await expect(modal).toContainText(digest)
  await button(modal, "Back").click()
  await button(modal, "Run now").click()
  await expect(modal.getByRole("alert")).toContainText("Reconnect the drive")
  await button(modal, "Close").click()
  await button(page, "Backups need attention").click()
  await button(modal, "Edit schedule").click()
  await button(modal, "Turn off automatic backups").click()
  await expect(modal).toContainText("Automatic backups are off")
  await expect(modal.getByRole("button", { name: /Check a backup ·/ })).toBeVisible()
  await button(modal, "Close").click()
  await expect(button(page, "Recovered workspace")).toBeVisible()
  expect(await events(page)).toEqual([
    { kind: "configure", minutes: 15, keep: 14, choose: true },
    { kind: "inspect", digest },
    { kind: "run" },
    { kind: "disable" },
  ])
})

test("desktop Command-comma opens settings without passing the key to the editor", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }))
  await signIn(page, "editor")
  await desktop(page)
  const line = page.locator(".manuscript .paragraph textarea").first()
  const original = await line.inputValue()
  await line.press("Meta+,")
  const settings = page.getByRole("dialog", { name: "Settings" })
  await expect(settings).toBeVisible()
  await expect(settings).toContainText("⇧⌘Space")
  await page.keyboard.press("Escape")
  await expect(settings).toHaveCount(0)
  await expect(line).toHaveValue(original)
})

const draftTitle = "Recover drafts"
const draftText = "A ferry crosses the breakwater in silence."

async function persisted<T>(page: Page, action: string, payload: object): Promise<T> {
  const origin = new URL(page.url()).origin
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status()).toBe(200)
  return response.json()
}

async function recoverable(page: Page, newer = false, multiple = false) {
  await button(page, "File").waitFor()
  const [summary] = await persisted<{ id: string }[]>(page, "list", {})
  const original = await persisted<Project>(page, "get", { id: summary.id })
  const head = structuredClone(original)
  head.scenes[1].notes = "A second writer was here."
  const latest = newer ? await persisted<Project>(page, "save", { project: head }) : original
  const fixtures = (multiple ? [draftText, "There is no ferry."] : [draftText]).map((text, i) => {
    const project = structuredClone(original)
    project.scenes[0].blocks[0].text = text
    const { id, title, revision } = original
    return {
      row: { token: String(i), title, id, revision, time: 1761412345678 - i * 600000, digest },
      project,
      latest: latest.revision,
    }
  })
  await page.evaluate((rows) => sessionStorage.setItem("draftFixture", JSON.stringify(rows)), fixtures)
  await desktop(page)
  const recovery = page.getByRole("dialog", { name: draftTitle, exact: true })
  await expect(recovery).toContainText(draftText)
  return { recovery, latest, original }
}

test("postpone a local draft and recover the reviewed wording from File without changing history in advance", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { recovery, original } = await recoverable(page)
  const line = page.locator(".manuscript .paragraph textarea").first()
  await expect(recovery).toContainText(original.scenes[0].blocks[0].text)
  if (process.env.PLOTEMA_DRAFT_SHOTS) {
    await page.screenshot({ path: process.env.PLOTEMA_DRAFT_SHOTS + "/draft.png", animations: "disabled" })
  }
  await button(recovery, "Decide later").click()
  await expect(line).toHaveValue(original.scenes[0].blocks[0].text)
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: draftTitle, exact: true }).click()
  await expect(recovery).toContainText(draftText)
  expect(await persisted(page, "get", { id: original.id })).toEqual(original)
  await button(recovery, "Save as new revision").click()
  await expect(line).toHaveValue(draftText)
  await page.reload()
  await expect(line).toHaveValue(draftText)
  const result = await persisted<Project>(page, "get", { id: original.id })
  expect(result.revision).toBe(original.revision + 1)
  expect(await persisted(page, "get", { id: original.id, revision: original.revision })).toEqual(original)
})

test("a newer revision requires a reviewed merge and keeps both writers' changes", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { recovery, latest } = await recoverable(page, true)
  await expect(button(recovery, "Save as new revision")).toHaveCount(0)
  await button(recovery, "Review changes").click()
  const merge = page.getByRole("dialog", { name: "Merge changes", exact: true })
  await expect(merge).toContainText(draftText)
  await button(merge, "Save merge").click()
  await expect(page.locator(".manuscript .paragraph textarea").first()).toHaveValue(draftText)
  const saved = await persisted<Project>(page, "get", { id: latest.id })
  expect(saved.scenes[1]).toEqual(latest.scenes[1])
  expect(saved.revision).toBe(latest.revision + 1)
})

test("choose between two drafts, cancel deletion, then save the remaining one as a separate project", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { recovery, original } = await recoverable(page, false, true)
  await page.setViewportSize({ width: 700, height: 700 })
  const rows = recovery.getByRole("option")
  await expect(rows).toHaveCount(2)
  await rows.nth(1).click()
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true")
  if (process.env.PLOTEMA_DRAFT_SHOTS) {
    await page.screenshot({ path: process.env.PLOTEMA_DRAFT_SHOTS + "/narrow.png", animations: "disabled" })
  }
  await expect(recovery).toContainText("There is no ferry.")
  await button(recovery, "Delete local draft").click()
  const warning = page.getByRole("dialog", { name: "Delete local draft", exact: true })
  await button(warning, "Cancel").click()
  await expect(rows).toHaveCount(2)
  await button(recovery, "Delete local draft").click()
  await button(warning, "Delete").click()
  await expect(rows).toHaveCount(1)
  await expect(recovery).toContainText(draftText)
  await button(recovery, "Save a copy").click()
  await expect(page.locator(".manuscript .paragraph textarea").first()).toHaveValue(draftText)
  expect(await persisted(page, "get", { id: original.id })).toEqual(original)
  expect(await persisted(page, "list", {})).toHaveLength(2)
})

test("a concurrent save during preview rechecks the selected draft without overwriting either writer", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { recovery, original } = await recoverable(page, false, true)
  await recovery.getByRole("option").nth(1).click()
  await expect(recovery).toContainText("There is no ferry.")
  const peer = structuredClone(original)
  peer.scenes[1].notes = "Leave the anchor scene intact."
  const head = await persisted<Project>(page, "save", { project: peer })
  await page.evaluate((rev) => sessionStorage.setItem("draftHead", String(rev)), head.revision)
  await button(recovery, "Save as new revision").click()
  // The native reader will now report the newer head on inspection.
  await expect(button(recovery, "Review changes")).toBeVisible()
  await expect(recovery).toContainText("There is no ferry.")
  await expect(recovery).toContainText("Original · #" + original.revision)
  await expect(recovery.getByRole("option")).toHaveCount(2)
  expect(await persisted(page, "get", { id: original.id })).toEqual(head)
})

test("a resumed scene stays open if the disk refuses to discard its draft", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "File").waitFor()
  const [summary] = await persisted<{ id: string }[]>(page, "list", {})
  const original = await persisted<Project>(page, "get", { id: summary.id })
  const { id, title, revision, updatedAt } = original
  const before = original.scenes[0]
  const base = { revision, updatedAt, scene: before, speakers: {} }
  const scene = structuredClone(before)
  scene.blocks[0].text = draftText
  scene.notes = "Listen for the ship's bell."
  const fixture = {
    row: { token: "one", title, sceneTitle: scene.title, id, revision, time: 1761412345678, digest },
    script: { position: 0, scene, active: scene.blocks[0].id },
    base,
    latest: base,
    saved: false,
  }
  await page.evaluate((fixture) => {
    sessionStorage.setItem("draftLocked", "true")
    sessionStorage.setItem("draftFixture", JSON.stringify([fixture]))
  }, fixture)
  await desktop(page)
  const recovery = page.getByRole("dialog", { name: draftTitle, exact: true })
  await expect(recovery).toContainText(draftText)
  await expect(recovery).toContainText(before.blocks[0].text)
  await expect(recovery).toContainText(scene.notes)
  if (process.env.PLOTEMA_DRAFT_SHOTS) {
    await page.screenshot({ path: process.env.PLOTEMA_DRAFT_SHOTS + "/scene.png", animations: "disabled" })
  }
  await page.setViewportSize({ width: 680, height: 720 })
  const resume = button(recovery, "Resume writing")
  await expect(resume).toBeInViewport()
  if (process.env.PLOTEMA_DRAFT_SHOTS) {
    await page.screenshot({ path: process.env.PLOTEMA_DRAFT_SHOTS + "/compact.png", animations: "disabled" })
  }
  await resume.click()
  const writer = page.locator(".scene-writer")
  const line = writer.locator(".paragraph textarea").first()
  await expect(line).toHaveValue(draftText)
  await button(writer, "Read script").click()
  await button(page, "Discard").click()
  await expect(writer).toContainText("Local draft recovery is unavailable")
  await expect(line).toHaveValue(draftText)
  await page.evaluate(() => sessionStorage.removeItem("draftLocked"))
  await button(writer, "Read script").click()
  await button(page, "Discard").click()
  await expect(recovery).toContainText("No drafts need recovery.")
  expect(await persisted(page, "get", { id })).toEqual(original)
})
