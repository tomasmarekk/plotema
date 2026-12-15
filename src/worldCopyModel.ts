import type {
  Asset,
  Location,
  Project,
  World,
  WorldEntry,
  WorldField,
  WorldKind,
  WorldTemplate,
} from "./model"
import type { Key, Translate } from "./i18n"
import { normalized, selected, assetKey } from "./castCopyModel.ts"
import { worldValue } from "./worldModel.ts"
import { validTitle } from "./outline.ts"

export type Source = Pick<Project, "id" | "title" | "revision"> & {
  world: World
  locations: Location[]
  assets: Asset[]
  targets: { kind: WorldKind; target: string; name: string }[]
}
export const sections = {
  entries: "worldEntries",
  locations: "locations",
  templates: "worldTemplates",
} as const
export type Section = keyof typeof sections
export const properties = {
  description: "description",
  aliases: "castAliases",
  tags: "tags",
  cover: "wlibCover",
} as const
export type Property = keyof typeof properties
export type Pair = { id: string; targetId: string }
export type Match = Pair & { name: string }
export type Template = Match & { fields: Pair[] }
export type Entry = Match & {
  properties: Property[]
  fields: string[]
  assetIds: string[]
  links: { index: number; targetId: string }[]
}
export type Place = Match & { description: boolean; map: boolean; assetIds: string[] }
export type Picks = { templates: Template[]; entries: Entry[]; locations: Place[]; manual: string[] }
export type Plan = Omit<Picks, "manual"> & { sourceId: string; sourceRevision: number }
export type Receipt = { project: Project; templateIds: string[]; entryIds: string[]; locationIds: string[] }
export type ApplyWorld = (revision: number, plan: Plan) => Promise<Receipt>
export type Books = { source: Book; local: Book; previous?: Book }

export const index = <T extends { id: string }>(values: T[] = []) => new Map(values.map((x) => [x.id, x]))
export function book(p: Pick<Project, "world" | "assets" | "locations">) {
  return {
    templates: index(p.world?.templates),
    entries: index(p.world?.entries),
    locations: index(p.locations),
    assets: index(p.assets),
  }
}
export type Book = ReturnType<typeof book>
export function empty(): Picks {
  return { templates: [], entries: [], locations: [], manual: [] }
}
export function plan(s: Source, p: Picks): Plan {
  return {
    sourceId: s.id,
    sourceRevision: s.revision,
    templates: p.templates,
    entries: p.entries,
    locations: p.locations,
  }
}
export function compatible(a: WorldField, b: WorldField) {
  return a.kind === b.kind || [a.kind, b.kind].every((k) => k === "text" || k === "paragraph")
}
export function match(a: { id: string; name: string }, targetId = ""): Match {
  return { id: a.id, name: targetId ? "" : a.name, targetId }
}
export function template(a: WorldTemplate, b?: WorldTemplate): Template {
  const fields: Pair[] = []
  for (const f of a.fields) {
    const found = b?.fields.filter((x) => compatible(f, x) && normalized(f.name) === normalized(x.name))
    if (
      found?.length === 1 &&
      a.fields.filter((x) => compatible(x, found[0]) && normalized(x.name) === normalized(f.name)).length ===
        1
    )
      fields.push({ id: f.id, targetId: found[0].id })
  }
  return { ...match(a, b?.id), fields }
}
export function fieldMap(f: WorldField, m: Template, local: Book) {
  if (!m.targetId) return f
  const target = m.fields.find((x) => x.id === f.id)?.targetId
  return local.templates.get(m.targetId)?.fields.find((x) => x.id === target)
}

export function canTransfer(a: WorldEntry, f: WorldField, d?: WorldField) {
  if (!d || !Object.hasOwn(a.values, f.id) || !worldValue(a, f).trim()) return false
  if (d === f || f.kind !== "list") return true
  const value = normalized(worldValue(a, f))
  return [f, d].every((field) => field.options?.filter((o) => normalized(o.name) === value).length === 1)
}
export function fieldRows(
  { source, local, previous }: Books,
  a: WorldEntry,
  m: Template,
  b?: WorldEntry,
  t?: Translate,
) {
  const old = previous?.entries.get(a.id)
  const oldFields =
    old?.templateId === a.templateId ? previous?.templates.get(old.templateId)?.fields : undefined
  return source.templates.get(a.templateId)!.fields.map((f) => {
    const d = fieldMap(f, m, local)
    const prev = oldFields?.find((x) => x.id === f.id)
    const from = worldValue(a, f, t)
    const to = b && d ? worldValue(b, d, t) : ""
    const before = old && prev ? worldValue(old, prev, t) : ""
    const available = canTransfer(a, f, d)
    return {
      id: f.id,
      label: f.name,
      destination: d?.name,
      from,
      to,
      before,
      available,
      problem: (!d
        ? "wlibSkip"
        : !available && from.trim() && f.kind === "list"
          ? "wlibOption"
          : undefined) as Key | undefined,
      same: available && !!b && (f.kind === "list" ? normalized(from) === normalized(to) : from === to),
    }
  })
}

export function entry(a: WorldEntry, m: Template, books: Books, targetId = "", fill = false): Entry {
  const b = books.local.entries.get(targetId)
  const defaults = !targetId || fill
  return {
    ...match(a, targetId),
    properties: defaults
      ? (["description", "aliases", "tags"] as const).filter((k) => a[k].trim() && !b?.[k].trim())
      : [],
    fields: defaults
      ? fieldRows(books, a, m, b)
          .filter((x) => x.available && !x.to.trim())
          .map((x) => x.id)
      : [],
    assetIds: [],
    links: [],
  }
}
export function place(a: Location, targetId = ""): Place {
  return { ...match(a, targetId), description: !targetId && !!a.description.trim(), map: false, assetIds: [] }
}
export function replace<T extends Pair>(rows: T[], row: T) {
  return rows.map((x) => (x.id === row.id ? row : x))
}
export function related(p: Picks, kind: WorldKind, id: string): Match | undefined {
  return kind === "location"
    ? p.locations.find((x) => x.id === id)
    : kind === "entry"
      ? p.entries.find((x) => x.id === id)
      : undefined
}
// Invalidate explicit links if their meaning changes. Never retarget a checked link.
export function reconcile(source: Book, old: Picks, p: Picks) {
  const used = new Set(p.entries.map((e) => source.entries.get(e.id)!.templateId))
  const pinned = new Set(p.manual)
  const pairs = (p: Picks) =>
    new Map([
      ...p.entries.map((x) => ["entry:" + x.id, x.targetId] as const),
      ...p.locations.map((x) => ["location:" + x.id, x.targetId] as const),
    ])
  const before = pairs(old),
    after = pairs(p)
  return {
    ...p,
    templates: p.templates.filter((m) => pinned.has(m.id) || used.has(m.id)),
    entries: p.entries.map((x) => {
      if (!x.links.length) return x
      const links = x.links.filter((y) => {
        const edge = source.entries.get(x.id)!.links[y.index]
        const key = edge.kind + ":" + edge.target
        return before.get(key) === after.get(key)
      })
      return links.length === x.links.length ? x : { ...x, links }
    }),
  }
}
export function toggle(books: Books, p: Picks, section: Section, ids: string[], on: boolean) {
  const { source } = books
  const next = { ...p }
  const chosen = new Set(ids)
  const templates = index(p.templates)
  const existing = new Set(p[section].map((x) => x.id))
  const newIds = ids.filter((id) => !existing.has(id))
  if (section === "templates") {
    next.manual = on ? [...new Set([...p.manual, ...ids])] : p.manual.filter((id) => !chosen.has(id))
    if (on) for (const id of newIds) templates.set(id, template(source.templates.get(id)!))
  } else if (section === "locations") {
    next.locations = on
      ? [...p.locations, ...newIds.map((id) => place(source.locations.get(id)!))]
      : p.locations.filter((x) => !chosen.has(x.id))
  } else {
    next.entries = on
      ? [
          ...p.entries,
          ...newIds.map((id) => {
            const a = source.entries.get(id)!
            if (!templates.has(a.templateId))
              templates.set(a.templateId, template(source.templates.get(a.templateId)!))
            return entry(a, templates.get(a.templateId)!, books)
          }),
        ]
      : p.entries.filter((x) => !chosen.has(x.id))
  }
  next.templates = [...templates.values()]
  return reconcile(source, p, next)
}
export function remap(books: Books, p: Picks, m: Template) {
  const old = p.templates.find((x) => x.id === m.id)!
  const entries = p.entries.map((x) => {
    const a = books.source.entries.get(x.id)!
    if (a.templateId !== m.id) return x
    if (m.targetId !== old.targetId) return entry(a, m, books)
    if (!m.targetId) return x
    return {
      ...x,
      fields: x.fields.filter((id) =>
        m.fields.some((f) => f.id === id && old.fields.some((o) => o.id === id && o.targetId === f.targetId)),
      ),
    }
  })
  return reconcile(books.source, p, { ...p, templates: replace(p.templates, m), entries })
}
export function setCover(x: Entry, id: string, on: boolean) {
  return {
    ...x,
    properties: selected(x.properties, "cover" as Property, on),
    assetIds: x.assetIds.filter((v) => v !== id),
  }
}

export const required = (source: Book, p: Picks, id: string) =>
  p.entries.some((x) => source.entries.get(x.id)?.templateId === id)
export function totals({ source, local }: Books, p: Picks) {
  const invalid = new Set<string>()
  const names = new Set<string>()
  const used = new Set<string>()
  const templates = index(p.templates)
  const prefix = (id: string) => "entry:" + (templates.get(id)?.targetId || "+" + id) + ":"
  for (const x of local.templates.values()) names.add("template:" + normalized(x.name))
  for (const x of local.entries.values()) names.add("entry:" + x.templateId + ":" + normalized(x.name))
  for (const x of local.locations.values()) names.add("location:" + normalized(x.name))
  const add = (k: Section, x: Match, space: string) => {
    const key = space + normalized(x.name)
    if (x.targetId) {
      if (used.has(k + ":" + x.targetId)) invalid.add(k + ":" + x.id)
      used.add(k + ":" + x.targetId)
    } else {
      if (!validTitle(x.name.trim()) || names.has(key)) invalid.add(k + ":" + x.id)
      names.add(key)
    }
  }
  const media = new Set<string>()
  let bytes = 0,
    links = 0
  const file = (id?: string) => {
    const a = id && source.assets.get(id)
    if (!a || media.has(a.hash)) return
    bytes += a.bytes
    media.add(a.hash)
  }
  let changed = false
  for (const x of p.templates) {
    add("templates", x, "template:")
    if (!x.targetId) changed = true
  }
  for (const x of p.entries) {
    const a = source.entries.get(x.id)!
    add("entries", x, prefix(a.templateId))
    links += x.links.length
    if (!x.targetId || x.links.length || x.assetIds.length || x.properties.length || x.fields.length)
      changed = true
    if (x.properties.includes("cover")) file(a.cover)
    x.assetIds.forEach(file)
  }
  for (const x of p.locations) {
    add("locations", x, "location:")
    if (!x.targetId || x.description || x.map || x.assetIds.length) changed = true
    if (x.map) file(source.locations.get(x.id)!.mapId)
    x.assetIds.forEach(file)
  }
  return {
    changed,
    invalid,
    bytes,
    links,
    over: p.templates.length > 256 || p.entries.length > 500 || p.locations.length > 500 || links > 5000,
  }
}

export function sameFile(a?: Asset, b?: Asset) {
  return a && b ? assetKey(a) === assetKey(b) : !a && !b
}
export function fileLabel(a?: Asset) {
  return a ? a.name + " · " + Math.ceil(a.bytes / 1024) + " KiB · " + a.hash.slice(0, 8) : ""
}
export function sourceChanged(
  now: Book,
  old: Book,
  section: Section,
  id: string,
  changedSchemas?: Set<string>,
) {
  const a = now[section].get(id),
    b = old[section].get(id)
  if (!a || !b || JSON.stringify(a) !== JSON.stringify(b)) return true
  if ("fields" in a) return false
  if (
    "templateId" in a &&
    (changedSchemas
      ? changedSchemas.has(a.templateId)
      : JSON.stringify(now.templates.get(a.templateId)) !== JSON.stringify(old.templates.get(a.templateId)))
  )
    return true
  const ids = [...(a.assetIds ?? [])]
  if ("mapId" in a && a.mapId) ids.push(a.mapId)
  return ids.some((k) => !sameFile(now.assets.get(k), old.assets.get(k)))
}
