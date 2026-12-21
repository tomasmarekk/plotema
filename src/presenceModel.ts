import type { Character, Project, Scene } from "./model"
import type { RunResult } from "./storyTests"
import type { GroupEntry } from "./outline"
import { findCast } from "./castModel.ts"

export type Credit = {
  person: number
  listed?: true
  shot?: true
  paired?: true
  lines?: number
  listens?: number
  words?: number
  speechMs?: number
  estimated?: true
}

export type SceneCredits = {
  sceneId: string
  durationMs: number
  estimated: boolean
  omitted: boolean
  unassigned: number
  cast: Credit[]
}
export type Presence = {
  revision: number
  visits: string[]
  scenes: SceneCredits[]
  result?: RunResult
}
export type Range = {
  story: string
  group: string
  omitted: boolean
  together?: [string, string]
}
export const initialRange: Range = { story: "", group: "", omitted: false }

export type Visit = {
  scene: Scene
  index: number
  step: number
  data: SceneCredits
  cast: Map<number, Credit>
  count: number
  first: number
  last: number
}
export type Role = {
  person: number
  character: Character
  scenes: number
  visits: number
  lines: number
  listens: number
  words: number
  speechMs: number
  estimated: boolean
  paired: number
  speaking: number
  silent: number
  first: number
  last: number
}
export type Exchanges = Map<string, [string, string, number][]>
export type Scope = ReturnType<typeof presenceScope>

// Filter after replay. The same scene can occur at many steps. Aggregate each
// sparse set of credits once, without allocating people × playback steps.
export function presenceScope(project: Project, report: Presence, range: Range, groups: GroupEntry[], exchanges?: Exchanges) {
  const part = groups.find((g) => g.group.id === range.group)
  const story = project.storylines?.find((s) => s.id === range.story)
  const beats = new Set(story?.beats.map((b) => b.sceneId))
  const together = range.together?.map((id) => project.characters.findIndex((c) => c.id === id))
  const data = new Map(report.scenes.map((s) => [s.sceneId, s]))
  const scenes = new Map<string, Visit>()
  project.scenes.forEach((scene, index) => {
    const row = data.get(scene.id)
    if (!row || (row.omitted && !range.omitted)) return
    if (range.group && (!part || index < part.start || index >= part.start + part.count)) return
    if (range.story && (!story || (!beats.has(scene.id) && !scene.storylineIds?.includes(story.id)))) return
    const cast = new Map(row.cast.map((c) => [c.person, c]))
    if (together && !together.every((i) => cast.has(i))) return
    scenes.set(scene.id, { scene, index, step: 0, data: row, cast, count: 0, first: -1, last: -1 })
  })
  const order: { item: Visit; step: number }[] = []
  report.visits.forEach((id, step) => {
    const item = scenes.get(id)
    if (!item) return
    if (item.count++ === 0) item.first = order.length
    item.last = order.length
    order.push({ item, step })
  })
  const visits = order.map(({ item, step }) => ({ ...item, step }))
  const roles: Role[] = project.characters.map((character, person) => ({
    character,
    person,
    scenes: 0,
    visits: 0,
    lines: 0,
    words: 0,
    listens: 0,
    speechMs: 0,
    estimated: false,
    paired: 0,
    speaking: 0,
    silent: 0,
    first: -1,
    last: -1,
  }))
  const distinct = [...scenes.values()].filter((item) => item.count).sort((a, b) => a.first - b.first)
  let lines = 0,
    unassigned = 0,
    overlaps = 0
  for (const { data, first, last, count } of distinct) {
    unassigned += data.unassigned * count
    if (data.cast.some((c) => c.paired)) overlaps += count
    for (const c of data.cast) {
      const row = roles[c.person]
      if (row.first < 0) row.first = first
      row.last = Math.max(row.last, last)
      row.scenes++
      row.visits += count
      if (c.lines) row.speaking += count
      if (!c.lines && !c.listens) row.silent += count
      row.lines += (c.lines ?? 0) * count
      row.listens += (c.listens ?? 0) * count
      row.words += (c.words ?? 0) * count
      row.speechMs += (c.speechMs ?? 0) * count
      row.estimated ||= !!c.estimated
      if (c.paired) row.paired += count
      lines += (c.lines ?? 0) * count
    }
  }
  return { visits, distinct, roles, lines: lines + unassigned, unassigned, overlaps, exchanges }
}

export const roleFilters = [
  "knAll",
  "cpRoles",
  "cpSpoken",
  "cpHeard",
  "cpSilent",
  "cpAway",
  "cpOverlap",
  "castUnassigned",
] as const
export const sorts = [
  "lines",
  "name",
  "castActor",
  "castAppearances",
  "words",
  "cpTime",
  "cpFirst",
  "cpOverlap",
] as const
export type RoleFilter = (typeof roleFilters)[number]
export type Sort = (typeof sorts)[number]
export type Metric = "lines" | "words" | "cpTime" | "cpHeard"

export function presenceRows(scope: Scope, query: string, filter: RoleFilter, sort: Sort) {
  const match = new Set(
    findCast(
      scope.roles.map((r) => r.character),
      query,
    ),
  )
  const rows = scope.roles.filter((r) => {
    if (!match.has(r.character)) return false
    switch (filter) {
      case "knAll":
        return true
      case "cpRoles":
        return !!r.visits
      case "cpSpoken":
        return !!r.lines
      case "cpHeard":
        return !!r.listens
      case "cpSilent":
        return !!r.silent
      case "cpAway":
        return !r.visits
      case "cpOverlap":
        return !!r.paired
      case "castUnassigned":
        return r.lines > 0 && !r.character.profile?.actor?.trim()
    }
  })
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
  const actor = (r: Role) => r.character.profile?.actor?.trim() || ""
  return rows.sort((a, b) => {
    switch (sort) {
      case "name":
        return collator.compare(a.character.name, b.character.name)
      case "castActor":
        return Number(!actor(a)) - Number(!actor(b)) || collator.compare(actor(a), actor(b))
      case "cpTime":
        return b.speechMs - a.speechMs
      case "cpFirst":
        return (a.first < 0 ? Infinity : a.first) - (b.first < 0 ? Infinity : b.first)
      case "cpOverlap":
        return b.paired - a.paired
      case "castAppearances":
        return b.visits - a.visits
      default:
        return b[sort] - a[sort]
    }
  })
}

// Gaps have two endpoints. The beginning and end of the script are not gaps.
export function appearances(visits: Visit[], person: number, current: number) {
  let before = -1,
    after = -1,
    from = -1,
    to = -1,
    gap = 0,
    last = -1
  visits.forEach(({ cast }, i) => {
    if (!cast.has(person)) return
    if (i < current) before = i
    if (i > current && after < 0) after = i
    if (last >= 0 && i - last - 1 > gap) {
      from = last
      to = i
      gap = i - last - 1
    }
    last = i
  })
  return { before, after, from, to, gap }
}

// Match the Unicode whitespace and control checks in the timing engine.
export const hasText = (text: string) => /[^\p{White_Space}\p{Cc}]/u.test(text)

export function compareRoles(scope: Scope, focus: Role, peer: Role) {
  let shared = 0,
    both = 0,
    outgoing = 0,
    incoming = 0
  const sceneIds = new Set<string>()
  for (const item of scope.distinct) {
    const a = item.cast.get(focus.person),
      b = item.cast.get(peer.person)
    if (!a || !b || focus === peer) continue
    shared += item.count
    if (a.lines && b.lines) both += item.count
    sceneIds.add(item.scene.id)
    const pairs = scope.exchanges?.get(item.scene.id)
    if (pairs) {
      for (const [from, to, n] of pairs) {
        if (from === focus.character.id && to === peer.character.id) outgoing += n * item.count
        if (from === peer.character.id && to === focus.character.id) incoming += n * item.count
      }
      continue
    }
    for (const line of item.scene.blocks) {
      if (line.kind !== "dialogue" || !hasText(line.text)) continue
      if (line.speaker === focus.character.id && line.meta?.listener === peer.character.id)
        outgoing += item.count
      if (line.speaker === peer.character.id && line.meta?.listener === focus.character.id)
        incoming += item.count
    }
  }
  return { shared, both, outgoing, incoming, sceneIds }
}

export function roleLines(scene: Scene, id: string) {
  return scene.blocks.filter(
    (b) => b.kind === "dialogue" && hasText(b.text) && (b.speaker === id || b.meta?.listener === id),
  )
}

export function cellValue(credit: Credit | undefined, metric: Metric) {
  if (!credit) return 0
  if (metric === "cpTime") return credit.speechMs ?? 0
  if (metric === "cpHeard") return credit.listens ?? 0
  return credit[metric] ?? 0
}

export function listCharacter(project: Project, id: string, scenes: Set<string>, listed: boolean) {
  if (!project.characters.some((c) => c.id === id)) return project
  let changed = false
  const next = project.scenes.map((s) => {
    if (!scenes.has(s.id) || !!s.castIds?.includes(id) === listed) return s
    changed = true
    return { ...s, castIds: listed ? [...(s.castIds ?? []), id] : s.castIds!.filter((x) => x !== id) }
  })
  return changed ? { ...project, scenes: next } : project
}
