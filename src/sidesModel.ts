import type { Project, Scene } from "./model.ts"
import type { Paper } from "./pageProof.ts"
import { sameEmphasis } from "./emphasis.ts"
import { sceneLabel } from "./model.ts"

export type Excerpt = { sceneId: string; firstId: string; lastId: string; direction: string }
export type SidesPlan = {
  characterId: string
  title: string
  role: string
  recipient: string
  paper: Paper
  highlight: boolean
  includeHeadings: boolean
  revealCast: boolean
  excerpts: Excerpt[]
}
export type SidesDraft = {
  key: string
  version: number
  name: string
  revision: number
  updatedAt: number
  plan: SidesPlan
}
export type SidesListing = Omit<SidesDraft, "plan"> & { characterId: string; count: number }
export type SideScene = Pick<Scene, "id" | "title" | "heading" | "productionNumber" | "blocks" | "section">
export type SceneEntry = {
  scene: SideScene
  number: string
  speaking: number
  present: boolean
  positions: Map<string, number>
}
export type Span = { first: number; last: number; spoken: number; nonblank: boolean }
export type SummaryRange = Span & { source: { scene: Pick<Scene, "id" | "title">; number: string } }
export type SideRange = Span & { source: SceneEntry }
export function sideScenes(project: Project, character: string) {
  const map = new Map<string, SceneEntry>()
  project.scenes.forEach((s, i) => {
    if (s.omitted || !s.blocks.some((b) => b.text.trim())) return
    let speaking = 0
    let present = !!(s.castIds?.includes(character) || s.shots?.some((t) => t.castIds.includes(character)))
    const positions = new Map<string, number>()
    s.blocks.forEach((b, j) => {
      if (b.kind === "dialogue" && b.speaker === character && b.text.trim()) speaking++
      if (b.meta?.listener === character) present = true
      positions.set(b.id, j)
    })
    map.set(s.id, {
      scene: s,
      number: sceneLabel(s, i),
      speaking,
      present: present || speaking > 0,
      positions,
    })
  })
  return map
}
export function sideExcerpt(
  scene: SideScene,
  first = 0,
  last = scene.blocks.length - 1,
  direction = "",
): Excerpt {
  return { sceneId: scene.id, firstId: scene.blocks[first].id, lastId: scene.blocks[last].id, direction }
}
export function resolveExcerpt(
  index: Map<string, SceneEntry>,
  character: string,
  e: Excerpt,
): SideRange | undefined {
  const source = index.get(e.sceneId)
  if (!source) return
  const first = source.positions.get(e.firstId),
    last = source.positions.get(e.lastId)
  if (first === undefined || last === undefined || first > last) return
  let spoken = 0,
    nonblank = false
  for (let i = first; i <= last; i++) {
    const b = source.scene.blocks[i]
    if (!b.text.trim()) continue
    nonblank = true
    if (b.kind === "dialogue" && b.speaker === character) spoken++
  }
  return { source, first, last, spoken, nonblank }
}

export function meets(a: SummaryRange, b: SummaryRange) {
  return a.source.scene.id === b.source.scene.id && a.first <= b.last && b.first <= a.last
}
// Allow multiple disjoint passages from the same scene. Start an additional
// passage at the first gap, without taking text from a later excerpt.
export function openPassage(entry: SceneEntry, ranges: (SummaryRange | undefined)[]) {
  let first = 0
  const { scene } = entry
  const starts = ranges
    .filter((r): r is SummaryRange => r?.source.scene.id === scene.id)
    .sort((a, b) => a.first - b.first)
  for (const r of starts) {
    if (first < r.first && scene.blocks.slice(first, r.first).some((b) => b.text.trim()))
      return sideExcerpt(scene, first, r.first - 1)
    first = Math.max(first, r.last + 1)
  }
  if (first < scene.blocks.length && scene.blocks.slice(first).some((b) => b.text.trim()))
    return sideExcerpt(scene, first)
}
export function trimExcerpt(
  range: SideRange,
  index: number,
  edge: "first" | "last" | "both",
  direction: string,
) {
  const first = edge === "last" ? Math.min(index, range.first) : index
  const last = edge === "first" ? Math.max(index, range.last) : index
  return sideExcerpt(range.source.scene, first, last, direction)
}

const encoder = new TextEncoder()
export const sizeOf = (text: string) => encoder.encode(text).length
export function invalidSideField(text: string, limit: number, required = false) {
  return (required && !text.trim()) || sizeOf(text) > limit || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(text)
}
export function validLabels(p: SidesPlan) {
  return (
    !invalidSideField(p.title, 64, true) &&
    !invalidSideField(p.role, 64, true) &&
    !invalidSideField(p.recipient, 96)
  )
}
export function sideSummary(index: Map<string, SceneEntry>, plan: SidesPlan) {
  const ranges = plan.excerpts.map((e) => resolveExcerpt(index, plan.characterId, e))
  return summarizeRanges(plan, ranges)
}

export function summarizeRanges(plan: SidesPlan, ranges: (SummaryRange | undefined)[]) {
  let paragraphs = 0,
    lines = 0
  const missing = new Set<number>(),
    overlaps = new Set<number>(),
    notes = new Set<number>()
  ranges.forEach((r, i) => {
    if (invalidSideField(plan.excerpts[i].direction, 400)) notes.add(i)
    if (!r?.nonblank) {
      missing.add(i)
      return
    }
    paragraphs += r.last - r.first + 1
    lines += r.spoken
    for (let j = 0; j < i; j++) {
      const other = ranges[j]
      if (other && meets(r, other)) {
        overlaps.add(j)
        overlaps.add(i)
      }
    }
  })
  const limit = ranges.length > 200 || paragraphs > 20000
  const valid = ranges.length > 0 && !missing.size && !overlaps.size && !notes.size && !limit
  return { ranges, paragraphs, lines, missing, notes, overlaps, limit, valid }
}
export type SideSummary = ReturnType<typeof summarizeRanges>

export function matchingScenes(index: Map<string, SceneEntry>, query: string, scope: string) {
  const lower = query.trim().toLowerCase()
  return [...index.values()].filter(({ scene, number, speaking, present }) => {
    if (scope === "cpSpeaker" && !speaking) return false
    if (scope === "cpTitle" && !present) return false
    return (
      !lower ||
      [number, scene.title, scene.heading, scene.section].some((s) => s?.toLowerCase().includes(lower)) ||
      scene.blocks.some((b) => b.text.toLowerCase().includes(lower))
    )
  })
}
// Compare by stable endpoints and actual content, including inserted
// paragraphs between them. The large private metadata objects are not part
// of a performer's script.
export function compareSides(old: Project, current: Project, plan: SidesPlan) {
  const a = sideScenes(old, plan.characterId),
    b = sideScenes(current, plan.characterId)
  const beforeNames = new Map(old.characters.map((c) => [c.id, c.name]))
  const afterNames = new Map(current.characters.map((c) => [c.id, c.name]))
  return plan.excerpts.map((e) => {
    const before = resolveExcerpt(a, plan.characterId, e)
    const after = resolveExcerpt(b, plan.characterId, e)
    let changed = !before || !after
    if (before && after) {
      const x = before.source,
        y = after.source
      changed =
        x.number !== y.number ||
        (plan.includeHeadings && x.scene.heading !== y.scene.heading) ||
        before.last - before.first !== after.last - after.first
      for (let i = 0; !changed && i <= before.last - before.first; i++) {
        const p = x.scene.blocks[before.first + i],
          q = y.scene.blocks[after.first + i]
        changed =
          p.id !== q.id ||
          p.text !== q.text ||
          p.kind !== q.kind ||
          p.speaker !== q.speaker ||
          p.cueExtension !== q.cueExtension ||
          !!p.pageBreakBefore !== !!q.pageBreakBefore ||
          p.dualWith !== q.dualWith ||
          !sameEmphasis(p.emphasis, q.emphasis) ||
          (plan.revealCast &&
            p.speaker !== plan.characterId &&
            beforeNames.get(p.speaker) !== afterNames.get(q.speaker))
      }
    }
    return { before, after, changed }
  })
}
