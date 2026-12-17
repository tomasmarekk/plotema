import { routeChoices } from "./issueRoutes.ts"
import { sceneStart } from "./outline.ts"
import { fold } from "./navigation.ts"
import { arcCsvWriter, level, sceneName } from "./characterArc.ts"
import type { Analysis, Project, CharacterArc, ArcPoint, Character, Scene } from "./model"
import type { ScriptPath } from "./scriptPathModel"
import type { Translate } from "./i18n"

export type ReviewReport = {
  complete: boolean
  results: {
    arcId: string
    complete: boolean
    points: { pointId: string; arrivals: Record<string, number> }[]
  }[]
  routes: Analysis["routes"]
}
export const reviewOrder = [
  "caMismatch",
  "arVaries",
  "cxPartial",
  "tcvMissing",
  "relUnplaced",
  "arStable",
] as const
type Finding = (typeof reviewOrder)[number]
type Arrival = { score: number; slot: number }
export type ReviewRow = {
  key: string
  arc: CharacterArc
  point: ArcPoint
  person: Character
  scene?: Scene
  index: number
  arrivals: Arrival[]
  status: Finding
  complete: boolean
}

function classify(point: ArcPoint, arrivals: Arrival[], complete: boolean): Finding {
  if (!point.sceneId) return "relUnplaced"
  if (point.expected !== undefined && arrivals.some((a) => a.score !== point.expected)) return "caMismatch"
  if (arrivals.length > 1) return "arVaries"
  if (!complete) return "cxPartial"
  return arrivals.length ? "arStable" : "tcvMissing"
}

export function reviewRows(p: Project, report: ReviewReport) {
  const scenes = new Map(p.scenes.map((s, i) => [s.id, i]))
  const cast = new Map(p.characters.map((c) => [c.id, c]))
  const arcs = new Map(p.characterArcs?.map((a) => [a.id, a]))
  const rows: ReviewRow[] = []
  for (const result of report.results) {
    const arc = arcs.get(result.arcId)!
    const person = cast.get(arc.characterId)!
    const points = new Map(arc.points.map((pt) => [pt.id, pt]))
    for (const observation of result.points) {
      const point = points.get(observation.pointId)!
      const index = scenes.get(point.sceneId ?? "") ?? -1
      const arrivals = Object.entries(observation.arrivals).map(([value, slot]) => ({
        score: Number(value),
        slot,
      }))
      // Begin with the first unexpected value, even if it is positive.
      arrivals.sort(
        (a, b) =>
          Number(a.score === point.expected) - Number(b.score === point.expected) || a.score - b.score,
      )
      const complete = !point.sceneId || result.complete
      rows.push({
        arc,
        point,
        person,
        scene: p.scenes[index],
        index,
        arrivals,
        complete,
        key: JSON.stringify([arc.id, point.id]),
        status: classify(point, arrivals, complete),
      })
    }
  }
  return rows.sort(
    (a, b) => reviewOrder.indexOf(a.status) - reviewOrder.indexOf(b.status) || a.index - b.index,
  )
}

export function reviewMatches(rows: ReviewRow[], query: string) {
  const q = fold(query.trim())
  if (!q) return rows
  return rows.filter(({ person, arc, scene, index, point }) =>
    [
      person.name,
      arc.title,
      point.title,
      scene && sceneName(scene, index),
      person.id,
      arc.id,
      scene?.id,
      point.id,
    ].some((v) => v && fold(v).includes(q)),
  )
}

export function reviewPath(
  p: Project,
  row: ReviewRow,
  routes: Analysis["routes"],
  arrival: Arrival,
): ScriptPath | undefined {
  const path = routeChoices(routes, arrival.slot)
  if (!path || !row.scene) return
  const start = sceneStart(p)
  const edges = new Map(
    p.scenes.flatMap((s) => s.choices.map((c) => [c.id, { from: s.id, to: c.target }] as const)),
  )
  const scenes = [start]
  for (const choice of path) {
    const next = edges.get(choice)
    if (!next || next.from !== scenes.at(-1)) return
    scenes.push(next.to)
  }
  if (scenes.at(-1) !== row.scene.id) return
  const name = row.arc.title + " · " + level(arrival.score) + " → " + row.scene.title
  return { scenes, name, route: { start, path, initial: [], initialValues: {} } }
}

export function reviewCsv(rows: ReviewRow[], t: Translate) {
  const header = [
    "Character ID",
    t("character"),
    "Arc ID",
    t("castArc"),
    "Point ID",
    t("relTurn"),
    "Scene ID",
    t("scene"),
    t("status"),
    t("caExpected"),
    t("caPaths"),
    t("caAfter"),
    t("cxPartial"),
  ]
  const { data, write } = arcCsvWriter()
  write(header)
  for (const { person, arc, point, scene, status, arrivals, complete } of rows) {
    write([
      person.id,
      person.name,
      arc.id,
      arc.title,
      point.id,
      point.title,
      scene?.id,
      scene?.title,
      t(status),
      point.expected,
      arrivals.length === 1 ? arrivals[0].score : arrivals.map((a) => level(a.score)).join(" | "),
      point.value,
      complete ? "" : 1,
    ])
  }
  return "\ufeff" + data.join("")
}
