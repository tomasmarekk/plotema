import type { Changes, Report } from "./draftAdditions.ts"
import type { Project, Kind } from "./model"
import type { Key } from "./i18n"
import { fold } from "./navigation.ts"

export type Link = [number, number]
export type Links = { scenes: Link[]; lines: Link[] }
export type Pick = { incoming: number; base: number; confirm: boolean; text?: string }
export type Request = Links &
  Partial<Changes> & {
    review?: { key: string; version: number }
    fromRevision: number
    draft: Project
    picks?: Pick[]
  }
export type State =
  "edit" | "same" | "local" | "conflict" | "check" | "context" | "unavailable" | "added" | "removed"
export type Method = "id" | "number" | "title" | "heading" | "words" | "cue" | "manual" | "position"
export type Row = { base: number | null; incoming: number | null; method: Method | null; state: State }
export type Plan = { scenes: ([number, Method] | null)[]; rows: Row[] }
export type Impact = {
  additions?: Report
  reviews: number
  pickups: number
  translations: number
  affected: number
}
export type Line = {
  id: string
  scene: number
  index: number
  text: string
  kind: Kind | "choice"
  cue: string
}
export const states = {
  edit: "recChanged",
  same: "edSame",
  local: "cdLocal",
  conflict: "castConflict",
  check: "twAttention",
  context: "wrContext",
  unavailable: "cdUnavailable",
  added: "added",
  removed: "removed",
} as const satisfies Record<State, Key>
export const methods = {
  id: "siLineId",
  number: "spNumber",
  title: "siScene",
  heading: "heading",
  words: "text",
  cue: "cdCue",
  manual: "cdManual",
  position: "cdPosition",
} as const satisfies Record<Method, Key>
export const filters = {
  changes: "changes",
  ready: "wrReady",
  conflict: "mergeConflicts",
  check: "twAttention",
  added: "added",
  structure: "cdStructure",
  local: "cdLocal",
  selected: "takeSelected",
  all: "all",
} as const satisfies Record<string, Key>
export type Filter = keyof typeof filters

export function book<T extends import("./draftSource").Manuscript>(p: T) {
  const names = new Map(p.characters.map((c) => [c.id, c.name]))
  const targets = new Map(p.scenes.map((s) => [s.id, s.title]))
  const lines: Line[] = []
  const groups = p.scenes.map((s, scene) => {
    const group: number[] = []
    s.blocks.forEach((b, index) => {
      group.push(lines.length)
      lines.push({ scene, index, id: b.id, kind: b.kind, text: b.text, cue: names.get(b.speaker) ?? "" })
    })
    s.choices.forEach((c, index) => {
      group.push(lines.length)
      lines.push({ scene, index, id: c.id, kind: "choice", text: c.label, cue: targets.get(c.target) ?? "" })
    })
    return group
  })
  return { p, lines, groups, byId: new Map(lines.map((l) => [l.id, l])) }
}
export type Book = ReturnType<typeof book>
export type Books = { base: Book; current: Book; incoming: ReturnType<typeof book<Project>> }

export function versions(row: Row, books: Books) {
  const base = row.base === null ? undefined : books.base.lines[row.base]
  const current = base ? books.current.byId.get(base.id) : undefined
  const incoming = row.incoming === null ? undefined : books.incoming.lines[row.incoming]
  return { base, current, incoming }
}

const encoder = new TextEncoder()
export function validWording(text: string) {
  return (
    !!text.trim() &&
    !/\p{Cc}/u.test(text.replace(/[\n\t]/g, "")) &&
    (text.length <= 16384 || (text.length <= 65536 && encoder.encode(text).length <= 65536))
  )
}
export function accepts(row: Row) {
  return row.base !== null && row.incoming !== null && ["edit", "check", "conflict"].includes(row.state)
}
export function decision(row: Row, text?: string): Pick {
  if (!accepts(row)) throw Error("Line is not editable")
  return { incoming: row.incoming!, base: row.base!, confirm: row.state !== "edit", text }
}
export function keepDecisions(plan: Plan, picks: Map<number, Pick>) {
  return new Map(
    [...picks].filter(([i, d]) => {
      const row = plan.rows[i]
      return !!row && accepts(row) && row.base === d.base && (row.state === "edit" || d.confirm)
    }),
  )
}
export function pair(links: Link[], n: number, b: number | null): Link[] {
  const keep = links.filter(([i, o]) => i !== n && o !== b)
  if (b !== null) keep.push([n, b])
  return keep
}
export function linkScenes(links: Links, books: Books, n: number, b: number | null): Links {
  const scenes = pair(links.scenes, n, b)
  const displaced = links.scenes.find(([, old]) => old === b)?.[0]
  const lines = links.lines.filter(([i, o]) => {
    const old = books.base.lines[o].scene,
      next = books.incoming.lines[i].scene
    return next !== n && old !== b && next !== displaced
  })
  return { scenes, lines }
}

export function visible(row: Row, filter: Filter, chosen: boolean) {
  switch (filter) {
    case "changes":
      return row.state !== "same"
    case "ready":
      return row.state === "edit"
    case "selected":
      return chosen
    case "structure":
      return ["added", "removed", "unavailable", "context"].includes(row.state)
    case "all":
      return true
    default:
      return row.state === filter
  }
}

export function matchRows(books: Books, plan: Plan, query: string, scene: string) {
  const term = fold(query.trim())
  const linked = new Map(plan.scenes.flatMap((p, i) => (p ? [[p[0], i] as const] : [])))
  function key(row: Row) {
    if (row.incoming !== null) return "n" + books.incoming.lines[row.incoming].scene
    const old = books.base.lines[row.base!].scene
    return linked.has(old) ? "n" + linked.get(old) : "b" + old
  }
  const search = (part: Book) => {
    const names = part.p.scenes.map((s) =>
      fold([s.title, s.heading, s.productionNumber].join(" ")).includes(term),
    )
    return (l?: Line) =>
      l &&
      (names[l.scene] ||
        fold(l.text).includes(term) ||
        fold(l.cue).includes(term) ||
        fold(l.id).includes(term))
  }
  const a = search(books.base),
    b = search(books.current),
    z = search(books.incoming)
  return plan.rows.filter((row) => {
    if (scene && scene !== key(row)) return false
    if (!term) return true
    const { base, current, incoming } = versions(row, books)
    return a(base) || b(current) || z(incoming)
  })
}

export function readyRows(
  rows: Row[],
  incoming: Book,
  picks: Map<number, Pick>,
  earlier?: Map<number, string>,
) {
  return rows.filter(
    (r) =>
      r.state === "edit" &&
      r.incoming !== null &&
      !picks.has(r.incoming) &&
      !earlier?.has(r.incoming) &&
      validWording(incoming.lines[r.incoming].text),
  )
}
export function selectReady(rows: Row[], picks: Map<number, Pick>) {
  const next = new Map(picks)
  for (const row of rows) {
    if (row.state === "edit" && !next.has(row.incoming!)) next.set(row.incoming!, decision(row))
  }
  return next
}
