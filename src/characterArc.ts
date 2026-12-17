import { sceneLabel, type Project, type ArcPoint, type CharacterArc, type Scene } from "./model.ts"
import type { Key, Translate } from "./i18n"
import { castCell } from "./castModel.ts"

export type Arrival = { value: number; path: string[]; fromSceneId?: string }
export type Arrivals = { states: Arrival[]; truncated: boolean }
export type ArcScene = Pick<Scene, "id" | "title" | "productionNumber" | "omitted"> & { heading?: string }
export type ArcSource = Pick<Project, "characters" | "characterArcs"> & {
  scenes: ArcScene[]
  storylines?: Pick<NonNullable<Project["storylines"]>[number], "id" | "title" | "color">[]
  arcCount?: number
  pointCount?: number
}
export type ArcVisit<S extends ArcScene = Scene> = {
  scene: S
  index: number
  step: number
  visit: number
  before: number
  after: number
  point?: ArcPoint
  source?: ArcPoint
  mismatch: boolean
}
export type ArcSequence<S extends ArcScene = Scene> = {
  rows: ArcVisit<S>[]
  outside: ArcPoint[]
  changes: number[]
  issues: number[]
}
export const level = (n: number) => (n > 0 ? "+" + n : String(n))
export const sceneName = (s: ArcScene, i: number) => sceneLabel(s, i) + " · " + s.title
export function arcSequence<S extends ArcScene>(
  project: { scenes: S[] },
  arc: CharacterArc,
  visits?: string[],
  omitted = false,
): ArcSequence<S> {
  const scenes = new Map(project.scenes.map((scene, index) => [scene.id, { scene, index }]))
  const placed = new Map(arc.points.filter((p) => p.sceneId).map((p) => [p.sceneId, p]))
  const seen = new Map<string, number>()
  const rows: ArcVisit<S>[] = [],
    changes: number[] = [],
    issues: number[] = []
  let source: ArcPoint | undefined
  // Apply the authored exit value once per visit. The next entrance follows
  // the actual path, even if a loop revisits an earlier script page.
  for (const id of visits ?? project.scenes.map((s) => s.id)) {
    const item = scenes.get(id)
    if (!item || (!visits && !omitted && item.scene.omitted)) continue
    const point = placed.get(id),
      step = rows.length
    const before = source?.value ?? arc.initial,
      after = point?.value ?? before
    const mismatch = point?.expected !== undefined && point.expected !== before
    if (point) changes.push(step)
    if (mismatch) issues.push(step)
    const visit = (seen.get(id) ?? 0) + 1
    seen.set(id, visit)
    rows.push({ ...item, step, visit, before, after, source, point, mismatch })
    if (point) source = point
  }
  return { rows, changes, issues, outside: arc.points.filter((p) => !p.sceneId || !seen.has(p.sceneId)) }
}

const encoder = new TextEncoder()
const fits = (s: string, n: number) =>
  s.length <= n &&
  !/[\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(s) &&
  encoder.encode(s).length <= n
const label = (s: string, n: number) => fits(s, n) && !/[\r\n\t\u2028\u2029]/u.test(s)
const valid = (n: number) => Number.isInteger(n) && n >= -5 && n <= 5
export function arcIssue(project: ArcSource, a: CharacterArc, p?: ArcPoint): Key | undefined {
  const list = project.characterArcs ?? []
  const title = (p ?? a).title
  if (!title.trim() || !label(title, 512)) return "caValidation"
  if (!p) {
    if ((project.arcCount ?? list.length) >= 2000 && !list.some((row) => row.id === a.id)) return "caFull"
    if (!fits(a.description, 16384) || !label(a.low, 128) || !label(a.high, 128) || !valid(a.initial))
      return "caValidation"
    if (
      !project.characters.some((c) => c.id === a.characterId) ||
      (a.storylineId && !project.storylines?.some((s) => s.id === a.storylineId))
    )
      return "conflict"
    return
  }
  if (
    !a.points.some((v) => v.id === p.id) &&
    (a.points.length >= 10000 ||
      (project.pointCount ?? list.reduce((total, row) => total + row.points.length, 0)) >= 50000)
  )
    return "caFull"
  if (
    ![p.motivation, p.action, p.outcome].every((s) => fits(s, 4096)) ||
    !valid(p.value) ||
    (p.expected !== undefined && !valid(p.expected))
  )
    return "caValidation"
  if (p.sceneId && !project.scenes.some((s) => s.id === p.sceneId)) return "conflict"
  if (p.sceneId && a.points.some((v) => v.id !== p.id && v.sceneId === p.sceneId)) return "caConflict"
}

function put<T extends { id: string }>(list: T[], item: T) {
  return list.some((v) => v.id === item.id) ? list.map((v) => (v.id === item.id ? item : v)) : [...list, item]
}
export function updateArc(project: Project, a: CharacterArc, point?: ArcPoint) {
  const next = point ? { ...a, points: put(a.points, point) } : a
  return { ...project, characterArcs: put(project.characterArcs ?? [], next) }
}
export function deleteArc(project: Project, a: CharacterArc, point?: ArcPoint) {
  if (point) return updateArc(project, { ...a, points: a.points.filter((p) => p.id !== point.id) })
  const rows = project.characterArcs?.filter((v) => v.id !== a.id)
  return { ...project, characterArcs: rows?.length ? rows : undefined }
}
export function arcChanges(a: Project, b: Project, t: Translate) {
  const rows: { key: Key; name: string }[] = []
  const names = new Map([...a.characters, ...b.characters].map((c) => [c.id, c.name]))
  const old = new Map(a.characterArcs?.map((v) => [v.id, v]))
  function record(arc: CharacterArc, key: Key, detail?: string) {
    rows.push({
      key,
      name: [t("castArc"), names.get(arc.characterId), arc.title, detail].filter(Boolean).join(" · "),
    })
  }
  for (const arc of b.characterArcs ?? []) {
    const from = old.get(arc.id)
    old.delete(arc.id)
    if (!from) {
      record(arc, "added")
      continue
    }
    if (from === arc) continue
    if (
      (["title", "description", "initial", "characterId", "storylineId", "low", "high"] as const).some(
        (k) => from[k] !== arc[k],
      )
    )
      record(arc, "edited")
    const points = new Map(from.points.map((p) => [p.id, p]))
    for (const point of arc.points) {
      const prior = points.get(point.id)
      points.delete(point.id)
      if (!prior) record(arc, "added", point.title)
      else if (
        (["title", "sceneId", "value", "expected", "action", "outcome", "motivation"] as const).some(
          (k) => prior[k] !== point[k],
        )
      )
        record(
          arc,
          "edited",
          point.title +
            (prior.value === point.value ? "" : " · " + level(prior.value) + " → " + level(point.value)),
        )
    }
    for (const p of points.values()) record(arc, "removed", p.title)
  }
  for (const arc of old.values()) record(arc, "removed")
  return rows
}

export function arcCsvWriter() {
  const data: string[] = []
  let bytes = 3 // UTF-8 BOM
  function write(fields: (string | number | undefined)[]) {
    const row = fields.map((c) => (typeof c === "number" ? String(c) : castCell(c ?? ""))).join(",") + "\r\n"
    // A playable loop can repeat a long point thousands of times.
    bytes += encoder.encode(row).length
    if (bytes > 32 * 1024 * 1024) throw { code: "cpLimit" }
    data.push(row)
  }
  return { data, write }
}

// Keep levels numeric for spreadsheet tools. Quote and protect every
// user-controlled string, including names and single-line identifiers.
export function arcCsv(
  project: Project,
  arc: CharacterArc,
  trace: ArcSequence,
  sequence: string,
  t: Translate,
) {
  const sceneMap = new Map(project.scenes.map((s, i) => [s.id, { scene: s, index: i }]))
  const character = project.characters.find((c) => c.id === arc.characterId)
  const name = project.storylines?.find((s) => s.id === arc.storylineId)?.title
  const headers = [
    "Arc ID",
    t("caName"),
    "Character ID",
    t("character"),
    t("arcOne"),
    t("caOrder"),
    t("caLow"),
    t("caHigh"),
    t("caStart"),
    t("qaStep"),
    "Scene ID",
    t("scene"),
    "Point ID",
    t("relTurn"),
    t("caArrival"),
    t("caExpected"),
    t("caAfter"),
    t("caMismatch"),
    t("caWhy"),
    t("caDoes"),
    t("caResult"),
    "Storyline ID",
    t("caPurpose"),
  ]
  const base = [
    arc.id,
    arc.title,
    arc.characterId,
    character?.name,
    name,
    sequence,
    arc.low,
    arc.high,
    arc.initial,
  ]
  const { data, write } = arcCsvWriter()
  write(headers)
  function append(p?: ArcPoint, v?: ArcVisit) {
    const ref = v ?? (p?.sceneId ? sceneMap.get(p.sceneId) : undefined)
    write([
      ...base,
      v ? v.step + 1 : p ? t("caOff") : "",
      ref?.scene.id,
      ref ? sceneName(ref.scene, ref.index) : p ? t("relUnplaced") : "",
      p?.id,
      p?.title,
      v?.before,
      p?.expected,
      v?.after ?? p?.value,
      v?.mismatch ? t("caMismatch") : "",
      p?.motivation,
      p?.action,
      p?.outcome,
      arc.storylineId,
      data.length === 1 ? arc.description : "",
    ])
  }
  for (const v of trace.rows) append(v.point, v)
  for (const p of trace.outside) append(p)
  if (!trace.rows.length && !trace.outside.length) append()
  return "\ufeff" + data.join("")
}
