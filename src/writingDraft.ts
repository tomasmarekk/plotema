import { editSpan } from "./emphasis.ts"

// Textarea selections use UTF-16 offsets. Do not split an accented character,
// a flag or a joined emoji when two edits meet at a common prefix.
type Patch = { start: number; end: number; text: string }
const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : undefined
function difference(original: string, next: string): Patch {
  const raw = editSpan(original, next)
  let start = raw.start,
    end = raw.end,
    tail = start + raw.length
  // Inspect only the boundaries. Splitting the whole paragraph into an array
  // of graphemes for every undo entry can block typing in a long passage.
  if (graphemes && /[^\x00-\x7f]/.test(original + next)) {
    const a = graphemes.segment(original)
    const b = graphemes.segment(next)
    while (start > 0) {
      const prior = Math.min(a.containing(start)?.index ?? start, b.containing(start)?.index ?? start)
      if (prior === start) break
      start = prior
    }
    const rest = (segments: Intl.Segments, at: number) => {
      const cluster = segments.containing(at)
      return !cluster || cluster.index === at ? 0 : cluster.index + cluster.segment.length - at
    }
    while (end < original.length && tail < next.length) {
      const step = Math.max(rest(a, end), rest(b, tail))
      if (!step) break
      end += step
      tail += step
    }
  }
  return { start, end, text: next.slice(start, tail) }
}

// Only combine disjoint ranges. An insertion at the same boundary follows
// the server's commit order. A second replacement requires a human choice.
export function combineWording(original: string, local: string, shared: string): string | undefined {
  if (original === local || local === shared) return shared
  if (original === shared) return local
  const a = difference(original, shared),
    b = difference(original, local)
  const ordered = (left: Patch, right: Patch) =>
    original.slice(0, left.start) +
    left.text +
    original.slice(left.end, right.start) +
    right.text +
    original.slice(right.end)
  if (a.end <= b.start) return ordered(a, b)
  if (b.end <= a.start) return ordered(b, a)
}

export function shiftSelection(before: string, after: string, start: number, end: number) {
  const p = difference(before, after)
  const move = (n: number) =>
    n < p.start ? n : n <= p.end ? p.start + p.text.length : n + after.length - before.length
  // A new suffix should not extend a selection of the preceding words.
  return [move(start), start < end && end === p.start ? end : move(end)] as const
}

export type Offer = { number: number; text: string }
export type Snapshot = {
  room: number
  version: number
  revision: number
  accepted: number
  people: Record<string, string>
  cursors: Record<string, number>
  text?: string
  ranges?: [number, number, number, number][]
}
export type Wording = { local: string; shared: string; conflict?: string }

// The server retains only positions. Verify the unchanged gaps against both
// copies, then replay the net changes in order. Neither intermediate wording
// nor a complete history is required. An older server can omit the ranges.
function replay(original: string, local: string, next: string, ranges: NonNullable<Snapshot["ranges"]>) {
  let from = 0,
    to = 0
  const steps: string[] = []
  for (const [a, b, c, d] of ranges) {
    if (
      a < from ||
      b < a ||
      b > original.length ||
      c < to ||
      d < c ||
      d > next.length ||
      original.slice(from, a) !== next.slice(to, c)
    )
      return
    from = b
    to = d
  }
  if (original.slice(from) !== next.slice(to)) return
  let shared = original
  for (const [, b, , d] of ranges) {
    const wording = next.slice(0, d) + original.slice(b)
    const merged = combineWording(shared, local, wording)
    if (merged === undefined) return
    if (local !== merged) steps.push(merged)
    local = merged
    shared = wording
  }
  return { local, steps }
}

export function receiveWording(
  previous: Wording,
  offer: Offer | undefined,
  reply: Snapshot,
  steps?: string[],
): Wording {
  const { local, shared, conflict } = previous
  const next = reply.text ?? shared
  if (conflict !== undefined && next !== local) return { ...previous, shared: next }
  // The server can have accepted our change, lost the response, then accepted
  // another writer's edit. Only rebase typing after our acknowledged change.
  const original = offer && offer.number === reply.accepted ? offer.text : shared
  if (reply.ranges?.length && original !== next && local !== next) {
    const moved = replay(original, local, next, reply.ranges)
    if (moved) {
      steps?.push(...moved.steps)
      return { local: moved.local, shared: next }
    }
  }
  const merged = combineWording(original, local, next)
  if (merged !== undefined && merged !== local) steps?.push(merged)
  return merged === undefined ? { local, shared: next, conflict: original } : { local: merged, shared: next }
}

// Save only local gestures. Compute the inverse against the current wording
// on demand. An undo that would touch a peer's replacement stops at that edit.
type Gesture = { from: string; to: string }
export class LocalGestures {
  private past: Gesture[] = []
  private future: Gesture[] = []
  private last?: { kind: string; time: number }

  record(before: string, after: string, kind: string, now: number) {
    if (before === after) return
    const current = this.past.at(-1)
    if (
      current &&
      current.from === before &&
      this.last?.kind === kind &&
      now - this.last.time < 900 &&
      (kind === "insertText" || kind === "insertCompositionText" || kind.startsWith("deleteContent"))
    ) {
      current.from = after
      if (after === current.to) this.past.pop()
    } else {
      this.past.push({ from: after, to: before })
      if (this.past.length > 80) this.past.shift()
    }
    this.last = { kind, time: now }
    this.future = []
  }

  // Rebase after each remote gesture so edits on both sides of a word
  // do not collapse into a single replacement covering the word itself.
  receive(text: string) {
    const move = (stack: Gesture[]) => {
      let after = text
      for (let i = stack.length - 1; i >= 0; i--) {
        const action = stack[i]
        const before = combineWording(action.from, action.to, after)
        if (before === undefined || before === after) return stack.slice(i + 1)
        stack[i] = { from: after, to: before }
        after = before
      }
      return stack
    }
    this.past = move(this.past)
    this.future = move(this.future)
    this.last = undefined
  }

  preview(text: string, redo: boolean) {
    const action = (redo ? this.future : this.past).at(-1)
    if (!action) return
    const result = combineWording(action.from, action.to, text)
    return result === text ? undefined : result
  }

  travel(text: string, redo: boolean) {
    const next = this.preview(text, redo)
    if (next === undefined) return
    const [src, dst] = redo ? [this.future, this.past] : [this.past, this.future]
    src.pop()
    dst.push({ from: next, to: text })
    this.last = undefined
    return next
  }
}
