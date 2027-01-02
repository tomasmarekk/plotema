import type { Block } from "./project.js"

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

// The visible cue belongs to the first spoken paragraph, even when a
// direction comes first. Keep the whole range for edits and selection.
// end is exclusive. An uncast line must always have its own speaker picker.
export type SpeechRange = { start: number; end: number; first: number; count: number }

function speechRanges(
  blocks: readonly Block[],
  cues: (string | undefined)[],
  extensions: (string | undefined)[],
) {
  const ranges = new Array<SpeechRange | undefined>(blocks.length)
  let i = 0
  while (i < blocks.length) {
    const start = i
    const speaker = cues[i]
    if (speaker === undefined) {
      i++
      continue
    }
    let first = -1,
      count = 0
    do {
      if (blocks[i].kind === "dialogue") {
        if (first < 0) first = i
        count++
      }
      i++
    } while (
      i < blocks.length &&
      !blocks[i].pageBreakBefore &&
      cues[i] === speaker &&
      extensions[i] === extensions[start] &&
      (speaker || !count)
    )
    if (first >= 0) ranges.fill({ start, end: i, first, count }, start, i)
  }
  return ranges
}

export function recastSpeech(blocks: Block[], range: SpeechRange, speaker: string) {
  const prior = blocks[range.first].speaker
  if (prior === speaker) return blocks
  const next = blocks.slice()
  for (let i = range.start; i < range.end; i++) {
    const b = blocks[i]
    // An implicit direction follows whichever dialogue comes next.
    if (b.kind === "dialogue" || b.speaker === prior) next[i] = { ...b, speaker }
  }
  return next
}

export function placeVoice(blocks: Block[], range: SpeechRange, cueExtension?: string) {
  if (blocks[range.first].cueExtension === cueExtension) return blocks
  const next = blocks.slice()
  for (let i = range.start; i < range.end; i++)
    if (blocks[i].kind === "dialogue") next[i] = { ...blocks[i], cueExtension }
  return next
}

export function dualLayout(blocks: readonly Block[]) {
  const cues = speechCues(blocks)
  const extensions = speechExtensions(blocks, cues)
  const speeches = speechRanges(blocks, cues, extensions)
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
  const cueAt = (index: number) => {
    const speech = speeches[index]
    return speech?.start === index ? speech.first : -1
  }
  return { paired, pairs, available, paused, cueAt, speeches }
}

export type DualLayout = ReturnType<typeof dualLayout>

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
