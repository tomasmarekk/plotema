import type { Character, Project } from "./model"
import type { Translate, Key } from "./i18n"
import type { Credits } from "./castModel"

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

export type Order = { column: Column | "name"; direction: "ascending" | "descending" }
export function matching(
  cast: Character[],
  credits: Map<string, Credits>,
  cols: readonly Column[],
  query: string,
  story: string,
  missing: Column | undefined,
  sort?: Order,
) {
  const needle = query.trim().toLocaleLowerCase()
  const result = cast.filter((c) => {
    if (
      story &&
      !credits.get(c.id)?.appearances.some((a) => !a.scene.omitted && a.stories.some((s) => s.id === story))
    )
      return false
    if (missing && cell(c, missing)?.trim() !== "") return false
    return (
      !needle ||
      [c.id, c.name, ...cols.map((k) => cell(c, k))].some((v) => v?.toLocaleLowerCase().includes(needle))
    )
  })
  if (!sort) return result
  const key = sort.column
  const values = new Map(result.map((c) => [c, key === "name" ? c.name : (cell(c, key) ?? "")]))
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
  return result.sort(
    (a, b) => (sort.direction === "ascending" ? 1 : -1) * collator.compare(values.get(a)!, values.get(b)!),
  )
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
