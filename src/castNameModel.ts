import type { Character, Project } from "./model"
import type { Hit, Area } from "./findModel"
import { groupIndex } from "./outline.ts"
import { rewriteImpact } from "./findModel.ts"
import type { Key } from "./i18n"

export type Spelling = { from: string; to: string }
export type Settings = {
  characterId: string
  name: string
  forms: Spelling[]
  sensitive: boolean
  wholeWords: boolean
  adaptCase: boolean
  keepAlias: boolean
}
export type Edits = Settings & { ordinals: number[] }
export type ApplyNames = (revision: number, data: Edits) => Promise<Project>
type Match = { form: number; start: number; end: number; replacement: string }
export type NameField = Pick<
  Hit,
  "area" | "kind" | "id" | "field" | "sceneId" | "parentId" | "blockKind" | "locale"
> & { text: string; matches: Match[]; caption?: string; speakerId?: string }
export type Scan = { fields: NameField[]; collisions: string[]; sharedForms: number[]; aliasAdded: boolean }
export type Preview = Omit<Scan, "fields"> &
  ({ project: Project } | { impact: { approvals: number; pickups: number; tagged: number } })
export type Occurrence = Match & {
  ordinal: number
  field: NameField
  caption: string
  source: string
  editable: boolean
}
export type Filters = { area: Area | ""; form: number; selected: boolean; query: string }
export const initialFilters: Filters = { area: "", form: -1, selected: false, query: "" }
export const aliasSeparators = /[,;，、|\r\n]/u
const bytes = new TextEncoder()
const key = (s: string) => s.normalize("NFC").toLowerCase()
export const validName = (s: string) =>
  !!s.trim() && !/[\p{Cc}\u2028\u2029]/u.test(s) && bytes.encode(s.trim()).length <= 256
export function nameIssue(settings: Settings): Key | undefined {
  if (!validName(settings.name) || settings.forms.length > 24) return "cnMany"
  const used = new Set<string>()
  for (const spelling of settings.forms) {
    const k = settings.sensitive ? spelling.from.trim().normalize("NFC") : key(spelling.from.trim())
    if (used.has(k) || !validName(spelling.from) || (spelling.to.trim() && !validName(spelling.to)))
      return "cnMany"
    used.add(k)
  }
}
export function normalized(settings: Settings, person: Character, only = false): Settings {
  const name = settings.name.trim()
  return {
    ...settings,
    name,
    keepAlias: settings.keepAlias && name !== person.name,
    forms: only
      ? []
      : settings.forms.map(({ from, to }) => ({ from: from.trim(), to: to.trim() || from.trim() })),
  }
}
export function makeSettings(person: Character): Settings {
  const source = person.name.trim()
  return {
    characterId: person.id,
    name: source,
    keepAlias: false,
    wholeWords: true,
    sensitive: false,
    adaptCase: true,
    forms: validName(source) ? [{ from: source, to: source }] : [],
  }
}
// Fragments are suggestions, never an assumption about the order of given and family names.
export function suggestions(person: Character, forms: Spelling[]) {
  const used = new Set([person.name, ...forms.map((f) => f.from)].map((s) => key(s.trim())))
  const candidates = [
    ...(person.profile?.aliases ?? "").split(aliasSeparators, 96),
    ...person.name.split(/\s+/u, 12),
  ]
  const result: string[] = []
  for (const text of candidates) {
    const form = text.trim()
    const k = key(form)
    if (!validName(form) || used.has(k)) continue
    result.push(form)
    used.add(k)
    if (result.length >= 24) break
  }
  return result
}

export function nameIndex(project: Project, report: Scan) {
  const people = new Map(project.characters.map((c) => [c.id, c.name]))
  const scenes = new Map(project.scenes.map((s, i) => [s.id, "#" + (i + 1) + " · " + s.title]))
  const speakers = new Map<string, string>()
  for (const scene of project.scenes) {
    for (const block of scene.blocks)
      if (block.speaker) speakers.set(block.id, people.get(block.speaker) ?? "")
  }
  const titles = (items?: { id: string; title: string }[]) =>
    new Map((items ?? []).map((r) => [r.id, r.title]))
  const places = new Map(project.locations?.map((l) => [l.id, l.name]))
  const entries = new Map(project.world?.entries.map((e) => [e.id, e.name]))
  const goals = titles(project.objectives)
  const storylines = titles(project.storylines)
  const facts = titles(project.facts)
  const events = titles(project.events)
  const groups = new Map(groupIndex(project.outline ?? []).map(({ group }) => [group.id, group.title]))
  const pairs = new Map(
    project.relationships?.map((r) => [
      r.id,
      [people.get(r.from), people.get(r.to)].filter(Boolean).join(" → "),
    ]),
  )
  function describe(f: NameField) {
    if (f.caption) return [f.caption, f.speakerId && people.get(f.speakerId)].filter(Boolean).join(" · ")
    if (f.sceneId)
      return [scenes.get(f.sceneId), f.kind === "block" ? speakers.get(f.id) : undefined]
        .filter(Boolean)
        .join(" · ")
    switch (f.kind) {
      case "group":
        return groups.get(f.id)
      case "character":
        return people.get(f.id)
      case "location":
        return places.get(f.id)
      case "entry":
        return entries.get(f.id)
      case "storyline":
      case "beat":
        return storylines.get(f.parentId ?? f.id)
      case "objective":
      case "stage":
        return goals.get(f.parentId ?? f.id)
      case "relationship":
      case "turn":
        return pairs.get(f.parentId ?? f.id)
      case "fact":
        return facts.get(f.id)
      case "event":
        return events.get(f.id)
    }
  }
  const rows: Occurrence[] = []
  const counts = new Map<Area, number>()
  const byForm = new Map<number, number>()
  for (const field of report.fields) {
    const caption = describe(field) ?? field.id
    counts.set(field.area, (counts.get(field.area) ?? 0) + field.matches.length)
    for (const hit of field.matches) {
      byForm.set(hit.form, (byForm.get(hit.form) ?? 0) + 1)
      const source = field.text.slice(hit.start, hit.end)
      rows.push({
        ...hit,
        field,
        caption,
        source,
        ordinal: rows.length,
        editable: field.area !== "translations" && source !== hit.replacement,
      })
    }
  }
  return { rows, counts, byForm }
}
export type NameIndex = ReturnType<typeof nameIndex>
export function filterOccurrences(rows: Occurrence[], filters: Filters, picked: Set<number>) {
  const q = key(filters.query.trim())
  const hits = new Map<NameField, boolean>()
  const captions = new Map<string, boolean>()
  return rows.filter((r) => {
    if (
      (filters.selected && !picked.has(r.ordinal)) ||
      (filters.form >= 0 && filters.form !== r.form) ||
      (filters.area && filters.area !== r.field.area)
    )
      return false
    if (!q) return true
    if (!hits.has(r.field)) {
      if (!captions.has(r.caption)) captions.set(r.caption, key(r.caption).includes(q))
      hits.set(
        r.field,
        !!captions.get(r.caption) || key(r.field.text).includes(q) || key(r.field.id).includes(q),
      )
    }
    return hits.get(r.field)
  })
}
export function chooseNames(initial: Set<number>, rows: Occurrence[], checked: boolean) {
  const next = new Set(initial)
  for (const row of rows)
    if (row.editable) {
      if (checked) next.add(row.ordinal)
      else next.delete(row.ordinal)
    }
  return next
}
export const editRequest = (settings: Settings, selected: Set<number>): Edits => ({
  ...settings,
  ordinals: Array.from(selected).sort((a, b) => a - b),
})
export function impact(project: Project, preview: Preview, rows: Occurrence[], selected: Set<number>) {
  const parts = new Map<NameField, Occurrence[]>()
  const changedLines = new Set<string>()
  for (const row of rows) {
    if (!selected.has(row.ordinal) || !row.editable) continue
    const field = row.field
    if (field.kind === "block" && field.field === "text") changedLines.add(field.id)
    if (!parts.has(field)) parts.set(field, [])
    parts.get(field)!.push(row)
  }
  if ("impact" in preview) return { ...preview.impact, changes: [...parts.values()] }
  const tagged = new Set(
    project.breakdown?.map((b) => b.anchor.blockId).filter((id) => id && changedLines.has(id)),
  ).size
  return { ...rewriteImpact(project, preview.project), tagged, changes: [...parts.values()] }
}
export function excerpt(row: Occurrence, length = 68) {
  const {
    start,
    end,
    field: { text },
  } = row
  let left = Math.max(0, start - length),
    right = Math.min(end + length, text.length)
  if (left > 0 && /[\uDC00-\uDFFF]/u.test(text[left])) left--
  if (right < text.length && /[\uDC00-\uDFFF]/u.test(text[right])) right++
  return {
    before: (left ? "…" : "") + text.slice(left, start),
    after: text.slice(end, right) + (right < text.length ? "…" : ""),
  }
}
export function wording(rows: Occurrence[]) {
  const text = rows[0].field.text
  let offset = 0
  const pieces: { unchanged: string; source: string; replacement: string }[] = []
  for (const row of rows) {
    pieces.push({
      unchanged: text.slice(offset, row.start),
      source: row.source,
      replacement: row.replacement,
    })
    offset = row.end
  }
  return { pieces, suffix: text.slice(offset) }
}
