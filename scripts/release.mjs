// Stage just this runner's outputs. The publication job never executes downloaded files.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const platform = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform]
const host = platform + "-" + process.arch
assert.equal(process.argv[2], host, "Runner architecture differs from the release matrix")
const { version } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"))
const tag = process.env.RELEASE_TAG
assert.equal(tag, "v" + version + "-rc.1")
assert.equal(JSON.parse(readFileSync("package.json", "utf8")).version, version)

const name = "Plotema-" + tag.slice(1)
const prefix = name + "-" + host
const out = resolve("release-assets")
const tools = resolve("target/release-tools")
mkdirSync(out)
mkdirSync(tools)

function check(file) {
  const stat = lstatSync(file)
  assert.ok(stat.isFile() && stat.size > 0, "Expected a nonempty file at " + file)
  return file
}

function collect(folder, suffix, destination) {
  const files = readdirSync(folder).filter((file) => file.endsWith(suffix))
  assert.equal(files.length, 1, "Expected exactly one " + suffix + " in " + folder)
  copyFileSync(check(join(folder, files[0])), join(out, destination ?? files[0]))
}

function archive(filename, root, entries) {
  execFileSync("tar", ["-czf", join(out, filename), "-C", root, ...entries], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  })
}

const bundle = "target/release/bundle"
if (platform === "windows") {
  copyFileSync(check("target/standalone.exe"), join(out, prefix + ".exe"))
  collect(join(bundle, "nsis"), "-setup.exe", prefix + "-setup.exe")
} else if (platform === "macos") {
  collect(join(bundle, "dmg"), ".dmg", prefix + ".dmg")
  execFileSync("ditto", ["-c", "-k", "--keepParent", join(bundle, "macos/Plotema.app"), join(out, prefix + ".app.zip")])
} else {
  collect(join(bundle, "deb"), ".deb", prefix + ".deb")
  collect(join(bundle, "appimage"), ".AppImage", prefix + ".AppImage")
  // Only one runner contributes the common assets.
  copyFileSync(check("target/source.tar.gz"), join(out, name + "-source.tar.gz"))
  copyFileSync(check("LICENSE"), join(out, "LICENSE"))
  archive(name + "-licenses.tar.gz", "dist", ["licenses"])
}

collect("target/unity", ".tgz")
collect("target/unreal", ".tgz")

// Keep the runtime and Godot bridge together. Ship the complete web UI and
// corresponding source alongside the server without including its workspace.
for (const tool of ["server", "backup", "script", "build", "test", "runtime"]) {
  const file = "plotema-" + tool + (platform === "windows" ? ".exe" : "")
  copyFileSync(check(join("target/release", file)), join(tools, file))
}
check("dist/index.html")
check("dist/licenses/dependencies.txt")
check("dist/licenses/native.txt")
cpSync("dist", join(tools, "dist"), { recursive: true })
for (const file of ["LICENSE", "docs/guide.md", "docs/hosting.md", "integrations/godot/README.md",
  "integrations/godot/plotema_responses.gd", "integrations/godot/replay.gd"]) {
  cpSync(check(file), join(tools, file))
}
copyFileSync(check("target/source.tar.gz"), join(tools, "source.tar.gz"))
writeFileSync(join(tools, "README.txt"), [
  "See docs/hosting.md before running the server and docs/guide.md for the user guide.",
  "Set PLOTEMA_SOURCE to the absolute path of source.tar.gz and PLOTEMA_DIST to the dist directory.",
  "For links to other repository files in the guides, extract source.tar.gz into a separate directory.",
  "See integrations/godot/README.md for the Godot dialogue bridge.",
  "",
].join("\n"))
archive(prefix + "-server-tools.tar.gz", tools, readdirSync(tools))
for (const file of readdirSync(out)) check(join(out, file))
