import { book, keepDecisions, type Books, type Plan, type Request, type Pick } from "./draftModel.ts"
import {
  additions,
  castIds,
  castIndex,
  checkCast,
  emptyQueue,
  filteredQueue,
  type Queue,
  type Insertion,
} from "./draftAdditions.ts"
import { reservedNumbers } from "./sceneSplit.ts"
import type { Project } from "./model"
import type { Manuscript } from "./draftSource"

export type Reference = { key: string; version: number }
export type Summary = Reference & {
  name: string
  notes: string
  author: string
  updatedAt: number
  selected: number
  revision: number
  fromRevision: number
}
export type Content = {
  comparison: Request & { id: string; revision: number }
  earlier: [number, string][]
  cursor?: number | null
}
export type Recovery = {
  picks: Map<number, Pick>
  queue: Queue
  earlier: Map<number, string>
  cursor?: number
  revisit: number[]
  dropped: number
}

export const reference = ({ key, version }: Reference) => ({ key, version })

// The row pairing alone cannot tell if the confirmed version of a conflict
// has since changed again. Compare the actual production line and its cues.
function stableLines(previous: Manuscript, books: Books) {
  const old = book(previous)
  const now = books.current
  return (id: string) => {
    const a = old.byId.get(id),
      b = now.byId.get(id)
    if (!a || !b || a.kind !== b.kind || a.cue !== b.cue) return false
    const x = previous.scenes[a.scene],
      y = now.p.scenes[b.scene]
    if (x.id !== y.id || x.status !== y.status || x.omitted !== y.omitted) return false
    if (a.kind === "choice") return same(x.choices[a.index], y.choices[b.index])
    if (!same(x.blocks[a.index], y.blocks[b.index])) return false
    if (a.kind === "parenthetical") return same(x.blocks[a.index + 1], y.blocks[b.index + 1])
    if (a.kind === "dialogue") {
      const left = x.blocks[a.index - 1],
        right = y.blocks[b.index - 1]
      if (left?.kind === "parenthetical" || right?.kind === "parenthetical") return same(left, right)
    }
    return true
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function stablePlacements(previous: Manuscript, current: Manuscript, queue: Queue, incoming: Project) {
  const before = new Map(previous.scenes.map((s, i) => [s.id, i]))
  const after = new Map(current.scenes.map((s, i) => [s.id, i]))
  const routes = (p: Manuscript) =>
    new Map(
      p.scenes.flatMap((s) =>
        s.choices.map((c) => [c.id, { scene: s.id, omitted: s.omitted, choice: c }] as const),
      ),
    )
  const left = routes(previous),
    right = routes(current)
  const taken = reservedNumbers(current)
  const invalid = checkCast([...queue.cast.keys()], queue.cast, castIndex(current))
  const oldNames = new Map(previous.characters.map((c) => [c.id, c.name]))
  for (const c of current.characters) {
    if (c.name !== oldNames.get(c.id)) oldNames.delete(c.id)
  }
  const stable = new Map<string, boolean>()
  return (item: Insertion) => {
    const a = before.get(item.destination),
      b = after.get(item.destination)
    if (a === undefined || b === undefined) return false
    if (!stable.has(item.destination))
      stable.set(item.destination, same(previous.scenes[a], current.scenes[b]))
    if (!stable.get(item.destination)) return false
    if (item.mode === "scene") {
      if (item.number && taken.has(item.number.toLowerCase())) return false
      if (item.path && (!right.has(item.path) || !same(left.get(item.path), right.get(item.path))))
        return false
      const d = item.before ? -1 : 1
      if (previous.scenes[a + d]?.id !== current.scenes[b + d]?.id) return false
    }
    return castIds(item, incoming).every((i) => {
      const target = queue.cast.get(i)?.existing
      return !invalid.has(i) && (!target || oldNames.has(target))
    })
  }
}

export function recover(content: Content, previous: Manuscript, books: Books, plan: Plan): Recovery {
  const input = content.comparison
  const earlier = new Map(content.earlier)
  const changed = previous.revision !== books.current.p.revision
  const picks = keepDecisions(plan, new Map(input.picks?.map((p) => [p.incoming, p])))
  if (changed) {
    const stable = stableLines(previous, books)
    for (const [index, pick] of picks) {
      const original = books.base.lines[pick.base]
      if (!original || !stable(original.id)) picks.delete(index)
    }
  }
  for (const p of input.picks ?? []) if (p.text && !earlier.has(p.incoming)) earlier.set(p.incoming, p.text)
  const revisit = (input.picks ?? []).filter((p) => !picks.has(p.incoming)).map((p) => p.incoming)
  const queue = emptyQueue()
  if (input.insertions?.length) {
    const options = additions(books, plan)
    const whole = new Map(options.groups.filter((g) => g.whole).map((g) => [g.source, g]))
    for (const binding of input.cast ?? []) queue.cast.set(binding.source, binding)
    const safe = changed ? stablePlacements(previous, books.current.p, queue, books.incoming.p) : () => true
    for (const item of input.insertions) {
      const group =
        item.mode === "scene"
          ? whole.get(item.source)
          : options.byLine.get(books.incoming.groups[item.source][item.start])
      if (
        !group ||
        queue.items.has(group.id) ||
        !safe(item) ||
        (item.mode === "blocks" && item.end > group.end)
      ) {
        const row = books.incoming.groups[item.source][item.mode === "blocks" ? item.start : 0]
        if (row !== undefined) revisit.push(row)
        continue
      }
      queue.items.set(group.id, item)
    }
  }
  const dropped = (input.picks?.length ?? 0) + (input.insertions?.length ?? 0) - picks.size - queue.items.size
  return {
    picks,
    earlier,
    queue: filteredQueue(queue, books.incoming.p, () => true),
    cursor: content.cursor ?? undefined,
    revisit: revisit.sort((a, b) => a - b),
    dropped,
  }
}
