import type { Block, Emphasis } from "./model"

export const flags = { bold: 1, italic: 2, underline: 4 } as const
export type Format = keyof typeof flags | "clearFormatting"

export function bits(m: Emphasis) {
  return (m.bold ? flags.bold : 0) | (m.italic ? flags.italic : 0) | (m.underline ? flags.underline : 0)
}
export function sameEmphasis(a: readonly Emphasis[] = [], b: readonly Emphasis[] = []) {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((m, i) => m.start === b[i].start && m.end === b[i].end && bits(m) === bits(b[i])))
  )
}

function append(out: Emphasis[], start: number, end: number, style: number) {
  if (start >= end || !style) return
  const last = out.at(-1)
  if (last && last.end === start && bits(last) === style) {
    last.end = end
    return
  }
  const span: Emphasis = { start, end }
  if (style & flags.bold) span.bold = true
  if (style & flags.italic) span.italic = true
  if (style & flags.underline) span.underline = true
  out.push(span)
}

function firstAfter(marks: readonly Emphasis[], start: number) {
  let lo = 0,
    hi = marks.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (marks[mid].end <= start) lo = mid + 1
    else hi = mid
  }
  return lo
}

function copy(out: Emphasis[], marks: readonly Emphasis[], start: number, end: number, delta: number) {
  for (let i = firstAfter(marks, start); i < marks.length; i++) {
    const mark = marks[i]
    if (mark.start >= end) break
    if (mark.end > start)
      append(out, Math.max(start, mark.start) + delta, Math.min(end, mark.end) + delta, bits(mark))
  }
}

export function clip(marks: readonly Emphasis[] | undefined, start: number, end: number) {
  const out: Emphasis[] = []
  if (marks) copy(out, marks, start, end, -start)
  return out.length ? out : undefined
}

// A collapsed insertion inherits only styles shared on both sides. A writer
// can explicitly keep typing in a style by toggling it at the caret.
export function sharedStyle(marks: readonly Emphasis[] = [], start: number, end: number) {
  if (start === end) {
    start--
    end++
  }
  let common = 7
  for (let i = firstAfter(marks, start); i < marks.length; i++) {
    const mark = marks[i]
    if (mark.start > start) break
    common &= bits(mark)
    if (!common || mark.end >= end) return common
    start = mark.end
  }
  return 0
}

export function formatRange(marks: readonly Emphasis[] = [], start: number, end: number, key: Format) {
  const out: Emphasis[] = []
  const flag = key === "clearFormatting" ? 0 : flags[key]
  const remove = (sharedStyle(marks, start, end) & flag) !== 0
  copy(out, marks, 0, start, 0)
  let pos = start
  if (flag) {
    for (const mark of marks) {
      if (mark.start >= end) break
      if (mark.end <= start) continue
      if (!remove) append(out, pos, mark.start, flag)
      pos = Math.min(end, mark.end)
      append(out, Math.max(mark.start, start), pos, remove ? bits(mark) & ~flag : bits(mark) | flag)
    }
    if (!remove) append(out, pos, end, flag)
  }
  copy(out, marks, end, Infinity, 0)
  return out.length ? out : undefined
}

export function spliceMarks(
  marks: readonly Emphasis[] = [],
  start: number,
  end: number,
  length: number,
  style: number | readonly Emphasis[] = sharedStyle(marks, start, end),
) {
  const out: Emphasis[] = []
  copy(out, marks, 0, start, 0)
  if (typeof style === "number") append(out, start, start + length, style)
  else copy(out, style, 0, length, start)
  copy(out, marks, end, Infinity, start + length - end)
  return out.length ? out : undefined
}

export function boundary(text: string, pos: number) {
  return pos >= 0 && pos <= text.length && !(text.charCodeAt(pos) >= 0xdc00 && text.charCodeAt(pos) <= 0xdfff)
}

// The input selection before the change disambiguates edits in repeated
// words. Autocorrect, IME and edits outside the manuscript can replace a
// different range, so always verify it against the actual resulting text.
export function editSpan(
  before: string,
  after: string,
  caret?: number,
  selection?: readonly [number, number],
) {
  if (selection) {
    const [start, end] = selection
    const length = after.length - before.length + end - start
    if (
      length >= 0 &&
      (caret === undefined || start + length === caret) &&
      after.startsWith(before.slice(0, start)) &&
      after.endsWith(before.slice(end))
    )
      return { start, end, length }
  }
  let start = 0
  const limit = Math.min(before.length, after.length, caret ?? Infinity)
  while (start < limit && before[start] === after[start]) start++
  if (!boundary(before, start) || !boundary(after, start)) start--
  let end = before.length,
    tail = after.length
  while (end > start && tail > start && tail > (caret ?? 0) && before[end - 1] === after[tail - 1]) {
    end--
    tail--
  }
  if (!boundary(before, end) || !boundary(after, tail)) {
    end++
    tail++
  }
  return { start, end, length: tail - start }
}

export function reword(block: Pick<Block, "text" | "emphasis">, text: string) {
  if (!block.emphasis?.length || block.text === text) return { text }
  const { start, end, length } = editSpan(block.text, text)
  return { text, emphasis: spliceMarks(block.emphasis, start, end, length) }
}

export type TextEdit = [start: number, end: number, length: number, neighbor?: "left" | "right" | "both"]

// When two edits meet, the second may inherit fewer styles than the
// original run. Include the adjacent character only in the style check.
export function narrowedStyle(
  block: Pick<Block, "text" | "emphasis">, start: number, end: number, neighbor: TextEdit[3],
) {
  const left = neighbor === "left" || neighbor === "both"
  const right = neighbor === "right" || neighbor === "both"
  if ((!left && !right) || (left && !start) || (right && end === block.text.length)) return
  return sharedStyle(block.emphasis, start - Number(left), end + Number(right))
}

// Replay only verified offsets against the original revision. A damaged
// hint must never prevent recovery of the writer's actual text.
export function recoverWording(block: Block, text: string, edits?: TextEdit[]) {
  const marks = block.emphasis
  const fallback = () => reword(block, text)
  if (!marks?.length || block.text === text || !Array.isArray(edits) || !edits.length) return fallback()
  const out: Emphasis[] = []
  let from = 0, to = 0, inserted = false
  for (const edit of edits) {
    if (!Array.isArray(edit) || (edit.length !== 3 && edit.length !== 4)) return fallback()
    const [start, end, length, neighbor] = edit
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(length)) return fallback()
    const next = to + (start - from)
    if (
      start < from || end < start || length < 0 || (inserted && start === from && start === end) ||
      !boundary(block.text, start) || !boundary(block.text, end) ||
      !boundary(text, next) || !boundary(text, next + length) ||
      block.text.slice(from, start) !== text.slice(to, next) ||
      block.text.slice(start, end) === text.slice(next, next + length)
    ) return fallback()
    copy(out, marks, from, start, to - from)
    const style = length ? sharedStyle(marks, start, end) : 0
    if (edit.length === 4) {
      if (!length || start === end) return fallback()
      const narrowed = narrowedStyle(block, start, end, neighbor)
      if (narrowed === undefined || narrowed === style) return fallback()
      append(out, next, next + length, narrowed)
    } else if (length) append(out, next, next + length, style)
    from = end
    to = next + length
    inserted = start === end
  }
  if (block.text.slice(from) !== text.slice(to)) return fallback()
  copy(out, marks, from, block.text.length, to - from)
  return { text, emphasis: out.length ? out : undefined }
}

const mime = "application/x-plotema-emphasis"

export function copyEmphasis(clipboard: DataTransfer, block: Block, start: number, end: number) {
  const marks = clip(block.emphasis, start, end)
  if (!marks) return false
  const text = block.text.slice(start, end)
  clipboard.setData("text/plain", text)
  clipboard.setData(mime, JSON.stringify({ text, marks }))
  return true
}

export function readEmphasis(clipboard: DataTransfer) {
  try {
    const raw = clipboard.getData(mime)
    if (!raw || raw.length > 8 * 1024 * 1024) return
    const { text, marks } = JSON.parse(raw)
    if (
      typeof text !== "string" ||
      !text ||
      text.includes("\r") ||
      text.includes("\0") ||
      text !== clipboard.getData("text/plain").replace(/\r\n?/g, "\n") ||
      !Array.isArray(marks)
    )
      return
    const clean: Emphasis[] = []
    let cursor = 0
    for (const mark of marks) {
      const { start, end } = mark
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < cursor ||
        end <= start ||
        !boundary(text, start) ||
        !boundary(text, end)
      )
        return
      if (Object.keys(flags).some((key) => key in mark && typeof mark[key] !== "boolean") || !bits(mark))
        return
      append(clean, start, end, bits(mark))
      cursor = end
    }
    if (clean.length) return { text, marks: clean }
  } catch {
    // Let the browser paste plain text from other applications.
  }
}
