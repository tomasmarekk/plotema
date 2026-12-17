import { castCell } from "./castModel.ts"
import type { Translate } from "./i18n"
import type { Project } from "./model"
import type { Appearance, Column, Track } from "./storylineBoard"

export type Pair = [Track] | [Track, Track]
export type Scope = "all" | "both" | "a" | "b" | "neither"
export type LinkAction = "keep" | "add" | "remove"
export type ComparisonRow = Column & {
  cells: (Appearance | undefined)[]
  scope: Exclude<Scope, "all">
}

// Script order counts each scene once, including scenes on alternate branches.
// Loose beats have no column, and a direct link plus any number of beats is one appearance.
export function compareStorylines(columns: Column[], pair: Pair, search: string, omitted: boolean) {
  const needle = search.trim().toLocaleLowerCase()
  const counts = { all: 0, both: 0, a: 0, b: 0, neither: 0 }
  const rows: ComparisonRow[] = []
  for (const col of columns) {
    const { scene } = col
    if (!omitted && scene.omitted) continue
    const cells = pair.map((track) => track.appearances.get(scene.id))
    if (
      needle &&
      !col.search.includes(needle) &&
      !(scene.productionNumber && ("#" + scene.productionNumber).toLocaleLowerCase().includes(needle)) &&
      !scene.synopsis.toLocaleLowerCase().includes(needle) &&
      !cells.some((cell) => cell?.beats.some(({ beat }) => beat.title.toLocaleLowerCase().includes(needle)))
    )
      continue
    const scope = cells[0] ? (cells[1] ? "both" : "a") : cells[1] ? "b" : "neither"
    counts[scope]++
    counts.all++
    rows.push({ ...col, cells, scope })
  }
  return { rows, counts }
}

export function planLinks(rows: ComparisonRow[], pair: Pair, actions: LinkAction[]) {
  return rows.flatMap(({ scene, index, cells }) => {
    const changes = pair.flatMap(({ story }, i) => {
      const direct = !!cells[i]?.direct
      const add = actions[i] === "add"
      if ((!add && actions[i] !== "remove") || direct === add) return []
      return [{ id: story.id, track: i, add, hasBeat: !!cells[i]?.beats.length }]
    })
    return changes.length ? [{ scene, index, changes }] : []
  })
}

export function applyLinks(project: Project, plan: ReturnType<typeof planLinks>): Project {
  if (!plan.length) return project
  const edits = new Map(plan.map(({ scene, changes }) => [scene.id, changes]))
  const scenes = project.scenes.map((scene) => {
    const changes = edits.get(scene.id)
    if (!changes) return scene
    const storylineIds = [...(scene.storylineIds ?? [])]
    for (const { id, add } of changes) {
      const index = storylineIds.indexOf(id)
      if (add && index < 0) storylineIds.push(id)
      if (!add && index >= 0) storylineIds.splice(index, 1)
    }
    return { ...scene, storylineIds }
  })
  return { ...project, scenes }
}

// Include the track identity even for empty cells. A missing link is meaningful to a reviewer.
export function comparisonCsv(rows: ComparisonRow[], pair: Pair, t: Translate) {
  const header = [
    "Scene ID",
    t("scriptOrder"),
    "#",
    t("scene"),
    t("status"),
    t("spOmitted"),
    t("location"),
    t("characters"),
    ...pair.flatMap((_, i) => {
      const side = i ? "B " : "A "
      return ["Storyline ID", t("arcOne"), t("scxDirect"), t("arcBeats"), "Beat IDs"].map(
        (label) => side + label,
      )
    }),
  ]
  const lines = rows.map(({ scene, index, location, cast, cells }) => [
    scene.id,
    index + 1,
    scene.productionNumber ?? "",
    scene.title,
    t(scene.status),
    Number(!!scene.omitted),
    location,
    cast.join(", "),
    ...pair.flatMap(({ story }, i) => {
      const beats = cells[i]?.beats ?? []
      return [
        story.id,
        story.title,
        Number(!!cells[i]?.direct),
        beats.map(({ beat }) => beat.title).join("\n"),
        beats.map(({ beat }) => beat.id).join("\n"),
      ]
    }),
  ])
  return "\ufeff" + [header, ...lines].map((row) => row.map(castCell).join(",")).join("\r\n") + "\r\n"
}
