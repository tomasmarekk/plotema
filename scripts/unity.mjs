import { architecture, buildLibraries, bundle, ferryUpdate } from "./native.mjs"
import { createHash } from "node:crypto"
import { lstatSync, readFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { sourceFiles } from "./source.mjs"

const platforms = {
  "plotema_native.dll": ["Windows", "Win64"],
  "libplotema_native.so": ["Linux", "Linux64"],
  "libplotema_native.dylib": ["OSX", "OSXUniversal"],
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
  add("Third Party Notices.txt", readFileSync(join(root, "public/licenses/story-runtime.txt")))
  const example = readFileSync(join(root, "crates/runtime/examples/ferry.json"))
  add("Samples~/Ferry/Ferry.json", example)
  add("Samples~/Ferry/FerryUpdate.bytes", ferryUpdate(example))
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
  const name = [manifest.name, manifest.version, ...targets.sort()].join("-") + ".tgz"
  return bundle(out, name, "package", files)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = resolve(process.env.CARGO_TARGET_DIR || "target")
  const paths = buildLibraries(target, process.argv.slice(2))
  console.log(pack(process.cwd(), resolve(process.env.PLOTEMA_UNITY_OUT || join(target, "unity")), paths))
}
