import type { Translate } from "./i18n"
import type { Project } from "./model"
import type { Pair } from "./pathComparison"
import { toneKeys } from "./relationshipModel.ts"
import { level } from "./characterArc.ts"

// Each history is scoped to the exact project passed to scriptPath. Event
// indices, including zero, are meaningful only within their parent record.
type History = {
  prior?: [event: number, step: number]
  changes?: number[]
  failed?: [event: number, previous: number | null][]
}
type Snapshot = {
  arcs: History[]
  relationships: History[]
  facts: Record<string, History>[]
  tracks: History[]
}
export type VisitState = Snapshot | { limited: true }
type VisitGroup = "caTitle" | "knowledge" | "castRelationships" | "wctTitle"
export const visitFilters = ["cxDifferences", "qrReview", "pvHere", "pvSources", "all"] as const
export type VisitScope = (typeof visitFilters)[number]

type State = { key: string; text: string }
type Issue = { event: number; block?: string; line?: string; expected: string; actual: string }
type Value = {
  before: State
  from?: number
  source?: string
  block?: string
  changes: (State & { title?: string })[]
  issues: Issue[]
}
export type ContinuityRow = {
  group: VisitGroup
  id: string
  name: string
  subject: string
  cells: Pair<Value>
  flags: Record<VisitScope, boolean>
}

export function compareContinuity(p: Project, pair: Pair<Snapshot>, t: Translate) {
  const rows: ContinuityRow[] = []
  const people = new Map(p.characters.map((c) => [c.id, c.name]))
  const entries = new Map(p.world?.entries.map((e) => [e.id, e.name]))
  const lines = new Map<string, number>()
  // Paged comparisons carry only anchors. A block's position in this sparse
  // list isn't its paragraph number in the manuscript.
  for (const s of p.scenes)
    s.blocks.forEach((b, i) => {
      const index = p.paged && "lineIndex" in b && typeof b.lineIndex === "number" ? b.lineIndex : i
      lines.set(b.id, index + 1)
    })
  const line = (block?: string) =>
    block && lines.has(block) ? t("line") + " " + lines.get(block) : undefined
  function add(
    group: ContinuityRow["group"],
    id: string,
    name: string,
    subject: string,
    get: (report: Snapshot) => History,
    value: (index?: number) => State,
    title: (index: number) => string | undefined,
    expected?: (index: number) => string,
    events?: { blockId?: string }[],
  ) {
    const a = get(pair[0]),
      b = get(pair[1])
    const cell = (history: History): Value => ({
      before: value(history.prior?.[0]),
      from: history.prior?.[1],
      block: history.prior && events?.[history.prior[0]].blockId,
      source: history.prior && title(history.prior[0]),
      changes: (history.changes ?? []).map((i) => ({ ...value(i), title: title(i) })),
      issues: (history.failed ?? []).map(([i, previous]) => ({
        event: i,
        block: events?.[i].blockId,
        line: title(i),
        expected: expected!(i),
        actual: value(previous ?? undefined).text,
      })),
    })
    const x = cell(a),
      y = cell(b)
    const differs =
      x.before.key !== y.before.key ||
      x.changes.length !== y.changes.length ||
      x.changes.some((v, i) => v.key !== y.changes[i].key) ||
      x.issues.length !== y.issues.length ||
      x.issues.some((v, i) => v.event !== y.issues[i].event || v.actual !== y.issues[i].actual)
    rows.push({
      group,
      id,
      name,
      subject,
      cells: [x, y],
      flags: {
        all: true,
        cxDifferences: differs,
        qrReview: !!(x.issues.length || y.issues.length),
        pvHere: !!(x.changes.length || y.changes.length),
        // The same disclosure may be reached at a different step on each path.
        pvSources: a.prior?.[0] !== b.prior?.[0],
      },
    })
  }
  p.characterArcs?.forEach((arc, n) => {
    add(
      "caTitle",
      arc.id,
      arc.title,
      people.get(arc.characterId)!,
      (s) => s.arcs[n],
      (i) => {
        const text = level(i === undefined ? arc.initial : arc.points[i].value)
        return { key: text, text }
      },
      (i) => arc.points[i].title,
      (i) => level(arc.points[i].expected!),
    )
  })
  p.facts?.forEach((fact, n) => {
    const initial = new Set(fact.initial)
    const cast = new Set(initial)
    for (const e of fact.events) {
      cast.add(e.characterId)
      if (e.recipientId) cast.add(e.recipientId)
    }
    function knows(yes: boolean) {
      return t(yes ? "keKnows" : "keUnaware")
    }
    for (const who of cast) {
      add(
        "knowledge",
        JSON.stringify([fact.id, who]),
        fact.title,
        people.get(who)!,
        (s) => (Object.hasOwn(s.facts[n], who) ? s.facts[n][who] : {}),
        (i) => {
          const yes = i === undefined ? initial.has(who) : fact.events[i].kind !== "forget"
          return { key: String(yes), text: knows(yes) }
        },
        (i) => line(fact.events[i].blockId),
        (i) => knows(fact.events[i].kind !== "unaware"),
        fact.events,
      )
    }
  })
  p.relationships?.forEach((rel, n) => {
    add(
      "castRelationships",
      rel.id,
      people.get(rel.from) + " → " + people.get(rel.to)!,
      rel.label,
      (s) => s.relationships[n],
      (i) => {
        const state = i === undefined ? rel : rel.turns![i]
        return {
          key: JSON.stringify([state.label, state.tone]),
          text: state.label + (state.tone ? " · " + t(toneKeys[state.tone]) : ""),
        }
      },
      () => undefined,
    )
  })
  p.worldTracks?.forEach((track, n) => {
    const labels = new Map(track.states.map((s) => [s.id, s.label]))
    add(
      "wctTitle",
      track.id,
      entries.get(track.entryId)!,
      track.title,
      (s) => s.tracks[n],
      (i) => {
        const key = i === undefined ? track.initial : track.events[i].next!
        return { key, text: labels.get(key)! }
      },
      (i) => line(track.events[i].blockId),
      (i) => labels.get(track.events[i].expected!)!,
      track.events,
    )
  })
  return rows
}

export function filterContinuity(rows: ContinuityRow[], query: string, scope: VisitScope) {
  const needle = query.trim().toLocaleLowerCase()
  const counts = { cxDifferences: 0, qrReview: 0, pvHere: 0, pvSources: 0, all: 0 }
  const groups = new Map<ContinuityRow["group"], ContinuityRow[]>()
  const match = (value?: string) => value?.toLocaleLowerCase().includes(needle)
  for (const row of rows) {
    if (
      needle &&
      !match(row.name) &&
      !match(row.subject) &&
      !row.cells.some(
        (v) =>
          match(v.before.text) ||
          match(v.source) ||
          v.changes.some((c) => match(c.text) || match(c.title)) ||
          v.issues.some((c) => match(c.expected) || match(c.actual) || match(c.line)),
      )
    )
      continue
    for (const key of visitFilters) if (row.flags[key]) counts[key]++
    if (!row.flags[scope]) continue
    const group = groups.get(row.group)
    if (group) group.push(row)
    else groups.set(row.group, [row])
  }
  return { groups, counts }
}
