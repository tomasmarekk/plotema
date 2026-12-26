import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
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
    "crates/server/src/main.rs",
  ])
    assert.ok(files.includes(path), path)
  assert.deepEqual(
    files.filter((f) => f.startsWith("docs/")),
    ["docs/hosting.md"],
  )
  assert.ok(
    files.every(
      (f) => !/^(\.git|data|dist|internal-docs|target|node_modules)\/|\.(log|db|phc|sqlite3|key|pem)$/i.test(f),
    ),
  )
})

test("every tracked implementation and test file is reviewed for distribution", { skip: !existsSync(".git") }, () => {
  const files = new Set(sourceFiles(process.cwd()))
  const tracked = execFileSync(
    "git",
    ["ls-files", "-z", "--", "crates", "integrations", "src", "src-tauri", "scripts", "tests"],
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
