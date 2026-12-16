import type { Project, StoryEvent } from "./model"
import type { ChronologyIndex, Continuity, ContinuityIssue, eventSources } from "./chronologyModel"

export const scalars = ["title", "description", "location", "status"] as const
export const links = ["addCast", "removeCast", "addStorylines", "removeStorylines"] as const
export type Scalar = (typeof scalars)[number]
export type LinkField = (typeof links)[number]
export type Field = Scalar | LinkField
type Sources = ReturnType<typeof eventSources>
type Source = ReturnType<Sources["details"]> & { cast: Set<string>; threads: Set<string> }
export type Row = {
  event: StoryEvent
  source: Source
  counts: Map<Field, number>
  total: number
}
type Selection = Map<Field, true | Set<string>>
export type Picks = Map<string, Selection>
export type Preview = { events: StoryEvent[]; before: Continuity; after: Continuity }
type Change = { id: string; fields: Scalar[] } & Partial<Record<LinkField, string[]>>

// Index each scene once. Do not materialize potentially millions of event ×
// source memberships until a row is expanded or explicitly picked.
export function reviewRows(index: ChronologyIndex, sources: Sources, events: StoryEvent[]) {
  const cache = new Map<string, Source>()
  const rows: Row[] = []
  let linked = 0
  for (const event of events) {
    const scene = event.sceneId && index.scenes.get(event.sceneId)
    if (!scene || scene.omitted) continue
    linked++
    let source = cache.get(scene.id)
    if (!source) {
      const details = sources.details(scene)
      source = { ...details, cast: new Set(details.characterIds), threads: new Set(details.storylineIds) }
      cache.set(scene.id, source)
    }
    const counts = new Map<Field, number>()
    if (event.title !== source.title) counts.set("title", 1)
    if (event.description !== source.description) counts.set("description", 1)
    if (event.locationId !== source.locationId) counts.set("location", 1)
    if (event.status !== source.status) counts.set("status", 1)
    function compare(ids: string[], expected: Set<string>, add: LinkField, remove: LinkField) {
      let extra = 0
      for (const id of ids) if (!expected.has(id)) extra++
      const missing = expected.size - ids.length + extra
      if (missing) counts.set(add, missing)
      if (extra) counts.set(remove, extra)
    }
    compare(event.characterIds, source.cast, "addCast", "removeCast")
    compare(event.storylineIds, source.threads, "addStorylines", "removeStorylines")
    if (counts.size)
      rows.push({ event, source, counts, total: [...counts.values()].reduce((a, b) => a + b, 0) })
  }
  return { linked, rows }
}

export function linkIds({ event, source }: Row, field: LinkField) {
  const cast = field === "addCast" || field === "removeCast"
  const current = cast ? event.characterIds : event.storylineIds
  const next = cast ? source.cast : source.threads
  if (field === "removeCast" || field === "removeStorylines") return current.filter((id) => !next.has(id))
  const known = new Set(current)
  return [...next].filter((id) => !known.has(id))
}

export function count(row: Row, picks: Picks, field?: Field) {
  const picked = picks.get(row.event.id)
  let n = 0
  if (picked)
    for (const [key, value] of picked) {
      if (!field || key === field) n += value === true ? (row.counts.get(key) ?? 0) : value.size
    }
  return n
}

export function selectRows(picks: Picks, rows: Row[], on: boolean, field?: Field) {
  const next = new Map(picks)
  for (const row of rows) {
    const id = row.event.id
    const selected = new Map(next.get(id))
    for (const key of row.counts.keys())
      if (!field || key === field) {
        if (on) selected.set(key, true)
        else selected.delete(key)
      }
    if (selected.size) next.set(id, selected)
    else next.delete(id)
  }
  return next
}

export function selectMember(picks: Picks, row: Row, field: LinkField, id: string, on: boolean) {
  const selected = new Map(picks.get(row.event.id))
  const value = selected.get(field)
  const ids = new Set(value === true ? linkIds(row, field) : value)
  if (on) ids.add(id)
  else ids.delete(id)
  if (!ids.size) return selectRows(picks, [row], false, field)
  selected.set(field, ids.size === row.counts.get(field) ? true : ids)
  return new Map(picks).set(row.event.id, selected)
}

export function requests(rows: Row[], picks: Picks) {
  const changes: Change[] = []
  let additions = 0,
    total = 0
  for (const row of rows) {
    const selection = picks.get(row.event.id)
    if (!selection) continue
    const change: Change = { id: row.event.id, fields: scalars.filter((field) => selection.has(field)) }
    total += count(row, picks)
    for (const field of links) {
      const picked = selection.get(field)
      if (!picked) continue
      if (field === "addCast" || field === "addStorylines") {
        additions += count(row, picks, field)
        if (additions > 100000) return undefined
      }
      const ids = linkIds(row, field)
      change[field] = picked === true ? ids : ids.filter((id) => picked.has(id))
    }
    changes.push(change)
  }
  return { changes, total }
}

export function impact({ before, after }: Pick<Preview, "before" | "after">) {
  if (before.truncated || after.truncated) return undefined
  // Time and prerequisites are fixed, so only location overlaps can change.
  const key = (i: ContinuityIssue) => JSON.stringify([i.eventId, i.otherId, i.characterId])
  const difference = (a: Continuity, b: Continuity) => {
    const seen = new Set(b.issues.map(key))
    return a.issues.filter((i) => i.kind === "overlap" && !seen.has(key(i)))
  }
  return { added: difference(after, before), resolved: difference(before, after) }
}

export function applyEvents(project: Project, preview: Preview): Project {
  const changes = new Map(preview.events.map((e) => [e.id, e]))
  return { ...project, events: project.events!.map((e) => changes.get(e.id) ?? e) }
}
