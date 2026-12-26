import { lstatSync, readFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { architecture, buildLibraries, bundle, ferryUpdate } from "./native.mjs"
import { sourceFiles } from "./source.mjs"

const platforms = {
  "plotema_native.dll": "Win64",
  "libplotema_native.so": "Linux",
  "libplotema_native.dylib": "Mac",
}

export function pack(root, out, libraries) {
  if (!libraries.length) throw Error("Supply at least one Plotema native library")
  const files = new Map()
  const prefix = "integrations/unreal/"
  for (const path of sourceFiles(root)) {
    if (path.startsWith(prefix)) files.set(path.slice(prefix.length), readFileSync(join(root, path)))
  }
  const { VersionName: version } = JSON.parse(files.get("Plotema.uplugin").toString())
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid plugin version")
  files.set("LICENSE", readFileSync(join(root, "LICENSE")))
  files.set("ThirdParty/NOTICES.txt", readFileSync(join(root, "public/licenses/story-runtime.txt")))
  files.set("ThirdParty/plotema.h", readFileSync(join(root, "crates/native/plotema.h")))
  const example = readFileSync(join(root, "crates/runtime/examples/ferry.json"))
  files.set("Samples/Ferry.plotemastory", example)
  files.set("Samples/Ferry.plotemaupdate", ferryUpdate(example))
  const targets = []
  for (const path of libraries) {
    if (!lstatSync(path).isFile()) throw Error("Expected a regular library file")
    const name = basename(path)
    const data = readFileSync(path)
    const cpu = architecture(name, data)
    const platform = platforms[name]
    const dest = "ThirdParty/" + platform + "/" + name
    if (files.has(dest)) throw Error("Duplicate target: " + platform)
    files.set(dest, data)
    targets.push(platform.toLowerCase() + "-" + cpu.toLowerCase())
  }
  const name = ["Plotema-Unreal", version, ...targets.sort()].join("-") + ".tgz"
  return bundle(out, name, "Plotema", files)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = resolve(process.env.CARGO_TARGET_DIR || "target")
  const paths = buildLibraries(target, process.argv.slice(2))
  console.log(pack(process.cwd(), resolve(process.env.PLOTEMA_UNREAL_OUT || join(target, "unreal")), paths))
}
