import { createHash } from "node:crypto"
import type { Project, LineMeta } from "../src/project.js"
import type { TranslationUnit } from "./types.js"
import { invalid, PlotemaError } from "./transport.js"

export type TranslationFile =
  { format: "xliff"; text: string; locale: string } | { format: "csv"; text: string; locale?: string }

type Row = TranslationUnit & {
  source?: string
  before: string
  after: string
  status: "ready" | "conflict" | "stale" | "unknown" | "empty" | "unchanged"
  pickup?: boolean
  context?: { scene: string; speaker: string; source: string }
}

export type TranslationPreview = {
  source?: string
  locale: string
  rows: Row[]
  sha256: string
}

export type TranslationSelection = {
  sha256: string
  selected: TranslationUnit[]
  /** Exactly the selected conflicts whose previous translations may be replaced. */
  overrides?: TranslationUnit[]
  requestId?: string
}

export function preview(file: TranslationFile, data: Omit<TranslationPreview, "sha256">): TranslationPreview {
  if (file.locale && file.locale.toLowerCase() !== data.locale.toLowerCase())
    invalid("The file does not match the requested locale")
  const rows = file.format === "csv" ? data.rows.map((r) => ({ ...r, kind: "block" as const })) : data.rows
  return { ...data, rows, sha256: createHash("sha256").update(file.text).digest("hex") }
}

const key = ({ kind, id }: TranslationUnit) => kind + ":" + id
const ids = (units: TranslationUnit[]) => units.map(({ kind, id }) => ({ kind, id }))

export function reviewedChanges(result: TranslationPreview, input: TranslationSelection) {
  if (input.sha256 !== result.sha256) throw new PlotemaError("conflict", "Translation file changed. Review it again.")
  const selected = ids(input.selected)
  const overrides = ids(input.overrides ?? [])
  const pending = new Set(selected.map(key))
  const allowed = new Set(overrides.map(key))
  if (!pending.size || pending.size !== selected.length || allowed.size !== overrides.length)
    invalid("Choose distinct translation units")
  const changes = new Map<string, string>()
  for (const row of result.rows) {
    const name = key(row)
    if (!pending.delete(name)) continue
    const replace = allowed.delete(name)
    if (row.status !== (replace ? "conflict" : "ready"))
      invalid("Select only ready rows and explicitly reviewed conflicts")
    changes.set(name, row.after)
  }
  if (pending.size || allowed.size) invalid("A selection or override is missing from the reviewed changes")
  return { selected, overrides, changes }
}

// The Full editor saves a single project revision. Stage the reviewed rows
// on a private snapshot. No other locale or translation metadata is replaced.
export function applyDrafts(project: Project, locale: string, changes: Map<string, string>) {
  function apply(name: string, fields: Pick<LineMeta, "translations">) {
    const text = changes.get(name)
    if (text === undefined) return
    const old = fields.translations ?? {}
    const tag = Object.keys(old).find((key) => key.toLowerCase() === locale.toLowerCase()) ?? locale
    fields.translations = { ...old, [tag]: { text, status: "draft" } }
    changes.delete(name)
  }
  for (const scene of project.scenes) {
    for (const line of scene.blocks) {
      const name = "block:" + line.id
      if (changes.has(name)) apply(name, (line.meta ??= {}))
    }
    for (const choice of scene.choices) apply("choice:" + choice.id, choice)
  }
  for (const goal of project.objectives ?? []) {
    apply("objective:" + goal.id, goal)
    for (const stage of goal.stages) apply("stage:" + stage.id, stage)
  }
  if (changes.size) invalid("One or more selected translation units no longer exist")
}
