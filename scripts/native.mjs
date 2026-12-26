import { rustEnv } from "./rust.mjs"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

// A small, independently encoded example lets both engine hosts test
// interoperability. Compute offsets and digests from the actual shipped bytes
// because checkouts can differ in line endings.
export function ferryUpdate(source) {
  const hash = bytes => createHash("sha256").update(bytes).digest("hex")
  const parts = []
  let start = 0
  for (const [old, insert] of [['"revision": 4', '"revision": 5'], ["Tu vois l’autre rive ?", "Lumière 東京"]]) {
    const offset = source.indexOf(old, start)
    if (offset < start) throw Error("Unexpected ferry sample")
    if (offset > start) parts.push({ copy: [start, offset - start] })
    parts.push({ insert })
    start = offset + Buffer.byteLength(old)
  }
  if (start < source.length) parts.push({ copy: [start, source.length - start] })
  const target = Buffer.concat(parts.map(({ copy, insert }) =>
    copy ? source.subarray(copy[0], copy[0] + copy[1]) : Buffer.from(insert)))
  return Buffer.from(JSON.stringify({
    format: "plotema-update-1", projectId: "ferry", fromRevision: 4, toRevision: 5,
    baseSha256: hash(source), sha256: hash(target), bytes: target.length, parts,
  }))
}

// Match the architecture in the binary, including cross-compiled libraries.
export function architecture(name, data) {
  if (data.length < 64) throw Error("Incomplete native library")
  if (name === "plotema_native.dll" && data.toString("ascii", 0, 2) === "MZ") {
    const pe = data.readUInt32LE(60)
    if (pe + 24 <= data.length && data.readUInt32LE(pe) === 0x4550 &&
        data.readUInt16LE(pe + 4) === 0x8664 && (data.readUInt16LE(pe + 22) & 0x2000)) return "x86_64"
  }
  if (name === "libplotema_native.so" && data.readUInt32BE() === 0x7f454c46 && data[4] === 2 &&
      data[5] === 1 && data.readUInt16LE(16) === 3 && data.readUInt16LE(18) === 62) return "x86_64"
  if (name === "libplotema_native.dylib") {
    const intel = 0x01000007, arm = 0x0100000c
    function slice(cpu, offset, size) {
      return size >= 32 && offset + size <= data.length &&
        data.readUInt32LE(offset) === 0xfeedfacf && data.readUInt32LE(offset + 4) === cpu &&
        data.readUInt32LE(offset + 12) === 6 // MH_DYLIB
    }
    if (slice(intel, 0, data.length)) return "x86_64"
    if (slice(arm, 0, data.length)) return "ARM64"
    if (data.readUInt32BE() === 0xcafebabe && data.readUInt32BE(4) === 2) {
      const parts = [8, 28].map(pos => ({
        cpu: data.readUInt32BE(pos),
        offset: data.readUInt32BE(pos + 8),
        size: data.readUInt32BE(pos + 12),
      })).sort((a, b) => a.offset - b.offset)
      const cpus = new Set(parts.map(part => part.cpu))
      if (cpus.has(intel) && cpus.has(arm) && parts[0].offset >= 48 &&
          parts[0].offset + parts[0].size <= parts[1].offset &&
          parts.every(part => slice(part.cpu, part.offset, part.size))) return "AnyCPU"
    }
  }
  throw Error("Unsupported library name, architecture or file type: " + name)
}

export function buildLibraries(target, paths) {
  if (!paths.length) {
    const name = { win32: "plotema_native.dll", darwin: "libplotema_native.dylib", linux: "libplotema_native.so" }[process.platform]
    if (!name) throw Error("Unsupported build host")
    execFileSync("cargo", ["build", "--release", "--locked", "-p", "plotema-native"], { stdio: "inherit", env: rustEnv() })
    paths.push(join(target, "release", name))
  }
  return paths
}

export function bundle(out, name, folder, files) {
  mkdirSync(out, { recursive: true })
  const stage = mkdtempSync(join(out, "stage-"))
  try {
    for (const [path, data] of files) {
      const dest = join(stage, folder, path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, data)
    }
    const archive = join(stage, name)
    execFileSync("tar", ["-czf", archive, "-C", stage, folder], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    })
    const contents = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" })
      .trim().split(/\r?\n/).filter(path => !path.endsWith("/"))
    if (contents.length !== files.size || [...files.keys()].some(path => !contents.includes(folder + "/" + path)))
      throw Error("Unexpected archive contents")
    const result = join(out, name)
    renameSync(archive, result)
    return result
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
