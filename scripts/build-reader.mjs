// Assemble the reader separately so the editor downloads it only on export.
// Only literal program inputs and their licenses belong in the source archive.
import { build } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { homedir } from "node:os"
import { gzipSync } from "node:zlib"

const target = "wasm32-unknown-unknown"
const out = "node_modules/.plotema"
mkdirSync(out, { recursive: true })
const binary = join(process.env.CARGO_TARGET_DIR ?? "target", target, "release/plotema_reader.wasm")
if (!process.argv.includes("--prebuilt")) {
  // Keep developer paths out of panic locations in distributed Wasm.
  const flags =
    process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f") ??
    process.env.RUSTFLAGS?.split(/\s+/).filter(Boolean) ??
    []
  for (const [path, label] of [
    [homedir(), "/home"],
    [process.env.CARGO_HOME || join(homedir(), ".cargo"), "/cargo"],
    [process.cwd(), "/plotema"],
  ]) {
    for (const base of new Set([resolve(path), resolve(path).replaceAll("\\", "/")]))
      flags.push("--remap-path-prefix=" + base + "=" + label)
  }
  execFileSync("cargo", ["build", "--release", "--locked", "-p", "plotema-reader", "--target", target], {
    stdio: "inherit",
    env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") },
  })
}
const wasm = readFileSync(binary)
const module = new WebAssembly.Module(wasm)
if (WebAssembly.Module.imports(module).length !== 0) throw Error("Expected self-contained Wasm")
const [{ output }] = await build({
  configFile: false,
  publicDir: false,
  plugins: [react(), tailwindcss()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    target: ["safari16.4", "chrome111", "firefox128"],
    write: false,
    cssCodeSplit: false,
    cssMinify: true,
    lib: { entry: "src/reader/main.tsx", name: "PlotemaReader", formats: ["iife"] },
    rolldownOptions: { output: { codeSplitting: false } },
  },
})
const js = output.find((item) => item.type === "chunk")
const css = output.find((item) => item.fileName.endsWith(".css"))
if (output.length !== 2 || !js || !css || js.imports.length || js.dynamicImports.length)
  throw Error("Reader must be a standalone script and stylesheet")
const script = js.code.replace(/<\/script/gi, "<\\/script")
const style = String(css.source)
if (/<\/style/i.test(style) || /url\(\s*["']?(?:https?:|\/)/i.test(style))
  throw Error("Unexpected resource in reader styles")
const sources = [
  "Cargo.lock",
  "LICENSE",
  "theme.css",
  "package.json",
  "package-lock.json",
  "scripts/build-reader.mjs",
  "src/reader/Feedback.tsx",
  "src/reader/main.tsx",
  "src/reader/reader.css",
  "src/reader/offline.ts",
  "crates/reader/Cargo.toml",
  "crates/reader/src/lib.rs",
  "crates/reader/src/browser.rs",
  "crates/runtime/Cargo.toml",
  "crates/runtime/examples/ferry.json",
  "crates/runtime/src/lib.rs",
  "crates/runtime/src/journal.rs",
  "crates/runtime/src/package.rs",
  "crates/runtime/src/player.rs",
  "crates/runtime/src/playtest.rs",
  "crates/runtime/src/responses.rs",
  "crates/runtime/src/responses/live.rs",
  "crates/runtime/src/responses/regression.rs",
  "crates/runtime/src/rules.rs",
  "crates/runtime/src/update.rs",
  "public/licenses/public-sans.txt",
  "crates/reader/README.md",
]
const notices = new Set()
for (const id of js.moduleIds) {
  let folder = dirname(id.split("?")[0])
  while (folder.includes("node_modules")) {
    const license = ["LICENSE", "LICENSE.md", "LICENSE.txt", "LICENSE-MIT"]
      .map((n) => join(folder, n))
      .find(existsSync)
    if (license) {
      notices.add(license)
      break
    }
    folder = dirname(folder)
  }
}
const workspace = `[workspace]
resolver = "3"
members = ["crates/runtime","crates/reader"]

[profile.release]
strip = "symbols"
`
const folder = mkdtempSync(resolve(out, "source-"))
try {
  for (const file of sources) {
    mkdirSync(join(folder, dirname(file)), { recursive: true })
    copyFileSync(file, join(folder, file))
  }
  writeFileSync(join(folder, "Cargo.toml"), workspace)
  writeFileSync(
    join(folder, "NOTICES.txt"),
    [...notices]
      .sort()
      .map(
        (path) => path.split("node_modules").at(-1).replaceAll("\\", "/") + "\n" + readFileSync(path, "utf8"),
      )
      .join("\n\n"),
  )
  const files = ["Cargo.toml", "NOTICES.txt", ...sources]
  for (const file of files) utimesSync(join(folder, file), 0, 0)
  const archive = execFileSync("tar", ["--format=ustar", "--numeric-owner", "-cf", "-", ...files], {
    cwd: folder,
    maxBuffer: 8 * 1024 * 1024,
  })
  const source = gzipSync(archive).toString("base64")
  const hash = createHash("sha256").update(script).digest("base64")
  writeFileSync(
    join(out, "reader.json"),
    JSON.stringify({ wasm: wasm.toString("base64"), script, style, hash, source }),
  )
  console.log(
    "Bundled offline reader with",
    wasm.length,
    "bytes of Wasm and",
    notices.size,
    "dependency notices",
  )
} finally {
  if (dirname(folder) === resolve(out)) rmSync(folder, { recursive: true })
}
