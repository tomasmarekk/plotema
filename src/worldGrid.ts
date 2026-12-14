import type { Project, Status, WorldEntry, WorldTemplate, WorldField } from "./model"
import type { Translate } from "./i18n"
import { matchesEntry, worldValue } from "./worldModel.ts"

export type WorldSort = { column: string; direction: "ascending" | "descending" }
export const byName: WorldSort = { column: "name", direction: "ascending" }
export type WorldRow = { entry: WorldEntry; template: WorldTemplate; links: number }

export function cell(row: WorldRow, key: string, t: Translate, field?: WorldField) {
  switch (key) {
    case "name":
      return row.entry.name
    case "type":
      return row.template.name
    case "status":
      return t(row.entry.status)
    case "worldLinks":
      return String(row.links)
    case "tags":
      return row.entry.tags
    case "assets":
      return String(row.entry.assetIds.length)
    default:
      return field ? worldValue(row.entry, field, t) : ""
  }
}
export function worldRows(
  entries: WorldEntry[],
  templates: Map<string, WorldTemplate>,
  incoming: Map<string, unknown[]>,
  type: string,
  filter: string,
  query: string,
  sort: WorldSort,
  t: Translate,
) {
  const result: WorldRow[] = []
  for (const entry of entries) {
    if (type && type !== entry.templateId) continue
    const template = templates.get(entry.templateId)
    if (!template) continue
    const links = entry.links.length + (incoming.get("entry:" + entry.id)?.length ?? 0)
    if (filter !== "all" && (filter === "worldUnlinked" ? links > 0 : filter !== entry.status)) continue
    if (!matchesEntry(entry, template, query, false, t)) continue
    result.push({ entry, template, links })
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
  const column = sort.column
  const field = templates.get(type)?.fields.find((f) => "field:" + f.id === column)
  const numeric = field?.kind === "number" || column === "worldLinks" || column === "assets"
  const dir = sort.direction === "ascending" ? 1 : -1
  const values = new Map(result.map((r) => [r.entry.id, cell(r, column, t, field)]))
  return result.sort((a, b) => {
    const left = values.get(a.entry.id)!,
      right = values.get(b.entry.id)!
    const diff =
      !left || !right
        ? Number(!!right) - Number(!!left)
        : dir * (numeric ? Number(left) - Number(right) : collator.compare(left, right))
    return diff || collator.compare(a.entry.name, b.entry.name) || a.entry.id.localeCompare(b.entry.id)
  })
}

export type WorldBatch = { action: "status"; status: Status } | { action: "add" | "remove"; tag: string }
const separator = /[,，、]/
export const validTag = (tag: string) => !!tag.trim() && !separator.test(tag) && !/\p{Cc}/u.test(tag)

// A batch has one undo step. Validate all changes before handing the result to
// the workspace so one full tag list cannot cause a partially applied batch.
export function updateWorldRows(project: Project, ids: Set<string>, batch: WorldBatch): Project {
  const w = project.world
  if (!w || !ids.size) return project
  if (batch.action !== "status" && !validTag(batch.tag)) throw { code: "worldOneTag" }
  const next = w.entries.map((e) => {
    if (!ids.has(e.id)) return e
    if (batch.action === "status") return e.status === batch.status ? e : { ...e, status: batch.status }
    const tag = batch.tag.trim()
    const old = e.tags
      .split(separator)
      .map((s) => s.trim())
      .filter(Boolean)
    const keep = old.filter((s) => s.toLowerCase() !== tag.toLowerCase())
    if (
      (batch.action === "add" && keep.length !== old.length) ||
      (batch.action === "remove" && keep.length === old.length)
    )
      return e
    const tags = batch.action === "add" ? (e.tags.trim() ? e.tags + ", " + tag : tag) : keep.join(", ")
    if (new TextEncoder().encode(tags).length > 4096) throw { code: "worldLimit" }
    return { ...e, tags }
  })
  return next.every((e, i) => e === w.entries[i]) ? project : { ...project, world: { ...w, entries: next } }
}
