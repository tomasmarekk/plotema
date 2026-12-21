import type { Translate } from "./i18n"
import type { Block, Character, CharacterProfile, Project, Relationship, Scene, Storyline } from "./model"

export interface Appearance {
  scene: Scene
  index: number
  stories: Storyline[]
  lines: { block: Block; index: number; spoken: boolean }[]
}

export interface Credits {
  appearances: Appearance[]
  spoken: number
}

export const quantities = ["scenes", "lines", "words", "pending", "recorded", "pickup"] as const
export const castColumns = ["character", "castActor", ...quantities] as const
type Measure = (typeof quantities)[number]
export type CastSort = { column: (typeof castColumns)[number]; direction: "ascending" | "descending" }
export type BreakdownFilter = {
  name: string
  actor: string
  unassigned: boolean
  metric: Measure
  op: string
  value: string
}
type BreakdownRow = { id: string; character: string; castActor: string } & Record<Measure, number>

export function creditCounts(appearances: Appearance[], text?: string[]) {
  const row = {
    scenes: appearances.length,
    lines: 0,
    words: 0,
    pending: 0,
    recorded: 0,
    pickup: 0,
  }
  for (const scene of appearances) {
    for (const { block, spoken } of scene.lines) {
      if (!spoken) continue
      row.lines++
      row[block.meta?.voice ?? "pending"]++
      text?.push(block.text)
    }
  }
  return row
}

// Keep production totals separate from profile data and the script itself.
export type CastIdentity = { id: string; name: string; actor: string }
export function castBreakdown(
  cast: CastIdentity[],
  counts: Map<string, ReturnType<typeof creditCounts>>,
): BreakdownRow[] {
  return cast.map(({ id, name, actor }) => ({
    id,
    character: name,
    castActor: actor.trim(),
    ...(counts.get(id) ?? creditCounts([])),
  }))
}

export function filterBreakdown(rows: BreakdownRow[], filter: BreakdownFilter, sort: CastSort) {
  const name = filter.name.trim().toLocaleLowerCase(),
    actor = filter.actor.trim().toLocaleLowerCase()
  const limit = Number(filter.value)
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
  return rows
    .filter((r) => {
      if (
        !matches(name, [r.character]) ||
        (filter.unassigned ? !!r.castActor : !matches(actor, [r.castActor]))
      )
        return false
      const n = r[filter.metric]
      return !filter.value || (filter.op === "=" ? n === limit : filter.op === "≤" ? n <= limit : n >= limit)
    })
    .sort((a, b) => {
      const x = a[sort.column],
        y = b[sort.column]
      const cmp =
        typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y))
      return sort.direction === "descending" ? -cmp : cmp
    })
}

export function castCell(value: string | number) {
  const text = String(value)
  const protect = /^[\s\p{Cf}]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(text)
  return '"' + (protect ? "'" : "") + text.replaceAll('"', '""') + '"'
}

export function breakdownCsv(rows: BreakdownRow[], t: Translate) {
  const header = ["ID", ...castColumns.map((key) => t(key))].map(castCell).join(",")
  const lines = rows.map((r) => [r.id, ...castColumns.map((key) => r[key])].map(castCell).join(","))
  return "\ufeff" + [header, ...lines, ""].join("\r\n")
}

// A cast assignment can be silent. A listener can have no outgoing lines in a
// conversation. Preserve both without inflating the actor's speaking workload.
export function indexCast(scenes: Scene[], stories: Storyline[] = []) {
  const credits = new Map<string, Credits>()
  const byId = new Map(stories.map((s) => [s.id, s]))
  const byBeat = new Map<string, Set<Storyline>>()
  for (const story of stories) {
    for (const beat of story.beats) {
      if (!beat.sceneId) continue
      const set = byBeat.get(beat.sceneId) ?? new Set<Storyline>()
      set.add(story)
      byBeat.set(beat.sceneId, set)
    }
  }
  scenes.forEach((scene, index) => {
    const linked = new Set<Storyline>()
    for (const id of scene.storylineIds ?? []) {
      const story = byId.get(id)
      if (story) linked.add(story)
    }
    for (const story of byBeat.get(scene.id) ?? []) linked.add(story)
    const storylines = [...linked]
    function credit(id: string) {
      let role = credits.get(id)
      if (!role) {
        role = { appearances: [], spoken: 0 }
        credits.set(id, role)
      }
      if (role.appearances.at(-1)?.index !== index) {
        role.appearances.push({ scene, index, stories: storylines, lines: [] })
      }
      return role
    }
    for (const id of scene.castIds ?? []) credit(id)
    scene.blocks.forEach((block, i) => {
      if (block.kind !== "dialogue") return
      if (block.speaker) {
        const role = credit(block.speaker)
        role.spoken++
        role.appearances.at(-1)!.lines.push({ block, index: i, spoken: true })
      }
      const listener = block.meta?.listener
      if (listener && listener !== block.speaker) {
        credit(listener).appearances.at(-1)!.lines.push({ block, index: i, spoken: false })
      }
    })
  })
  return credits
}

function matches(query: string, values: (string | undefined)[]) {
  return values.some((value) => value?.toLocaleLowerCase().includes(query))
}

export function findCast(cast: Character[], query: string) {
  const q = query.trim().toLocaleLowerCase()
  return q
    ? cast.filter(({ id, name, profile: p }) =>
        matches(q, [name, id, p?.aliases, p?.role, p?.occupation, p?.actor]),
      )
    : cast
}

export function findAppearances(appearances: Appearance[], query: string): Appearance[] {
  const q = query.trim().toLocaleLowerCase()
  if (!q) return appearances
  return appearances.flatMap((row) => {
    const { scene, stories } = row
    if (matches(q, [scene.title, scene.heading, scene.section, ...stories.map((s) => s.title)])) return [row]
    const lines = row.lines.filter(({ block }) => matches(q, [block.id, block.text]))
    return lines.length ? [{ ...row, lines }] : []
  })
}

// Keep scene context on both pages when a lengthy conversation crosses a boundary.
export function appearancePage(rows: Appearance[], page: number, size = 60) {
  const total = rows.reduce((count, row) => count + Math.max(1, row.lines.length), 0)
  const last = Math.max(0, Math.ceil(total / size) - 1)
  const start = Math.max(0, Math.min(last, page)) * size
  const end = Math.min(total, start + size)
  const visible: Appearance[] = []
  let offset = 0
  for (const row of rows) {
    if (offset >= end) break
    const next = offset + Math.max(1, row.lines.length)
    if (next > start)
      visible.push({ ...row, lines: row.lines.slice(Math.max(start - offset, 0), end - offset) })
    offset = next
  }
  return { total, start, end, last, visible }
}

export function patchCharacter(project: Project, id: string, patch: Partial<Character>): Project {
  return { ...project, characters: project.characters.map((c) => (c.id === id ? { ...c, ...patch } : c)) }
}

export function patchProfile(project: Project, id: string, patch: Partial<CharacterProfile>): Project {
  const character = project.characters.find((c) => c.id === id)
  return character ? patchCharacter(project, id, { profile: { ...character.profile, ...patch } }) : project
}

// Store a relationship once. Both ends edit the same record, including its direction.
export function connections(project: Project, id: string) {
  return (project.relationships ?? []).filter((r) => r.from === id || r.to === id)
}

export function setRelationship(project: Project, id: string, next?: Relationship): Project {
  const rows = project.relationships ?? []
  if (!next) return { ...project, relationships: rows.filter((r) => r.id !== id) }
  if (
    !next.label.trim() ||
    next.id !== id ||
    next.from === next.to ||
    ![next.from, next.to].every((key) => project.characters.some((c) => c.id === key))
  )
    return project
  return {
    ...project,
    relationships: rows.some((r) => r.id === id)
      ? rows.map((r) => (r.id === id ? next : r))
      : [...rows, next],
  }
}

// An explicit allowlist makes newly added profile fields private by default.
export function briefOptions(c: Character) {
  const p = c.profile
  return [
    ["castRole", p?.role],
    ["castAge", p?.age],
    ["castGender", p?.gender],
    ["castOccupation", p?.occupation],
    ["description", c.description],
    ["castPronunciation", p?.pronunciation],
    ["castVoiceDirection", p?.voice],
  ] as const
}

export type BriefLine = { scene: number; block: number; text: string }

export function briefLines(id: string, appearances: Appearance[], finalOnly: boolean) {
  const rows: BriefLine[] = []
  let spoken = 0
  for (const { index, scene, lines } of appearances) {
    if (scene.omitted) continue
    for (const { block, index: position } of lines) {
      if (block.kind !== "dialogue" || block.speaker !== id || !/[^\p{White_Space}\p{Cc}]/u.test(block.text))
        continue
      spoken++
      if (!finalOnly || (block.meta?.status ?? scene.status) === "final")
        rows.push({ scene: index, block: position, text: block.text })
    }
  }
  return { rows, spoken }
}

export function briefHeader(c: Character, fields: ReadonlySet<string>, t: Translate) {
  const parts = [c.name]
  for (const [label, value] of briefOptions(c)) {
    if (value?.trim() && fields.has(label)) parts.push(t(label) + "\n" + value)
  }
  return parts.join("\n\n")
}

// Scene headings appear once even if a chunk ends in the middle of a speech.
export function briefBody(rows: BriefLine[], t: Translate, previous = -1) {
  const parts = []
  for (const { scene, block, text } of rows) {
    if (previous !== scene) parts.push("\n\n" + t("scene") + " " + String(scene + 1).padStart(2, "0"))
    parts.push("\n[" + (block + 1) + "] " + text)
    previous = scene
  }
  return parts.join("")
}

export function actorBrief(
  c: Character,
  appearances: Appearance[],
  fields: ReadonlySet<string>,
  t: Translate,
  finalOnly = true,
) {
  const lines = fields.has("lines") ? briefLines(c.id, appearances, finalOnly).rows : []
  return briefHeader(c, fields, t) + briefBody(lines, t) + "\n"
}
