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

function applyPatch(text: string, { start, end, text: value }: Patch) {
  return text.slice(0, start) + value + text.slice(end)
}

function shift(patch: Patch, by: number): Patch {
  return by ? { ...patch, start: patch.start + by, end: patch.end + by } : patch
}

const delta = (patch: Patch) => patch.text.length - (patch.end - patch.start)

// Each stack holds inverse edits. Its last item addresses the current text,
// the next one addresses the result of that undo, and so on. Translate the
// remote change into each earlier coordinate space in a single pass.
function rebase(stack: Patch[], remote: Patch) {
  for (let i = stack.length - 1; i >= 0; i--) {
    const undo = stack[i]
    if (undo.start === remote.start && undo.end === remote.end && undo.text === remote.text) {
      // Someone else already made exactly this correction.
      return stack.slice(i + 1)
    }
    if (remote.end <= undo.start) stack[i] = shift(undo, delta(remote))
    else if (undo.end <= remote.start) remote = shift(remote, delta(undo))
    else return stack.slice(i + 1)
  }
  return stack
}

// Keep one current copy. A remote update needs a single Unicode comparison,
// independent of the number of gestures available for undo or redo.
export class LocalGestures {
  private past: Patch[] = []
  private future: Patch[] = []
  private head?: string
  private last?: { kind: string; time: number }

  record(before: string, after: string, kind: string, now: number) {
    if (before === after) return
    if (this.head !== before) this.receive(before)
    const current = this.past.at(-1)
    const inverse = difference(after, before)
    if (
      current &&
      // A quick caret jump starts another gesture, even within 900ms.
      inverse.start <= current.end &&
      inverse.start + inverse.text.length >= current.start &&
      this.last?.kind === kind &&
      now - this.last.time < 900 &&
      (kind === "insertText" || kind === "insertCompositionText" || kind.startsWith("deleteContent"))
    ) {
      before = applyPatch(before, current)
      this.past.pop()
      if (after !== before) this.past.push(difference(after, before))
    } else this.past.push(inverse)
    if (this.past.length > 80) this.past.shift()
    this.last = after === before ? undefined : { kind, time: now }
    this.head = after
    this.future = []
  }

  receive(text: string) {
    if (text === this.head) return
    if (this.head !== undefined && (this.past.length || this.future.length)) {
      const remote = difference(this.head, text)
      this.past = rebase(this.past, remote)
      this.future = rebase(this.future, remote)
    }
    this.head = text
    this.last = undefined
  }

  preview(text: string, redo: boolean) {
    const action = (redo ? this.future : this.past).at(-1)
    if (!action || this.head === undefined) return
    if (this.head === text) return applyPatch(text, action)
    const moved = rebase([action], difference(this.head, text)).at(-1)
    if (moved) return applyPatch(text, moved)
  }

  travel(text: string, redo: boolean) {
    this.receive(text)
    const [src, dst] = redo ? [this.future, this.past] : [this.past, this.future]
    const change = src.pop()
    if (!change) return
    const next = applyPatch(text, change)
    dst.push({
      start: change.start,
      end: change.start + change.text.length,
      text: text.slice(change.start, change.end),
    })
    this.head = next
    this.last = undefined
    return next
  }
}
