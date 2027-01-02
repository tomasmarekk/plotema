import assert from "node:assert/strict"
import { test } from "node:test"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { cli, bridge, fixture, root, story } from "./fixtures.mjs"
import { commands, connect, describe, reference } from "plotema-sdk"

test("an unconfirmed native write stays uncertain through SDK and MCP without being replayed", async (t) => {
  const f = await fixture(t)
  // Run a tiny stand-in for a desktop that accepted a write but lost the
  // reply from its webview. The native process itself is still responsive.
  const script = join(f.dir, "unconfirmed.mjs")
  await writeFile(script, `
    import { appendFileSync } from "node:fs"
    import { createInterface } from "node:readline"
    console.log(JSON.stringify({ result: { protocol: 1, desktop: false, write: true } }))
    for await (const line of createInterface({ input: process.stdin })) {
      appendFileSync(import.meta.filename + ".log", JSON.parse(line).action + "\\n")
      console.log(JSON.stringify({ error: { code: "transport", message: "No reply", outcomeUnknown: true } }))
    }
  `)
  const sdk = await f.sdk({ bridge: process.execPath, workspace: script, write: true })
  const payload = { id: "p", revision: 1 }
  await assert.rejects(sdk.call("archive", payload), { code: "transport", outcomeUnknown: true })
  const { tool } = await f.mcp(["--workspace", script, "--bridge", process.execPath, "--write"])
  const error = await tool("execute", { action: "archive", payload }, true)
  assert.equal(error.code, "transport")
  assert.equal(error.outcomeUnknown, true)
  assert.equal(error.retryAfterMs, undefined)
  assert.equal(await readFile(script + ".log", "utf8"), "archive\narchive\n")
})

test(
  "legacy MCP initialization and newline framing work independently of the bundled client",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture(t)
    const c = await f.sdk()
    const ref = reference(await c.create(story()))
    const server = spawn(process.execPath, [cli, "--bridge", bridge, "--workspace", f.workspace], { windowsHide: true })
    const finished = once(server, "exit")
    try {
      await once(server, "spawn")
      const input = createInterface({ input: server.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]()
      let serial = 0
      function send(method, params, id) {
        server.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n")
      }
      async function request(method, params) {
        send(method, params, ++serial)
        const next = await input.next()
        assert.equal(next.done, false)
        const message = JSON.parse(next.value)
        assert.equal(message.id, serial)
        assert.equal(message.jsonrpc, "2.0")
        assert.equal(message.error, undefined)
        return message.result
      }
      const version = "2025-11-25"
      const greeting = await request("initialize", {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: "script", version: "1" },
      })
      assert.equal(greeting.protocolVersion, version)
      assert.equal(greeting.serverInfo.name, "plotema")
      send("notifications/initialized", {})
      const { tools } = await request("tools/list", {})
      assert.ok(tools.every((s) => s.annotations.readOnlyHint && s.inputSchema.type === "object"))
      const first = await request("tools/call", { name: "plotema_scenes", arguments: ref })
      assert.equal(first.structuredContent.result.rows[0].title, "At the pier")
      server.stdin.end()
      assert.deepEqual(await finished, [0, null])
    } finally {
      if (server.exitCode === null && server.signalCode === null) server.kill()
    }
  },
)

test("startup errors go to stderr, reject ambiguous targets and never echo credentials", async (t) => {
  const f = await fixture(t)
  const secret = randomUUID()
  for (const args of [
    ["--workspace", f.workspace, "--create"],
    ["--workspace", f.workspace, "--server", "https://example.test"],
    ["--server", "http://example.test"],
    ["--password", secret],
    ["--workspace", f.workspace, "--write"],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      env: { ...process.env, PLOTEMA_SDK_PASSWORD: secret },
      encoding: "utf8",
      windowsHide: true,
      timeout: 10_000,
    })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, "")
    assert.ok(result.stderr && !result.stderr.includes(secret))
  }
  for (const write of ["true", "false", 1, null])
    await assert.rejects(connect({ ...f.created, write }), { code: "invalid" })
})

test("large JSON fragments preserve Unicode and token isolation across connections", async () => {
  const { resultPages } = await import("../dist/sdk/tools.js")
  const cache = resultPages()
  const value = "x".repeat(47_998) + "🌊"
  const first = cache.send(value, 0).structuredContent.result
  assert.equal(first.next, 47_999)
  assert.ok(first.fragment.isWellFormed())
  const next = { token: first.token, offset: first.next }
  assert.throws(() => resultPages().read(next), { code: "invalid" })
  assert.throws(() => cache.read({ ...next, offset: 48_000 }), { code: "invalid" })
  const last = cache.read(next)
  assert.equal(last.next, null)
  assert.ok(last.fragment.isWellFormed())
  assert.equal(JSON.parse(first.fragment + last.fragment), value)
})

test("the public catalog cannot be mutated to change permissions", () => {
  assert.throws(() => {
    describe("archive").mode = "read"
  }, TypeError)
  assert.throws(() => {
    commands.splice(0, 1)
  }, TypeError)
  assert.equal(describe("archive").mode, "write")
  assert.ok(commands.every((c) => c.result?.length > 0 && !/…|TODO/.test(c.shape)))
})

test("the native channel does not execute incomplete writes and permits no filesystem or desktop commands", async (t) => {
  const f = await fixture(t)
  const writer = await f.sdk()
  const saved = await writer.create(story())
  const path = join(f.workspace, "workspace.sqlite3")
  const old = await readFile(path)
  const input = [
    { action: "editorNative", payload: {} },
    { action: "unknown", payload: {} },
    { action: "archive", payload: reference(saved) },
  ]
    .map((frame) => JSON.stringify(frame))
    .join("\n")
  const result = spawnSync(bridge, [f.workspace], { input, encoding: "utf8", windowsHide: true })
  assert.equal(result.status, 0)
  const lines = result.stdout
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s))
  assert.equal(lines.length, 4)
  assert.deepEqual(lines[0].result, { desktop: false, protocol: 1, write: false })
  for (const frame of lines.slice(1)) assert.equal(frame.error.code, "invalid")
  assert.equal((await writer.get(saved.id)).revision, 1)
  assert.deepEqual(await readFile(path), old)
  const normal = spawnSync(bridge, [f.workspace], {
    input: JSON.stringify({ action: "archive", payload: reference(saved) }) + "\n",
    encoding: "utf8",
    windowsHide: true,
  })
  assert.equal(normal.status, 0)
  assert.ok(JSON.parse(normal.stdout.trim().split("\n")[1]).error)
  assert.equal((await writer.list()).length, 1)
})

test("registered desktop actions stay in sync with the opt-in adapter", async () => {
  const { nativeCommands } = await import("../dist/src/editorProtocol.js")
  const lib = await readFile(join(root, "src-tauri/src/lib.rs"), "utf8")
  const registered = lib
    .split("tauri::generate_handler![")[1]
    .split("]")[0]
    .split(",")
    .map((name) => name.trim().split("::").at(-1))
    .filter(Boolean)
  assert.deepEqual(registered.sort(), ["call", "sdk_enabled", ...nativeCommands].sort())
})

test("SDK and MCP expose every operation of the desktop's native commands", async () => {
  const { nativeArguments } = await import("../dist/sdk/schemas.js")
  const modules = {
    workspace_backup: "backups",
    draft_recovery: "recovery",
    media_library: "media_library",
    capture_file: "capture",
    paged_script: "paged",
  }
  assert.deepEqual(Object.keys(nativeArguments).sort(), ["download", ...Object.keys(modules)].sort())
  for (const [command, module] of Object.entries(modules)) {
    const rust = await readFile(join(root, "src-tauri/src/" + module + ".rs"), "utf8")
    const body = rust.match(/enum (?:Action|Request) \{([^]+?)\n\}/)[1]
    const actions = Array.from(
      body.matchAll(/^\s{4}([A-Z]\w*)\b/gm),
      ([, name]) => name[0].toLowerCase() + name.slice(1),
    )
    const exposed = nativeArguments[command].shape.request.options.flatMap(({ shape }) => {
      const tag = shape.kind ?? shape.action
      return tag.options ?? tag.value
    })
    assert.deepEqual(exposed.sort(), actions.sort(), command)
  }
})

test("the public catalog covers commands used by the editor", async () => {
  // The Rust inventory also covers computed action names. Check literal calls
  // independently so a new family cannot slip past the dispatch inventory.
  const src = join(root, "src")
  const actions = new Set()
  for (const file of await readdir(src, { recursive: true })) {
    if (!/\.tsx?$/.test(file)) continue
    const source = await readFile(join(src, file), "utf8")
    if (
      !/import\s*\{[^}]*\b(?:call|commitScriptRevision)\b[^}]*\}\s*from\s*["'](?:\.\.?\/)+api(?:\.ts)?["']/.test(source)
    )
      continue
    const literal =
      /(?<![.\w])(?:call|commitScriptRevision)(?:<[^;()]{1,1000}?>)?\(\s*(?:[^()"';,]{1,120}\?\s*)?["'](\w+)["'](?:\s*:\s*["'](\w+)["'])?/g
    for (const match of source.matchAll(literal)) {
      for (const action of match.slice(1).filter(Boolean)) {
        assert.ok(describe(action), file + " uses unlisted command " + action)
        actions.add(action)
      }
    }
  }
  assert.ok(actions.has("list") && actions.has("scriptScene") && actions.has("save"))
})

test("the SDK guide lists every MCP tool and has no obsolete tool names", async () => {
  const guide = await readFile(join(root, "sdk/README.md"), "utf8")
  const source = await readFile(join(root, "sdk/tools.ts"), "utf8")
  const registered = Array.from(source.matchAll(/\btool\(\s*"([a-z0-9_]+)"/g), (match) => "plotema_" + match[1])
  const documented = new Set(guide.match(/\bplotema_[a-z0-9_]+\b/g))
  assert.ok(documented.has("plotema_commands"))
  assert.deepEqual(registered.sort(), [...documented].sort())
})
