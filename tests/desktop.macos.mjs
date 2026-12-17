// Validate the native packages without installing or mounting them.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { accessSync, constants, lstatSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"))

function native(program, ...args) {
  return execFileSync("/usr/bin/" + program, args, {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    timeout: 120_000,
  }).trim()
}

function file(path) {
  const stat = lstatSync(path)
  assert.ok(stat.isFile() && stat.size > 0, "Expected a nonempty regular file at " + path)
  return path
}

export function checkPackages(directory, arch, run = native) {
  assert.ok(arch === "arm64" || arch === "x64", "Expected the native Apple Silicon or Intel build")
  const { productName, version, identifier } = config
  const app = join(directory, "macos", productName + ".app")
  const contents = join(app, "Contents")
  const plist = file(join(contents, "Info.plist"))
  const info = JSON.parse(run("plutil", "-convert", "json", "-o", "-", plist))
  assert.equal(info.CFBundlePackageType, "APPL")
  assert.equal(info.CFBundleIdentifier, identifier)
  assert.equal(info.CFBundleDisplayName, productName)
  assert.equal(info.CFBundleShortVersionString, version)
  assert.equal(info.CFBundleExecutable, "plotema")
  assert.match(info.CFBundleIconFile, /^[\w.-]+\.icns$/i)
  const icon = readFileSync(file(join(contents, "Resources", info.CFBundleIconFile)))
  assert.equal(icon.toString("ascii", 0, 4), "icns")
  assert.equal(icon.readUInt32BE(4), icon.length)

  const binary = file(join(contents, "MacOS", info.CFBundleExecutable))
  accessSync(binary, constants.X_OK)
  assert.equal(run("lipo", "-archs", binary), arch === "arm64" ? "arm64" : "x86_64")
  run("codesign", "--verify", "--deep", "--strict", app)

  const suffix = arch === "arm64" ? "aarch64" : "x64"
  const image = file(join(directory, "dmg", `${productName}_${version}_${suffix}.dmg`))
  run("hdiutil", "verify", image)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== "darwin") throw Error("Package verification requires macOS.")
  const directory = resolve(process.env.CARGO_TARGET_DIR || "target", "release/bundle")
  checkPackages(directory, process.arch)
  console.log("Verified macOS " + process.arch + " app bundle, signature and disk image checksum.")
}
