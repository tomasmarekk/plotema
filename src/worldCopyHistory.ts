import type { Source, Pair, Plan, Receipt, Books, Picks, Template } from "./worldCopyModel.ts"
import { index, compatible, entry, place } from "./worldCopyModel.ts"

// Only IDs and revisions belong in device storage. Descriptions, names, file
// metadata and previous values must always come from an authorized source read.
export type History = {
  sourceId: string
  sourceRevision: number
  revision: number
  templates: (Pair & { fields: Pair[] })[]
  entries: Pair[]
  locations: Pair[]
}
export function historyKey(username: string | undefined, id: string) {
  return "world-library.v1." + JSON.stringify([username ?? null, id])
}

export function record(source: Source, p: Plan, r: Receipt): History {
  const a = index(source.world.templates),
    b = index(r.project.world?.templates)
  return {
    sourceId: source.id,
    sourceRevision: source.revision,
    revision: r.project.revision,
    templates: p.templates.map((m, i) => {
      const targetId = r.templateIds[i]
      const fields = m.targetId
        ? m.fields
        : a.get(m.id)!.fields.map((f, n) => ({ id: f.id, targetId: b.get(targetId)!.fields[n].id }))
      return { id: m.id, targetId, fields }
    }),
    entries: p.entries.map((m, i) => ({ id: m.id, targetId: r.entryIds[i] })),
    locations: p.locations.map((m, i) => ({ id: m.id, targetId: r.locationIds[i] })),
  }
}

const revision = (n: number) => Number.isSafeInteger(n) && n > 0
const valid = (s: string) => typeof s === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(s)
function pairs(values: Pair[], limit: number) {
  return (
    Array.isArray(values) &&
    values.length <= limit &&
    values.every((x) => x && valid(x.id) && valid(x.targetId)) &&
    index(values).size === values.length &&
    new Set(values.map((x) => x.targetId)).size === values.length
  )
}
export function recent(key: string): History[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? "[]") as History[]
    return list
      .slice(0, 10)
      .filter(
        (x) =>
          x &&
          valid(x.sourceId) &&
          revision(x.revision) &&
          revision(x.sourceRevision) &&
          pairs(x.templates, 256) &&
          pairs(x.entries, 500) &&
          pairs(x.locations, 500) &&
          x.templates.every((t) => pairs(t.fields, 64)),
      )
  } catch {
    return []
  }
}
export function remember(key: string, items: History[]) {
  try {
    if (items.length) localStorage.setItem(key, JSON.stringify(items.slice(0, 10)))
    else localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

export function restore(books: Books, r: History) {
  const { source, local } = books
  const templates: Template[] = []
  let skipped = 0
  for (const x of r.templates) {
    const a = source.templates.get(x.id),
      b = local.templates.get(x.targetId)
    if (!a || !b) {
      skipped++
      continue
    }
    const fields: Pair[] = []
    for (const f of x.fields) {
      const from = a.fields.find((y) => y.id === f.id),
        to = b.fields.find((y) => y.id === f.targetId)
      if (from && to && compatible(from, to)) fields.push({ id: from.id, targetId: to.id })
      else skipped++
    }
    templates.push({ id: x.id, targetId: x.targetId, name: "", fields })
  }
  const picks: Picks = { templates, entries: [], locations: [], manual: templates.map((x) => x.id) }
  for (const x of r.entries) {
    const a = source.entries.get(x.id),
      b = local.entries.get(x.targetId)
    const m = templates.find((y) => a?.templateId === y.id && b?.templateId === y.targetId)
    if (a && m) picks.entries.push(entry(a, m, books, x.targetId))
    else skipped++
  }
  for (const x of r.locations) {
    const a = source.locations.get(x.id)
    if (a && local.locations.has(x.targetId)) picks.locations.push(place(a, x.targetId))
    else skipped++
  }
  return { picks, skipped }
}
