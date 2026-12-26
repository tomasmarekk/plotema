import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const output = "public/licenses/story-runtime.txt"
if (process.argv.slice(2).some((arg) => arg !== "--check"))
  throw Error("Usage: node scripts/runtime-notices.mjs [--check]")
const roots = ["plotema-native", "plotema-runtime", "plotema-reader"]
const targets = [
  "x86_64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
  "wasm32-unknown-unknown",
]
const options = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
const cargo = (command, ...args) =>
  execFileSync("cargo", [command, "--locked", "--offline", "--color", "never", ...args], options)

// Select these packages' normal edges only. Workspace-wide feature resolution
// also enables dependencies used exclusively by the editor or server.
const tree = cargo(
  "tree",
  "--edges",
  "normal",
  "--prefix",
  "none",
  ...roots.flatMap((name) => ["-p", name]),
  ...targets.flatMap((target) => ["--target", target]),
)
const dependencies = new Set()
for (const line of tree.split(/\r?\n/)) {
  if (!line || roots.includes(line.split(" ")[0])) continue
  const match = /^([\w-]+) v(\S+)(?: \(proc-macro\))?(?: \(\*\))?$/.exec(line)
  if (!match) throw Error("Unexpected Cargo dependency: " + line)
  dependencies.add(match[1] + " " + match[2])
}
if (!dependencies.size) throw Error("Missing runtime dependencies")

// Use Cargo's actual source locations. Start with the installed host so the
// local cache need not contain every platform's desktop framework.
const host = /^host: (\S+)/m.exec(execFileSync("rustc", ["-vV"], options))[1]
const crates = new Map()
for (const target of new Set([host, ...targets])) {
  const { packages } = JSON.parse(cargo("metadata", "--format-version", "1", "--filter-platform", target))
  for (const pkg of packages) {
    const key = pkg.name + " " + pkg.version
    if (!dependencies.has(key)) continue
    if (crates.has(key) && crates.get(key).id !== pkg.id) throw Error("Ambiguous dependency: " + key)
    crates.set(key, pkg)
  }
  if (crates.size === dependencies.size) break
}

const lines = ["Plotema story runtime", "Third-party Rust dependencies", ""]
const texts = new Map()
for (const key of [...dependencies].sort()) {
  const pkg = crates.get(key)
  if (!pkg?.license) throw Error("Missing license metadata for " + key)
  const folder = dirname(pkg.manifest_path)
  const files = readdirSync(folder).filter((file) =>
    /^(?:unlicense|licen[cs]e|copying|notice|copyright)(?:$|[-_.])/i.test(file),
  )
  if (!files.length) throw Error("Missing license text for " + key)
  const references = files.sort().map((file) => {
    const text = readFileSync(join(folder, file), "utf8").replaceAll("\r\n", "\n")
    if (!text.trim() || text.includes("\uFFFD")) throw Error("Invalid license text for " + key)
    if (!texts.has(text)) texts.set(text, texts.size + 1)
    return file + " [" + texts.get(text) + "]"
  })
  lines.push(key + " — " + pkg.license, "  " + references.join(", "))
}
for (const [text, id] of texts) lines.push("", "[" + id + "]", text.replace(/\n$/, ""))
const content = lines.join("\n") + "\n"
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8").replaceAll("\r\n", "\n") !== content)
    throw Error("Update " + output + " with node scripts/runtime-notices.mjs")
} else writeFileSync(output, content)
console.log(output, dependencies.size, "dependencies,", texts.size, "unique texts")
