import assert from "node:assert/strict"
import { test } from "node:test"
import { spawn } from "node:child_process"
import { argon2Sync, randomBytes, randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer as httpServer } from "node:http"
import { writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { join } from "node:path"
import { commands, connect, describe, reference } from "plotema-sdk"
import { binary, bridge, fixture, root, story, until } from "./fixtures.mjs"

async function serve(t, kind) {
  const f = await fixture(t)
  const listener = createServer().listen(0, "127.0.0.1")
  await once(listener, "listening")
  const bind = "127.0.0.1:" + listener.address().port
  const origin = "http://" + bind
  await new Promise((done) => listener.close(done))
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PLOTEMA_")))
  const password = randomUUID()
  if (kind === "shared") env.PLOTEMA_PASSWORD = password
  else {
    const roles = kind === "managed" ? ["admin", "editor", "reviewer"] : ["editor", "reviewer"]
    const accounts = roles.map((role) => {
      const nonce = randomBytes(16)
      const hash = argon2Sync("argon2id", {
        nonce,
        message: password,
        memory: 19456,
        tagLength: 32,
        passes: 2,
        parallelism: 1,
      })
      const encode = (buffer) => buffer.toString("base64").replace(/=+$/, "")
      const passwordHash = "$argon2id$v=19$m=19456,t=2,p=1$" + encode(nonce) + "$" + encode(hash)
      return { username: role, displayName: "Test " + role, role, passwordHash }
    })
    env.PLOTEMA_ACCOUNTS = join(f.dir, "accounts.json")
    await writeFile(env.PLOTEMA_ACCOUNTS, JSON.stringify(accounts), { mode: 0o600 })
  }
  const server = spawn(binary("plotema-server"), [], {
    cwd: f.dir,
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...env,
      PLOTEMA_DB: join(f.dir, "workspace.sqlite3"),
      PLOTEMA_DIST: join(root, "dist"),
      PLOTEMA_BIND: bind,
      PLOTEMA_ORIGIN: origin,
    },
  })
  f.cleanup.push(async () => {
    if (server.exitCode !== null || server.signalCode !== null) return
    const stopped = once(server, "exit")
    server.kill()
    await stopped
  })
  await once(server, "spawn")
  await until(async () => {
    assert.equal(server.exitCode, null, "Plotema test server exited early")
    return fetch(origin + "/api/session").then(
      (r) => r.ok,
      () => false,
    )
  }, Boolean)
  return {
    ...f,
    origin,
    password,
    login: (username) => f.sdk({ origin, username, password, write: true }),
    remote: (username) =>
      f.mcp(["--server", origin, "--write"], {
        PLOTEMA_SDK_PASSWORD: password,
        ...(username && { PLOTEMA_SDK_USERNAME: username }),
      }),
  }
}

test("server origin validation and authentication never fall back to local access", async () => {
  for (const origin of [
    "http://example.test",
    "file:///tmp",
    "https://a:b@example.test",
    "https://example.test/x",
    "bad",
  ])
    await assert.rejects(connect({ origin, password: "example" }), { code: "invalid" })
})

async function endpoint(t, handler) {
  const server = httpServer((request, response) => {
    request.resume()
    handler(request, response)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }),
  )
  return "http://127.0.0.1:" + server.address().port
}

test("login rejects redirects, echoed secrets, empty cookies and mismatched account identities", async (t) => {
  const password = randomUUID()
  const paths = []
  const origin = await endpoint(t, (req, res) => {
    paths.push(req.url)
    if (paths.length === 1) return res.writeHead(307, { location: "/forward" }).end()
    if (paths.length === 2) return res.writeHead(401).end(JSON.stringify({ code: password, message: password }))
    const cookie = paths.length === 3 ? "" : "session"
    const user = { username: "eve", role: "admin", displayName: "Eve" }
    res.writeHead(200, { "set-cookie": "plotema-local=" + cookie + "; HttpOnly" })
    res.end(JSON.stringify({ authenticated: true, named: true, user }))
  })
  for (const [username, code] of [
    ["eve", "transport"],
    ["eve", "unauthorized"],
    ["eve", "unauthorized"],
    ["alice", "unauthorized"],
  ]) {
    await assert.rejects(connect({ origin, username, password }), (e) => {
      assert.equal(String(e).includes(password) || JSON.stringify(e).includes(password), false)
      assert.equal(e.code, code)
      return true
    })
  }
  assert.deepEqual(paths, Array(4).fill("/api/login"))
})

test("an interrupted or timed-out write is never replayed, only confirmed rejections are safe to retry", async (t) => {
  const requests = []
  const origin = await endpoint(t, (req, res) => {
    if (req.url === "/api/login") {
      return res.writeHead(200, { "set-cookie": "plotema-local=test; HttpOnly" }).end('{"authenticated":true}')
    }
    if (req.url === "/api/logout") return res.end("{}")
    requests.push([req.url, req.headers.cookie, req.headers.origin])
    if (requests.length === 1) return res.destroy()
    if (requests.length === 2) return // no reply
    const headers = { "retry-after": "1" }
    if (requests.length === 4) headers["plotema-admission"] = "rejected"
    res.writeHead(503, headers).end('{"code":"storage","message":"Busy"}')
  })
  const client = await connect({ origin, password: randomUUID(), write: true, timeoutMs: 1000 })
  try {
    for (const code of ["transport", "timeout", "storage"]) {
      await assert.rejects(client.create(story()), { code, outcomeUnknown: true, retryAfterMs: undefined })
    }
    await assert.rejects(client.create(story()), {
      code: "storage",
      status: 503,
      outcomeUnknown: false,
      retryAfterMs: 1000,
    })
  } finally {
    await client.close()
  }
  assert.deepEqual(requests, Array(4).fill(["/api/call", "plotema-local=test", origin]))
})

test("shared-password server, independent SDK and MCP sessions, logout and hosted JSONL transfer", async (t) => {
  const { login, remote, origin } = await serve(t, "shared")
  await assert.rejects(connect({ origin, password: "wrong" }), { status: 401 })
  const writer = await login()
  assert.equal(writer.mode, "server")
  assert.equal(writer.user, undefined)
  const saved = await writer.create(story())
  const { tool } = await remote()
  assert.equal((await tool("projects")).rows[0].id, saved.id)
  const data = (await Array.fromAsync(writer.jsonLines(saved))).join("")
  const preview = await writer.stageImport([data], Buffer.byteLength(data))
  assert.equal((await writer.finishImport(preview.token, "apply")).id, preview.id)
  const reads = Array.from({ length: 5 }, () => writer.list())
  await writer.close()
  assert.ok((await Promise.all(reads)).every((projects) => projects.length === 2))
  await assert.rejects(writer.list(), { code: "closed" })
  assert.equal((await tool("projects")).total, 2)
})

for (const transport of ["sdk", "mcp"]) {
  test(transport + " managed access, shared editing, reservations, attribution and immediate revocation", async (t) => {
    const { login, remote, dir } = await serve(t, "managed")
    const owner = await login("admin")
    const reviewer = await login("reviewer")
    assert.equal(owner.user.role, "admin")
    await assert.rejects(connect({ workspace: dir, bridge }), { code: "forbidden" })
    const saved = await owner.create(story())
    const { id, revision } = saved
    const team = transport === "mcp" ? await remote("admin") : undefined
    if (team) assert.equal((await team.tool("commands")).total, commands.length)
    const call = (action, payload) =>
      team
        ? team.tool(describe(action).mode === "read" ? "query" : "execute", { action, payload })
        : owner.call(action, payload)
    assert.equal((await call("openProject", { id })).access, "owner")
    const policy = await call("projectAccess", { id })
    const members = [
      { username: "reviewer", access: "reviewer" },
      { username: "editor", access: "editor" },
    ]
    const change = (version, members) => call("updateProjectAccess", { id, version, owner: policy.owner, members })
    const assigned = await change(policy.version, members)
    assert.equal((await reviewer.list())[0].id, id)
    await assert.rejects(reviewer.editLine({ id, revision, sceneId: "harbor" }, "greet", "denied"), { status: 403 })
    await reviewer.comment(saved, {
      author: "Impersonation",
      body: "A note",
      anchor: {
        sceneId: "harbor",
        kind: "scene",
        targetId: "harbor",
      },
    })
    assert.equal((await owner.reviews(id)).threads[0].events[0].author, "Test reviewer")
    const target = { id, sceneId: "harbor" }
    const reserved = await call("updateSceneReservation", { ...target, edit: { kind: "reserve", revision } })
    assert.equal(reserved.current.mine, true)
    assert.equal((await call("sceneReservation", target)).current.token, reserved.current.token)
    const editor = await login("editor")
    await assert.rejects(editor.editLine({ ...target, revision }, "greet", "blocked"))
    await call("updateSceneReservation", { ...target, edit: { kind: "release", token: reserved.current.token } })
    const tab = randomUUID()
    await call("sceneActivity", { id, update: { tab, sequence: 1, scene: "harbor" } })
    assert.equal((await editor.call("sceneActivity", { id })).people.length, 1)
    const together = (op) => call("writeTogether", { ...target, revision, lineId: "greet", tab, op })
    const start = await together({ kind: "join", position: 0 })
    assert.equal(start.text, "You came.")
    const next = await together({
      kind: "sync",
      room: start.room,
      version: start.version,
      edit: { number: 1, text: "Welcome!" },
    })
    assert.equal(next.accepted, 1)
    await together({ kind: "leave", room: start.room })
    assert.deepEqual(reference(await owner.get(id)), reference(saved))
    await change(assigned.version, [])
    assert.deepEqual(await reviewer.list(), [])
    await assert.rejects(reviewer.get(id), { status: 403 })
    await assert.rejects(editor.call("sceneActivity", { id }), { status: 403 })
  })
}

test("SDK and MCP hand off a managed project, reservation, cursor and temporary draft", async (t) => {
  const { login, remote } = await serve(t, "managed")
  const owner = await login("admin")
  const head = await owner.create(story())
  const { id, revision } = head
  const { tool: manage } = await remote("admin")
  const policy = await owner.projectAccess(id)
  const members = [{ username: "editor", access: "editor" }]
  const assigned = await manage("update_project_access", { id, version: policy.version, owner: policy.owner, members })
  assert.deepEqual(await manage("project_access", { id }), assigned)
  await assert.rejects(owner.updateProjectAccess(id, policy), { code: "conflict" })
  const editor = await login("editor")
  const { tool } = await remote("editor")
  assert.equal((await editor.openProject(id)).access, "editor")
  const key = { id, sceneId: "harbor" }
  const hold = await editor.updateSceneReservation(key, { kind: "reserve", revision })
  assert.ok(hold.current.mine)
  const token = hold.current.token
  assert.equal((await tool("reservation", key)).current.token, token)
  const release = await tool("update_reservation", { ...key, history: true, edit: { kind: "release", token } })
  assert.equal(release.current, null)
  assert.equal((await editor.sceneReservation(key, true)).history[0].reason, "released")
  const tab = randomUUID()
  const cursor = { line: "greet", revision, offset: 2 }
  await tool("scene_activity", { id, update: { tab, sequence: 1, scene: "harbor", cursor } })
  assert.equal((await owner.sceneActivity(id)).people[0].cursor, undefined)
  const ownerTab = randomUUID()
  const sameScene = await owner.sceneActivity(id, { tab: ownerTab, sequence: 1, scene: "harbor" })
  assert.deepEqual(sameScene.people[0].cursor, cursor)
  const target = { ...key, revision, lineId: "greet", tab }
  const me = await tool("write_together", { ...target, op: { kind: "join", position: 0 } })
  const peer = { ...target, tab: ownerTab }
  const joined = await owner.writeTogether(peer, { kind: "join", position: 0 })
  assert.equal(joined.room, me.room)
  const { room, version } = joined
  await tool("write_together", {
    ...target,
    op: { kind: "sync", room, version, edit: { number: 1, text: "Welcome!" } },
  })
  const received = await owner.writeTogether(peer, { kind: "sync", room, version })
  assert.equal(received.text, "Welcome!")
  assert.equal(await owner.writeTogether(peer, { kind: "leave", room }), null)
  await tool("write_together", { ...target, op: { kind: "leave", room } })
  await tool("scene_activity", { id, update: { tab, sequence: 2, scene: null } })
  assert.deepEqual((await owner.sceneActivity(id, { tab: ownerTab, sequence: 2, scene: null })).people, [])
  assert.equal((await owner.scene({ ...key, revision })).scene.blocks[1].text, "You came.")
  await owner.updateProjectAccess(id, { ...assigned, members: [] })
  await assert.rejects(editor.openProject(id), { status: 403 })
})

test("named workspace accepts authenticated reviewers and protects script edits", async (t) => {
  const { login, remote } = await serve(t, "named")
  const editor = await login("editor")
  const head = await editor.create(story())
  const paged = await editor.createPaged(story())
  const reviewer = await login("reviewer")
  const { client, tool } = await remote("reviewer")
  const { tools } = await client.listTools()
  assert.ok(!tools.some((t) => t.name === "plotema_edit_line" || t.name === "plotema_history"))
  assert.deepEqual((await tool("commands")).rows.map((entry) => entry.name).sort(), [
    "get",
    "list",
    "reviewCreate",
    "reviewList",
    "reviewReply",
    "scriptPage",
    "scriptScene",
  ])
  for (const project of [head, paged]) {
    const key = { ...reference(project), sceneId: "harbor" }
    assert.equal((await tool("scene", key)).blocks.total, 2)
    assert.equal((await tool("scenes", reference(project))).matches, 2)
    await assert.rejects(reviewer.editLine(key, "greet", "denied"), { status: 403 })
    await tool(
      "execute",
      { action: "saveParagraph", payload: { ...key, lineId: "greet", position: 0, text: "denied" } },
      true,
    )
    const { threadId } = await tool("comment", {
      ...reference(project),
      body: "A question",
      author: "Another writer",
      anchor: { kind: "scene", sceneId: "harbor", targetId: "harbor" },
    })
    await tool("reply", { id: project.id, threadId, body: "A reply" })
    const events = (await editor.reviews(project.id)).threads[0].events
    assert.deepEqual(
      events.map((e) => e.author),
      ["Test reviewer", "Test reviewer"],
    )
    assert.equal((await editor.summary(project.id)).revision, 1)
  }
})
