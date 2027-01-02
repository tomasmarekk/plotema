import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const read = (file) => readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n")
const names = (text) => Array.from(text.matchAll(/"([a-z]\w*)"/g), (match) => match[1])

// Keep dispatch as the source of truth. Include delegated families as well as
// the account-aware and server-only commands that don't go through dispatch.
export function inventory() {
  const lib = read("crates/core/src/lib.rs")
  const dispatch = lib.split("fn dispatch(")[1].split('_ => Err(Error::Invalid("Unknown action"))')[0]
  const arms = dispatch
    .split("\n")
    .filter((line) => /^ {12}(?:\| )?"/.test(line))
    .map((s) => s.split(/ =>| if /)[0])
  const actions = new Set(names(arms.join("\n")))
  const base = join(root, "crates/core/src")
  for (const file of readdirSync(base, { recursive: true }).filter((p) => p.endsWith(".rs"))) {
    const source = read(join("crates/core/src", file))
    for (const match of source.matchAll(/fn (?:handles|personal)\(action: &str\) -> bool \{([^}]+)}/g))
      for (const action of names(match[1])) actions.add(action)
  }
  const access = names(
    read("crates/core/src/access.rs")
      .split("fn authorize(")[1]
      .match(/^ {12}"\w+"(?: if access == Access::Owner)? =>/gm)
      .join("\n"),
  ).filter((a) => !actions.has(a))
  const hosted = names(
    read("crates/server/src/http.rs")
      .match(/command\.action == "\w+"/g)
      .join("\n"),
  )
  const writes = new Set(names(lib.split("fn transaction_behavior(")[1].split("=> TransactionBehavior::Immediate")[0]))
  for (const action of hosted) writes.add(action)
  return { actions: [...actions, ...access, ...hosted].sort(), writes, access, hosted }
}

export function contracts() {
  const docs = read("crates/core/README.md")
  const entries = {}
  for (const row of docs.split("## Command contract\n")[1].split("\n## ")[0].split("\n")) {
    if (!row.startsWith("| \x60")) continue
    const [names, payload, result] = row.slice(2, -2).split(" | ")
    for (const [, action] of names.matchAll(/\x60(\w+)\x60/g)) entries[action] = { payload, result }
  }
  return { docs, entries }
}

if (import.meta.main) {
  const { docs, entries } = contracts()
  const { actions, writes, access, hosted } = inventory()
  const reviewed = JSON.parse(read("sdk/commands.json"))
  if (
    new Set(actions).size !== actions.length ||
    JSON.stringify(actions) !== JSON.stringify(Object.keys(reviewed).sort())
  )
    throw Error(
      "Review all new or removed commands in sdk/commands.json: " +
        [...new Set([...actions, ...Object.keys(reviewed)])]
          .filter((s) => !actions.includes(s) || !reviewed[s])
          .join(", "),
    )
  const commands = actions.map((name) => {
    const [mode, shape, result] = reviewed[name]
    if (
      mode !== (writes.has(name) ? "write" : "read") ||
      !shape ||
      /TODO|…/.test(shape) ||
      !(entries[name]?.result ?? result)
    )
      throw Error("Review the access mode, input and description for " + name)
    const scope = access.includes(name)
      ? "managed"
      : hosted.includes(name) || ["sceneReservation", "updateSceneReservation"].includes(name)
        ? "named"
        : "workspace"
    return { name, mode, scope, shape, result, ...entries[name] }
  })
  mkdirSync("generated", { recursive: true })
  const { identifier } = JSON.parse(read("src-tauri/tauri.conf.json"))
  if (!identifier) throw Error("Missing desktop application identifier")
  writeFileSync(
    "generated/catalog.ts",
    "export const appIdentifier = " +
      JSON.stringify(identifier) +
      "\n" +
      "export type CommandName = " +
      actions.map((s) => JSON.stringify(s)).join(" | ") +
      "\n" +
      'export type Command = Readonly<{ name: CommandName; mode: "read" | "write"; scope: "managed" | "named" | "workspace"; shape: string; payload?: string; result: string }>\n' +
      "const catalog: Command[] = " +
      JSON.stringify(commands) +
      "\n" +
      "export const commands = Object.freeze(catalog.map((entry) => Object.freeze(entry)))\n",
  )
  mkdirSync("dist", { recursive: true })
  writeFileSync("dist/core.md", docs)
  console.log("Reviewed " + commands.length + " commands, including " + writes.size + " write operations")
}
