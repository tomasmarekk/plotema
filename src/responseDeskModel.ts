import type { Block, Project, ResponseEvent, ResponseVariant, Scene } from "./model"
import type { Key } from "./i18n"
import { validLogic } from "./stateModel.ts"

export type LinkedLine = {
  scene: Pick<Scene, "id" | "title" | "omitted">
  block: Pick<Block, "id" | "speaker" | "text" | "kind" | "meta">
  name: string
  color?: string
  issue?: Key
}
export type Index = { byId: Map<string, LinkedLine>; available: LinkedLine[]; locales: string[] }
function* projectLines(project: Project): Iterable<LinkedLine> {
  const cast = new Map(project.characters.map((c) => [c.id, c]))
  for (const scene of project.scenes) {
    for (const block of scene.blocks) {
      const speaker = cast.get(block.speaker)
      yield { scene, block, name: speaker?.name ?? "", color: speaker?.color }
    }
  }
}
export function responseIndex(project: Project) {
  return extendResponseIndex(projectLines(project))
}
export function extendResponseIndex(rows: Iterable<LinkedLine>, original?: Index) {
  const byId = new Map<string, LinkedLine>(original?.byId)
  const available: LinkedLine[] = original?.available.slice() ?? []
  const locales = new Set<string>(original?.locales)
  for (const { scene, block, name, color } of rows) {
    if (byId.has(block.id)) continue
    const issue: Key | undefined = scene.omitted
      ? "rsOmitted"
      : block.kind !== "dialogue"
        ? "rsNotDialogue"
        : !block.text.replace(/[\p{White_Space}\p{Cc}]/gu, "")
          ? "rsBlank"
          : !name
            ? "rsNoSpeaker"
            : undefined
    const item = { scene, block, name, color, issue }
    byId.set(block.id, item)
    if (!issue) {
      available.push(item)
      for (const tag of Object.keys(block.meta?.translations ?? {})) locales.add(tag.toLowerCase())
    }
  }
  return { byId, available, locales: [...locales].sort() }
}
export const policies = { ordered: "rsOrdered", rotate: "rsRotate", shuffle: "rsShuffle" } as const
export const reasons = {
  selected: "rsWinner",
  eventCooldown: "rsQuiet",
  cooldown: "rsCooling",
  once: "rsUsed",
  condition: "rsBlocked",
  priority: "rsLower",
  tie: "rsTie",
} as const
export type Candidate = {
  id: string
  reason: keyof typeof reasons
  remainingMs: number
  uses: number
  failed: number[]
}
export type Step = { atMs: number; values: Record<string, number> }
export type Decision = { selected: string | null; candidates: Candidate[] }
export type Rehearsal = {
  history: { atMs: number; selected: string | null }[]
  decision: Decision
  before: Record<string, number>
  values: Record<string, number>
}
export type DeliveryOptions = {
  eventIds: string[]
  locale: string
  requireFinal: boolean
  allowFallback: boolean
}
export type DeliveryReport = {
  events: number
  variants: number
  lines: number
  fallback: number
  bytes: number
  sha256: string
  blocked: boolean
  issueCount: number
  issues: { eventId: string; lineId: string; code: Key; blocked: boolean }[]
}
export type Built = { report: DeliveryReport; content?: string }
export function eventIssue(events: ResponseEvent[], draft: ResponseEvent): Key | undefined {
  if (!/^[a-zA-Z][a-zA-Z0-9._-]{0,95}$/.test(draft.key)) return "rsKeyHelp"
  if (events.some((e) => e.id !== draft.id && e.key.toLowerCase() === draft.key.toLowerCase()))
    return "rsKeyTaken"
  if (
    new TextEncoder().encode(draft.description).length > 4096 ||
    /[\p{Cc}]/u.test(draft.description.replace(/[\n\r\t]/g, "")) ||
    !validTime(draft.cooldownMs)
  )
    return "invalid"
  if (!events.some((e) => e.id === draft.id) && events.length >= 1000) return "rsLimit"
}
export const validTime = (n: number) => Number.isInteger(n) && n >= 0 && n <= 86400000
export function ms(s: string) {
  return /^\d{1,5}([.,]\d{1,3})?$/.test(s) ? Math.round(Number(s.replace(",", ".")) * 1000) : NaN
}
export function variantIssue(
  project: Project,
  event: ResponseEvent,
  draft: ResponseVariant,
  single: boolean,
  index: Index,
): Key | undefined {
  const edit = event.variants.some((v) => v.id === draft.id)
  const count = (single ? draft.lineIds.length : 1) - (edit ? 1 : 0)
  if (
    (edit && single) ||
    (!single && draft.lineIds.length > 16) ||
    event.variants.length + count > 500 ||
    (project.responses ?? []).reduce((n, e) => n + e.variants.length, 0) + count > 10000
  )
    return "rsLimit"
  if (!draft.lineIds.length) return "rsNoLines"
  if (draft.lineIds.some((id) => !index.byId.has(id) || index.byId.get(id)?.issue)) return "rsMissing"
  if (
    new Set(draft.lineIds).size !== draft.lineIds.length ||
    !Number.isInteger(draft.priority) ||
    draft.priority < 0 ||
    draft.priority > 999 ||
    !validTime(draft.cooldownMs) ||
    !validLogic(project.variables ?? [], draft.logic)
  )
    return "invalid"
}
export function replaceVariants(
  event: ResponseEvent,
  draft: ResponseVariant,
  single: boolean,
  newId: () => string,
) {
  const next = event.variants.some((v) => v.id === draft.id)
    ? event.variants.map((v) => (v.id === draft.id ? draft : v))
    : [
        ...event.variants,
        ...(single
          ? draft.lineIds.map((id, i) => ({ ...draft, id: i ? newId() : draft.id, lineIds: [id] }))
          : [draft]),
      ]
  return { ...event, variants: next }
}
export function withEvent(project: Project, event: ResponseEvent) {
  const events = project.responses ?? []
  return {
    ...project,
    responses: events.some((e) => e.id === event.id)
      ? events.map((e) => (e.id === event.id ? event : e))
      : [...events, event],
  }
}
export function eventVariables(project: Project, event: ResponseEvent) {
  const ids = new Set<string>()
  for (const v of event.variants) {
    for (const r of v.logic?.tests ?? []) ids.add(r.variable)
    for (const r of v.logic?.effects ?? []) ids.add(r.variable)
  }
  return (project.variables ?? []).filter((v) => ids.has(v.id))
}
export function lineProblem(index: Index, id: string): Key | undefined {
  return index.byId.has(id) ? index.byId.get(id)?.issue : "rsGone"
}
export function eventProblems(index: Index, event: ResponseEvent) {
  return event.variants.filter((v) => v.lineIds.some((id) => lineProblem(index, id))).length
}
export function searchLines(index: Index, text: string) {
  const term = text.trim()
  const q = term.toLowerCase()
  if (!q) return index.available
  const hits = new Map<string, boolean>()
  const matches = (value: string) => {
    if (!hits.has(value)) hits.set(value, value.toLowerCase().includes(q))
    return hits.get(value)
  }
  return index.available.filter(
    ({ name, scene, block }) =>
      matches(name) || matches(scene.title) || block.text.toLowerCase().includes(q) || block.id === term,
  )
}
