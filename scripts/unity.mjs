import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { sourceFiles } from "./source.mjs"

const platforms = {
  "plotema_native.dll": ["Windows", "Win64"],
  "libplotema_native.so": ["Linux", "Linux64"],
  "libplotema_native.dylib": ["OSX", "OSXUniversal"],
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

function meta(path, kind) {
  // File GUIDs stay constant across project checkouts, updates and platforms.
  const guid = createHash("sha256").update("com.plotema.runtime/" + path).digest("hex").slice(0, 32)
  return "fileFormatVersion: 2\nguid: " + guid + "\n" + kind
}

function plugin(os, standalone, cpu) {
  return `PluginImporter:
  externalObjects: {}
  serializedVersion: 2
  iconMap: {}
  executionOrder: {}
  defineConstraints: []
  isPreloaded: 0
  isOverridable: 0
  isExplicitlyReferenced: 0
  validateReferences: 1
  platformData:
  - first:
      Any:
    second:
      enabled: 0
      settings: {}
  - first:
      Editor: Editor
    second:
      enabled: 1
      settings:
        CPU: ${cpu}
        DefaultValueInitialized: true
        OS: ${os}
  - first:
      Standalone: ${standalone}
    second:
      enabled: 1
      settings:
        CPU: ${cpu}
  userData:
  assetBundleName:
  assetBundleVariant:
`
}

export function pack(root, out, libraries) {
  if (!libraries.length) throw Error("Supply at least one Plotema native library")
  const files = new Map()
  const folders = new Set()
  function add(path, bytes, importer) {
    if (files.has(path)) throw Error("Duplicate Unity file: " + path)
    files.set(path, bytes)
    if (path.startsWith("Samples~/")) return
    for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) folders.add(folder)
    if (!importer) {
      const kind = path.endsWith(".cs") ? "MonoImporter"
        : path.endsWith(".asmdef") ? "AssemblyDefinitionImporter"
        : path === "package.json" ? "PackageManifestImporter" : "TextScriptImporter"
      importer = kind + ":\n  externalObjects: {}\n  userData:\n"
    }
    files.set(path + ".meta", meta(path, importer))
  }
  const prefix = "integrations/unity/"
  for (const path of sourceFiles(root)) {
    if (path.startsWith(prefix))
      add(path.slice(prefix.length).replace(/^Samples\//, "Samples~/"), readFileSync(join(root, path)))
  }
  const manifest = JSON.parse(files.get("package.json").toString())
  if (manifest.name !== "com.plotema.runtime" || !/^\d+\.\d+\.\d+$/.test(manifest.version))
    throw Error("Invalid package identity")
  add("LICENSE.md", readFileSync(join(root, "LICENSE")))
  const example = readFileSync(join(root, "crates/runtime/examples/ferry.json"))
  add("Samples~/Ferry/Ferry.json", example)
  add("Tests/Editor/Ferry.json", example)
  const targets = []
  for (const path of libraries) {
    if (!lstatSync(path).isFile()) throw Error("Expected a regular library file")
    const name = basename(path)
    const data = readFileSync(path)
    const cpu = architecture(name, data)
    const [os, target] = platforms[name]
    targets.push(os.toLowerCase() + "-" + cpu.toLowerCase())
    add("Runtime/Plugins/" + os + "/" + name, data, plugin(os, target, cpu))
  }
  for (const folder of folders)
    files.set(folder + ".meta", meta(folder, "folderAsset: yes\nDefaultImporter:\n  externalObjects: {}\n"))
  mkdirSync(out, { recursive: true })
  const stage = mkdtempSync(join(out, "stage-"))
  try {
    const name = [manifest.name, manifest.version, ...targets.sort()].join("-") + ".tgz"
    for (const [path, data] of files) {
      const dest = join(stage, "package", path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, data)
    }
    const archive = join(stage, name)
    execFileSync("tar", ["-czf", archive, "-C", stage, "package"], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    })
    const contents = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" })
      .trim().split(/\r?\n/).filter(path => !path.endsWith("/"))
    if (contents.length !== files.size || [...files.keys()].some(path => !contents.includes("package/" + path)))
      throw Error("Unexpected archive contents")
    const result = join(out, name)
    renameSync(archive, result)
    return result
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2)
  const target = resolve(process.env.CARGO_TARGET_DIR || "target")
  if (!paths.length) {
    const name = { win32: "plotema_native.dll", darwin: "libplotema_native.dylib", linux: "libplotema_native.so" }[process.platform]
    if (!name) throw Error("Unsupported build host")
    execFileSync("cargo", ["build", "--release", "--locked", "-p", "plotema-native"], { stdio: "inherit" })
    paths.push(join(target, "release", name))
  }
  console.log(pack(process.cwd(), resolve(process.env.PLOTEMA_UNITY_OUT || join(target, "unity")), paths))
}
