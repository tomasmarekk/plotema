import type { MapPoint } from "./model.ts"

export type Frame = MapPoint & { width: number; height: number }
export function gridSquare(p: MapPoint) {
  return String.fromCharCode(65 + Math.min(7, Math.floor(p.x * 8))) + (Math.min(5, Math.floor(p.y * 6)) + 1)
}

export function fitDrawing(frame: Frame, aspect: number): Frame {
  const width = Math.min(frame.width - 60, (frame.height - 60) * aspect),
    height = width / aspect
  return { x: frame.x + (frame.width - width) / 2, y: frame.y + (frame.height - height) / 2, width, height }
}

export function projectPoint(frame: Frame, p: MapPoint): MapPoint {
  return { x: frame.x + p.x * frame.width, y: frame.y + p.y * frame.height }
}

const overlaps = (a: MapPoint, b: MapPoint) => Math.abs(a.x - b.x) < 38.01 && Math.abs(a.y - b.y) < 28.01

// First reserve a separate fallback cell for every label, even in a cluster
// with hundreds of coincident pins. Then put each badge back at its actual
// coordinate wherever possible. Leaders keep displaced badges unambiguous.
export function arrangeLabels(points: MapPoint[], frame: Frame): MapPoint[] {
  if (!points.length) return []
  const cols = Math.floor(frame.width / 40),
    rows = Math.floor(frame.height / 30)
  if (points.length > cols * rows) throw { code: "lpBig" }
  const targets = points.map((p) => ({
    x: Math.min(frame.x + frame.width - 19, Math.max(frame.x + 19, p.x)),
    y: Math.min(frame.y + frame.height - 14, Math.max(frame.y + 14, p.y)),
  }))
  if (!targets.some((at, i) => targets.some((other, j) => j < i && overlaps(at, other)))) return targets
  const cells = Array.from({ length: cols * rows }, (_, i) => ({
    x: frame.x + (((i % cols) + 0.5) * frame.width) / cols,
    y: frame.y + ((Math.floor(i / cols) + 0.5) * frame.height) / rows,
  }))
  const assigned = points.map((p) => {
    let best = 0,
      dist = Infinity
    for (let i = 0; i < cells.length; i++) {
      const d = (p.x - cells[i].x) ** 2 + (p.y - cells[i].y) ** 2
      if (d < dist) {
        best = i
        dist = d
      }
    }
    return cells.splice(best, 1)[0]
  })
  for (let i = 0; i < points.length; i++) {
    const at = targets[i]
    if (!assigned.some((other, j) => j !== i && overlaps(at, other))) assigned[i] = at
  }
  return assigned
}
