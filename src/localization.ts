import type { GlossaryTerm, LineMeta, Project, Status, Objective, ObjectiveStage } from "./model.ts"
import { runtimeRows, validRuntimeLocale, runtimeLocales, type RuntimeRow } from "./runtimeText.ts"
import { fold } from "./navigation.ts"
import { graphemeCount } from "./timing.ts"

export type Unit = { kind: "block" | "choice" | "objective" | "stage"; id: string }
export const unitKey = (item: Unit) => item.kind + ":" + item.id
export type Segment = Unit & {
  key: string
  source: string
  text: string
  status: "missing" | Status
  locale: string
  row?: RuntimeRow
  objective?: Objective
  stage?: ObjectiveStage
}
export type LanguageIssue = Unit & {
  code:
    | "missingPlaceholder"
    | "extraPlaceholder"
    | "placeholderOrder"
    | "length"
    | "speed"
    | "term"
    | "inconsistent"
  token?: string
  count?: number
  actual?: number
  limit?: number
  termId?: string
  other?: Unit
}
export type Check = {
  issues: LanguageIssue[]
  matches: (Unit & { termId: string })[]
  checked: number
  truncated: boolean
}
export type LimitIssue = { code: "length" | "speed"; actual: number; limit: number }
export type Limits = { maxDialogue?: number; maxChoice?: number; maxReadingSpeed?: number }

const visible = /[^\p{White_Space}\p{Cc}]/u

// Preview the exact draft, including whitespace. The saved revision is
// checked by TranslationLimits::evaluate when the reader refreshes.
export function previewLimits(entry: RuntimeRow["entry"], text: string, limits: Limits): LimitIssue[] {
  const choice = "label" in entry
  if ((!choice && entry.kind !== "dialogue") || !visible.test(text)) return []
  const max = choice ? limits.maxChoice : limits.maxDialogue
  const ms = choice ? undefined : entry.timing?.durationMs
  const speed = limits.maxReadingSpeed
  if (max === undefined && (!ms || speed === undefined)) return []
  const length = graphemeCount(text)
  const result: LimitIssue[] = []
  if (max !== undefined) result.push({ code: "length", actual: length, limit: max })
  if (ms && speed !== undefined)
    result.push({ code: "speed", actual: Math.ceil((length * 100_000) / ms) / 100, limit: speed })
  return result
}

type Copy = NonNullable<LineMeta["translations"]>
function translated(values: Copy | undefined, locale: string) {
  const key = Object.keys(values ?? {}).find((k) => k.toLowerCase() === locale.toLowerCase())
  const current = key ? values?.[key] : undefined
  return {
    text: current?.text ?? "",
    status: current && visible.test(current.text) ? current.status : ("missing" as const),
    locale: key ?? locale,
  }
}
export type TranslationDraft = { text: string; status: Status }

// Full edits already pass through trackChanges. Find the same line in the
// last confirmed revision, even if a split or a reorder moved it.
function savedRecording(project: Project, row: RuntimeRow, tag: string) {
  const block = project.scenes[row.sceneIndex]?.blocks[row.index]
  if (block?.id === row.id) return block.meta?.voiceTracks?.[tag]
  for (const scene of project.scenes) {
    const match = scene.blocks.find((b) => b.id === row.id)
    if (match) return match.meta?.voiceTracks?.[tag]
  }
}

export function translationVoice(row: RuntimeRow, draft?: TranslationDraft, persisted?: Project) {
  if ("label" in row.entry || row.entry.kind !== "dialogue" || !row.locale) return
  const tag = row.locale.toLowerCase()
  const track = row.entry.meta?.voiceTracks?.[tag]
  if (!track?.voice && !track?.audioId) return
  // Paged compares the final proposed edit with the saved line on submit.
  // Approving different words cannot approve the old recording.
  const preview = track.voice === "recorded"
    ? !!draft && (row.status !== "final" || draft.status !== "final" || draft.text !== row.text)
    : track.voice === "pickup" && !!persisted && savedRecording(persisted, row, tag)?.voice === "recorded"
  const voice = preview ? "pickup" : track.voice ?? "pending"
  return {
    voice, preview, linked: !!track.audioId,
    needsFinal: voice === "recorded" && row.status !== "final",
  }
}

export function languageTags(p: Project) {
  const all = new Map(runtimeLocales(p).map((tag) => [tag.toLowerCase(), tag]))
  for (const row of p.glossary ?? [])
    if (!all.has(row.locale.toLowerCase())) all.set(row.locale.toLowerCase(), row.locale)
  return Array.from(all.values()).sort((a, b) => a.localeCompare(b, "en"))
}
export function segments(project: Project, language: string) {
  if (!validRuntimeLocale(language)) return []
  const items: Segment[] = []
  for (const row of runtimeRows(project, language)) {
    const unit: Unit = { kind: "label" in row.entry ? "choice" : "block", id: row.id }
    items.push({
      ...unit,
      key: unitKey(unit),
      source: row.source,
      locale: row.locale,
      text: row.text,
      status: row.status || "missing",
      row,
    })
  }
  for (const objective of project.objectives ?? []) {
    const title: Unit = { kind: "objective", id: objective.id }
    if (visible.test(objective.title))
      items.push({
        ...title,
        key: unitKey(title),
        objective,
        source: objective.title,
        ...translated(objective.translations, language),
      })
    for (const stage of objective.stages) {
      const entry: Unit = { kind: "stage", id: stage.id }
      if (visible.test(stage.text))
        items.push({
          ...entry,
          key: unitKey(entry),
          objective,
          stage,
          source: stage.text,
          ...translated(stage.translations, language),
        })
    }
  }
  return items
}
export function segmentValues(s: Segment) {
  if (s.row) return "label" in s.row.entry ? s.row.entry.translations : s.row.entry.meta?.translations
  return s.stage ? s.stage.translations : s.objective?.translations
}

export function translationProblem(s: Segment, text: string) {
  if (new TextEncoder().encode(text).length > 65536) return "rsTooLong"
  const v = segmentValues(s)
  if (text && v && !Object.hasOwn(v, s.locale) && Object.keys(v).length >= 128) return "rsTooMany"
}

export type Edit = { segment: Segment; text: string; status?: Status }
// Apply a translation return as one immutable edit. A stale selection or invalid
// value invalidates the batch, including independent rows on different pages.
export function translate(project: Project, edits: Edit[]): Project {
  if (!edits.length) return project
  const pending = new Map<string, Edit>()
  for (const e of edits) {
    const s = e.segment
    if (!validRuntimeLocale(s.locale) || pending.has(s.key) || translationProblem(s, e.text)) return project
    pending.set(s.key, e)
  }
  let changed = false,
    invalid = false
  function apply(kind: Unit["kind"], entry: { id: string }, values?: Copy) {
    const key = unitKey({ kind, id: entry.id })
    const e = pending.get(key)
    if (!e) return values
    pending.delete(key)
    const { segment: s, text } = e
    if ((s.row?.entry ?? s.stage ?? s.objective) !== entry) {
      invalid = true
      return values
    }
    const status = e.status ?? "draft"
    if (text === s.text && status === s.status) return values
    const next = { ...values }
    if (!text) delete next[s.locale]
    else next[s.locale] = { text, status: visible.test(text) ? status : "draft" }
    changed = true
    return next
  }
  const scenes = project.scenes.map((s) => {
    let touched = false
    const blocks = s.blocks.map((b) => {
      const translations = apply("block", b, b.meta?.translations)
      if (translations === b.meta?.translations) return b
      touched = true
      return { ...b, meta: { ...b.meta, translations } }
    })
    const choices = s.choices.map((c) => {
      const translations = apply("choice", c, c.translations)
      if (translations === c.translations) return c
      touched = true
      return { ...c, translations }
    })
    return touched ? { ...s, blocks, choices } : s
  })
  const objectives = project.objectives?.map((o) => {
    const translations = apply("objective", o, o.translations)
    let touched = translations !== o.translations
    const stages = o.stages.map((stage) => {
      const translations = apply("stage", stage, stage.translations)
      if (translations === stage.translations) return stage
      touched = true
      return { ...stage, translations }
    })
    return touched ? { ...o, translations, stages } : o
  })
  return !changed || invalid || pending.size
    ? project
    : { ...project, scenes, ...(objectives ? { objectives } : {}) }
}

export type Criteria = {
  query: string
  kind: "all" | "dialogue" | "directions" | "choice" | "journal"
  state: "all" | Segment["status"] | "pending" | "issues" | "placeholders" | "inconsistent"
  speaker: string
  term: string
  only: Set<string> | null
}
export const noFilters: Criteria = { query: "", kind: "all", state: "all", speaker: "", term: "", only: null }

export function placeholderProblem(
  issue: Pick<LanguageIssue, "code" | "token" | "count">,
  t: import("./i18n").Translate,
) {
  if (issue.code === "placeholderOrder") return t("locOrder")
  const label = t(issue.code === "missingPlaceholder" ? "locToken" : "locExtra")
  const count = (issue.count ?? 0) > 1 ? " × " + issue.count : ""
  return label + " · " + issue.token + count
}

export const formatIssue = (issue: LanguageIssue) =>
  issue.code === "missingPlaceholder" ||
  issue.code === "extraPlaceholder" ||
  issue.code === "placeholderOrder"
export function checkIndex(check: Check | undefined, terms: GlossaryTerm[]) {
  const issues = new Map<string, LanguageIssue[]>()
  const byTerm = new Map(terms.map((v) => [v.id, v]))
  const matches = new Map<string, GlossaryTerm[]>()
  const add = <T>(m: Map<string, T[]>, key: string, item: T) => {
    const list = m.get(key)
    if (list) list.push(item)
    else m.set(key, [item])
  }
  for (const issue of check?.issues ?? []) add(issues, unitKey(issue), issue)
  for (const hit of check?.matches ?? []) {
    const item = byTerm.get(hit.termId)
    if (item) add(matches, unitKey(hit), item)
  }
  return { issues, byTerm, matches }
}
export type Findings = ReturnType<typeof checkIndex>
export function filterSegments(items: Segment[], c: Criteria, report: Findings) {
  const query = fold(c.query).trim()
  return items.filter((s) => {
    if (c.only && !c.only.has(s.key)) return false
    if (c.term && !report.matches.get(s.key)?.some((r) => r.id === c.term)) return false
    if (c.speaker && s.row?.speaker?.id !== c.speaker) return false
    if (c.kind === "journal" && !s.objective) return false
    if (c.kind === "choice" && s.kind !== "choice") return false
    if (c.kind === "dialogue" || c.kind === "directions") {
      const b = s.row?.entry
      if (!b || !("kind" in b) || (b.kind === "dialogue") !== (c.kind === "dialogue")) return false
    }
    if (c.state === "issues") {
      if (!report.issues.has(s.key)) return false
    } else if (c.state === "placeholders") {
      if (!report.issues.get(s.key)?.some(formatIssue)) return false
    } else if (c.state === "inconsistent") {
      if (!report.issues.get(s.key)?.some((issue) => issue.code === "inconsistent")) return false
    } else if (c.state === "pending") {
      if (s.status === "final") return false
    } else if (c.state !== "all" && s.status !== c.state) return false
    if (!query) return true
    return [
      s.id,
      s.source,
      s.text,
      s.row?.scene.title,
      s.row?.speaker?.name,
      s.row?.listener?.name,
      s.row?.destination?.title,
      s.objective?.title,
      s.stage?.title,
    ].some((v) => v && fold(v).includes(query))
  })
}
export function batchEntries(rows: Segment[], marked: Set<string>) {
  return marked.size ? rows.filter((v) => marked.has(v.key)) : rows
}
export function validTerm(term: GlossaryTerm, terms: GlossaryTerm[]) {
  const originals = [term.target, ...term.alternatives]
  const forms = originals.map((v) => (term.caseSensitive ? v.trim() : v.trim().toLowerCase()))
  const encoder = new TextEncoder()
  if (
    !validRuntimeLocale(term.locale) ||
    [term.source, ...originals].some(
      (s) => !s.trim() || /[\p{Cc}\u2028\u2029]/u.test(s) || encoder.encode(s).length > 256,
    ) ||
    /\p{Cc}/u.test(term.notes.replace(/[\r\n\t]/g, "")) ||
    encoder.encode(term.notes).length > 2048 ||
    term.alternatives.length > 12 ||
    new Set(forms).size !== forms.length
  )
    return "locGlossLength"
  const duplicate = terms.some(
    (row) =>
      row.locale.toLowerCase() === term.locale.toLowerCase() &&
      row.id !== term.id &&
      (row.caseSensitive && term.caseSensitive
        ? row.source.trim() === term.source.trim()
        : row.source.trim().toLowerCase() === term.source.trim().toLowerCase()),
  )
  if (duplicate) return "locConflict"
}
export function setTerm(project: Project, term: GlossaryTerm, remove = false): Project {
  const list = project.glossary ?? []
  const current = list.find((row) => row.id === term.id)
  if (remove) return current ? { ...project, glossary: list.filter((row) => row !== current) } : project
  if (validTerm(term, list) || (!current && list.length >= 2000)) return project
  return {
    ...project,
    glossary: current ? list.map((row) => (row === current ? term : row)) : [...list, term],
  }
}

export function neighboring(all: Segment[], rows: Segment[], current?: Segment) {
  if (!current || !rows.length) return {}
  const index = rows.indexOf(current)
  if (index >= 0) return { prev: rows[index - 1], next: rows[index + 1] }
  const matches = new Set(rows)
  const i = all.indexOf(current)
  let a = i - 1,
    b = i + 1
  while (a >= 0 && !matches.has(all[a])) a--
  while (b < all.length && !matches.has(all[b])) b++
  return { prev: all[a], next: all[b] }
}
