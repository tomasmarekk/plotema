import type { Character, Project } from "./model"
import type { Translate, Key } from "./i18n"
import { creditCounts, quantities, type Credits } from "./castModel.ts"
import type { ViewState, Operator } from "./dialogueView"

export const fields = {
  role: "castRole",
  occupation: "castOccupation",
  age: "castAge",
  gender: "castGender",
  aliases: "castAliases",
  description: "description",
  arc: "castArc",
  goals: "castGoals",
  conflict: "castConflict",
  personality: "castPersonality",
  backstory: "castBackstory",
  actor: "castActor",
  pronunciation: "castPronunciation",
  voice: "castVoiceDirection",
  notes: "castPrivateNotes",
} as const satisfies Record<string, Key>
export const presets = {
  castProfile: ["role", "occupation", "age", "gender", "aliases", "description"],
  castVoice: ["actor", "pronunciation", "voice", "role", "age"],
  castBiography: ["goals", "conflict", "arc", "personality", "backstory"],
} as const

export type Column = keyof typeof fields | `field:${string}`
export function label(col: Column, t: Translate) {
  return col.startsWith("field:") ? col.slice(6) : t(fields[col as keyof typeof fields])
}
export function customColumns(cast: Character[]): Column[] {
  const names = new Set<Column>()
  const encoder = new TextEncoder()
  for (const c of cast)
    for (const { name } of c.profile?.fields ?? []) {
      if (name.trim() && !/[\p{Cc}]/u.test(name) && encoder.encode(name).length <= 240)
        names.add(("field:" + name) as Column)
    }
  return Array.from(names).sort((a, b) => a.localeCompare(b))
}

export function cell(c: Character, k: Column): string | null {
  if (k === "description") return c.description
  if (!k.startsWith("field:")) return c.profile?.[k as Exclude<keyof typeof fields, "description">] ?? ""
  const found = c.profile?.fields?.filter((f) => f.name === k.slice(6))
  return found && found.length > 1 ? null : (found?.[0]?.value ?? "")
}

export function setCell(project: Project, id: string, k: Column, value: string) {
  const update = (c: Character): Character => {
    if (c.id !== id || cell(c, k) === null || cell(c, k) === value) return c
    if (k === "description") return { ...c, description: value }
    if (!k.startsWith("field:")) return { ...c, profile: { ...c.profile, [k]: value } }
    const name = k.slice(6),
      fields = [...(c.profile?.fields ?? [])]
    const index = fields.findIndex((f) => f.name === name)
    fields[index < 0 ? fields.length : index] = { name, value }
    return { ...c, profile: { ...c.profile, fields } }
  }
  return { ...project, characters: project.characters.map(update) }
}

type Quantity = (typeof quantities)[number]
type Measure = `count:${Quantity}`
export type Property = Column | "name" | Measure
export type Order = { column: Property; direction: "ascending" | "descending" }
export type CastRule = { column: Property; op: Operator; value: string }
export type CastSettings = {
  columns: Column[]
  query: string
  story: string
  missing: Column | ""
  sorts: Order[]
  groups: { rules: CastRule[] }[]
}
export type CastView = ViewState<CastSettings>

export function freshCast(key: keyof typeof presets = "castVoice"): CastSettings {
  return { columns: [...presets[key]], query: "", story: "", missing: "", sorts: [], groups: [] }
}
export function measures(s: CastSettings) {
  return [
    ...new Set([...s.groups.flatMap((g) => g.rules), ...s.sorts].map((x) => x.column).filter(isMeasure)),
  ]
}
export function isMeasure(k: Property): k is Measure {
  return k.startsWith("count:")
}
export function properties(columns: Column[], t: Translate) {
  const options = new Map<Property, string>([["name", t("character")]])
  for (const k of columns)
    options.set(k, k.startsWith("field:") ? t("castFields") + " · " + label(k, t) : label(k, t))
  for (const key of quantities) options.set(`count:${key}`, t(key))
  return options
}
export function operatorsFor(column: Property): Operator[] {
  return isMeasure(column)
    ? ["gte", "gt", "lte", "lt", "is", "not"]
    : ["contains", "lacks", "starts", "is", "not", "empty", "filled"]
}
export function validCastRule({ column, op, value }: CastRule) {
  if (!operatorsFor(column).includes(op)) return false
  if (isMeasure(column)) return /^\d{1,9}$/.test(value)
  if (op === "empty" || op === "filled") return value === ""
  return (
    !!value.trim() && Array.from(value).length <= 512 && !/[\p{Cc}]/u.test(value.replace(/[\t\n\r]/g, ""))
  )
}
export function layoutFits(s: CastSettings, columns: Column[]) {
  const valid = ({ column }: Order | CastRule) =>
    column === "name" || isMeasure(column) || columns.includes(column)
  return (
    (!s.missing || columns.includes(s.missing)) &&
    s.sorts.every(valid) &&
    s.groups.every((g) => g.rules.every(valid))
  )
}
export function validCastView(s: CastSettings, project: Project) {
  return (
    (!s.story || !!project.storylines?.some((story) => story.id === s.story)) &&
    layoutFits(s, s.columns) &&
    s.groups.every((g) => g.rules.every(validCastRule))
  )
}
type Counts = Map<string, ReturnType<typeof creditCounts>>
export function castCounts(credits: Map<string, Credits>, story: string, words: boolean) {
  const segmenter = words
    ? typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "word" })
      : null
    : undefined
  const out: Counts = new Map()
  for (const [id, role] of credits) {
    const scenes = role.appearances.filter(
      (a) => !a.scene.omitted && (!story || a.stories.some((s) => s.id === story)),
    )
    if (scenes.length) out.set(id, creditCounts(scenes, segmenter))
  }
  return out
}
export function countFor(counts: Counts, id: string, k: Measure) {
  return counts.get(id)?.[k.slice(6) as Quantity] ?? 0
}

function property(c: Character, column: Property, counts: Counts) {
  return column === "name" ? c.name : isMeasure(column) ? countFor(counts, c.id, column) : cell(c, column)
}
function testRule({ column, op, value }: CastRule, counts: Counts) {
  const needle = value.toLowerCase(),
    n = Number(value)
  return (c: Character) => {
    const raw = property(c, column, counts)
    // Two custom fields with one name do not count as an empty field.
    if (raw == null) return false
    if (typeof raw === "number") {
      switch (op) {
        case "is":
          return raw === n
        case "not":
          return raw !== n
        case "gt":
          return raw > n
        case "gte":
          return raw >= n
        case "lt":
          return raw < n
        case "lte":
          return raw <= n
        default:
          return false
      }
    }
    if (op === "empty") return !raw.trim()
    if (!raw.trim()) return false
    const text = raw.toLowerCase()
    switch (op) {
      case "filled":
        return true
      case "is":
        return text === needle
      case "not":
        return text !== needle
      case "contains":
        return text.includes(needle)
      case "lacks":
        return !text.includes(needle)
      case "starts":
        return text.startsWith(needle)
      default:
        return false
    }
  }
}
export function matching(cast: Character[], counts: Counts, s: CastSettings) {
  const { columns, story, missing, sorts, groups, query } = s
  const needle = query.trim().toLocaleLowerCase()
  const tests = groups.map((g) => g.rules.map((r) => testRule(r, counts)))
  const result = cast.filter((c) => {
    if (story && !counts.has(c.id)) return false
    if (missing && cell(c, missing)?.trim() !== "") return false
    if (tests.length && !tests.some((group) => group.every((test) => test(c)))) return false
    return (
      !needle ||
      [c.id, c.name, ...columns.map((k) => cell(c, k))].some((v) => v?.toLocaleLowerCase().includes(needle))
    )
  })
  if (!sorts.length) return result
  const keys = sorts.map(({ column, direction }) => ({
    sign: direction === "ascending" ? 1 : -1,
    values: new Map(result.map((c) => [c, property(c, column, counts) ?? ""])),
  }))
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
  return result.sort((a, b) => {
    for (const { sign, values } of keys) {
      const x = values.get(a)!,
        y = values.get(b)!
      const diff =
        typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y))
      if (diff) return sign * diff
    }
    return 0
  })
}

export type Source =
  | { kind: "paste"; ids: string[]; columns: Column[]; text: string }
  | { kind: "fill"; ids: string[]; column: Column; value: string; blanks: boolean }
  | { kind: "workbook"; data: string }
export type ApplySheet = (
  revision: number,
  data: { source: Source; picks: number[]; overrides: number[] },
) => Promise<Project>

export const states = {
  ready: "wrReady",
  clear: "lfClear",
  renamed: "cwRenamed",
  conflict: "wrConflict",
  missing: "wrGone",
  ambiguous: "cwAmbiguous",
  invalid: "wrUnsupported",
} as const satisfies Record<string, Key>
export type Edit = {
  row: number
  person: number
  field: number
  state: keyof typeof states
  current: string | null
  before: string
  proposed: string | null
}
export type Report = {
  revision: number
  hidden: number
  fields: Column[]
  people: [string, string][]
  edits: Edit[]
}
export type Review = { revision: number; source: Source; report: Report }
export const canSelect = (e: Edit) => ["ready", "clear", "renamed", "conflict"].includes(e.state)

export function reviewSelection({ source, report }: Review, selected: Set<number>) {
  const picks = [...selected].filter((i) => report.edits[i] && canSelect(report.edits[i]))
  return { source, picks, overrides: picks.filter((i) => report.edits[i].state !== "ready") }
}
