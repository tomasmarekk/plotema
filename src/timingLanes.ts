import type { Character, Scene, Timing } from "./model.ts"
import type { TimingCue, TimingPlan } from "./timing.ts"

type Piece = { index: number; cue: TimingCue }
type Lane = {
  actor?: Character
  kind: "action" | "dialogue"
  rows: Piece[][]
  count: number
}
export type Track = { lane: Lane; pieces: Piece[]; level: number }
type Tail = { row: number; end: number }

// Per-speaker overlap is real, including overlaps between two very long cues.
// Keep the earliest available row at the root of a min heap. Cues arrive in
// start order, so only a new row has to sift up and a reused one sifts down.
function allocate(heap: Tail[], cue: TimingCue) {
  const less = (a: Tail, b: Tail) => a.end < b.end || (a.end === b.end && a.row < b.row)
  if (!heap.length || heap[0].end > cue.startMs) {
    const next = { row: heap.length, end: cue.endMs }
    let i = heap.length
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2)
      if (!less(next, heap[parent])) break
      heap[i] = heap[parent]
      i = parent
    }
    heap[i] = next
    return next.row
  }
  const next = { row: heap[0].row, end: cue.endMs }
  let i = 0
  while (2 * i + 1 < heap.length) {
    let child = 2 * i + 1
    if (heap[child + 1] && less(heap[child + 1], heap[child])) child++
    if (!less(heap[child], next)) break
    heap[i] = heap[child]
    i = child
  }
  heap[i] = next
  return next.row
}

export function arrangeTracks(scene: Scene, characters: Character[], plan: TimingPlan) {
  const actors = new Map(characters.map((c) => [c.id, c]))
  const lanes = new Map<string, Lane & { heap: Tail[] }>()
  const indices = new Map<string, number>()
  for (const [index, cue] of plan.cues.entries()) {
    const b = scene.blocks[index]
    const actor = b.kind === "dialogue" || b.kind === "parenthetical" ? actors.get(b.speaker) : undefined
    const kind = actor || b.kind === "dialogue" ? "dialogue" : "action"
    const key = actor ? "actor/" + actor.id : kind
    let lane = lanes.get(key)
    if (!lane) {
      lane = { actor, kind, rows: [], count: 0, heap: [] }
      lanes.set(key, lane)
    }
    const row = allocate(lane.heap, cue)
    ;(lane.rows[row] ??= []).push({ index, cue })
    lane.count++
    indices.set(cue.lineId, index)
  }
  const tracks: Track[] = []
  const rowOf: number[] = []
  const ordered = Array.from(lanes.values()).sort(
    (a, b) => Number(a.kind === "dialogue") - Number(b.kind === "dialogue"),
  )
  for (const lane of ordered) {
    lane.rows.forEach((pieces, level) => {
      for (const piece of pieces) rowOf[piece.index] = tracks.length
      tracks.push({ lane, pieces, level })
    })
  }
  return { tracks, rowOf, indices, count: lanes.size }
}

// Each row contains non-overlapping intervals, so both starts and ends are sorted.
function firstAfter(pieces: Piece[], time: number) {
  let lo = 0,
    hi = pieces.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (pieces[mid].cue.endMs <= time) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function closest(track: Track, time: number) {
  const pieces = track.pieces
  const i = firstAfter(pieces, time)
  if (i === pieces.length || (i && pieces[i].cue.startMs - time > time - pieces[i - 1].cue.endMs))
    return pieces[i - 1].index
  return pieces[i].index
}

export function windowPieces(track: Track, left: number, width: number, pxPerMs: number, selected: number) {
  const visible: Piece[] = []
  let lastPixel = -Infinity
  const from = firstAfter(track.pieces, left / pxPerMs)
  for (let i = from; i < track.pieces.length; i++) {
    const piece = track.pieces[i]
    const pixel = Math.floor(piece.cue.startMs * pxPerMs - left)
    if (pixel >= width) break
    // A fitted book-length scene can have thousands of subpixel cues.
    // Always retain the selected one, even when it shares a pixel.
    if (pixel === lastPixel && piece.index !== selected && piece.cue.endMs * pxPerMs - left < pixel + 1)
      continue
    visible.push(piece)
    lastPixel = pixel
  }
  return visible
}

export function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n))
}

export type EditPart = "gapMs" | "durationMs"

export function patchAt(
  cues: TimingCue[],
  index: number,
  part: EditPart,
  deltaMs: number,
): Partial<Timing> | undefined {
  const current = cues[index]
  const delta = Math.round(deltaMs)
  if (!current || !Number.isFinite(delta) || !delta) return
  if (part === "durationMs") {
    const old = current.endMs - current.startMs
    const durationMs = clamp(old + delta, 100, 3_600_000)
    if (durationMs !== old) return { durationMs }
  } else {
    const previous = cues[index - 1]
    const old = current.startMs - (previous?.endMs ?? 0)
    const minimum = previous ? Math.max(-3_600_000, previous.startMs - previous.endMs) : 0
    const gapMs = clamp(old + delta, minimum, 3_600_000)
    if (gapMs !== old) return { gapMs }
  }
}

export function trackScale(width: number, durationMs: number, zoom: number | "fit" | "auto") {
  const fit = width / Math.max(1, durationMs)
  const min = Math.min(fit, 1)
  if (zoom === "fit") return min
  if (zoom === "auto") return clamp(fit, width < 500 ? 0.024 : 0.044, 1)
  return clamp(zoom, min, 1)
}

// Store times independently of the browser's maximum layout size. Only the
// native scroll thumb is compressed for very long sequences at high zoom.
export function trackExtent(width: number, durationMs: number, scale: number, extra = 0) {
  const range = Math.max(0, Math.round(durationMs * scale + extra - width))
  const nativeRange = Math.min(4_000_000, range)
  const ratio = range / (nativeRange || 1) || 1
  return { range, nativeRange, ratio }
}

function tickTime(time: number, ms: boolean, hours: boolean) {
  const pad = (n: number) => String(n).padStart(2, "0")
  const s = Math.floor(time / 1000)
  return (
    (hours ? Math.floor(s / 3600) + ":" : "") +
    pad(Math.floor(s / 60) % 60) +
    ":" +
    pad(s % 60) +
    (ms ? "." + String(time % 1000).padStart(3, "0") : "")
  )
}

const steps = [
  100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 900000, 1800000,
  3600000, 7200000, 18000000, 36000000, 72000000, 180000000, 360000000, 720000000, 1800000000, 3600000000,
  7200000000, 18000000000, 36000000000, 72000000000,
]
export function rulerTicks(left: number, width: number, scale: number, durationMs: number) {
  const hours = durationMs >= 3600000
  const step = steps.find((step) => step * scale >= (hours ? 112 : 80)) ?? steps.at(-1)!
  const minor = step / 5
  const result: { x: number; time: number; label: string }[] = []
  const to = Math.min(durationMs, (left + width) / scale)
  for (let time = Math.floor(left / scale / step) * step; time <= to; time += minor) {
    const x = time * scale - left
    if (x < -120) continue
    const label = time % step === 0 ? tickTime(time, step < 1000, hours) : ""
    result.push({ x, time, label })
  }
  return result
}
