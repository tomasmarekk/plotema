import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { appIdentifier } from "./generated/catalog.js"

export class PlotemaError extends Error {
  readonly code: string
  readonly status?: number
  /** A lost reply can follow a committed change. Inspect storage before retrying. */
  readonly outcomeUnknown: boolean
  /** Present only when Plotema confirms the operation was never dispatched. */
  readonly retryAfterMs?: number

  constructor(code: string, message: string, status?: number, outcomeUnknown = false, retryAfterMs?: number) {
    super(message)
    this.name = "PlotemaError"
    this.code = code
    this.status = status
    this.outcomeUnknown = outcomeUnknown
    this.retryAfterMs = retryAfterMs
  }
}

type Common = { timeoutMs?: number; write?: boolean }
export type WorkspaceOptions = Common & {
  workspace: string
  /** Path to plotema-bridge. Defaults to the release build in a source checkout. */
  bridge?: string
  /** Permit creating a missing workspace. Requires write access. */
  create?: boolean
  /** Launch this Plotema executable with a private stdio control channel. */
  desktop?: string
}
export type ServerOptions = Common & { origin: string; username?: string; password: string }
export type Options = WorkspaceOptions | ServerOptions
export type Account = { username: string; displayName: string; role: "admin" | "editor" | "reviewer" }
export type ImportPart = {
  token: string
  action: "preview" | "apply" | "cancel" | "receipt" | "chunk"
  offset?: number
  size?: number
  data?: Uint8Array
}

export type Transport = {
  mode: "desktop" | "workspace" | "server"
  user?: Account
  managed?: boolean
  send: (action: string, payload: unknown) => Promise<unknown>
  upload: (part: ImportPart) => Promise<unknown>
  close: () => Promise<void>
}

export function invalid(message: string): never {
  throw new PlotemaError("invalid", message)
}

/** Find the desktop workspace for this environment without opening or creating any files. */
export function desktopWorkspace(): string {
  const { PLOTEMA_WORKSPACE, APPDATA, XDG_DATA_HOME } = process.env
  if (PLOTEMA_WORKSPACE !== undefined) {
    if (!isAbsolute(PLOTEMA_WORKSPACE)) invalid("PLOTEMA_WORKSPACE must be an absolute directory")
    return resolve(PLOTEMA_WORKSPACE)
  }
  if (process.platform === "win32") {
    if (!APPDATA || !isAbsolute(APPDATA)) invalid("Set APPDATA or provide an explicit workspace directory")
    return resolve(APPDATA, appIdentifier)
  }
  if (process.platform === "darwin") return resolve(homedir(), "Library", "Application Support", appIdentifier)
  const base = XDG_DATA_HOME && isAbsolute(XDG_DATA_HOME) ? XDG_DATA_HOME : resolve(homedir(), ".local/share")
  return resolve(base, appIdentifier)
}

function failure(value: unknown, status?: number) {
  const err = value as { code?: string; message?: string; outcomeUnknown?: boolean }
  if (typeof err?.code === "string" && typeof err.message === "string")
    return new PlotemaError(err.code, err.message, status, err.outcomeUnknown === true || (status ?? 0) >= 500)
  return new PlotemaError("transport", "Unexpected workspace response", status, true)
}

async function hosted({ origin, username, password }: ServerOptions, timeout: number): Promise<Transport> {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return invalid("Expected a workspace origin")
  }
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    invalid("Use an HTTPS origin or loopback HTTP without a path, query or credentials")
  if (!password || typeof password !== "string") invalid("A workspace password is required")
  if (username !== undefined && (typeof username !== "string" || !username)) invalid("Expected a username")
  let cookie = ""
  async function post(endpoint: string, data: unknown, part?: ImportPart) {
    const body = part ? Buffer.from(part.data ?? []) : JSON.stringify(data)
    const headers: Record<string, string> = { origin: url.origin, "content-type": "application/json" }
    if (cookie) headers.cookie = cookie
    if (part) {
      headers["content-type"] = "application/octet-stream"
      headers["plotema-import"] = part.token
      headers["plotema-action"] = part.action
      if (actor) headers["plotema-user"] = actor
      if (part.action === "chunk") {
        headers["plotema-size"] = String(part.size)
        headers["plotema-offset"] = String(part.offset)
      }
    }
    const signal = AbortSignal.timeout(timeout)
    try {
      const response = await fetch(url.origin + "/api/" + endpoint, {
        method: "POST",
        headers,
        redirect: "error",
        body,
        signal,
      })
      // Login errors may be HTML or echo the request. Do not expose their body to callers.
      if (endpoint === "login" && !response.ok) {
        await response.body?.cancel().catch(() => {})
        const code = response.status === 401 ? "unauthorized" : response.status === 429 ? "rate_limited" : "transport"
        throw new PlotemaError(code, "Unable to sign in to Plotema", response.status)
      }
      const value = await response.json()
      // Mirror the browser's admission test, but leave the retry decision to the caller.
      if (
        response.status === 503 &&
        value?.code === "storage" &&
        response.headers.get("Plotema-Admission") === "rejected" &&
        response.headers.get("Retry-After") === "1"
      )
        throw new PlotemaError("storage", "Plotema did not dispatch the request", 503, false, 1_000)
      if (!response.ok) throw failure(value, response.status)
      if (endpoint === "login") {
        const name = url.protocol === "https:" ? "__Host-plotema=" : "plotema-local="
        cookie =
          response.headers
            .getSetCookie()
            .map((c) => c.split(";")[0])
            .find((c) => c.startsWith(name)) ?? ""
        const user = value?.user
        if (
          cookie.length <= name.length ||
          value?.authenticated !== true ||
          ((username || value.named || value.managed || user) &&
            (!username ||
              typeof user?.username !== "string" ||
              user.username.toLowerCase() !== username.toLowerCase() ||
              typeof user.displayName !== "string" ||
              !["admin", "editor", "reviewer"].includes(user.role)))
        )
          throw new PlotemaError("unauthorized", "Workspace did not issue a session")
      }
      return value
    } catch (e) {
      if (e instanceof PlotemaError) throw e
      throw new PlotemaError(
        signal.aborted ? "timeout" : "transport",
        "No valid reply from Plotema. Check the origin and server. Verify any writes before retrying.",
        undefined,
        true,
      )
    }
  }
  const { user, managed }: { user?: Account; managed?: boolean } = await post("login", { username, password })
  const actor = user?.username
  const pending = new Set<Promise<unknown>>()
  async function track(request: Promise<unknown>) {
    pending.add(request)
    try {
      return await request
    } finally {
      pending.delete(request)
    }
  }
  return {
    mode: "server",
    user,
    managed,
    upload: (part) => track(post("script-import", null, part)),
    send(action, payload) {
      const path = ["storyTestImportPreview", "storyTestImport"].includes(action) ? "test-import" : "call"
      return track(post(path, { action, payload, username: actor }))
    },
    async close() {
      await Promise.allSettled(pending)
      try {
        await post("logout", { username: actor })
      } finally {
        cookie = ""
      }
    },
  }
}

const executable = "plotema-bridge" + (process.platform === "win32" ? ".exe" : "")
function defaultBridge() {
  const shipped = fileURLToPath(new URL("../" + executable, import.meta.url))
  if (existsSync(shipped)) return shipped
  if (!existsSync(new URL("../../catalog.mjs", import.meta.url)))
    invalid("Install the Plotema SDK for this platform or provide an absolute bridge path")
  const root = fileURLToPath(new URL("../../../", import.meta.url))
  return resolve(root, process.env.CARGO_TARGET_DIR || "target", "release", executable)
}

async function local(options: WorkspaceOptions, timeout: number): Promise<Transport> {
  const { workspace, desktop, bridge, write, create } = options
  if (
    typeof workspace !== "string" ||
    !workspace.trim() ||
    (desktop && bridge) ||
    (create && !write) ||
    (create !== undefined && typeof create !== "boolean")
  )
    invalid("Choose one native transport and an explicit workspace. Creating it requires write access.")
  const dir = resolve(workspace)
  if (desktop && !create && !existsSync(resolve(dir, "workspace.sqlite3")))
    invalid("Expected an existing desktop workspace")
  const bin = desktop ?? bridge ?? defaultBridge()
  if (!isAbsolute(bin) || !existsSync(bin)) invalid("Expected an absolute path to the built Plotema executable")
  const args = desktop
    ? ["--sdk-stdio", ...(write ? ["--write"] : [])]
    : [dir, ...(create ? ["--create"] : write ? ["--write"] : [])]
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PLOTEMA_/i.test(key)))
  const child = spawn(bin, args, {
    env: { ...env, PLOTEMA_WORKSPACE: dir },
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: !desktop,
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const stopped = new Promise<void>((done) => child.once("close", () => done()))
  let ended = false
  let closing = false
  let pending: { accept: (v: unknown) => void; fail: (e: Error) => void } | undefined
  function disconnect() {
    if (ended) return
    ended = true
    pending?.fail(
      new PlotemaError("transport", "Plotema disconnected. Verify any writes before retrying.", undefined, true),
    )
    child.stdin.destroy()
    child.stdout.destroy()
    // A normal helper shutdown must keep Node alive through the child's
    // close event, even when the caller's only remaining handle is this pipe.
    if (desktop || !closing) child.unref()
  }
  child.on("error", disconnect)
  child.stdin.on("error", disconnect)
  child.stdout.on("error", disconnect)
  lines.on("close", disconnect)
  lines.on("line", (line) => {
    try {
      const frame = JSON.parse(line)
      if (!pending) return disconnect()
      if (frame.error) pending.fail(failure(frame.error))
      else if (Object.hasOwn(frame, "result")) pending.accept(frame.result)
      else disconnect()
    } catch {
      disconnect()
    }
  })
  function exchange(frame?: string) {
    if (ended) return Promise.reject(new PlotemaError("closed", "Connection closed"))
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending?.fail(
          new PlotemaError("timeout", "Plotema timed out. Verify any writes before retrying.", undefined, !!frame),
        )
        disconnect()
      }, timeout)
      function clear() {
        clearTimeout(timer)
        pending = undefined
      }
      pending = {
        accept(value) {
          clear()
          resolve(value)
        },
        fail(error) {
          clear()
          reject(error)
        },
      }
      if (frame) child.stdin.write(frame)
    })
  }
  try {
    const ready = (await exchange()) as { protocol: number; desktop: boolean; write: boolean }
    if (ready?.protocol !== 1 || ready.desktop !== !!desktop || ready.write !== !!write)
      invalid("Incompatible Plotema bridge")
  } catch (e) {
    disconnect()
    throw e
  }
  // Serialize before queueing so a caller cannot change a pending edit. A
  // broken or timed-out pipe is retired, never reused for a different request.
  let tail = Promise.resolve()
  return {
    mode: desktop ? "desktop" : "workspace",
    upload(this: Transport, part) {
      return this.send("sdkScriptImport", { ...part, data: part.data && Buffer.from(part.data).toString("base64") })
    },
    send(action, payload) {
      const frame = JSON.stringify({ action, payload }) + "\n"
      if (Buffer.byteLength(frame) > 64 * 1024 * 1024) invalid("Request exceeds 64 MiB")
      const result = tail.then(() => exchange(frame))
      tail = result.then(
        () => {},
        () => {},
      )
      return result
    },
    async close() {
      await tail
      if (ended) return
      closing = true
      child.stdin.end()
      // The desktop belongs to the writer. Closing a client never kills it.
      if (desktop) disconnect()
      else await stopped
    },
  }
}

export function connectTransport(options: Options) {
  if (options.write !== undefined && typeof options.write !== "boolean") invalid("write must be a boolean")
  const timeout = options.timeoutMs ?? ("desktop" in options && options.desktop ? 310_000 : 60_000)
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) invalid("Invalid timeout")
  if (
    "origin" in options &&
    ("workspace" in options || "create" in options || "desktop" in options || "bridge" in options)
  )
    invalid("Choose exactly one workspace")
  return "origin" in options ? hosted(options, timeout) : local(options, timeout)
}
