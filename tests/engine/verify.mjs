// Exercise the actual package from this build, including its native library.
// Run from the repository root. An explicit tarball skips the Cargo build.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const stage = mkdtempSync(join(tmpdir(), "plotema-engine-"))
const pkg = join(stage, "package")
const run = (command, args, env = process.env) => execFileSync(command, args, { env, stdio: "inherit" })

function build() {
  run(process.execPath, ["scripts/unity.mjs"], { ...process.env, PLOTEMA_UNITY_OUT: stage })
  const bundles = readdirSync(stage).filter(path => path.endsWith(".tgz"))
  assert.equal(bundles.length, 1)
  return join(stage, bundles[0])
}

function testManaged() {
  const json = join(stage, "json")
  mkdirSync(json)
  const tarball = join(json, "json.tgz")
  const name = "com.unity.nuget.newtonsoft-json"
  const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"))
  assert.equal(manifest.dependencies[name], "3.2.2")
  const url = "https://download.packages.unity.com/" + name + "/-/" + name + "-3.2.2.tgz"
  run("curl.exe", ["--fail", "--silent", "--show-error", "--location", "--retry", "2",
    "--proto", "=https", "--max-time", "90", "-o", tarball, url])
  assert.equal(createHash("sha256").update(readFileSync(tarball)).digest("hex"),
    "5db19a6ec4478ab974922d155aa32b952bc34abadaa78afc7973cf049b62db41")
  const library = join(pkg, "Runtime/Plugins/Windows/plotema_native.dll")
  for (const variant of ["Runtime", "Runtime/AOT"]) {
    const entry = "package/" + variant + "/Newtonsoft.Json.dll"
    run("tar", ["-xzf", tarball, "-C", json, entry])
    const out = join(stage, "build", variant)
    run("dotnet", ["build", "tests/engine/StoryHost.csproj", "-c", "Release", "--artifacts-path", out,
      "-p:PlotemaPackage=" + pkg, "-p:UnityJson=" + join(json, entry), "-p:PlotemaLibrary=" + library])
    run("dotnet", [join(out, "bin/StoryHost/release_net10.0/StoryHost.dll")])
  }
}

function testCpp() {
  const mac = process.platform === "darwin"
  const lib = join(pkg, "Runtime/Plugins", mac ? "OSX" : "Linux")
  const host = join(stage, "ferry-host")
  run("c++", ["-std=c++17", "-Wall", "-Werror", "-Icrates/native", "tests/engine/host.cpp",
    "-L" + lib, "-lplotema_native", "-o", host])
  run(host, [join(pkg, "Samples~/Ferry/Ferry.json")], {
    ...process.env, [mac ? "DYLD_LIBRARY_PATH" : "LD_LIBRARY_PATH"]: lib,
  })
}

try {
  const archive = process.argv[2] ? resolve(process.argv[2]) : build()
  run("tar", ["-xzf", archive, "-C", stage])
  if (process.platform === "win32") testManaged()
  else testCpp()
} finally {
  rmSync(stage, { recursive: true, force: true })
}
