import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { sourceFiles } from "../scripts/source.mjs"
import { rustEnv } from "../scripts/rust.mjs"

test("release builds remap source locations without dropping or duplicating compiler flags", () => {
  const cargo = join(process.cwd(), "a cargo home")
  const env = rustEnv({ CARGO_HOME: cargo, RUSTFLAGS: "-C opt-level=2" })
  const flags = env.CARGO_ENCODED_RUSTFLAGS.split("\x1f")
  assert.deepEqual(flags.slice(0, 2), ["-C", "opt-level=2"])
  assert(flags.includes("--remap-path-prefix=" + cargo + "=/cargo"))
  assert(flags.includes("--remap-path-prefix=" + process.cwd().replaceAll("\\", "/") + "=/plotema"))
  assert.deepEqual(rustEnv(env), env)
  const encoded = rustEnv({ CARGO_ENCODED_RUSTFLAGS: "--cfg\x1fname=\"a b\"", RUSTFLAGS: "-g" })
  assert.deepEqual(encoded.CARGO_ENCODED_RUSTFLAGS.split("\x1f").slice(0, 2), ["--cfg", 'name="a b"'])
})

test("distribution includes build inputs and excludes workspace data", () => {
  const files = sourceFiles(process.cwd())
  for (const path of [
    "Dockerfile",
    ".dockerignore",
    "scripts/source.mjs",
    "scripts/rust.mjs",
    "scripts/native-notices.mjs",
    "scripts/native-notices/sources.json",
    "scripts/native-notices/webview2-loader-license.txt",
    "scripts/native-notices/webview2-loader-notice.txt",
    "public/licenses/native.txt",
    "theme.css",
    "LICENSE",
    "Cargo.lock",
    "package-lock.json",
    "src/messages.json",
    "src/main.tsx",
    "src-tauri/src/main.rs",
    "src-tauri/src/lib.rs",
    "src-tauri/examples/desktop_check.rs",
    "crates/core/src/lib.rs",
    "crates/core/src/bin/plotema-bridge.rs",
    "sdk/README.md",
    "sdk/package-lock.json",
    "sdk/index.ts",
    "sdk/mcp.ts",
    "crates/server/src/main.rs",
  ])
    assert.ok(files.includes(path), path)
  assert.deepEqual(
    files.filter((f) => f.startsWith("docs/")),
    ["docs/guide.md", "docs/hosting.md"],
  )
  assert.ok(
    files.every(
      (f) => !/^(\.git|data|dist|internal-docs|target|node_modules)\/|^sdk\/(dist|generated|node_modules)\/|\.(log|db|phc|sqlite3|key|pem)$/i.test(f),
    ),
  )
})

test("native notices carry the SDK texts alongside the WebView2 Rust binding", () => {
  const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n").trimEnd()
  const notices = read("public/licenses/native.txt")
  const sections = notices.split(/^\[\d+\]\n/m)
  const entry = sections[0].match(/^webview2-com-sys .+(?:\n  .+)*/m)?.[0]
  assert.ok(entry)
  for (const kind of ["LICENSE", "NOTICE"]) {
    const line = entry.split("\n").find((s) => s.includes("Microsoft.Web.WebView2") && s.includes(kind + ".txt"))
    const ref = line?.match(/\[(\d+)\]$/)?.[1]
    assert.ok(ref, kind)
    const source = read("scripts/native-notices/webview2-loader-" + kind.toLowerCase() + ".txt")
    assert.equal(sections[Number(ref)].trimEnd(), source)
  }
})

test("every tracked implementation and test file is reviewed for distribution", { skip: !existsSync(".git") }, () => {
  const files = new Set(sourceFiles(process.cwd()))
  const tracked = execFileSync(
    "git",
    ["ls-files", "-z", "--", "crates", "integrations", "src", "src-tauri", "scripts", "sdk", "tests"],
    { encoding: "utf8" },
  )
  const missing = tracked.split("\0").filter((path) => path && !files.has(path))
  assert.deepEqual(missing, [], "Review omitted source files individually before updating .dockerignore")
})

test("archives accept only named regular files and fail on broad rules", () => {
  mkdirSync("target", { recursive: true })
  const dir = mkdtempSync("target/source-check-")
  mkdirSync(join(dir, "src"))
  writeFileSync(join(dir, "NOTICE"), "public")
  writeFileSync(join(dir, "extra.txt"), "excluded")
  for (const rule of ["!**", "!src/**", "!../NOTICE", "!src", "!./NOTICE", "!NOTICE\n!NOTICE"]) {
    writeFileSync(join(dir, ".dockerignore"), "**\n" + rule + "\n")
    assert.throws(() => sourceFiles(dir))
  }
  writeFileSync(join(dir, ".dockerignore"), "**\n!NOTICE\n")
  assert.deepEqual(sourceFiles(dir), ["NOTICE"])
})
