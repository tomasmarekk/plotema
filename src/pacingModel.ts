import type { PathStop } from "./scriptPathModel"
import type { Track, Column } from "./storylineBoard"

export type Scale = "visits" | "words" | "durationMs"
type Size = Record<Scale, number> & { estimated: boolean }
export type Pacing = {
  total: Size
  scenes: Size[]
  tracks: (Size & { scenes: number; beats: number })[]
  sequence: number[]
  stop: PathStop | null
}

export function pacingAxis(report: Pacing, scale: Scale) {
  return visitAxis(
    report.sequence,
    scale,
    report.total[scale],
    (at) => report.scenes[report.sequence[at]][scale],
  )
}

export function visitAxis(sequence: number[], scale: Scale, extent: number, weight: (at: number) => number) {
  const starts = [0]
  const occurrence = new Uint32Array(sequence.length)
  const counts = new Map<number, number>()
  const uniform = !extent || scale === "visits"
  for (const [at, i] of sequence.entries()) {
    occurrence[at] = (counts.get(i) ?? 0) + 1
    counts.set(i, occurrence[at])
    starts.push(starts[at] + (uniform ? 1 : weight(at)))
  }
  const length = sequence.length
  const width = starts[length] || 1
  const ratio = (at: number) => starts[at] / width
  function locate(x: number) {
    if (!length) return -1
    if (x <= 0) return 0
    if (x >= 1) return length - 1
    let lo = 0,
      hi = length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (starts[mid + 1] <= x * width) lo = mid + 1
      else hi = mid
    }
    return Math.min(length - 1, lo)
  }
  return { ratio, locate, occurrence, scale, starts, width, extent }
}
export type Axis = ReturnType<typeof pacingAxis>

export type Gap = {
  start: number
  end: number
  value: number
  kind: "pcOpening" | "pcClosing" | "pcBetween" | "pcAbsent"
}

// Generate one classification per scene. A loop may revisit the same
// scene thousands of times. Beat count and lookup stay independent of it.
export function classify(track: Track, columns: Column[]) {
  const cells = new Uint8Array(columns.length)
  for (const { scene, index } of columns) {
    const link = track.appearances.get(scene.id)
    if (link) cells[index] = link.beats.length ? 2 : 1
  }
  return cells
}

// Playback knows which exit was selected only for visits with a verified
// successor. An explicit scene assignment still covers the final visit.
export function atVisit(track: Track, id: string, choice?: string) {
  const link = track.appearances.get(id)
  if (!link || choice === undefined) return link
  const beats = link.beats.filter(({ beat }) => beat.anchor?.kind !== "choice" || beat.anchor.id === choice)
  return beats.length || link.direct ? { ...link, beats } : undefined
}

export function coverage(track: Track, columns: Column[], sequence: number[], choices?: string[]) {
  const cells = classify(track, columns)
  if (!choices) return cells
  const exits = new Set<string>()
  for (const { scene, index } of columns) {
    const link = track.appearances.get(scene.id)
    if (!link) continue
    let always = false
    for (const { beat } of link.beats) {
      if (beat.anchor?.kind === "choice") exits.add(beat.anchor.id)
      else always = true
    }
    cells[index] = always ? 2 : link.direct ? 1 : 0
  }
  if (!exits.size) return cells
  return (at: number) => (at + 1 < sequence.length && exits.has(choices[at]) ? 2 : cells[sequence[at]])
}
type Coverage = ReturnType<typeof coverage>
export function cellAt(sequence: number[], cells: Coverage, at: number) {
  return typeof cells === "function" ? cells(at) : cells[sequence[at]]
}

export function threadGaps(axis: Axis, sequence: number[], cells: Coverage) {
  const gaps: Gap[] = []
  let start = 0
  for (let i = 0; i <= sequence.length; i++) {
    if (i < sequence.length && !cellAt(sequence, cells, i)) continue
    if (i > start) {
      const end = i === sequence.length
      const kind = start === 0 ? (end ? "pcAbsent" : "pcOpening") : end ? "pcClosing" : "pcBetween"
      gaps.push({ start, end: i, kind, value: axis.extent ? axis.starts[i] - axis.starts[start] : 0 })
    }
    start = i + 1
  }
  return gaps.sort((a, b) => b.value - a.value || a.start - b.start)
}

// Rasterize to a bounded number of columns before drawing SVG paths.
// Every linked visit gets a mark, even for an empty scene with no duration.
export const resolution = 1600
export function laneMarks(axis: Axis, sequence: number[], cells: Coverage) {
  const marks = new Uint8Array(resolution)
  const beats = new Uint8Array(resolution)
  for (let i = 0; i < sequence.length; i++) {
    const kind = cellAt(sequence, cells, i)
    if (!kind) continue
    const a = Math.min(resolution - 1, Math.floor(axis.ratio(i) * resolution))
    const b = Math.min(resolution, Math.max(a + 1, Math.ceil(axis.ratio(i + 1) * resolution)))
    marks.fill(1, a, b - a > 12 ? b - 3 : b)
    if (kind === 2) beats[Math.floor((a + b - 1) / 2)] = 1
  }
  let bars = "",
    ticks = ""
  for (let x = 0; x < resolution; x++) {
    if (marks[x] && !marks[x - 1]) bars += "M" + x + " 10H"
    if (marks[x] && !marks[x + 1]) bars += x + 1
    if (beats[x]) ticks += "M" + x + " 0V20"
  }
  return { bars, ticks }
}
