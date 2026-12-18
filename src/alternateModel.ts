import type { Emphasis, Kind, Scene } from "./model"
import type { LineSource } from "./historyModel"
import type { Revision } from "./historyModel"
import type { Key, Translate } from "./i18n"
import { reword } from "./emphasis.ts"
import { fold } from "./navigation.ts"

export type WordingKind = Kind | "choices"
export type AlternatePick = { altId: string; version: number }
export type Alternate = AlternatePick & {
  lineId: string
  kind: WordingKind
  revision: number
  author: Revision["author"]
  owned: boolean
  shared: boolean
  preferred: boolean
  text: string
  emphasis?: Emphasis[]
  note: string
  updatedAt: number
  baseText: string
}
export type AlternateSummary = {
  lineId: string
  kind: WordingKind
  count: number
  preferred?: string | null
  mine: number
  shared: number
}
export type AlternateIndex = { head: number; version: number; lines: AlternateSummary[] }
export type AlternatePage = { head: number; version: number; items: Alternate[]; nextAfter?: string | null }
export type LineRow = {
  id: string
  kind: WordingKind
  text: string
  emphasis?: Emphasis[]
  cue: string
  scene?: Pick<Scene, "id" | "title" | "heading" | "productionNumber" | "omitted">
  truncated?: boolean
  position: number
  sceneIndex: number
  summary?: AlternateSummary
}
export type Line = LineRow & { scene?: Scene }
export type AltFilter = "all" | "altPreferred" | "altMine" | "altTeam" | "altMissing"

// A retained wording owns its exact original formatting, including an
// explicitly unstyled snapshot. Newly written proposals inherit the source
// styles that would survive applying them to the current script.
export function alternateEmphasis(line: LineRow | undefined, alt?: Alternate, draft?: string) {
  const source = alt?.emphasis !== undefined ? alt : !alt || alt.kind === line?.kind ? line : undefined
  if (!source?.emphasis?.length) return
  const text = draft ?? alt?.text ?? source.text
  return text === source.text ? source.emphasis : reword(source, text).emphasis
}

export function lineNumber(row: LineRow) {
  const num = row.scene?.productionNumber
  return row.scene
    ? (num ? "#" + num : String(row.sceneIndex + 1).padStart(2, "0")) +
        " · " +
        String(row.position + 1).padStart(2, "0")
    : ""
}

export function lineIndex(project: LineSource, summaries: AlternateSummary[], t: Translate, position?: number) {
  const names = new Map(project.characters.map((c) => [c.id, c.name]))
  const counts = new Map<string, AlternateSummary>()
  for (const s of summaries) {
    const was = counts.get(s.lineId)
    counts.set(
      s.lineId,
      was
        ? {
            ...s,
            count: s.count + was.count,
            mine: s.mine + was.mine,
            shared: s.shared + was.shared,
            preferred: s.preferred ?? was.preferred,
          }
        : s,
    )
  }
  const lines = new Map<string, Line>()
  for (const [index, scene] of project.scenes.entries()) {
    const sceneIndex = position ?? index
    for (const [position, b] of scene.blocks.entries())
      lines.set(b.id, {
        id: b.id,
        kind: b.kind,
        text: b.text,
        emphasis: b.emphasis,
        cue: names.get(b.speaker) || t(b.kind),
        scene,
        sceneIndex,
        position,
        summary: counts.get(b.id),
      })
    for (const [position, c] of scene.choices.entries())
      lines.set(c.id, {
        id: c.id,
        kind: "choices",
        text: c.label,
        cue: t("choices"),
        scene,
        sceneIndex,
        position,
        summary: counts.get(c.id),
      })
  }
  // In a single-scene view, a proposal outside this window is not a deleted line.
  if (position !== undefined) return lines
  for (const s of counts.values()) {
    if (!lines.has(s.lineId))
      lines.set(s.lineId, {
        id: s.lineId,
        kind: s.kind,
        text: "",
        cue: t(s.kind),
        position: -1,
        sceneIndex: -1,
        summary: s,
      })
  }
  return lines
}
export function lineMatches(line: LineRow, query: string) {
  const key = fold(query)
  return (
    !key ||
    fold([line.id, line.scene?.title, line.scene?.heading, line.cue, line.text].join(" ")).includes(key)
  )
}
export function filterLines(
  index: ReadonlyMap<string, LineRow>,
  initial: string,
  filter: AltFilter,
  query: string,
  matches?: ReadonlySet<string>,
) {
  const result: LineRow[] = []
  for (const l of index.values()) {
    const info = l.summary
    if (!info && l.id !== initial) continue
    if (filter === "altMissing" && l.scene) continue
    if (filter === "altPreferred" && !info?.preferred) continue
    if (filter === "altMine" && !info?.mine) continue
    if (filter === "altTeam" && !info?.shared) continue
    if (!matches?.has(l.id) && !lineMatches(l, query)) continue
    result.push(l)
  }
  return result
}
export function compareAlternates(a: Alternate, b: Alternate) {
  return (
    Number(b.preferred) - Number(a.preferred) || b.updatedAt - a.updatedAt || a.altId.localeCompare(b.altId)
  )
}

export function applyProblem(line: Line | undefined, alt: Alternate): Key | undefined {
  if (!line?.scene || line.id !== alt.lineId) return "revMissing"
  if (line.scene.omitted) return "spOmitted"
  if (line.kind !== alt.kind) return "revKind"
  if (line.text === alt.text) return "altNoChange"
  if (new TextEncoder().encode(line.text).length > 65536) return "alternateLimit"
}
export type Draft = { text: string; note: string; shared: boolean }
export function canSave(draft: Draft) {
  const invalid = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u
  return (
    !invalid.test(draft.text) &&
    !invalid.test(draft.note) &&
    new TextEncoder().encode(draft.text).length <= 65536 &&
    [...draft.note].length <= 2000
  )
}
export function sameDraft(a: Draft, b: Draft) {
  return a.text === b.text && a.note === b.note && a.shared === b.shared
}
export function orderPicks(lines: ReadonlyMap<string, Line>, choices: ReadonlyMap<string, Alternate>) {
  const rows: { line: Line; alt: Alternate }[] = []
  for (const line of lines.values()) {
    const alt = choices.get(line.id)
    if (alt) rows.push({ line, alt })
  }
  return rows
}
export function nextSelection(selected: ReadonlyMap<string, Alternate>, alt: Alternate) {
  const next = new Map(selected)
  if (selected.get(alt.lineId)?.altId === alt.altId) next.delete(alt.lineId)
  else next.set(alt.lineId, alt)
  return next
}

export type FetchPage = (options: {
  lineId?: string
  lineIds?: string[]
  after?: string
  version?: number
}) => Promise<AlternatePage>
// A saved version can disappear or become private midway through a paged
// read. Discard partial results unless the whole series shares a snapshot.
export async function* pages(fetchPage: FetchPage, head: number, lineId?: string, version?: number) {
  let after: string | undefined
  do {
    const page = await fetchPage({ lineId, after, version })
    if (page.head !== head) throw { code: "conflict" }
    if (version !== undefined && page.version !== version) throw { code: "alternateConflict" }
    if (page.nextAfter && after && page.nextAfter <= after) throw { code: "alternateConflict" }
    version = page.version
    yield page
    after = page.nextAfter ?? undefined
  } while (after)
}
export async function loadLine(fetchPage: FetchPage, head: number, lineId: string, version?: number) {
  const result: Alternate[] = []
  for await (const page of pages(fetchPage, head, lineId, version)) result.push(...page.items)
  return result.sort(compareAlternates)
}
