import assert from "node:assert/strict"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { checkPackages } from "./desktop.macos.mjs"
import config from "../src-tauri/tauri.conf.json" with { type: "json" }

function bundle(t, arch) {
  const directory = mkdtempSync(join(tmpdir(), "plotema bundle "))
  t.after(() => rmSync(directory, { recursive: true }))
  const app = join(directory, "macos", config.productName + ".app")
  const contents = join(app, "Contents")
  mkdirSync(join(contents, "Resources"), { recursive: true })
  mkdirSync(join(contents, "MacOS"))
  mkdirSync(join(directory, "dmg"))
  const plist = join(contents, "Info.plist")
  const binary = join(contents, "MacOS", "plotema")
  const icon = join(contents, "Resources", "icon.icns")
  const suffix = arch === "arm64" ? "aarch64" : "x64"
  const image = join(directory, "dmg", `${config.productName}_${config.version}_${suffix}.dmg`)
  const info = {
    CFBundlePackageType: "APPL",
    CFBundleIdentifier: config.identifier,
    CFBundleDisplayName: config.productName,
    CFBundleShortVersionString: config.version,
    CFBundleExecutable: "plotema",
    CFBundleIconFile: "icon.icns",
  }
  writeFileSync(binary, "fixture", { mode: 0o755 })
  writeFileSync(plist, "fixture")
  copyFileSync("src-tauri/icons/icon.icns", icon)
  writeFileSync(image, "fixture")
  const calls = []
  function run(tool, ...args) {
    calls.push([tool, ...args])
    if (tool === "plutil") return JSON.stringify(info)
    if (tool === "lipo") return arch === "arm64" ? "arm64" : "x86_64"
  }
  return { directory, app, plist, binary, image, icon, info, calls, run }
}

for (const arch of ["x64", "arm64"]) {
  test("macOS package check targets the matching app and image for " + arch, (t) => {
    const b = bundle(t, arch)
    checkPackages(b.directory, arch, b.run)
    assert.deepEqual(b.calls, [
      ["plutil", "-convert", "json", "-o", "-", b.plist],
      ["lipo", "-archs", b.binary],
      ["codesign", "--verify", "--deep", "--strict", b.app],
      ["hdiutil", "verify", b.image],
    ])
  })
}

test("macOS checks reject a stale app, wrong architecture or damaged icon", (t) => {
  const b = bundle(t, "x64")
  assert.throws(() => checkPackages(b.directory, "arm64", b.run), /arm64/)
  b.info.CFBundleShortVersionString = "stale"
  assert.throws(() => checkPackages(b.directory, "x64", b.run), /stale/)
  b.info.CFBundleShortVersionString = config.version
  writeFileSync(b.icon, "icns1234")
  assert.throws(() => checkPackages(b.directory, "x64", b.run), assert.AssertionError)
})

test("macOS checks fail when native verification fails or the image is missing", (t) => {
  const b = bundle(t, "arm64")
  for (const reject of ["codesign", "hdiutil"]) {
    assert.throws(
      () =>
        checkPackages(b.directory, "arm64", (tool, ...args) => {
          if (tool === reject) throw Error(tool + " failed")
          return b.run(tool, ...args)
        }),
      new RegExp(reject + " failed"),
    )
  }
  rmSync(b.image)
  assert.throws(() => checkPackages(b.directory, "arm64", b.run), { code: "ENOENT" })
})
