import { readFileSync } from "node:fs"
import { commands, type CommandName } from "./generated/catalog.js"
export type { Command, CommandName } from "./generated/catalog.js"
export { commands }

const byName = new Map(commands.map((action) => [action.name, action]))
export function describe(name: CommandName) {
  return byName.get(name)
}

export function searchCommands(query = "") {
  const tokens = query.toLowerCase().trim().split(/\s+/)
  return commands
    .filter((entry) => {
      const text = [entry.name, entry.payload, entry.result, entry.shape].join(" ").toLowerCase()
      return tokens.every((token) => text.includes(token))
    })
    .sort((a, b) => Number(b.name.toLowerCase().includes(tokens[0])) - Number(a.name.toLowerCase().includes(tokens[0])))
}

let guide: string | undefined
/** Search the bundled contract, including nested fields and examples, without network access. */
export function contract(query: string, offset = 0, limit = 6) {
  guide ??= readFileSync(new URL("../core.md", import.meta.url), "utf8")
  const needle = query.trim().toLowerCase()
  let section = ""
  const paragraphs = []
  for (const paragraph of guide.split(/\n\n+/)) {
    if (paragraph.startsWith("#")) section = paragraph.replace(/^#+ /, "")
    const parts = paragraph.startsWith("|") ? paragraph.split("\n") : [paragraph]
    for (const text of parts) if (text.toLowerCase().includes(needle)) paragraphs.push({ section, text })
  }
  return { total: paragraphs.length, offset, matches: paragraphs.slice(offset, offset + limit) }
}
