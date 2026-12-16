import type { Block } from "./model"

// Keep these boundaries identical to screenplay::runs. A leading unassigned
// parenthetical belongs to the next speech, never to the preceding character.
export function speechCues(blocks: readonly Block[]) {
  const cues = new Array<string | undefined>(blocks.length)
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    if (b.kind === "dialogue") cues[i] = b.speaker
    if (b.kind === "parenthetical") cues[i] = b.speaker || (cues[i + 1] ?? "")
  }
  return cues
}

// Match screenplay::cue_extensions. Leading directions belong to the words
// that follow them, even when only the delivery changes between two cues.
export function speechExtensions(blocks: readonly Block[], cues: (string | undefined)[]) {
  const extensions = new Array<string | undefined>(blocks.length)
  let start = 0
  for (let i = 0; i < blocks.length; i++) {
    if (i === 0 || cues[i] !== cues[i - 1]) start = i
    if (blocks[i].kind === "dialogue") {
      extensions.fill(blocks[i].cueExtension, start, i + 1)
      start = i + 1
    } else if (i && cues[i] === cues[i - 1]) extensions[i] = extensions[i - 1]
  }
  return extensions
}

// Intervals are half-open. left and right identify the two dialogue anchors,
// which can be inside their columns when stage directions are present.
export type DualPair = { start: number; mid: number; end: number; left: number; right: number }
type Speech = { start: number; last: number }

export function dualLayout(blocks: readonly Block[]) {
  const cues = speechCues(blocks)
  const extensions = speechExtensions(blocks, cues)
  const paired = new Array<DualPair | undefined>(blocks.length)
  const available = new Array<DualPair | undefined>(blocks.length)
  const pairs: DualPair[] = []
  let previous: Speech | undefined
  let i = 0
  while (i < blocks.length) {
    const start = i
    const cue = cues[i]
    if (!cue) {
      previous = undefined
      i++
      continue
    }
    let first = -1,
      last = -1,
      spoken = false,
      split = false
    while (i < blocks.length && cues[i] === cue && extensions[i] === extensions[start]) {
      const b = blocks[i]
      if (i > start && b.pageBreakBefore) split = true
      if (b.kind === "dialogue") {
        if (first < 0) first = i
        last = i
        if (b.text.trim()) spoken = true
      }
      i++
    }
    if (split || !spoken) {
      previous = undefined
      continue
    }
    if (previous && cues[previous.start] !== cue && !blocks[start].pageBreakBefore) {
      const { start: leftStart, last: left } = previous
      const pair = { start: leftStart, mid: start, end: i, left, right: first }
      if (blocks[first].dualWith === blocks[left].id) {
        pairs.push(pair)
        paired.fill(pair, leftStart, i)
        previous = undefined
        continue
      }
      // Never replace a suspended link or take the left half of a later
      // pair. An explicit unpair is required before changing partners.
      if (!blocks[first].dualWith) available.fill(pair, leftStart, start)
    }
    previous = { start, last }
  }
  for (const pair of pairs) {
    const candidate = available[pair.start - 1]
    if (candidate?.mid === pair.start) available.fill(undefined, candidate.start, candidate.mid)
  }
  function paused(index: number) {
    return !!blocks[index]?.dualWith && paired[index]?.right !== index
  }
  const cueAt = (index: number) => cueIndexAt(blocks, paired[index], index, cues)
  return { paired, pairs, available, paused, cueAt }
}

export type DualLayout = ReturnType<typeof dualLayout>

// Place the speaker above any leading direction. Keep the actual dialogue
// index for its picker, keyboard shortcuts and accessibility label.
export function cueIndexAt(
  blocks: readonly Block[],
  pair: DualPair | undefined,
  index: number,
  cues = speechCues(blocks),
) {
  if (!pair) {
    const actor = cues[index]
    if (actor === undefined) return -1
    if (blocks[index - 1]?.kind === "parenthetical" && cues[index - 1] === actor) return -1
    while (blocks[index]?.kind === "parenthetical" && cues[index] === actor) index++
    return blocks[index]?.kind === "dialogue" && cues[index] === actor ? index : -1
  }
  if (index === pair.mid) return pair.right
  if (index !== pair.start) return -1
  while (index < pair.left && blocks[index].kind !== "dialogue") index++
  return index
}

// Imported directions can have an explicit speaker. When the writer
// reassigns the following words, keep those directions with their cue.
export function recastLine(blocks: Block[], id: string, speaker: string) {
  const index = blocks.findIndex((b) => b.id === id)
  if (index < 0 || blocks[index].speaker === speaker) return blocks
  const next = blocks.slice()
  const previous = blocks[index].speaker
  next[index] = { ...blocks[index], speaker }
  for (let i = index - 1; i >= 0 && blocks[i].kind === "parenthetical"; i--) {
    if (!blocks[i].speaker) continue
    if (blocks[i].speaker !== previous) break
    next[i] = { ...blocks[i], speaker }
  }
  return next
}

// A dual column has a single visible cue, even with several paragraphs.
// Editing that cue must not detach either anchor or relabel the other column.
export function withExtension(
  blocks: Block[],
  pair: DualPair | undefined,
  index: number,
  cueExtension?: string,
) {
  const from = pair ? (index < pair.mid ? pair.start : pair.mid) : index
  const to = pair ? (index < pair.mid ? pair.mid : pair.end) : index + 1
  return blocks.map((b, i) => (i >= from && i < to && b.kind === "dialogue" ? { ...b, cueExtension } : b))
}

export function pairChange(layout: DualLayout, index: number) {
  const current = layout.paired[index]
  if (current) return { at: current.right, label: "dualSplit" as const }
  if (layout.paused(index)) return { at: index, label: "dualClear" as const }
  const choice = layout.available[index]
  if (choice) return { at: choice.right, partner: choice.left, label: "dualPair" as const }
}

export function nextPair(layout: DualLayout, index: number) {
  const n = layout.available.length
  for (let by = 1; by <= n; by++) {
    const candidate = layout.available[(index + by) % n]
    if (candidate && !layout.paused(candidate.start)) return candidate.start
  }
  return -1
}

// Break only between complete speeches when windowing a long script. A long
// paired column can itself use the standard single-column window.
export function rowBounds(length: number, paired: DualLayout["paired"] | undefined, size: number) {
  const bounds = [0]
  for (let i = 0; i < length;) {
    const next = Math.min(i + size, length)
    const pair = paired?.[next - 1]
    i = pair ? Math.max(next, pair.end) : next
    bounds.push(i)
  }
  return bounds
}
