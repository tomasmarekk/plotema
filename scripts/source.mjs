import { execFileSync } from "node:child_process"
import { lstatSync, mkdirSync, readFileSync, renameSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"

// Keep Docker's source context and the distribution archive identical.
// Only literal file names are supported. Refuse directory traversal and links.
export function sourceFiles(root) {
  const rules = readFileSync(resolve(root, ".dockerignore"), "utf8")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"))
  if (rules.shift() !== "**" || !rules.length) throw Error("Expected an explicit source manifest")
  const files = new Set()
  for (const rule of rules) {
    const file = rule.slice(1)
    if (!/^![a-zA-Z0-9._][a-zA-Z0-9._@/-]*$/.test(rule) || files.has(file))
      throw Error("Invalid source rule " + rule)
    const parts = file.split("/")
    let path = root
    for (const part of parts) {
      if (!part || part === "." || part === ".." || part === ".git") throw Error("Unsafe source path")
      path = resolve(path, part)
      if (lstatSync(path).isSymbolicLink()) throw Error("Links are not accepted in the source archive")
    }
    if (!lstatSync(path).isFile()) throw Error("Expected a file " + file)
    files.add(file)
  }
  return [...files]
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = sourceFiles(process.cwd())
  mkdirSync("target", { recursive: true })
  const temp = resolve("target", "source-" + randomUUID() + ".tar.gz")
  // A full checkout exceeds the Windows command-line limit. The manifest
  // permits neither line breaks nor option-like names at the start of a path.
  execFileSync("tar", ["-czf", temp, "-T", "-"], { input: files.join("\n") + "\n" })
  const entries = execFileSync("tar", ["-tzf", temp], { encoding: "utf8" }).trim().split(/\r?\n/)
  if (entries.length !== files.length || entries.some((name, i) => name !== files[i]))
    throw Error("Archive contents differ from the source manifest")
  renameSync(temp, "target/source.tar.gz")
  console.log("Created target/source.tar.gz with " + files.length + " source files")
}
