import type { SavedView } from "./dialogueView"
import type { Status } from "./model"
import { castCell } from "./castModel.ts"

export const measures = ["words", "characters", "spoken", "lines", "choices"] as const
export type Measure = (typeof measures)[number]
type Size = Record<Measure, number>
type SceneSize = Size & { id: string; title: string; omitted: boolean; status: Status }
type Group = { key: string; title: string; start: number; end: number; depth: number }
type Story = { key: string; title: string; indices: number[] }
export type Snapshot = { revision: number; scenes: SceneSize[]; groups: Group[]; stories: Story[] }
export type Plan = {
  scope: string
  metric: Measure
  min: number
  max: number
  deadline: string
  days: number
  baseline: number
}
export type Target = SavedView<Plan>
export type Scope = {
  name: string
  ids: number[]
  kind: "project" | "group" | "story" | "scene"
  total: Size
  final: number
  depth: number
}
export type Book = { snapshot: Snapshot; scopes: Map<string, Scope> }

export function catalog(snapshot: Snapshot): Book {
  const scopes = new Map<string, Scope>()
  const range = (start: number, end: number) => Array.from({ length: end - start }, (_, i) => start + i)
  function add(key: string, name: string, kind: Scope["kind"], indices: number[], depth = 0) {
    const ids = indices.filter((i) => !snapshot.scenes[i].omitted)
    const total = { words: 0, characters: 0, spoken: 0, lines: 0, choices: 0 }
    let final = 0
    for (const i of ids) {
      const row = snapshot.scenes[i]
      for (const field of measures) total[field] += row[field]
      if (row.status === "final") final++
    }
    scopes.set(key, { name, kind, total, ids, final, depth })
  }
  add("project", "", "project", range(0, snapshot.scenes.length))
  for (const g of snapshot.groups) add(g.key, g.title, "group", range(g.start, g.end), g.depth)
  for (const s of snapshot.stories) add(s.key, s.title, "story", s.indices)
  snapshot.scenes.forEach((s, i) => {
    if (!s.omitted) add("scene:" + s.id, s.title, "scene", [i])
  })
  return { snapshot, scopes }
}

export type Row = {
  id: string
  now?: SceneSize
  prior?: SceneSize
  index?: number
}
export function compare(key: string, book: Book, baseline?: Book) {
  const current = book.scopes.get(key)
  const before = baseline?.scopes.get(key)
  const prior = new Map<string, SceneSize>()
  if (baseline && before)
    for (const i of before.ids) {
      const row = baseline.snapshot.scenes[i]
      prior.set(row.id, row)
    }
  const rows: Row[] = []
  for (const index of current?.ids ?? []) {
    const now = book.snapshot.scenes[index]
    rows.push({ id: now.id, now, prior: prior.get(now.id), index })
    prior.delete(now.id)
  }
  for (const [id, scene] of prior) rows.push({ id, prior: scene })
  return { current, before, rows }
}

export const delta = (row: Row, key: Measure) => (row.now?.[key] ?? 0) - (row.prior?.[key] ?? 0)
export type Order = "script" | "largest" | "growth" | "cuts"
export function ranked(rows: Row[], order: Order, key: Measure, changes: boolean, query: string) {
  const q = query.trim().toLowerCase()
  const result = rows.filter(
    (r) =>
      (!changes || !r.now || !r.prior || delta(r, key) !== 0) &&
      (!q || [r.now?.title, r.prior?.title, r.id].some((t) => t?.toLowerCase().includes(q))),
  )
  if (order === "largest") result.sort((a, b) => (b.now?.[key] ?? 0) - (a.now?.[key] ?? 0))
  else if (order !== "script")
    result.sort((a, b) => (order === "cuts" ? 1 : -1) * (delta(a, key) - delta(b, key)))
  return result
}

export function localDate(now: Date) {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-")
}
const day = 86400000
function ordinal(text: string) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(text)) return NaN
  const n = Date.parse(text + "T00:00:00Z")
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === text ? n / day : NaN
}
// The two boundary dates are both eligible. Do not divide local midnight
// differences by 24 hours, as a clock change may shorten or extend a day.
export function daysLeft(start: string, deadline: string, days: number) {
  const a = ordinal(start),
    z = ordinal(deadline)
  if (!Number.isFinite(a) || !Number.isFinite(z)) return undefined
  if (z < a) return -1
  const length = z - a + 1
  let count = 0
  const first = new Date(a * day).getUTCDay()
  for (let i = 0; i < 7; i++) {
    const bit = (first + 6 + i) % 7
    if ((days & (1 << bit)) !== 0) count += Math.floor((length + 6 - i) / 7)
  }
  return count
}
export function validPlan(p: Plan) {
  return (
    [p.min, p.max].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 100000000) &&
    (p.max ? p.max >= p.min : p.min > 0) &&
    Number.isInteger(p.days) &&
    p.days > 0 &&
    p.days <= 127 &&
    (!p.deadline || Number.isFinite(ordinal(p.deadline)))
  )
}
export function progress(p: Plan, value: number, today: string) {
  const gap = value < p.min ? p.min - value : p.max && value > p.max ? p.max - value : 0
  const days = daysLeft(today, p.deadline, p.days)
  return { gap, days, perDay: days && days > 0 && gap ? Math.sign(gap) * Math.ceil(Math.abs(gap) / days) : 0 }
}

// Export source IDs and counts only. Unselected scene text, target names,
// contributor identities and personal schedules stay out of the report.
export function sizesCsv(rows: Row[], revision: number, baseline?: number) {
  const header = [
    "scene_id",
    "scene",
    "revision",
    "position",
    "status",
    ...measures,
    ...(baseline
      ? [
          "baseline_revision",
          "previous_scene",
          ...measures.map((k) => "before_" + k),
          ...measures.map((k) => "change_" + k),
        ]
      : []),
  ]
  const lines = rows.map(({ id, now, prior, index }) =>
    [
      castCell(id),
      castCell(now?.title ?? prior?.title ?? ""),
      revision,
      index === undefined ? "" : index + 1,
      now?.status ?? "",
      ...measures.map((k) => now?.[k] ?? ""),
      ...(baseline
        ? [
            baseline,
            castCell(prior?.title ?? ""),
            ...measures.map((k) => prior?.[k] ?? ""),
            ...measures.map((k) => (now?.[k] ?? 0) - (prior?.[k] ?? 0)),
          ]
        : []),
    ].join(","),
  )
  return "\ufeff" + [header.join(","), ...lines, ""].join("\r\n")
}
