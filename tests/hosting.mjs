// Exercise the shipped CLI and HTTP server together, with disposable credentials and data.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { argon2Sync, randomBytes, randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { request as upstream } from "node:http"
import { createServer, request as https } from "node:https"
import { createServer as probe } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { sourceFiles } from "../scripts/source.mjs"

const [mode, target, web, ...extra] = process.argv.slice(2)
if (!target || !["--image", "--bin"].includes(mode) || extra.length || (mode === "--image" && web))
  throw Error("Usage: node tests/hosting.mjs --image IMAGE | --bin BINARY_DIR [WEB_DIR]")
const container = mode === "--image"
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PLOTEMA_")))
const options = { env, windowsHide: true, stdio: "pipe", timeout: 60000, maxBuffer: 128 * 1024 * 1024 }
function docker(args, input) {
  return execFileSync("docker", args, { ...options, input, encoding: "utf8" }).trim()
}

const temp = mkdtempSync(join(tmpdir(), "plotema-host-"))
const volumes = new Map()
const restrictions = ["--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges"]
let network, active, port, proxy, origin, cert
const local = "127.0.0.1"
const exe = (name) => resolve(target, "plotema-" + name + (process.platform === "win32" ? ".exe" : ""))
const path = (area, name) => (container ? "/" + area + "/" + name : join(temp, area, name))
const db = path("data", "plotema.sqlite3")
const archive = path("backups", "signal.plotema-backup")
const accounts = path("auth", "accounts.json")

function mount(area, volume = area, readonly = false) {
  assert(volumes.has(volume))
  return ["--mount", `type=volume,src=${volumes.get(volume)},dst=/${area}${readonly ? ",readonly" : ""}`]
}

function prepare() {
  if (container) {
    assert.equal(docker(["image", "inspect", "--format", "{{.Config.User}}", target]), "10001:10001")
    network = docker(["network", "create", "plotema-" + randomUUID()])
  }
  for (const area of ["auth", "data", "backups", "restored"]) {
    if (container) volumes.set(area, docker(["volume", "create"]))
    else mkdirSync(join(temp, area))
  }
}

function put(area, file, contents) {
  if (!container) return writeFileSync(file, contents, { mode: 0o600 })
  docker(
    [
      "run",
      "--rm",
      "-i",
      "--network",
      "none",
      ...restrictions,
      ...mount(area),
      "--entrypoint",
      "sh",
      target,
      "-ec",
      'umask 077 && cat > "$1"',
      "write",
      file,
    ],
    contents,
  )
}

function cli(name, args, destination = "data") {
  if (!container) return execFileSync(exe(name), args, { ...options, encoding: "utf8" }).trim()
  return docker([
    "run",
    "--rm",
    "--network",
    "none",
    ...restrictions,
    ...mount("data", destination),
    ...mount("backups", "backups", args[0] === "restore"),
    "-e",
    "TMPDIR=/backups",
    "--entrypoint",
    "plotema-" + name,
    target,
    ...args,
  ])
}

async function listen(server) {
  server.listen(0, local)
  await once(server, "listening")
  return server.address().port
}

async function start(volume, shared = false) {
  assert(!active)
  if (container) {
    const id = docker([
      "run",
      "-d",
      "--network",
      network,
      ...restrictions,
      "-p",
      local + "::8787",
      ...mount("auth", "auth", true),
      ...mount("data", volume),
      ...(shared ? [] : ["-e", "PLOTEMA_ACCOUNTS=" + accounts]),
      "-e",
      "PLOTEMA_ORIGIN=" + origin,
      target,
    ])
    active = { id }
    const published = docker(["port", id, "8787/tcp"])
    assert.match(published, /^127\.0\.0\.1:\d+$/)
    port = Number(published.split(":")[1])
  } else {
    const socket = probe()
    port = await listen(socket)
    await new Promise((done) => socket.close(done))
    const child = spawn(exe("server"), [], {
      cwd: temp,
      windowsHide: true,
      stdio: ["ignore", "ignore", "inherit"],
      env: {
        ...env,
        PLOTEMA_BIND: local + ":" + port,
        PLOTEMA_ORIGIN: origin,
        PLOTEMA_DB: path(volume, "plotema.sqlite3"),
        PLOTEMA_ACCOUNTS: accounts,
        PLOTEMA_DIST: resolve(web ?? ".", "dist"),
        PLOTEMA_SOURCE: resolve(web ?? "target", "source.tar.gz"),
      },
    })
    await once(child, "spawn")
    active = { child }
  }
  for (let i = 0; i < 150; i++) {
    const response = await request("/api/session")
    if (response.status === 200) {
      assert.deepEqual(response.json(), {
        authenticated: false,
        sourceAvailable: true,
        ...(shared ? {} : { named: true, managed: true }),
      })
      return
    }
    if (response.status !== 502 || active.child?.exitCode != null) break
    if (active.id && i % 10 === 0 && docker(["inspect", "-f", "{{.State.Running}}", active.id]) !== "true") break
    await delay(100)
  }
  if (active.id) execFileSync("docker", ["logs", active.id], { ...options, stdio: "inherit" })
  throw Error("The server did not start")
}

async function stop(checkExit = true) {
  if (!active) return
  const { id, child } = active
  if (id) {
    docker(["stop", id])
    const status = docker(["inspect", "-f", "{{.State.ExitCode}}", id])
    docker(["rm", id])
    active = undefined
    if (checkExit) assert.equal(status, "0", "Container exit code")
  } else {
    if (child.exitCode !== null || child.signalCode !== null) {
      active = undefined
      if (checkExit) assert.fail("Server exited unexpectedly")
      return
    }
    const exit = once(child, "exit")
    child.kill()
    const [code] = await exit
    active = undefined
    if (checkExit && process.platform !== "win32") assert.equal(code, 0)
  }
}

async function startProxy() {
  const key = join(temp, "key.pem")
  const pem = join(temp, "server.pem")
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:" + local,
      "-keyout",
      key,
      "-out",
      pem,
    ],
    options,
  )
  cert = readFileSync(pem)
  proxy = createServer({ key: readFileSync(key), cert }, (req, res) => {
    const server = upstream(
      { host: local, port, method: req.method, path: req.url, headers: req.headers, agent: false },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers)
        reply.pipe(res)
      },
    )
    server.on("error", () => res.writeHead(502).end())
    req.pipe(server)
  })
  origin = "https://" + local + ":" + (await listen(proxy))
}

function request(route, body, cookie, from = origin) {
  return new Promise((done, reject) => {
    const headers = { origin: from }
    if (cookie) headers.cookie = cookie
    if (body) headers["content-type"] = "application/json"
    const req = https(
      origin + route,
      {
        ca: cert,
        headers,
        agent: false,
        method: body ? "POST" : "GET",
        signal: AbortSignal.timeout(15000),
      },
      async (res) => {
        try {
          const chunks = []
          for await (const chunk of res) chunks.push(chunk)
          const bytes = Buffer.concat(chunks)
          done({ status: res.statusCode, bytes, headers: res.headers, json: () => JSON.parse(bytes) })
        } catch (error) {
          reject(error)
        }
      },
    )
    req.on("error", reject)
    req.end(body && JSON.stringify(body))
  })
}

function verifier(message) {
  const nonce = randomBytes(16)
  const hash = argon2Sync("argon2id", { message, nonce, parallelism: 1, tagLength: 32, memory: 19456, passes: 2 })
  const encode = (buffer) => buffer.toString("base64").replace(/=+$/, "")
  return "$argon2id$v=19$m=19456,t=2,p=1$" + encode(nonce) + "$" + encode(hash)
}

function writeAccounts(passwords) {
  const accountsFile = Object.entries(passwords).map(([role, message]) => {
    return { username: role, displayName: role, role, passwordHash: verifier(message) }
  })
  put("auth", accounts, JSON.stringify(accountsFile))
}

async function checkImageDefaults() {
  const password = randomUUID()
  const file = path("auth", "workspace.phc")
  put("auth", file, verifier(password))
  await start("data", true)
  const login = await request("/api/login", { password })
  assert.equal(login.status, 200)
  assert.equal(login.json().authenticated, true)
  await stop()
  // Both files exist. An ambiguous configuration must stop before opening the database.
  assert.throws(
    () =>
      docker([
        "run",
        "--rm",
        "--network",
        "none",
        ...restrictions,
        ...mount("auth", "auth", true),
        ...mount("data"),
        "-e",
        "PLOTEMA_ORIGIN=" + origin,
        "-e",
        "PLOTEMA_ACCOUNTS=" + accounts,
        "-e",
        "PLOTEMA_PASSWORD_HASH_FILE=" + file,
        target,
      ]),
    (error) => error.status === 1 && error.stderr.includes("Set exactly one"),
  )
  console.log("Verified default shared verifier and rejection of conflicting credentials")
}

async function signIn(username, password) {
  const res = await request("/api/login", { username, password })
  assert.equal(res.status, 200, "login")
  assert.equal(res.json().user.username, username)
  const [token] = res.headers["set-cookie"]
  for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"])
    assert(token.split("; ").includes(flag), "Missing cookie attribute " + flag)
  const cookie = token.split(";")[0]
  return async (action, payload, status = 200) => {
    const result = await request("/api/call", { username, action, payload }, cookie)
    assert.equal(result.status, status, action + " as " + username)
    return result.json()
  }
}

async function checkPublicFiles() {
  const home = await request("/")
  assert.equal(home.status, 200)
  const entry = home.bytes.toString().match(/src="(\/assets\/[^"]+\.js)"/)
  assert(entry, "Missing browser entry point")
  const script = await request(entry[1])
  assert.equal(script.status, 200)
  assert.match(script.headers["content-type"], /javascript/)
  for (const name of ["native", "story-runtime", "public-sans", "courier-prime", "droid-sans-fallback"]) {
    const path = "licenses/" + name + ".txt"
    const file = await request("/" + path)
    assert.equal(file.status, 200, path)
    assert.match(file.headers["content-type"], /^text\/plain\b/)
    assert.deepEqual(file.bytes, readFileSync(join("public", path)), path)
  }
  const notices = await request("/licenses/dependencies.txt")
  assert.equal(notices.status, 200)
  assert.match(notices.headers["content-type"], /^text\/plain\b/)
  const text = notices.bytes.toString()
  assert(!/\b[A-Za-z]:[\\/]|\/(?:home|Users)\/|node_modules[\\/]/.test(text), "Local path in dependency licenses")
  const entries = text.split(/^## /m)
  for (const [name, excerpt] of [
    ["@heroui/react", "TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION"],
    ["lucide-react", "Lucide Icons and Contributors"],
    ["react", "Permission is hereby granted, free of charge"],
  ]) {
    const notice = entries.find((item) => item.startsWith(name + " - "))
    assert(notice?.includes(excerpt), "Missing license text for " + name)
  }
  const source = await request("/source")
  assert.equal(source.status, 200)
  const tar = (flags) => execFileSync("tar", [flags, "-"], { ...options, input: source.bytes })
  const names = sourceFiles(process.cwd())
  assert.deepEqual(tar("-tzf").toString().trim().split(/\r?\n/), names)
  const actual = tar("-xOzf")
  let offset = 0
  for (const name of names) {
    const expected = readFileSync(name)
    assert(actual.subarray(offset, offset + expected.length).equals(expected), "Unexpected source file " + name)
    offset += expected.length
    // Vite copies these files with their original mode. Verify them as the serving user.
    if (name.startsWith("public/")) {
      const asset = await request(name.slice("public".length))
      assert.equal(asset.status, 200, name)
      assert(asset.bytes.equals(expected), "Unexpected public asset " + name)
    }
  }
  assert.equal(offset, actual.length)
  console.log("Verified HTTPS, browser entry point, public assets and", names.length, "source files")
}

const project = { id: "signal", title: "Signal", revision: 0, updatedAt: 0, characters: [], scenes: [] }
const scene = {
  id: "deck",
  title: "On deck",
  status: "draft",
  heading: "",
  notes: "",
  synopsis: "",
  choices: [],
  blocks: [{ id: "horn", kind: "action", speaker: "", text: "A horn sounds." }],
}
const id = { id: project.id }
const page = { ...id, sceneId: scene.id, position: 0 }
const edit = { ...page, revision: 1, lineId: "horn", text: "A horn sounds twice." }

async function exercise() {
  prepare()
  const script = path("data", "script.jsonl")
  const header = { format: "plotema-script/1", sceneCount: 1, project }
  put("data", script, JSON.stringify(header) + "\n" + JSON.stringify(scene) + "\n")
  cli("script", ["import", script, "--database", db])
  const passwords = { admin: randomUUID(), editor: randomUUID(), reviewer: randomUUID() }
  writeAccounts(passwords)
  await startProxy()
  if (container) await checkImageDefaults()
  await start("data")
  await checkPublicFiles()
  assert.equal((await request("/api/call", {})).status, 401)
  assert.equal((await request("/api/login", {}, undefined, "https://other.invalid")).status, 403)

  const admin = await signIn("admin", passwords.admin)
  const editor = await signIn("editor", passwords.editor)
  const reviewer = await signIn("reviewer", passwords.reviewer)
  const grant = async (members) => {
    const { version } = await admin("projectAccess", id)
    return admin("updateProjectAccess", {
      ...id,
      version,
      owner: "admin",
      members: members.map((username) => ({ username, access: username })),
    })
  }
  await editor("scriptScene", { ...page, revision: 1 }, 403)
  await grant(["editor", "reviewer"])
  await reviewer("saveParagraph", edit, 403)
  const receipt = await editor("saveParagraph", edit)
  assert.equal(receipt.revision, 2)
  assert.equal(receipt.scene.blocks[0].text, edit.text)
  await editor("saveParagraph", edit, 409)
  await reviewer("reviewCreate", {
    ...id,
    requestId: randomUUID(),
    priority: "normal",
    body: "Check timing",
    anchor: { kind: "scene", revision: 2, position: 0, sceneId: scene.id, targetId: scene.id },
  })
  await grant(["editor"])
  await reviewer("reviewList", id, 403)
  const access = await admin("projectAccess", id)
  const reviews = await admin("reviewList", id)
  assert.equal(reviews.threads[0].events[0].authorId, "reviewer")
  console.log("Verified private enrollment, grants, paged editing, stale write, review and revocation")

  const backup = JSON.parse(cli("backup", ["create", "--database", db, "--output", archive]))
  assert.equal(backup.managed, true)
  assert.equal(backup.projects, 1)
  assert.equal(backup.threads, 1)
  assert.equal(backup.revisions, 2)
  assert.match(backup.sha256, /^[0-9a-f]{64}$/)
  assert.deepEqual(JSON.parse(cli("backup", ["verify", archive])), backup)
  const live = await editor("saveParagraph", { ...edit, revision: 2, text: "The deck falls silent." })
  assert.equal(live.revision, 3)
  await stop()

  const previous = passwords.editor
  passwords.editor = randomUUID()
  writeAccounts(passwords)
  await start("data")
  await editor("list", {}, 401)
  assert.equal((await request("/api/login", { username: "editor", password: previous })).status, 401)
  async function verify(expected) {
    const read = await signIn("editor", passwords.editor)
    const result = await read("scriptScene", { ...page, revision: expected.revision })
    assert.deepEqual(result.scene, expected.scene)
    const owner = await signIn("admin", passwords.admin)
    assert.deepEqual(await owner("projectAccess", id), access)
    assert.deepEqual(await owner("reviewList", id), { ...reviews, revision: expected.revision })
    const revoked = await signIn("reviewer", passwords.reviewer)
    await revoked("reviewList", id, 403)
  }
  await verify(live)
  await stop()
  console.log("Verified restart, invalidated sessions, rotated credentials and live revision 3")

  const destination = container ? db : path("restored", "plotema.sqlite3")
  const restore = (digest) =>
    cli("backup", ["restore", archive, "--database", destination, "--expect-sha256", digest], "restored")
  assert.throws(
    () => restore("0".repeat(64)),
    (error) => error.status === 1 && error.stderr.includes("backupChanged"),
  )
  assert.deepEqual(JSON.parse(restore(backup.sha256)), backup)
  assert.throws(
    () => restore(backup.sha256),
    (error) => error.status === 1 && error.stderr.includes("backupExists"),
  )
  await start("restored")
  await verify(receipt)
  await stop()
  await start("data")
  await verify(live)
  await stop()
  console.log("Verified independent revision 2 restore, membership, review and unchanged revision 3")
}

try {
  await exercise()
} finally {
  try {
    await stop(false)
  } finally {
    proxy?.close()
    if (network) docker(["network", "rm", network])
    for (const volume of volumes.values()) docker(["volume", "rm", volume])
    rmSync(temp, { recursive: true, force: true })
  }
}
