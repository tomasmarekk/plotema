import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, sep } from "node:path"

const output = "public/licenses/native.txt"
if (process.argv.slice(2).some((arg) => arg !== "--check"))
  throw Error("Usage: node scripts/native-notices.mjs [--check]")
const targets = [
  "x86_64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
]
const cargo = (command, ...args) =>
  execFileSync("cargo", [command, "--locked", "--offline", "--color", "never", ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  })
const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n")
const sha256 = (text) => createHash("sha256").update(text).digest("hex")
const lock = read("Cargo.lock")

// Query the desktop release, CLI tools and server. Keep procedural macros in
// the inventory, as for the story runtime. Exclude build and test dependencies.
const roots = ["plotema", "plotema-core", "plotema-server"]
const tree = cargo(
  "tree", "--edges", "normal", "--prefix", "none", "--features", "tauri/custom-protocol",
  ...roots.flatMap((name) => ["-p", name]),
  ...targets.flatMap((target) => ["--target", target]),
)
const dependencies = new Set()
for (const line of tree.split(/\r?\n/)) {
  const name = line.split(" ")[0]
  if (!line || roots.includes(name) || name === "plotema-runtime") continue
  const match = /^([\w-]+) v(\S+)(?: \(proc-macro\))?(?: \(\*\))?$/.exec(line)
  if (!match) throw Error("Unexpected Cargo dependency: " + line)
  dependencies.add(name + " " + match[2])
}
if (!dependencies.size) throw Error("Missing native dependencies")
const metadata = cargo("metadata", "--format-version", "1", ...targets.flatMap((t) => ["--filter-platform", t]))
const crates = new Map()
for (const pkg of JSON.parse(metadata).packages) {
  const key = pkg.name + " " + pkg.version
  if (crates.has(key) && crates.get(key).id !== pkg.id) throw Error("Ambiguous dependency: " + key)
  crates.set(key, pkg)
}

// Some releases omit the repository-level notice. Pin these exceptions to
// the exact crate archive, upstream commit and reviewed document bytes.
const directory = "scripts/native-notices"
const exceptions = new Map()
for (const source of JSON.parse(read(join(directory, "sources.json")))) {
  for (const { key, commit, checksum } of source.releases) {
    if (exceptions.has(key)) throw Error("Duplicate source for " + key)
    exceptions.set(key, { ...source, commit, checksum })
  }
}
function upstream(pkg, key, folder) {
  const source = exceptions.get(key)
  if (!source) throw Error("Missing notice for " + key)
  const vcs = JSON.parse(read(join(folder, ".cargo_vcs_info.json")))
  const release = ['name = "' + pkg.name + '"', 'version = "' + pkg.version + '"',
    'source = "' + pkg.source + '"', 'checksum = "' + source.checksum + '"'].join("\n")
  if (!lock.includes(release) || source.repository !== pkg.repository || source.commit !== vcs.git.sha1)
    throw Error("Review upstream source for " + key)
  exceptions.delete(key)
  const url = pkg.repository + "/blob/" + source.commit + "/" + source.path
  if (pkg.name === "selectors") {
    // The crate itself has a three-line MPL notice in its source headers.
    const header = read(join(folder, "attr.rs")).split("\n").slice(0, 3).join("\n") + "\n"
    if (sha256(header) !== source.sha256) throw Error("Changed notice for " + key)
    return [url + "#L1-L3", header]
  }
  const text = read(join(directory, source.file))
  if (sha256(text) !== source.sha256) throw Error("Changed notice for " + key)
  return [url, text]
}

const lines = [
  "Plotema native applications",
  "Third-party Rust packages by name and version",
  "The inventory covers normal Cargo dependencies, including procedural macros,",
  "for Windows x64, Linux x64 and macOS on Intel and Apple Silicon.",
  "Cargo.lock SHA-256 (LF) " + sha256(lock),
  "",
  "The selectors source header points to MPL 2.0. The objc2 project notice",
  "contains links to license texts and a separate note on Apple SDKs.",
  "The crate declarations below and the upstream notices are preserved separately.",
  "The Windows x64 WebView2 loader uses the SDK notices listed under webview2-com-sys.",
  "Separate system SDKs and the installed WebView2 Runtime are outside this inventory.",
  "",
]
const texts = new Map()
for (const key of [...dependencies].sort()) {
  const pkg = crates.get(key)
  if (!pkg?.license) throw Error("Missing license metadata for " + key)
  const folder = dirname(pkg.manifest_path)
  // Include notices for embedded code and data. Skip Rust modules named copying.rs.
  const paths = new Set()
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith(".rs")) continue
    const path = relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/")
    if (/^(?:unlicense|licen[cs]es?|copying|notices?|copyright|patents)(?:$|[-_.])/i.test(basename(path)) ||
        /(^|\/)licenses\//i.test(path)) paths.add(path)
  }
  if (pkg.license_file) paths.add(relative(folder, pkg.license_file).split(sep).join("/"))
  const docs = [...paths].sort().map((file) => [file, read(join(folder, file))])
  if (!docs.length) docs.push(upstream(pkg, key, folder))
  if (pkg.name === "libsqlite3-sys") {
    const header = read(join(folder, "sqlite3/sqlite3.h"))
    const version = /^#define SQLITE_VERSION\s+"(\S+)"/m.exec(header)?.[1]
    const notice = header.split(/^\*{10,}$/m)[0].trimEnd()
    if (!version || !notice.includes("The author disclaims copyright")) throw Error("Check bundled SQLite")
    docs.push(["SQLite " + version + " — sqlite3/sqlite3.h (opening notice)", notice + "\n*/"])
  }
  if (pkg.name === "webview2-com-sys") {
    // The Rust binding's repository license does not describe the static
    // loader. Match the x64 library to the one shipped in the NuGet SDK.
    const loader = readFileSync(join(folder, "x64", "WebView2LoaderStatic.lib"))
    if (sha256(loader) !== "89c6b872783b8f6c3cedbff618adb42082d455c615453ae10cfc753f1e8f25d8")
      throw Error("Review the Windows x64 loader and SDK notices for " + key)
    const sdk = "https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47"
    for (const [kind, hash] of [
      ["LICENSE", "9995174528dba139ca753d02d8667dbec49f65ab17e65c643a914f2b58cfb4a2"],
      ["NOTICE", "106423785c5b7eba0a8e61d1837f2132e9c828e20ad530f565d981c1df60dd90"],
    ]) {
      const text = read(join(directory, "webview2-loader-" + kind.toLowerCase() + ".txt"))
      if (sha256(text) !== hash) throw Error("Changed SDK " + kind + " for " + key)
      docs.push([sdk + " — " + kind + ".txt", text])
    }
  }
  lines.push(key + " — " + pkg.license)
  for (const [file, source] of docs) {
    const text = source.replace(/[ \t]+$/gm, "").trimEnd()
    if (!text || text.includes("\uFFFD") || text.includes("\0")) throw Error("Invalid notice for " + key)
    if (!texts.has(text)) texts.set(text, texts.size + 1)
    lines.push("  " + file + " [" + texts.get(text) + "]")
  }
}
if (exceptions.size) throw Error("Unused upstream sources: " + [...exceptions.keys()].join(", "))
for (const [text, id] of texts) lines.push("", "[" + id + "]", text)
const content = lines.join("\n") + "\n"
if (process.argv.includes("--check")) {
  if (read(output) !== content) throw Error("Update " + output + " with node scripts/native-notices.mjs")
} else writeFileSync(output, content)
console.log(output, dependencies.size, "dependencies,", texts.size, "unique texts")
