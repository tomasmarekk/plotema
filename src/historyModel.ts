import type { Key, Translate } from "./i18n"
import { sameEmphasis } from "./emphasis.ts"
import type { Emphasis, Kind, LineMeta, Project, Summary, Timing } from "./model"

export const operations = {
  create: "revCreated",
  save: "revSaved",
  merge: "revMerged",
  restore: "revRestored",
  recording: "revRecorded",
  restoreText: "revRecovered",
  suggestion: "sgApplied",
  archive: "revArchived",
  unarchive: "revReopened",
  unknown: "revUnknown",
} as const satisfies Record<string, Key>
export const markerColors = {
  blue: "revBlue",
  mint: "revMint",
  gold: "revGold",
  rose: "revRose",
  violet: "revViolet",
} as const satisfies Record<string, Key>
export const changeLabels = {
  added: "added",
  removed: "removed",
  moved: "revMoved",
  text: "revWording",
  context: "revContext",
  rules: "revRules",
  production: "revProduction",
  translations: "translation",
} as const satisfies Record<string, Key>
type Author =
  { kind: "account"; username: string; displayName: string } | { kind: "desktop" | "shared" | "unknown" }
export type Marker = {
  name: string
  note: string
  color: keyof typeof markerColors
  author: Author
  createdAt: number
}
export type Revision = Omit<Summary, "id"> & {
  author: Author
  operation: keyof typeof operations
  sourceRevision?: number | null
  checkpoint?: Marker | null
}

export type LineVersion = {
  emphasis?: Emphasis[]
  timing?: Timing
  sceneId: string
  sceneTitle: string
  kind: Kind | "choices"
  speaker?: string
  text: string
  translations?: LineMeta["translations"]
}
export type LineEvent = {
  revision: number
  changes: (keyof typeof changeLabels)[]
  locales: string[]
  line?: LineVersion | null
}
export type LinePage = { entries: LineEvent[]; nextBefore?: number | null }
export type LineSource = Pick<Project, "id" | "revision" | "title" | "scenes" | "paged"> & {
  characters: Pick<Project["characters"][number], "id" | "name">[]
}
export type LineTarget = { lineId: string; locale?: string; fromRevision?: number }
export type RestoreText = (
  revision: number,
  lineId: string,
  fromRevision: number,
  locale?: string,
) => Promise<Project>

export function byline(author: Author, t: Translate) {
  switch (author.kind) {
    case "account":
      return author.displayName
    case "desktop":
      return t("revDesktop")
    case "shared":
      return t("revShared")
    case "unknown":
      return t("revAnonymous")
  }
}
export function authorKey(author: Author) {
  return author.kind === "account" ? "@" + author.username : author.kind
}
export function fullName(author: Author, t: Translate) {
  return byline(author, t) + (author.kind === "account" ? " · @" + author.username : "")
}
export const initialFilter = { query: "", author: "", action: "", checkpoints: false, oldest: false }

const fold = (s: string) => s.normalize("NFKC").toLowerCase().trim()

export function filterHistory(rows: Revision[], filter: typeof initialFilter, t: Translate) {
  const tokens = fold(filter.query).split(/\s+/).filter(Boolean)
  const results = rows.filter((r) => {
    const mark = r.checkpoint
    if (filter.checkpoints && !mark) return false
    if (filter.author && filter.author !== authorKey(r.author)) return false
    if (filter.action && r.operation !== filter.action) return false
    if (!tokens.length) return true
    const text = fold(
      [
        r.title,
        fullName(r.author, t),
        t(operations[r.operation]),
        mark?.name,
        mark?.note,
        mark && fullName(mark.author, t),
      ].join(" "),
    )
    return tokens.every((token) =>
      /^#\d+$/.test(token) ? token === "#" + r.revision : (text + " #" + r.revision).includes(token),
    )
  })
  return filter.oldest ? results.reverse() : results
}

export function currentLine(project: LineSource, id: string): LineVersion | undefined {
  for (const scene of project.scenes) {
    const block = scene.blocks.find((b) => b.id === id)
    const location = { sceneId: scene.id, sceneTitle: scene.title }
    if (block)
      return {
        ...location,
        kind: block.kind,
        timing: block.timing,
        speaker: project.characters.find((c) => c.id === block.speaker)?.name,
        text: block.text,
        ...(block.emphasis?.length ? { emphasis: block.emphasis } : {}),
        translations: block.meta?.translations,
      }
    const choice = scene.choices.find((c) => c.id === id)
    if (choice)
      return {
        ...location,
        kind: "choices",
        text: choice.label,
        ...(choice.translations && { translations: choice.translations }),
      }
  }
}
export function localeOptions(today: LineVersion | undefined, entries: LineEvent[], initial?: string) {
  const values = new Map<string, string>()
  const add = (l: string) => {
    if (!values.has(l.toLowerCase())) values.set(l.toLowerCase(), l)
  }
  if (initial) add(initial)
  for (const locale of Object.keys(today?.translations ?? {})) add(locale)
  for (const { line, locales } of entries) {
    for (const locale of Object.keys(line?.translations ?? {})) add(locale)
    for (const locale of locales) add(locale)
  }
  return values
}
export function wording(line: LineVersion | null | undefined, locale: string) {
  if (!locale) return line?.text
  return Object.entries(line?.translations ?? {}).find(
    ([key]) => key.toLowerCase() === locale.toLowerCase(),
  )?.[1].text
}
// Changes to a take, placement, speaker or approval do not transfer the
// wording credit to whoever made that later edit.
export function changedWording(entry: LineEvent, locale: string) {
  if (locale) return entry.locales.some((key) => key.toLowerCase() === locale.toLowerCase())
  return entry.changes.some((c) => c === "added" || c === "text" || c === "removed")
}
export function restoreReason(
  today: LineVersion | undefined,
  entry: LineEvent,
  locale: string,
): Key | undefined {
  if (!today) return "revMissing"
  const proposed = wording(entry.line, locale)
  if (proposed === undefined) return "revNoText"
  if (entry.line?.kind !== today.kind) return "revKind"
  if (proposed === wording(today, locale) && (locale || sameEmphasis(today.emphasis, entry.line?.emphasis)))
    return "revSame"
}
