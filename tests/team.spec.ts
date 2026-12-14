import { expect, test as base, type Locator, type Page } from "@playwright/test"
import { spawn, type ChildProcess } from "node:child_process"
import { argon2Sync, randomBytes, randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { exampleId } from "../src/example"

const button = (root: Page | Locator, name: string) => root.getByRole("button", { name, exact: true })
type Role = "editor" | "reviewer"
const users = {
  editor: { username: "alex", displayName: "Alex Martin" },
  reviewer: { username: "sam", displayName: "Sam Lee" },
}

function verifier(message: string) {
  const nonce = randomBytes(16)
  const hash = argon2Sync("argon2id", {
    message,
    nonce,
    parallelism: 1,
    tagLength: 32,
    memory: 19456,
    passes: 2,
  })
  const encode = (buffer: Buffer) => buffer.toString("base64").replace(/=+$/, "")
  return "$argon2id$v=19$m=19456,t=2,p=1$" + encode(nonce) + "$" + encode(hash)
}

async function localAddress() {
  const probe = createServer()
  probe.listen(0, "127.0.0.1")
  await once(probe, "listening")
  const address = probe.address()
  await new Promise<void>((done) => probe.close(() => done()))
  if (!address || typeof address === "string") throw new Error("Missing test port")
  return "127.0.0.1:" + address.port
}

// The suite's shared-password server stays untouched. This fixture owns its
// own listener, accounts and database, including teardown on assertion failure.
const test = base.extend<{ signIn: (page: Page, role: Role, expired?: boolean) => Promise<void> }>({
  signIn: async ({}, use) => {
    const bind = await localAddress()
    const origin = "http://" + bind
    const directory = await mkdtemp(join(tmpdir(), "plotema-team-"))
    let server: ChildProcess | undefined
    try {
      const file = join(directory, "accounts.json")
      const passwords = { editor: randomUUID(), reviewer: randomUUID() }
      const accounts = (["editor", "reviewer"] as const).map((role) => ({
        ...users[role],
        role,
        passwordHash: verifier(passwords[role]),
      }))
      await writeFile(file, JSON.stringify(accounts), { mode: 0o600 })
      const env = { ...process.env }
      for (const key of Object.keys(env)) if (key.startsWith("PLOTEMA_")) delete env[key]
      const binary = resolve(
        "target",
        "release",
        process.platform === "win32" ? "plotema-server.exe" : "plotema-server",
      )
      server = spawn(binary, [], {
        cwd: directory,
        windowsHide: true,
        env: {
          ...env,
          PLOTEMA_ACCOUNTS: file,
          PLOTEMA_DB: join(directory, "workspace.sqlite3"),
          PLOTEMA_DIST: resolve("dist"),
          PLOTEMA_BIND: bind,
          PLOTEMA_ORIGIN: origin,
        },
      })
      await once(server, "spawn")
      await expect
        .poll(async () => {
          const status = await fetch(origin + "/api/session").catch(() => undefined)
          return status?.ok && (await status.json()).named
        })
        .toBe(true)
      await use(async (page, role, expired = false) => {
        page.on("pageerror", (e) => {
          throw e
        })
        if (!expired) await page.goto(origin)
        const form = page.getByRole("dialog", { name: "Plotema" })
        if (expired) {
          await expect(form.getByLabel("Username")).toHaveValue(users[role].username)
          await expect(form.getByLabel("Username")).not.toBeEditable()
        } else await form.getByLabel("Username").fill(users[role].username)
        const password = form.getByLabel("Password")
        await expect(password).toHaveAttribute("type", "password")
        await password.fill(passwords[role])
        await button(form, "Sign in").click()
        await expect(form).toHaveCount(0)
      })
    } finally {
      if (server?.pid && server.exitCode === null && server.signalCode === null) {
        const exit = once(server, "exit")
        server.kill()
        await exit
      }
      await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    }
  },
})

test.use({ trace: "off", video: "off", screenshot: "off" })

test("a named reviewer comments on a scene and an editor replies and resolves the thread", async ({
  signIn,
  browser,
  page: editor,
}) => {
  await signIn(editor, "editor")
  await expect(editor.locator(".scene-title")).toHaveText("The Night Watch")
  const reviewer = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const capture = async (name: string) => {
    await reviewer.mouse.move(1, 1)
    await expect(reviewer.getByRole("tooltip")).toHaveCount(0)
    await reviewer.screenshot({ path: "target/" + name + ".png", animations: "disabled" })
  }
  try {
    await signIn(reviewer, "reviewer")
    await expect(reviewer.locator('.reviewer-outline [aria-current="true"]')).toContainText("The Night Watch")
    await expect(reviewer.locator(".reviewer-heading h1")).toHaveText(
      "INT. LIGHTHOUSE – LANTERN ROOM – NIGHT",
    )
    await expect(reviewer.locator(".reviewer-role")).toHaveText("Reviewer")
    const manuscript = reviewer.locator(".reviewer-page")
    await expect(manuscript.locator("[data-review-text]").first()).toContainText("Fog swallows")
    await expect(manuscript.locator('textarea,input,[contenteditable="true"]')).toHaveCount(0)
    await expect(reviewer.locator(".workbench-bar")).toHaveCount(0)

    // Verify the same browser session is also denied a valid save over HTTP.
    const origin = new URL(reviewer.url()).origin
    const request = (action: string, payload: object) =>
      reviewer.request.post(origin + "/api/call", {
        headers: { Origin: origin },
        data: { action, payload, username: users.reviewer.username },
      })
    const current = await request("get", { id: exampleId })
    expect(current.status()).toBe(200)
    const project = await current.json()
    const save = await request("save", { project: { ...project, title: "Changed by reviewer" } })
    expect(save.status()).toBe(403)

    const reading = reviewer.locator(".reviewer .review-panel")
    await button(reading, "Comment on scene").click()
    const draft = reviewer.getByRole("dialog")
    await expect(draft.locator(".note-actor")).toContainText("@sam")
    await draft
      .getByLabel("Comment", { exact: true })
      .fill(
        "Check continuity on the radio. Should the static start before Mara recognizes Eli’s voice, or only after she says his name?",
      )
    await button(draft, "Add comment").click()
    await expect(reading.locator(".note-message")).toContainText("Check continuity")
    await expect(button(reading, "Resolve")).toHaveCount(0)
    await capture("reader")

    await button(editor, "Comments").click()
    const editing = editor.locator(".review-panel")
    await button(editing, "Refresh comments").click()
    const card = editing.locator(".note-card").filter({ hasText: "Check continuity" })
    await expect(card).toContainText("The Night Watch")
    await expect(card.locator(".note-by strong")).toHaveText("Sam Lee")
    await expect(card.locator(".note-by small")).toHaveText("@sam")
    await card.click()
    await editing
      .getByRole("textbox", { name: "Reply", exact: true })
      .fill(
        "Only after she says his name. Keep the first call clear so we hear exactly what Mara recognizes.",
      )
    await button(editing, "Reply").click()
    await expect(editing.locator(".note-message")).toHaveCount(2)
    await button(editing, "Resolve").click()
    await expect(editing.locator(".note-event")).toContainText("Resolved")

    await button(reviewer, "Refresh script").click()
    const reply = reading.locator(".note-message").filter({ hasText: "Only after she says his name." })
    await expect(reply.locator(".note-by strong")).toHaveText("Alex Martin")
    await expect(reply.locator(".note-by small")).toHaveText("@alex")
    await expect(reading.locator(".note-event")).toContainText("@alex · Resolved")
    await expect(button(reading, "Reopen")).toHaveCount(0)
    await capture("reader-resolved")
    await button(reading, "Back").click()
    await expect(reading.locator(".note-card")).toHaveCount(0)
    await reading.getByRole("tab", { name: "Resolved", exact: true }).click()
    await expect(reading.locator(".note-card")).toContainText("Check continuity")
    await expect(reviewer.locator(".reviewer-project")).toContainText(project.title)
    await expect(reviewer.locator(".reviewer-version")).toHaveText("Revision " + project.revision)
  } finally {
    await reviewer.close()
  }
})

test("a stale comment preserves its draft until the reviewer confirms the revised passage", async ({
  page: editor,
  browser,
  signIn,
}) => {
  await signIn(editor, "editor")
  const line = editor.locator(".manuscript .paragraph textarea").first()
  await expect(line).toHaveValue(/Fog swallows/)
  const reader = await browser.newPage({ viewport: { width: 1370, height: 840 } })
  try {
    await signIn(reader, "reviewer")
    await button(reader, "Comment on line 1").click()
    const modal = reader.getByRole("dialog")
    const body = modal.getByLabel("Comment", { exact: true })
    const note = "Keep this close to Mara's point of view."
    await body.fill(note)
    await line.fill("A gull beats its wings against the window.")
    await expect(editor.locator(".save-state")).toHaveText("Saved")
    const send = button(modal, "Add comment")
    const refresh = button(modal, "Refresh script")
    if (!(await refresh.isVisible())) await send.click()
    await expect(refresh).toBeEnabled()
    await refresh.click()
    await expect(body).toHaveValue(note)
    await expect(modal).toContainText("Fog swallows")
    await expect(modal).toContainText("A gull beats")
    await expect(send).toBeDisabled()
    await button(modal, "Reattach").click()
    await expect(modal).not.toContainText("Fog swallows")
    await expect(body).toHaveValue(note)
    await send.click()
    const panel = reader.locator(".review-panel")
    await expect(panel.locator(".note-message")).toHaveCount(1)
    await expect(panel).toContainText(note)
    await expect(panel.locator(".note-excerpt")).toContainText("A gull beats")
    await expect(panel).toContainText("Revision 2")
    await reader.setViewportSize({ width: 390, height: 780 })
    await reader.locator("button.reviewer-discuss").click()
    const reply = panel.getByRole("textbox", { name: "Reply", exact: true })
    await reply.fill("Look at the crest of the next wave.")
    await line.fill("A wave breaks against the glass.")
    await expect(editor.locator(".save-state")).toHaveText("Saved")
    await button(panel, "Refresh comments").click()
    await button(reader, "Load latest").click()
    await expect(reply).toHaveValue("Look at the crest of the next wave.")
    await expect(panel).toContainText("A wave breaks")
    expect(await reader.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390)
  } finally {
    await reader.close()
  }
})
test("re-authentication covers the script and preserves an unsent draft", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const manuscript = page.locator(".manuscript")
  await button(manuscript, "Comment on line 1").click()
  const draft = page.getByRole("dialog", { name: "Add comment" })
  const body = draft.getByLabel("Comment", { exact: true })
  const message = "Can we see the clock while the light revolves?"
  await body.fill(message)
  await page.context().clearCookies()
  await button(draft, "Add comment").click()
  await expect(page.getByRole("dialog", { name: "Plotema" })).toBeVisible()
  await expect(manuscript).toBeHidden()
  await expect(draft).toBeHidden()
  await signIn(page, "editor", true)
  await expect(body).toHaveValue(message)
  await button(draft, "Add comment").click()
  await expect(page.locator(".note-message")).toHaveCount(1)
  await expect(page.locator(".note-message")).toContainText(message)
})
