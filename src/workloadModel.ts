import type { Key } from "./i18n"
import { dialogueRows, translation, type DialogueRow } from "./grid.ts"
import type { Project } from "./model.ts"

export type WorkRequest = {
  id: string
  revision: number
  baseline?: number
  groupBy: string
  locale?: string
  includeOmitted: boolean
  lineIds?: string[]
  view?: object
}
export type Counts = Record<
  | "lines"
  | "words"
  | "targetWords"
  | "speechMs"
  | "estimated"
  | "draft"
  | "review"
  | "final"
  | "missing"
  | "pending"
  | "recorded"
  | "pickup"
  | "beforeLines"
  | "beforeWords"
  | "added"
  | "removed"
  | "edited"
  | "recast"
  | "moved"
  | "entered"
  | "left",
  number
>
export type WorkGroup = { key: string; label: string; counts: Counts }
export type WorkLine = {
  id: string
  group?: number
  priorGroup?: number
  words: number
  targetWords: number
  speechMs: number
  estimated: boolean
  edited: boolean
  recast: boolean
  moved: boolean
}
export type Report = Omit<WorkRequest, "id" | "lineIds"> & {
  locale: string
  scoped: boolean
  totals: Counts
  groups: WorkGroup[]
  lines: WorkLine[]
}
export type Tab = "overview" | "progress" | "changes"
export type Column = keyof Counts | "remaining" | "notFinal" | "delta" | "wordDelta"
export type Metric =
  | Exclude<Column, "words" | "targetWords" | "speechMs" | "delta" | "wordDelta" | "beforeWords">
  | "both"
  | "translated"
export type Sort = { column: Column | "group"; direction: "ascending" | "descending" }
export type WorkRow = { line: WorkLine; current?: DialogueRow; prior?: DialogueRow }
export type GroupRow = WorkGroup & { index: number; name: string }

export const columns: Record<Column, Key> = {
  lines: "lines",
  words: "wlSourceWords",
  targetWords: "wlTargetWords",
  speechMs: "wlSourceTime",
  estimated: "tmEstimate",
  draft: "draft",
  review: "review",
  final: "final",
  missing: "locMissing",
  pending: "pending",
  recorded: "recorded",
  pickup: "recPickups",
  beforeLines: "wlPrevious",
  beforeWords: "spBefore",
  added: "added",
  removed: "removed",
  edited: "edited",
  recast: "wlRecast",
  moved: "revMoved",
  entered: "wlEntered",
  left: "wlLeft",
  remaining: "wlRemaining",
  notFinal: "wlNotFinal",
  delta: "wlDelta",
  wordDelta: "wlDeltaWords",
}
export const grouping = {
  speaker: "speakerLabel",
  actor: "castActor",
  scene: "scene",
  location: "location",
  chapter: "chapter",
  assignee: "assignee",
} as const satisfies Record<string, Key>
export const changes = ["added", "removed", "edited", "recast", "moved", "entered", "left"] as const
export function viewColumns(tab: Tab, locale: string, compare: boolean): Column[] {
  if (tab === "changes") return ["beforeLines", "lines", "delta", "wordDelta", ...changes]
  if (tab === "progress")
    return [
      "lines",
      ...(locale ? ["missing" as const] : []),
      "draft",
      "review",
      "final",
      "pending",
      "pickup",
      "recorded",
    ]
  const result: Column[] = ["lines", "words"]
  if (locale) result.push("targetWords", "missing")
  result.push("speechMs", "notFinal", "remaining", "pickup")
  if (compare) result.push("delta")
  return result
}
export function value(c: Counts, column: Column) {
  switch (column) {
    case "remaining":
      return c.pending + c.pickup
    case "notFinal":
      return c.lines - c.final
    case "delta":
      return c.lines - c.beforeLines
    case "wordDelta":
      return c.words - c.beforeWords
    default:
      return c[column]
  }
}
export function inspectMetric(column: Column): Metric {
  if (column === "words" || column === "speechMs") return "lines"
  if (column === "targetWords") return "translated"
  if (column === "delta" || column === "wordDelta") return "both"
  return column === "beforeWords" ? "beforeLines" : column
}

export function visibleGroups(rows: GroupRow[], search: string, sort: Sort, language: string) {
  const term = search.trim().toLocaleLowerCase(language)
  const subset = term
    ? rows.filter(
        (r) =>
          r.name.toLocaleLowerCase(language).includes(term) ||
          r.key.toLocaleLowerCase(language).includes(term),
      )
    : rows.slice()
  const col = sort.column,
    mul = sort.direction === "descending" ? -1 : 1
  const compare = new Intl.Collator(language, { numeric: true, sensitivity: "base" }).compare
  return subset.sort(
    (a, b) =>
      mul * (col === "group" ? compare(a.name, b.name) : value(a.counts, col) - value(b.counts, col)) ||
      a.index - b.index,
  )
}

// Resolve only rows returned by the snapshot. An omitted or blank side can
// still exist in the full project but does not belong in this comparison.
export function rowIndex(project: Project) {
  return new Map(dialogueRows(project).map((row) => [row.id, row]))
}
export function pairRows(
  report: Report,
  current: Map<string, DialogueRow>,
  prior?: Map<string, DialogueRow>,
): WorkRow[] {
  return report.lines.map((line) => ({
    line,
    current: line.group == null ? undefined : current.get(line.id),
    prior: line.priorGroup == null ? undefined : prior?.get(line.id),
  }))
}
// Match Rust timing::blank for Unicode whitespace and control-only targets.
export function workloadText(row: DialogueRow, locale: string) {
  const text = translation(row.block, locale)?.text ?? ""
  return /[^\p{White_Space}\p{Cc}]/u.test(text) ? text : ""
}
export function workloadStatus(row: DialogueRow, locale: string) {
  if (!locale) return row.block.meta?.status ?? row.scene.status
  return workloadText(row, locale) ? translation(row.block, locale)!.status : "missing"
}
export function matchesMetric(
  { current, prior, line }: WorkRow,
  metric: Metric,
  group: number | null,
  locale: string,
) {
  const now = current !== undefined && (group === null || line.group === group)
  const then = prior !== undefined && (group === null || line.priorGroup === group)
  const transferred = current !== undefined && prior !== undefined && line.group !== line.priorGroup
  switch (metric) {
    case "beforeLines":
      return then
    case "both":
      return now || then
    case "left":
      return then && transferred
    case "removed":
      return then && !current
  }
  if (!now || !current) return false
  switch (metric) {
    case "lines":
      return true
    case "translated":
      return workloadStatus(current, locale) !== "missing"
    case "added":
      return !prior
    case "entered":
      return transferred
    case "edited":
    case "moved":
    case "recast":
    case "estimated":
      return line[metric]
    case "pending":
    case "recorded":
    case "pickup":
      return (current.block.meta?.voice ?? "pending") === metric
    case "remaining":
      return current.block.meta?.voice !== "recorded"
    case "notFinal":
      return workloadStatus(current, locale) !== "final"
    default:
      return workloadStatus(current, locale) === metric
  }
}
export function tags({ current, prior, line }: WorkRow, group: number | null): Column[] {
  if (!current) return ["removed"]
  if (!prior) return ["added"]
  const out: Column[] = []
  if (line.priorGroup !== line.group) {
    if (group === null || group === line.group) out.push("entered")
    if (group === null || group === line.priorGroup) out.push("left")
  }
  if (line.edited) out.push("edited")
  if (line.recast) out.push("recast")
  if (line.moved) out.push("moved")
  return out
}
export function matchingLines(
  rows: WorkRow[],
  group: number | null,
  metric: Metric,
  locale: string,
  query: string,
) {
  const q = query.trim().toLowerCase()
  function includes(row?: DialogueRow) {
    return (
      row &&
      [
        row.scene.title,
        row.scene.productionNumber,
        row.speaker?.name,
        row.speaker?.profile?.actor,
        row.block.text,
        translation(row.block, locale)?.text,
      ].some((v) => v?.toLowerCase().includes(q))
    )
  }
  return rows.filter(
    (row) =>
      matchesMetric(row, metric, group, locale) &&
      (!q || row.line.id.toLowerCase().includes(q) || includes(row.current) || includes(row.prior)),
  )
}
