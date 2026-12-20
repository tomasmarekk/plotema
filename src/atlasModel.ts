import type { Floor, MapMark, MapPoint, Project, Scene } from "./model.ts"
import type { Key } from "./i18n"

export const markTypes = { spot: "atSpot", path: "atPath", zone: "atZone" } as const
export type Shape = MapMark["kind"]
export const minimum = { spot: 1, path: 2, zone: 3 }
export const paints = ["#74d9bd", "#8db4ff", "#f5ba74", "#f78993", "#c3a2f5", "#e7d57c", "#97cf81", "#91dbee"]
export const ink = { spot: paints[2], path: paints[0], zone: paints[1] }
export const sameFloor = (a?: string, b?: string) => (a || "") === (b || "")
const size = (s: string) => new TextEncoder().encode(s).length
const valid = (s: string) => !!s.trim() && size(s.trim()) <= 256 && !/[\p{Cc}\u2028\u2029]/u.test(s.trim())
export function floorProblem(project: Project, row: Floor): Key | undefined {
  const others = (project.floors ?? []).filter((f) => f.id !== row.id)
  const local = others.filter((f) => f.locationId === row.locationId)
  const norm = (v: string) => v.trim().normalize("NFC").toLowerCase()
  if (!valid(row.name)) return "atNameHint"
  if (local.some((f) => norm(f.name) === norm(row.name))) return "atNameUsed"
  if (others.length >= 2000 || local.length >= 64) return "atLimit"
}
export function withoutFloor(p: Project, id: string): Project {
  if (!id || !p.floors?.some((f) => f.id === id)) return p
  return {
    ...p,
    floors: p.floors.filter((f) => f.id !== id),
    scenes: p.scenes.map((s) => (s.floorId === id ? { ...s, floorId: undefined, pin: undefined } : s)),
    mapMarks: p.mapMarks?.map((m) => (m.floorId === id ? { ...m, floorId: undefined } : m)),
  }
}
export function pointValid(p: MapPoint) {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
}
const same = (a: MapPoint, b: MapPoint) => a.x === b.x && a.y === b.y
export function snapped(point: MapPoint): MapPoint {
  return { x: Math.round(point.x * 32) / 32, y: Math.round(point.y * 18) / 18 }
}
export function positionVertex(
  vertices: MapPoint[],
  index: number,
  point: MapPoint,
  all = false,
): MapPoint[] {
  if (!vertices[index] || !pointValid(point)) return vertices
  if (!all) return vertices.map((v, i) => (i === index ? point : v))
  function offset(k: "x" | "y") {
    const values = vertices.map((v) => v[k])
    return clamp(point[k] - vertices[index][k], -Math.min(...values), 1 - Math.max(...values))
  }
  const dx = offset("x"),
    dy = offset("y")
  return vertices.map((v) => ({ x: clamp(v.x + dx, 0, 1), y: clamp(v.y + dy, 0, 1) }))
}
export function geometryValid(kind: Shape, points: MapPoint[]) {
  if (points.length < minimum[kind] || points.length > (kind === "spot" ? 1 : 128)) return false
  if (points.some((p, i) => !pointValid(p) || (i > 0 && same(p, points[i - 1])))) return false
  return (
    kind !== "zone" ||
    (!same(points[0], points[points.length - 1]) && new Set(points.map((p) => p.x + "/" + p.y)).size >= 3)
  )
}
export function markProblem(project: Project, mark: MapMark): Key | undefined {
  if (!valid(mark.label)) return "atNameHint"
  if (size(mark.notes) > 4096 || /\p{Cc}/u.test(mark.notes.replace(/[\t\n\r]/g, ""))) return "atNotesHint"
  if (!geometryValid(mark.kind, mark.points)) return "atInvalid"
  const rows = project.mapMarks ?? []
  const current = rows.find((m) => m.id === mark.id)
  if (!current && rows.length >= 20000) return "atLimit"
  if (rows.reduce((n, m) => n + (m === current ? 0 : m.points.length), mark.points.length) > 100000)
    return "atLimit"
}
export function storeMark(project: Project, mark: MapMark): Project {
  const rows = project.mapMarks ?? []
  if (markProblem(project, mark)) return project
  return {
    ...project,
    mapMarks: rows.some((m) => m.id === mark.id)
      ? rows.map((m) => (m.id === mark.id ? { ...mark, label: mark.label.trim() } : m))
      : [...rows, { ...mark, label: mark.label.trim() }],
  }
}
export function movePin(
  project: Project,
  sceneId: string,
  locationId: string,
  floorId: string | undefined,
  pin?: MapPoint,
): Project {
  if (
    !project.scenes.some((s) => s.id === sceneId) ||
    (pin && !pointValid(pin)) ||
    !project.locations?.some((l) => l.id === locationId) ||
    (floorId && !project.floors?.some((f) => f.id === floorId && f.locationId === locationId))
  )
    return project
  return {
    ...project,
    scenes: project.scenes.map((s) =>
      s.id === sceneId ? { ...s, locationId, floorId: floorId || undefined, pin } : s,
    ),
  }
}
export function anchor(m: Pick<MapMark, "kind" | "points">): MapPoint {
  if (m.kind !== "zone") return m.points[0]
  const mid = (values: number[]) => (Math.min(...values) + Math.max(...values)) / 2
  return { x: mid(m.points.map((p) => p.x)), y: mid(m.points.map((p) => p.y)) }
}

export type Size = { width: number; height: number }
export type Camera = MapPoint & { zoom: number }
export const home: Camera = { x: 0, y: 0, zoom: 1 }
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(x, hi))
export function plane(view: Size, aspect: number): Size {
  const width = Math.max(1, Math.min(view.width - 56, (view.height - 66) * aspect))
  return { width, height: width / aspect }
}
export function bound(view: Size, fit: Size, camera: Camera): Camera {
  const zoom = clamp(camera.zoom, 1, 16)
  const x = Math.max(0, (fit.width * zoom - view.width) / 2 + 28)
  const y = Math.max(0, (fit.height * zoom - view.height) / 2 + 33)
  return { zoom, x: clamp(camera.x, -x, x), y: clamp(camera.y, -y, y) }
}
export function magnify(
  view: Size,
  fit: Size,
  cam: Camera,
  factor: number,
  pivot: MapPoint = { x: 0, y: 0 },
): Camera {
  const zoom = clamp(cam.zoom * factor, 1, 16),
    k = zoom / cam.zoom
  return bound(view, fit, { zoom, x: pivot.x + (cam.x - pivot.x) * k, y: pivot.y + (cam.y - pivot.y) * k })
}
export function frame(view: Size, fit: Size, camera: Camera) {
  const c = bound(view, fit, camera),
    width = fit.width * c.zoom,
    height = fit.height * c.zoom
  return { left: (view.width - width) / 2 + c.x, top: (view.height - height) / 2 + c.y, width, height }
}
export function pointIn(rect: Size & { left: number; top: number }, x: number, y: number): MapPoint {
  return { x: clamp((x - rect.left) / rect.width, 0, 1), y: clamp((y - rect.top) / rect.height, 0, 1) }
}
export function connections(scenes: Scene[], locationId: string, floorId: string) {
  const index = new Map(scenes.map((s, i) => [s.id, { scene: s, ordinal: i }]))
  const local = (s: Scene) => s.locationId === locationId && sameFloor(s.floorId, floorId)
  return scenes.flatMap((source, i) =>
    source.choices.flatMap((choice) => {
      const destination = index.get(choice.target)
      if (!destination) return []
      const target = destination.scene
      if (!local(source) && !local(target)) return []
      const outside = !local(source) || !local(target)
      const conditional = !!(
        ("conditional" in choice && choice.conditional) ||
        choice.condition ||
        choice.logic?.tests.length ||
        choice.once ||
        choice.prior?.tests.length
      )
      return [{ source, target, choice, from: i, to: destination.ordinal, outside, conditional }]
    }),
  )
}
