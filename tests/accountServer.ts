import { expect, test as base, type Locator, type Page } from "@playwright/test"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { argon2Sync, randomBytes, randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

export const button = (root: Page | Locator, name: string) => root.getByRole("button", { name, exact: true })
export const users = {
  admin: { username: "kit", displayName: "Kit Allen", role: "admin" },
  editor: { username: "alex", displayName: "Alex Martin", role: "editor" },
  reviewer: { username: "sam", displayName: "Sam Lee", role: "reviewer" },
  successor: { username: "noa", displayName: "Noa Klein", role: "editor" },
}
type Actor = keyof typeof users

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
export const test = base.extend<{
  pagedScript: string
  managed: boolean
  signIn: (page: Page, actor: Actor, expired?: boolean) => Promise<void>
}>({
  managed: [false, { option: true }],
  pagedScript: ["", { option: true }],
  signIn: async ({ managed, pagedScript }, use) => {
    const bind = await localAddress()
    const origin = "http://" + bind
    const directory = await mkdtemp(join(tmpdir(), "plotema-team-"))
    let server: ChildProcess | undefined
    try {
      const file = join(directory, "accounts.json")
      const actors: Actor[] = managed ? ["admin", "editor", "reviewer", "successor"] : ["editor", "reviewer"]
      const passwords = new Map(actors.map((actor) => [actor, randomUUID()]))
      const accounts = actors.map((actor) => ({
        ...users[actor],
        passwordHash: verifier(passwords.get(actor)!),
      }))
      await writeFile(file, JSON.stringify(accounts), { mode: 0o600 })
      const env = { ...process.env }
      for (const key of Object.keys(env)) if (key.startsWith("PLOTEMA_")) delete env[key]
      const binary = resolve(
        process.env.CARGO_TARGET_DIR || "target",
        "release",
        process.platform === "win32" ? "plotema-server.exe" : "plotema-server",
      )
      if (pagedScript) {
        const script = join(directory, "script.jsonl")
        await writeFile(script, pagedScript)
        const tool = resolve(
          process.env.CARGO_TARGET_DIR || "target",
          "release",
          process.platform === "win32" ? "plotema-script.exe" : "plotema-script",
        )
        execFileSync(tool, ["import", script, "--database", join(directory, "workspace.sqlite3")], {
          env,
          windowsHide: true,
          stdio: "pipe",
        })
      }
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
          if (!status?.ok) return false
          const session = await status.json()
          return session.named && !!session.managed === managed
        })
        .toBe(true)
      await use(async (page, actor, expired = false) => {
        page.on("pageerror", (e) => {
          throw e
        })
        if (!expired) await page.goto(origin)
        const form = page.getByRole("dialog", { name: "Plotema" })
        if (expired) {
          await expect(form.getByLabel("Username")).toHaveValue(users[actor].username)
          await expect(form.getByLabel("Username")).not.toBeEditable()
        } else await form.getByLabel("Username").fill(users[actor].username)
        const password = form.getByLabel("Password")
        await expect(password).toHaveAttribute("type", "password")
        await password.fill(passwords.get(actor)!)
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
