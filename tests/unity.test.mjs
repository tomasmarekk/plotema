import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { architecture } from "../scripts/native.mjs"
import { pack } from "../scripts/unity.mjs"
import { pack as packUnreal } from "../scripts/unreal.mjs"

const windows = "plotema_native.dll"
const linux = "libplotema_native.so"
const mac = "libplotema_native.dylib"
const arm = 0x0100000c
const intel = 0x01000007

function dll() {
  const data = Buffer.alloc(128)
  data.write("MZ")
  data.writeUInt32LE(64, 60)
  data.writeUInt32LE(0x4550, 64)
  data.writeUInt16LE(0x8664, 68)
  data.writeUInt16LE(0x2000, 86)
  return data
}

function elf() {
  const data = Buffer.alloc(128)
  data.writeUInt32BE(0x7f454c46)
  data[4] = 2
  data[5] = 1
  data.writeUInt16LE(3, 16)
  data.writeUInt16LE(62, 18)
  return data
}

function dylib(cpu) {
  const data = Buffer.alloc(64)
  data.writeUInt32LE(0xfeedfacf)
  data.writeUInt32LE(cpu, 4)
  data.writeUInt32LE(6, 12)
  return data
}

function universal() {
  const data = Buffer.alloc(192)
  data.writeUInt32BE(0xcafebabe)
  data.writeUInt32BE(2, 4)
  for (const [pos, cpu, offset] of [[8, arm, 64], [28, intel, 128]]) {
    data.writeUInt32BE(cpu, pos)
    data.writeUInt32BE(offset, pos + 8)
    data.writeUInt32BE(64, pos + 12)
    dylib(cpu).copy(data, offset)
  }
  return data
}

test("Unity importer checks desktop library headers and both macOS slices", () => {
  assert.equal(architecture(windows, dll()), "x86_64")
  assert.equal(architecture(linux, elf()), "x86_64")
  assert.equal(architecture(mac, dylib(arm)), "ARM64")
  assert.equal(architecture(mac, dylib(intel)), "x86_64")
  assert.equal(architecture(mac, universal()), "AnyCPU")
  const executable = dll()
  executable.writeUInt16LE(0, 86)
  const otherCpu = elf()
  otherCpu.writeUInt16LE(183, 18)
  const mismatched = universal()
  dylib(arm).copy(mismatched, 128)
  for (const [name, bytes] of [
    [windows, executable], [windows, elf()], [linux, otherCpu], [mac, mismatched],
    [mac, universal().subarray(0, 144)], [mac, dylib(0)], [linux, Buffer.alloc(8)],
  ]) assert.throws(() => architecture(name, bytes), /Unsupported|Incomplete/)
})

test("Unity tarball uses reviewed files, stable GUIDs and platform-specific importers", t => {
  const dir = mkdtempSync(join(tmpdir(), "plotema-unity-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, "output")
  const save = (name, data) => {
    const path = join(dir, name)
    writeFileSync(path, data)
    return path
  }
  const win = save(windows, dll())
  const lin = save(linux, elf())
  const osx = save(mac, universal())
  const source = "integrations/unity/package.json"
  mkdirSync(join(dir, "integrations/unity"), { recursive: true })
  mkdirSync(join(dir, "crates/runtime/examples"), { recursive: true })
  save(".dockerignore", "**\n!" + source + "\n")
  save(source, readFileSync(source))
  save("integrations/unity/ignored.txt", "outside the manifest")
  save("LICENSE", "license")
  mkdirSync(join(dir, "public/licenses"), { recursive: true })
  save("public/licenses/story-runtime.txt", "runtime notices")
  const sample = readFileSync("crates/runtime/examples/ferry.json", "utf8")
  save("crates/runtime/examples/ferry.json", sample)
  assert.throws(() => pack(dir, out, []), /at least one/)
  assert.throws(() => pack(dir, out, [win, win]), /Duplicate/)
  const all = pack(dir, out, [win, lin, osx])
  const single = pack(dir, out, [win])
  const read = (archive, name) =>
    execFileSync("tar", ["-xOzf", archive, "package/" + name], { encoding: "utf8" })
  const listing = execFileSync("tar", ["-tzf", all], { encoding: "utf8" })
  assert.doesNotMatch(listing, /ignored\.txt/)
  assert.equal(read(all, "LICENSE.md"), "license")
  assert.equal(read(all, "Third Party Notices.txt"), "runtime notices")
  assert.match(read(all, "Third Party Notices.txt.meta"), /guid: [a-f0-9]{32}/)
  assert.equal(read(all, "Samples~/Ferry/Ferry.json"), sample)
  assert.equal(read(all, "Tests/Editor/Ferry.json"), sample)
  assert.equal(JSON.parse(read(all, "Samples~/Ferry/FerryUpdate.bytes")).toRevision, 5)
  const path = "Runtime/Plugins/Windows/" + windows + ".meta"
  const meta = read(all, path)
  assert.equal(meta, read(single, path))
  assert.match(meta, /guid: [a-f0-9]{32}/)
  assert.match(meta, /OS: Windows[\s\S]*Standalone: Win64/)
  assert.match(read(all, "Runtime/Plugins/Linux/" + linux + ".meta"), /OS: Linux[\s\S]*Standalone: Linux64/)
  assert.match(read(all, "Runtime/Plugins/OSX/" + mac + ".meta"), /CPU: AnyCPU[\s\S]*Standalone: OSXUniversal/)
})

test("Unreal source plugin ships its native dependencies, import factory and playable sample", t => {
  const dir = mkdtempSync(join(tmpdir(), "plotema-unreal-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const targets = [[windows, "Win64", dll()], [linux, "Linux", elf()], [mac, "Mac", universal()]]
  const paths = targets.map(([file, , data]) => {
    const path = join(dir, file)
    writeFileSync(path, data)
    return path
  })
  const root = process.cwd()
  assert.throws(() => packUnreal(root, dir, []), /at least one/)
  assert.throws(() => packUnreal(root, dir, [paths[0], paths[0]]), /Duplicate target/)
  const archive = packUnreal(root, dir, paths)
  const read = path => execFileSync("tar", ["-xOzf", archive, "Plotema/" + path])
  const manifest = JSON.parse(read("Plotema.uplugin"))
  assert.deepEqual(manifest.Modules.map(m => [m.Name, m.Type]), [
    ["Plotema", "Runtime"], ["PlotemaEditor", "Editor"],
  ])
  for (const [file, platform, data] of targets)
    assert.deepEqual(read("ThirdParty/" + platform + "/" + file), data)
  assert.deepEqual(read("ThirdParty/plotema.h"), readFileSync("crates/native/plotema.h"))
  assert.deepEqual(read("Samples/Ferry.plotemastory"), readFileSync("crates/runtime/examples/ferry.json"))
  assert.equal(JSON.parse(read("Samples/Ferry.plotemaupdate")).toRevision, 5)
  assert.deepEqual(read("LICENSE"), readFileSync("LICENSE"))
  assert.deepEqual(read("ThirdParty/NOTICES.txt"), readFileSync("public/licenses/story-runtime.txt"))
  const rules = read("Source/Plotema/Plotema.Build.cs").toString()
  for (const path of ['PluginDirectory, "LICENSE"', 'root, "NOTICES.txt"'])
    assert.ok(rules.includes(`RuntimeDependencies.Add(Path.Combine(${path}), StagedFileType.NonUFS);`))
  const contents = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" })
  assert.match(contents, /PlotemaEditor\/Private\/PlotemaStoryFactory\.cpp/)
  assert.match(contents, /Plotema\/Config\/FilterPlugin\.ini/)
  assert.doesNotMatch(contents, /\/(Saved|Binaries|Intermediate)\//)
})
