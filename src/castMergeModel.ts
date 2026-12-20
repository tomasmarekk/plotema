import type { Key } from "./i18n"
import type { Asset, Character, Fact, Project, Relationship, WorldEntry } from "./model.ts"
import { fold } from "./navigation.ts"

export const mergeFields = {
  description: "description",
  role: "castRole",
  age: "castAge",
  gender: "castGender",
  occupation: "castOccupation",
  goals: "castGoals",
  conflict: "castConflict",
  arc: "castArc",
  backstory: "castBackstory",
  personality: "castPersonality",
  voice: "castVoiceDirection",
  actor: "castActor",
  pronunciation: "castPronunciation",
  notes: "castPrivateNotes",
  portrait: "cmPortrait",
} as const satisfies Record<string, Key>
export const impactKeys = {
  speakers: "cmCountSpeakers",
  listeners: "cmCountListeners",
  sceneCasts: "cmCountScenes",
  shotCasts: "cmCountShots",
  events: "chronology",
  objectives: "objectives",
  worldLinks: "cmCountWorld",
  worldStates: "wctStates",
  mapMarks: "atMarks",
  relationships: "castRelationships",
  characterArcs: "caTitle",
  initialHolders: "cmCountInitial",
  knowledgeEvents: "cmCountKnowledge",
  reviews: "cmCountReviews",
  pickups: "cmCountPickups",
  translations: "cmCountTranslations",
} as const satisfies Record<string, Key>

export type Field = keyof typeof mergeFields
export type Decisions = Partial<Record<Field, string>>
export type CastSelection = { keepId: string; removeIds: string[] }
export type CastPlan = CastSelection & {
  choices: { field: Field; characterId: string }[]
  acknowledge: boolean
}
export type ApplyCast = (revision: number, plan: CastPlan) => Promise<Project>
export type CastPreview = {
  character: Character
  conflicts: Field[]
  impact: Record<Exclude<keyof typeof impactKeys, "worldStates" | "mapMarks">, number> & {
    worldStates?: number
    mapMarks?: number
  }
  losses: Record<"aliases" | "relationships" | "turns" | "tells" | "worldLinks" | "listeners", string[]>
  affectedIds: string[]
  paged?: {
    affected: number
    cleared: number
    clips: number
    assets: Asset[]
    relationships: Relationship[]
    facts: Pick<Fact, "title" | "events">[]
    world: { entries: Pick<WorldEntry, "id" | "name" | "links">[] }
  }
}

export function valueOf(c: Character, field: Field) {
  return field === "description" ? c.description : (c.profile?.[field] ?? "")
}
export function sourcesFor(people: Character[], field: Field) {
  const values = new Set<string>()
  return people.filter((c) => {
    const v = valueOf(c, field)
    if (!v.trim() || values.has(v)) return false
    values.add(v)
    return true
  })
}
export function useSourceValues(people: Character[], fields: Field[], current: Decisions, source: Character) {
  const next = { ...current }
  for (const field of fields) {
    const value = valueOf(source, field)
    const match = sourcesFor(people, field).find((c) => valueOf(c, field) === value)
    if (match) next[field] = match.id
  }
  return next
}

function plain(text: string) {
  return fold(text.normalize("NFKC")).replace(/\s+/gu, " ")
}
// Strip only common delivery extensions. A narrative qualifier such as
// (younger) or (dream) may identify a separate part.
function cue(text: string) {
  return text
    .replace(
      /(?:\s*\(\s*(?:v\.?\s*o\.?|o\.?\s*[sc]\.?|cont[’']?d|continued|off[- ]screen|voice[- ]over)\s*\))+$/u,
      "",
    )
    .trim()
}
function indexPerson(person: Character) {
  const { name, profile: p } = person
  const aliases = (p?.aliases ?? "")
    .split(/[,;|，、\r\n]/)
    .map(plain)
    .filter(Boolean)
  const canonical = plain(name)
  const names = [canonical, ...aliases].filter(Boolean)
  return {
    person,
    canonical,
    names,
    keys: new Set(names.map(cue).filter(Boolean)),
    search: plain([name, person.id, p?.role, p?.actor, p?.occupation, ...aliases].join(" ")),
  }
}

// One substitution, insertion, deletion or adjacent transposition. Compare
// whole main names only and ignore very short names, numerals and symbols.
function spelling(a: string, b: string) {
  const x = Array.from(a),
    y = Array.from(b)
  if (Math.min(x.length, y.length) < 5 || Math.abs(x.length - y.length) > 1 || /[\p{N}\p{S}]/u.test(a + b))
    return false
  let i = 0
  while (i < x.length && x[i] === y[i]) i++
  const tail = (l: number, r: number) => x.slice(i + l).join("") === y.slice(i + r).join("")
  if (x.length !== y.length) return x.length > y.length ? tail(1, 0) : tail(0, 1)
  return tail(1, 1) || (x[i] === y[i + 1] && x[i + 1] === y[i] && tail(2, 2))
}

export type MatchReason = "cmSame" | "cmAlias" | "cmCue" | "cmShort" | "cmSimilar"
type Entry = ReturnType<typeof indexPerson>
function reason(a: Entry, b: Entry, names: Set<string>): MatchReason | undefined {
  if (a.canonical === b.canonical) return "cmSame"
  if (b.names.some((n) => names.has(n))) return "cmAlias"
  if ([...b.keys].some((n) => a.keys.has(n))) return "cmCue"
  const x = cue(a.canonical),
    y = cue(b.canonical)
  const [short, long] = x.length < y.length ? [x, y] : [y, x]
  if (
    short.length >= 3 &&
    !/\p{N}/u.test(short) &&
    (long.startsWith(short + " ") || long.endsWith(" " + short))
  )
    return "cmShort"
  if (spelling(x, y)) return "cmSimilar"
}

// Candidate generation is linear in the roster. A shared alias is a lead,
// never consent to a merge. Do not follow transitive matches.
export function castIndex(people: Character[]) {
  const rows = people.map(indexPerson)
  const owners = new Map<string, string>()
  const duplicates = new Set<string>()
  for (const row of rows)
    for (const key of row.keys) {
      const prior = owners.get(key)
      if (prior) {
        duplicates.add(prior)
        duplicates.add(row.person.id)
      } else owners.set(key, row.person.id)
    }
  return { rows, duplicates }
}
export function mergeCandidates(index: ReturnType<typeof castIndex>, keepId: string) {
  const focus = index.rows.find((r) => r.person.id === keepId)
  if (!focus) return []
  const names = new Set(focus.names)
  const order = { cmSame: 0, cmAlias: 1, cmCue: 2, cmShort: 3, cmSimilar: 4 }
  return index.rows
    .filter((r) => r !== focus)
    .map((r) => ({
      person: r.person,
      search: r.search,
      reason: reason(focus, r, names),
    }))
    .sort((a, b) => (a.reason ? order[a.reason] : 5) - (b.reason ? order[b.reason] : 5))
}

export function matchesCast(text: string, query: string) {
  return plain(query)
    .split(" ")
    .every((part) => text.includes(part))
}

export function mergedLines(project: Project, preview: CastPreview) {
  const changed = new Set(preview.affectedIds)
  const cleared = new Set(preview.losses.listeners)
  return project.scenes.flatMap((scene, index) =>
    scene.blocks
      .filter((b) => changed.has(b.id))
      .map((block) => ({
        block,
        scene,
        index,
        cleared: cleared.has(block.id),
      })),
  )
}

export function distinctNames(people: Character[]) {
  const seen = new Set<string>(),
    repeated = new Set<string>()
  for (const person of people) {
    const key = plain(person.name)
    if (seen.has(key)) repeated.add(key)
    seen.add(key)
  }
  return new Map(people.map((c) => [c.id, repeated.has(plain(c.name)) ? c.name + " (" + c.id + ")" : c.name]))
}

export function describeLosses(project: Project, preview: CastPreview, selection: CastSelection) {
  const context = preview.paged ?? project
  const { losses } = preview
  const lostLabels = new Set(losses.worldLinks)
  const lostRelationships = new Set(losses.relationships)
  const lostEvents = new Set(losses.tells)
  const lostListeners = new Set(losses.listeners)
  const merged = new Set([...selection.removeIds, selection.keepId])
  const cast = distinctNames(project.characters)
  const pair = (a: string, b: string) => [cast.get(a) ?? a, cast.get(b) ?? b].join(" → ")
  const rows: { key: Key; title: string; details: string }[] = []
  for (const id of losses.aliases) rows.push({ key: "cmAliasLoss", title: cast.get(id) ?? id, details: id })
  for (const rel of context.relationships ?? []) {
    if (!lostRelationships.has(rel.id)) continue
    rows.push({
      key: "castRelation",
      title: pair(rel.from, rel.to),
      details: [rel.label, rel.description].filter(Boolean).join(" · "),
    })
    for (const turn of rel.turns ?? [])
      rows.push({
        key: "cmTurns",
        title: turn.label,
        details: turn.description,
      })
  }
  for (const fact of context.facts ?? [])
    for (const event of fact.events)
      if (lostEvents.has(event.id))
        rows.push({
          key: "cmTells",
          title: fact.title,
          details: pair(event.characterId, event.recipientId ?? ""),
        })
  for (const scene of project.scenes)
    for (const b of scene.blocks)
      if (lostListeners.has(b.id))
        rows.push({
          key: "cmListener",
          title: pair(b.speaker, b.meta?.listener ?? ""),
          details: [scene.title, b.text].join(" · "),
        })
  for (const entry of context.world?.entries ?? [])
    if (lostLabels.has(entry.id)) {
      const links = entry.links.filter(
        (link) => link.kind === "character" && merged.has(link.target) && link.label.trim(),
      )
      const kept = links.find((l) => l.target === selection.keepId) ?? links[0]
      for (const link of links)
        if (link.label !== kept.label)
          rows.push({
            key: "cmLostLabel",
            title: entry.name,
            details: [cast.get(link.target), link.label].join(" · "),
          })
    }
  return rows
}

export type MergeCursor = [number, number]
export type MergeStart = { cursor: MergeCursor; skip: number }
export const mergePageSize = 12

// A storage page may finish at a byte limit or after 128 scenes with no
// matches. Keep reader pages stable and look ahead before enabling Next.
// History only stores coordinates, even when every line in a script changes.
export async function mergeLinePage<T>(
  start: MergeStart | undefined,
  read: (cursor: MergeCursor) => Promise<{ rows: T[]; next: MergeCursor | null }>,
) {
  let { cursor, skip } = start ?? { cursor: [0, 0] as MergeCursor, skip: 0 }
  const rows: T[] = []
  for (;;) {
    const part = await read(cursor)
    const end = Math.min(skip + mergePageSize - rows.length, part.rows.length)
    rows.push(...part.rows.slice(skip, end))
    if (end < part.rows.length) return { rows, next: { cursor, skip: end } }
    if (!part.next) return { rows, next: null }
    cursor = part.next
    skip = 0
  }
}
