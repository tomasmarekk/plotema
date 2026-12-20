import type { Key, Translate } from "./i18n"
import type { LineField, Project } from "./model"
import { revisionImpact } from "./impact.ts"
import {
  filterLines,
  sortValue,
  lineStatus,
  type DialogueRow,
  type LineColumn,
  type LineFilter,
  type LineSort,
} from "./grid.ts"

export type Column = { id: LineColumn; width: number; pinned: boolean }
export const operators = {
  is: "ruleEq",
  not: "ruleNe",
  contains: "dvContains",
  lacks: "dvLacks",
  starts: "dvStarts",
  empty: "dvEmpty",
  filled: "dvFilled",
  gt: "ruleGt",
  gte: "ruleGe",
  lt: "ruleLt",
  lte: "ruleLe",
} as const satisfies Record<string, Key>
export type Operator = keyof typeof operators
export type Rule = { column: LineColumn; op: Operator; value: string }
export type Group = { rules: Rule[] }
export type ViewSettings = LineFilter & {
  columns: Column[]
  sorts: LineSort[]
  groups: Group[]
  since?: number
}
export type SavedView<T = ViewSettings> = {
  viewId: string
  version: number
  name: string
  shared: boolean
  author: string
  canEdit: boolean
  settings: T
}
// A built-in view has no server identity or editing rights. Keep its
// translation key and baseline settings only for the open editor session.
export type ViewPreset<T> = { label: Key; settings: T }
export type ViewState<T = ViewSettings> = { current?: SavedView<T>; preset?: ViewPreset<T>; settings: T }
export type Definition = { id: LineColumn; name: string; field?: LineField; options?: Map<string, string> }
export type Catalog = Map<LineColumn, Definition>
export function defaultColumn(id: LineColumn): Column {
  const width =
    id === "id"
      ? 96
      : id === "text" || id === "translation"
        ? 220
        : id === "status" || id === "voice"
          ? 112
          : id === "speaker"
            ? 120
            : 136
  return { id, width, pinned: false }
}
export const initialFilter: LineFilter = { query: "", speaker: "", status: "", voice: "", locale: "" }
export function freshView(compact = false): ViewSettings {
  const ids: LineColumn[] = ["id"]
  if (!compact) ids.push("scene")
  ids.push("speaker", "text", "status", "voice")
  return { ...initialFilter, columns: ids.map(defaultColumn), sorts: [], groups: [] }
}

// Repair only the live layout. A saved view belongs to its author, and
// invalidated filter rules need an explicit decision before showing rows.
export function afterFieldChange(settings: ViewSettings, prior: LineField[], next: LineField[]) {
  const ids = new Set(next.map((f) => "field/" + f.id))
  const visible = (id: LineColumn) => !id.startsWith("field/") || ids.has(id)
  const columns = settings.columns.filter((c) => visible(c.id))
  for (const field of next) {
    if (!prior.some((f) => f.id === field.id) && !columns.some((c) => c.id === "field/" + field.id))
      columns.push(defaultColumn(`field/${field.id}`))
  }
  if (!columns.length) columns.push(defaultColumn("text"))
  return { columns, sorts: settings.sorts.filter((s) => visible(s.column)) }
}

export function changeLanguage(settings: ViewSettings, locale: string): ViewSettings {
  if (locale === settings.locale) return settings
  if (locale && settings.locale) return { ...settings, locale, voice: "", status: "" }
  const columns = settings.columns.filter((c) => c.id !== "translation" && (!locale || c.id !== "voice"))
  const extra = locale ? "translation" : "voice"
  if (!columns.some((c) => c.id === extra)) {
    const after = columns.findIndex((c) => c.id === "text" && !c.pinned)
    columns.splice(locale && after >= 0 ? after + 1 : columns.length, 0, defaultColumn(extra))
  }
  // Keep the predicates intact. A translation predicate in source mode is
  // deliberately invalid until the author removes it or picks a language.
  return {
    ...settings,
    locale,
    columns,
    voice: "",
    status: "",
    sorts: settings.sorts.filter((s) => locale || s.column !== "translation"),
  }
}

export function catalog(
  project: import("./productionViewModel").ProductionCatalog,
  locale: string,
  t: Translate,
  labels: { source: string; missing: string; target: string },
): Catalog {
  const out: Catalog = new Map()
  const add = (id: LineColumn, name: string, options?: Map<string, string>, field?: LineField) =>
    out.set(id, { id, name, options, field })
  const cast = new Map<string, string>()
  const repeated = new Set<string>(),
    names = new Set<string>()
  for (const { name } of project.characters) {
    if (names.has(name)) repeated.add(name)
    names.add(name)
  }
  for (const { id, name } of project.characters) cast.set(id, repeated.has(name) ? name + " · " + id : name)
  add("id", "ID")
  add("scene", t("scene"), new Map(project.scenes.map(({ id, title }, i) => [id, i + 1 + " · " + title])))
  add("speaker", t("speakerLabel"), cast)
  add("text", locale ? labels.source : t("text"))
  if (locale) add("translation", labels.target)
  const status = new Map<string, string>([
    ["draft", t("draft")],
    ["review", t("review")],
    ["final", t("final")],
  ])
  if (locale) status.set("missing", labels.missing)
  add("status", t("status"), status)
  add(
    "voice",
    t("voice"),
    new Map([
      ["pending", t("pending")],
      ["recorded", t("recorded")],
      ["pickup", t("pickup")],
    ]),
  )
  add("listener", t("listener"), cast)
  add("direction", t("direction"))
  add("assignee", t("assignee"))
  add("tags", t("tags"))
  for (const field of project.lineFields ?? []) {
    const options =
      field.kind === "switch"
        ? new Map([
            ["true", t("onValue")],
            ["false", t("offValue")],
          ])
        : field.kind === "list"
          ? new Map(field.options?.map((o) => [o.id, o.name]))
          : undefined
    add(`field/${field.id}`, field.name, options, field)
  }
  return out
}
export function predicates(def?: Definition): Operator[] {
  const common: Operator[] = ["is", "not", "empty", "filled"]
  if (def?.options) return common
  if (def?.field?.kind === "number") return [...common, "gt", "gte", "lt", "lte"]
  return ["contains", "lacks", "starts", ...common]
}
export function noInput(op: Operator) {
  return op === "filled" || op === "empty"
}
export function validRule(rule: Rule, defs: Catalog): boolean {
  const def = defs.get(rule.column)
  if (!def || !predicates(def).includes(rule.op)) return false
  if (noInput(rule.op)) return true
  if (!rule.value.trim() || Array.from(rule.value).length > 512) return false
  if (def.options) return def.options.has(rule.value)
  if (def.field?.kind === "number") return /^-?\d+$/.test(rule.value) && Math.abs(Number(rule.value)) <= 1e9
  return true
}
export function validSettings(s: ViewSettings, defs: Catalog) {
  return (
    (!s.speaker || defs.get("speaker")?.options?.has(s.speaker)) &&
    (!s.status || defs.get("status")?.options?.has(s.status)) &&
    (!s.voice || defs.get("voice")?.options?.has(s.voice)) &&
    s.columns.length > 0 &&
    s.columns.every((c) => defs.has(c.id) && Number.isInteger(c.width) && c.width >= 96 && c.width <= 720) &&
    s.sorts.every((o) => defs.has(o.column)) &&
    s.groups.every((g) => g.rules.length > 0 && g.rules.every((r) => validRule(r, defs)))
  )
}

function ruleTest(rule: Rule, def: Definition, locale: string) {
  const { column, op, value } = rule
  const needle = value.toLowerCase(),
    n = Number(value)
  return (row: DialogueRow) => {
    // Resolve names for display only. Predicates refer to stable identities.
    const raw =
      column === "scene"
        ? row.scene.id
        : column === "speaker"
          ? row.block.speaker
          : column === "listener"
            ? row.block.meta?.listener
            : column === "status"
              ? lineStatus(row, locale)
              : column === "voice"
                ? (row.block.meta?.voice ?? "pending")
                : sortValue(row, column, locale)
    const empty = raw == null || (typeof raw === "string" && !raw.trim())
    if (op === "empty") return empty
    if (op === "filled") return !empty
    if (empty) return false
    const text = String(raw).toLowerCase()
    const equal = def.options ? String(raw) === value : typeof raw === "number" ? raw === n : text === needle
    switch (op) {
      case "is":
        return equal
      case "not":
        return !equal
      case "contains":
        return text.includes(needle)
      case "lacks":
        return !text.includes(needle)
      case "starts":
        return text.startsWith(needle)
      case "gt":
        return Number(raw) > n
      case "gte":
        return Number(raw) >= n
      case "lt":
        return Number(raw) < n
      case "lte":
        return Number(raw) <= n
    }
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
export function viewRows(lines: DialogueRow[], settings: ViewSettings, defs: Catalog, changed?: Set<string>) {
  if (!validSettings(settings, defs) || (settings.since !== undefined && !changed)) return []
  const { locale, sorts, groups } = settings
  const tests = groups.map((g) => g.rules.map((r) => ruleTest(r, defs.get(r.column)!, locale)))
  const fields = [...defs.values()].filter((d) => d.field)
  let result = filterLines(lines, settings, undefined, (row, q) =>
    fields.some((d) => {
      const value = sortValue(row, d.id, locale)
      return value != null && (d.options?.get(String(value)) ?? String(value)).toLocaleLowerCase().includes(q)
    }),
  )
  if (tests.length || changed)
    result = result.filter(
      (row) =>
        (!changed || changed.has(row.id)) &&
        (!tests.length || tests.some((group) => group.every((test) => test(row)))),
    )
  if (!sorts.length) return result
  const keys = sorts.map(({ column, direction }) => {
    const def = defs.get(column)!
    return {
      sign: direction === "ascending" ? 1 : -1,
      get: (row: DialogueRow) => {
        const raw = sortValue(row, column, locale)
        return def.field?.kind === "list" ? def.options?.get(String(raw)) : raw
      },
    }
  })
  return result.sort((a, b) => {
    for (const { sign, get } of keys) {
      const left = get(a),
        right = get(b)
      const blankA = left == null || left === "",
        blankB = right == null || right === ""
      if (blankA !== blankB) return blankA ? 1 : -1
      if (blankA || left === right) continue
      const diff =
        typeof left === "number" && typeof right === "number"
          ? left - right
          : collator.compare(String(left), String(right))
      if (diff) return sign * diff
    }
    return 0
  })
}

// A production handoff includes administrative changes that don't require
// another take. Compare by ID and ignore object key ordering.
export function changedDialogue(before: Project, current: Project) {
  const changed = new Set(
    revisionImpact(before, current)
      .filter((c) => c.after?.kind === "dialogue")
      .map((c) => c.id),
  )
  function metadata(project: Project) {
    const map = new Map<string, string>()
    for (const s of project.scenes)
      for (const b of s.blocks) {
        if (b.kind !== "dialogue") continue
        const m = b.meta
        map.set(
          b.id,
          JSON.stringify([
            m?.status ?? s.status,
            m?.voice ?? "pending",
            m?.tags ?? "",
            m?.assignee ?? "",
            Object.entries(m?.values ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          ]),
        )
      }
    return map
  }
  const old = metadata(before)
  for (const [id, value] of metadata(current)) if (old.get(id) !== value) changed.add(id)
  return changed
}

export function pinnedFirst(columns: Column[]) {
  return [...columns.filter((c) => c.pinned), ...columns.filter((c) => !c.pinned)]
}
export function sameView<T>(a: T, b: T) {
  return JSON.stringify(a, sortProperties) === JSON.stringify(b, sortProperties)
}
function sortProperties(_: string, value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
    : value
}
