import { spawnSync } from "node:child_process"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// Release binaries retain source locations for panics even after stripping
// symbols. Rust uses the last matching prefix, so put the checkout last.
export function rustEnv(env = process.env) {
  const flags = env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f") ?? env.RUSTFLAGS?.split(/\s+/) ?? []
  const remaps = new Set()
  for (const [path, label] of [
    [homedir(), "/home"],
    [env.CARGO_HOME || join(homedir(), ".cargo"), "/cargo"],
    [env.RUSTUP_HOME || join(homedir(), ".rustup"), "/rustup"],
    [process.cwd(), "/plotema"],
  ]) {
    for (const base of [resolve(path), resolve(path).replaceAll("\\", "/")])
      remaps.add("--remap-path-prefix=" + base + "=" + label)
  }
  // The Tauri prebuild runs the reader build with this environment again.
  const inherited = flags.filter((flag) => flag && !remaps.has(flag))
  return { ...env, CARGO_ENCODED_RUSTFLAGS: [...inherited, ...remaps].join("\x1f") }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const tauri = args[0] === "tauri"
  if (tauri) args[0] = fileURLToPath(import.meta.resolve("@tauri-apps/cli/tauri.js"))
  const result = spawnSync(tauri ? process.execPath : "cargo", args, {
    env: rustEnv(),
    stdio: "inherit",
    windowsHide: true,
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
}
