import { detachObjectiveTarget } from "./objectiveModel.ts"
import { detachEventTarget } from "./chronologyModel.ts"
import { detachTrackAsset, detachTrackTarget, entryTrackCount } from "./worldTrackModel.ts"
import type { Key, Translate } from "./i18n"
import type { Project, WorldTemplate, WorldEntry, WorldLink, WorldKind, WorldField, Scene } from "./model"
import { validTitle } from "./outline.ts"

export const worldKindKeys: Record<WorldKind, Key> = {
  entry: "worldEntry",
  character: "character",
  scene: "scene",
  location: "location",
  storyline: "arcOne",
  variable: "worldNumber",
}
export type Target = { kind: WorldKind; target: string; name: string; detail: string }
export type Incoming = { source: WorldEntry; edge: WorldLink }
const validId = (s: string) => /^[a-zA-Z0-9._-]{1,128}$/.test(s)
const norm = (s: string) => s.trim().toLowerCase()
const has = (record: WorldEntry, field: string) => Object.hasOwn(record.values, field)
function goodNames(rows: { id: string; name: string }[]) {
  return (
    rows.every((row) => validId(row.id) && validTitle(row.name)) &&
    new Set(rows.map((r) => norm(r.name))).size === rows.length &&
    new Set(rows.map((r) => r.id)).size === rows.length
  )
}
function validField(f: WorldField) {
  if (f.kind !== "list") return !f.options && ["text", "paragraph", "switch", "number"].includes(f.kind)
  return f.options && f.options.length >= 2 && f.options.length <= 64 && goodNames(f.options)
}
function validFieldValue(f: WorldField, v: WorldEntry["values"][string]) {
  switch (f.kind) {
    case "number":
      return typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= 1_000_000_000
    case "switch":
      return typeof v === "boolean"
    case "list":
      return typeof v === "string" && f.options?.some((o) => o.id === v)
    default:
      return typeof v === "string"
  }
}
export function templateProblem(project: Project, template: WorldTemplate): Key | undefined {
  const templates = project.world?.templates ?? [],
    prev = templates.find((t) => t.id === template.id)
  if ((!prev && templates.length >= 256) || template.fields.length > 64) return "worldLimit"
  if (
    !validId(template.id) ||
    !validTitle(template.name) ||
    templates.some((t) => t.id !== template.id && norm(t.name) === norm(template.name)) ||
    !/^#[0-9a-f]{6}$/i.test(template.color) ||
    !goodNames(template.fields) ||
    !template.fields.every(validField)
  )
    return "worldSchema"
  if (!prev) return
  const fields = new Map(template.fields.map((f) => [f.id, f]))
  const old = new Map(prev.fields.map((f) => [f.id, f.kind]))
  for (const entry of project.world!.entries) {
    if (entry.templateId !== template.id) continue
    for (const [id, value] of Object.entries(entry.values)) {
      const field = fields.get(id)
      if (!field || field.kind !== old.get(id) || !validFieldValue(field, value)) return "worldProtected"
    }
  }
}
export function storeTemplate(project: Project, template: WorldTemplate): Project {
  if (templateProblem(project, template)) return project
  const value = {
    ...template,
    name: template.name.trim(),
    fields: template.fields.map((f) => ({
      ...f,
      name: f.name.trim(),
      options: f.options?.map((o) => ({ ...o, name: o.name.trim() })),
    })),
  }
  const world = project.world ?? { templates: [], entries: [] }
  const templates = world.templates.some((t) => t.id === value.id)
    ? world.templates.map((t) => (t.id === value.id ? value : t))
    : [...world.templates, value]
  return { ...project, world: { ...world, templates } }
}
export function removeTemplate(project: Project, id: string): Project {
  const w = project.world
  if (!w || !w.templates.some((t) => t.id === id) || w.entries.some((e) => e.templateId === id))
    return project
  return { ...project, world: { ...w, templates: w.templates.filter((t) => t.id !== id) } }
}
export function worldTargets(project: Project & { worldCatalog?: Target[] }) {
  const templates = new Map(project.world?.templates.map((t) => [t.id, t.name]))
  const names = new Map<string, Target>()
  const put = (kind: WorldKind, target: string, name: string, detail = "") =>
    names.set(kind + ":" + target, { kind, target, name, detail })
  for (const e of project.world?.entries ?? []) put("entry", e.id, e.name, templates.get(e.templateId))
  for (const c of project.characters) put("character", c.id, c.name, c.profile?.role)
  project.scenes.forEach((s, i) =>
    put("scene", s.id, s.title, String(i + 1).padStart(2, "0") + (s.section ? " · " + s.section : "")),
  )
  for (const l of project.locations ?? []) put("location", l.id, l.name)
  for (const a of project.storylines ?? []) put("storyline", a.id, a.title)
  for (const v of project.variables ?? []) put("variable", v.id, v.name)
  // The paged writer receives title-only targets from the same saved revision.
  for (const row of project.worldCatalog ?? []) names.set(row.kind + ":" + row.target, row)
  return names
}
export function worldBacklinks(entries: WorldEntry[]) {
  const index = new Map<string, Incoming[]>()
  for (const source of entries)
    for (const edge of source.links) {
      const key = edge.kind + ":" + edge.target
      const list = index.get(key) ?? []
      list.push({ source, edge })
      index.set(key, list)
    }
  return index
}
function validLine(value: string, limit = 1024) {
  return !/\p{Cc}/u.test(value) && new TextEncoder().encode(value).length <= limit
}
export function entryProblem(project: Project, entry: WorldEntry): Key | undefined {
  const w = project.world
  const template = w?.templates.find((t) => t.id === entry.templateId)
  if (!w || !template || !validId(entry.id) || !["draft", "review", "final"].includes(entry.status))
    return "invalid"
  if (!validLine(entry.aliases) || !validLine(entry.tags, 4096)) return "invalid"
  const prev = w.entries.find((e) => e.id === entry.id)
  if (!prev && w.entries.length >= 10000) return "worldLimit"
  if (
    !validTitle(entry.name) ||
    w.entries.some(
      (e) => e.id !== entry.id && e.templateId === entry.templateId && norm(e.name) === norm(entry.name),
    )
  )
    return "worldUnique"
  const fields = new Map(template.fields.map((f) => [f.id, f]))
  for (const [id, value] of Object.entries(entry.values)) {
    const field = fields.get(id)
    if (!field || !validFieldValue(field, value)) return "invalid"
  }
  if (entry.links !== prev?.links) {
    if (w.entries.reduce((n, e) => (e.id === entry.id ? n : n + e.links.length), entry.links.length) > 100000)
      return "worldLimit"
    if (entry.links.length) {
      const targets = worldTargets(project)
      const seen = new Set<string>()
      for (const edge of entry.links) {
        const key = edge.kind + ":" + edge.target
        if (!validLine(edge.label) || seen.has(key) || !targets.has(key) || key === "entry:" + entry.id)
          return "invalid"
        seen.add(key)
      }
    }
  }
  const assets = new Map(project.assets?.map((a) => [a.id, a]))
  if (new Set(entry.assetIds).size !== entry.assetIds.length || !entry.assetIds.every((id) => assets.has(id)))
    return "invalid"
  if (
    entry.cover !== undefined &&
    (!entry.assetIds.includes(entry.cover) || !assets.get(entry.cover)?.mime.startsWith("image/"))
  )
    return "invalid"
}
export function storeEntry(project: Project, value: WorldEntry): Project {
  if (entryProblem(project, value)) return project
  const world = project.world!
  const entry = value.name === value.name.trim() ? value : { ...value, name: value.name.trim() }
  const entries = world.entries.some((e) => e.id === entry.id)
    ? world.entries.map((e) => (e.id === entry.id ? entry : e))
    : [...world.entries, entry]
  return { ...project, world: { ...world, entries } }
}
export function blankEntry(id: string, templateId: string, name: string): WorldEntry {
  return {
    id,
    templateId,
    name,
    description: "",
    aliases: "",
    tags: "",
    status: "draft",
    values: {},
    links: [],
    assetIds: [],
  }
}
export function withoutTarget(project: Project, kind: WorldKind, id: string): Project {
  project = detachEventTarget(detachObjectiveTarget(project, kind, id), kind, id)
  project = detachTrackTarget(project, kind, id)
  const marks = project.mapMarks
  if (marks?.some(({ link }) => link?.kind === kind && link.target === id)) {
    project = {
      ...project,
      mapMarks: marks.map((mark) =>
        mark.link?.kind === kind && mark.link.target === id ? { ...mark, link: undefined } : mark,
      ),
    }
  }
  const w = project.world
  if (!w) return project
  let changed = false
  const entries = w.entries.map((e) => {
    const links = e.links.filter((l) => l.kind !== kind || l.target !== id)
    if (links.length === e.links.length) return e
    changed = true
    return { ...e, links }
  })
  return changed ? { ...project, world: { ...w, entries } } : project
}
export function withoutWorldAsset(project: Project, id: string): Project {
  project = detachTrackAsset(project, id)
  const w = project.world
  if (!w) return project
  const entries = w.entries.map((e) =>
    !e.assetIds.includes(id)
      ? e
      : { ...e, assetIds: e.assetIds.filter((a) => a !== id), cover: e.cover === id ? undefined : e.cover },
  )
  return { ...project, world: { ...w, entries } }
}
export function removeEntry(project: Project, id: string): Project {
  if (!project.world?.entries.some((e) => e.id === id) || entryTrackCount(project, id)) return project
  const next = withoutTarget(project, "entry", id)
  const w = next.world!
  const result = { ...next, world: { ...w, entries: w.entries.filter((e) => e.id !== id) } }
  if (next.elements?.some((element) => element.entryId === id)) {
    result.elements = next.elements.map((element) => {
      if (element.entryId !== id) return element
      const copy = { ...element }
      delete copy.entryId
      return copy
    })
  }
  return result
}
export function setWorldLink(p: Project, source: WorldEntry, edge: WorldLink, remove = false): Project {
  const match = (l: WorldLink) => l.kind === edge.kind && l.target === edge.target
  const links = remove
    ? source.links.filter((l) => !match(l))
    : source.links.some(match)
      ? source.links.map((l) => (match(l) ? edge : l))
      : [...source.links, edge]
  return storeEntry(p, { ...source, links })
}
export function worldValue(entry: WorldEntry, f: WorldField, t?: Translate): string {
  if (!has(entry, f.id)) return ""
  const v = entry.values[f.id]
  if (f.kind === "list") return f.options?.find((o) => o.id === v)?.name ?? ""
  if (typeof v === "boolean" && t) return t(v ? "onValue" : "offValue")
  return String(v)
}
export function matchesEntry(
  e: WorldEntry,
  template: WorldTemplate,
  query: string,
  sensitive = false,
  t?: Translate,
) {
  const term = sensitive ? query.trim() : norm(query.normalize("NFC"))
  const match = (text: string) =>
    sensitive ? text.includes(term) : text.normalize("NFC").toLowerCase().includes(term)
  return (
    !term ||
    [e.name, e.aliases, e.tags, e.description, e.id, template.name].some(match) ||
    template.fields.some((f) => has(e, f.id) && (match(f.name) || match(worldValue(e, f, t)))) ||
    e.links.some((l) => match(l.label))
  )
}

// Suggestions never become references until the writer confirms them.
export type Mention = {
  scene: Pick<Scene, "id" | "title" | "productionNumber">
  position: number
  block?: string
  choice?: string
  text: string
}
export function mentions(scenes: Scene[], entry: WorldEntry) {
  const names = Array.from(
    new Set([entry.name, ...entry.aliases.split(/[,;，、\n]/)].map(norm).filter(Boolean)),
  )
  const linked = new Set(entry.links.filter((e) => e.kind === "scene").map((e) => e.target))
  const hits: Mention[] = []
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const word = /[\p{L}\p{M}\p{N}]/u
  const cjk =
    /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}]/u
  const rules = names.map((s) => {
    const first = Array.from(s)[0],
      last = Array.from(s).at(-1)!
    return (
      (word.test(first) && !cjk.test(first) ? "(?<![\\p{L}\\p{M}\\p{N}])" : "") +
      escape(s) +
      (word.test(last) && !cjk.test(last) ? "(?![\\p{L}\\p{M}\\p{N}])" : "")
    )
  })
  // Keep the regular expression bounded even for long imported alias lists.
  const patterns: RegExp[] = []
  let chunk: string[] = []
  let length = 0
  for (const rule of rules) {
    if (length + rule.length > 6000 && chunk.length) {
      patterns.push(new RegExp(chunk.join("|"), "iu"))
      chunk = []
      length = 0
    }
    if (rule.length <= 6000) {
      chunk.push(rule)
      length += rule.length
    }
  }
  if (chunk.length) patterns.push(new RegExp(chunk.join("|"), "iu"))
  for (const [position, scene] of scenes.entries()) {
    if (linked.has(scene.id)) continue
    const check = (text: string, block?: string, choice?: string) => {
      let match: RegExpExecArray | null = null
      for (const pattern of patterns) {
        const candidate = pattern.exec(text)
        if (candidate && (!match || candidate.index < match.index)) match = candidate
        if (match?.index === 0) break
      }
      if (!match) return false
      let start = Math.max(0, match.index - 38)
      let end = match.index + match[0].length + 74
      // Do not display half of a supplementary character at either edge.
      const trailing = (i: number) => text.charCodeAt(i) >= 0xdc00 && text.charCodeAt(i) <= 0xdfff
      if (trailing(start)) start++
      if (trailing(end)) end--
      hits.push({
        scene,
        position,
        block,
        choice,
        text: (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : ""),
      })
      return true
    }
    if (check(scene.title) || check(scene.heading) || check(scene.synopsis)) continue
    if (scene.blocks.some((b) => check(b.text, b.id))) continue
    scene.choices.some((c) => check(c.label, undefined, c.id))
  }
  return hits
}

export type MentionPage = {
  id: string
  revision: number
  total: number
  offset: number
  scanned: number
  rows: Mention[]
}

// Advance by scenes inspected, including batches with no matches. Use the
// catalog from this revision to reject a mismatched scene before linking it.
export async function collectMentions(
  project: Project,
  read: (offset: number) => Promise<MentionPage>,
  progress: (offset: number, total: number) => void,
) {
  const scenes = [...worldTargets(project).values()].filter((row) => row.kind === "scene")
  const hits: Mention[] = []
  let offset = 0
  do {
    const page = await read(offset)
    const end = offset + page.scanned
    if (
      page.id !== project.id ||
      page.revision !== project.revision ||
      page.offset !== offset ||
      page.total !== scenes.length ||
      !Number.isSafeInteger(page.scanned) ||
      page.scanned < 1 ||
      end > scenes.length
    )
      throw { code: "conflict" }
    let previous = offset - 1
    for (const row of page.rows) {
      if (
        !Number.isSafeInteger(row.position) ||
        row.position <= previous ||
        row.position >= end ||
        scenes[row.position].target !== row.scene.id ||
        scenes[row.position].name !== row.scene.title ||
        (row.block && row.choice)
      )
        throw { code: "invalid" }
      previous = row.position
      hits.push(row)
    }
    offset = end
    progress(offset, scenes.length)
  } while (offset < scenes.length)
  return hits
}
