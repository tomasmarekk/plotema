import type { Entry, Index } from "./continuityModel.ts"
import type { Key, Translate } from "./i18n"
import type { Project, Scene } from "./model"
import type { ScriptPath } from "./scriptPathModel"
import { sceneStart } from "./outline.ts"
import { arcCsvWriter } from "./characterArc.ts"

export const labels = {
  always: "btcAlways",
  sometimes: "btcSometimes",
  never: "btcNever",
  noEnding: "btcNoEnding",
  unknown: "cxPartial",
  unplaced: "relUnplaced",
} as const satisfies Record<string, Key>
export type Status = keyof typeof labels
export type Report = {
  complete: boolean
  results: { beatId: string; cells: Status[] }[]
}
export type Examples = {
  complete: boolean
  withBeat: string[] | null
  withoutBeat: string[] | null
  status: Status
}
export type Row = Entry & { cells: Status[] }
export type Scope = { id: string; title: string }

export function endingColumns(endings: Scene[], picks: string[]) {
  const byId = new Map(endings.map((s) => [s.id, s]))
  const chosen = picks.slice(0, 2).map((id) => byId.get(id))
  if (chosen[0] === chosen[1]) chosen[1] = undefined
  for (let i = 0; i < 2; i++) chosen[i] ??= endings.find((s) => !chosen.includes(s))
  return chosen.filter((s): s is Scene => !!s)
}

export function coverageRows(index: Index, summary: Report, query: string, story: string) {
  const q = query.trim().toLowerCase()
  const rows: Row[] = []
  for (const { beatId, cells } of summary.results) {
    const entry = index.byId.get(beatId)
    if (entry && (!story || story === entry.story.id) && (!q || entry.search.includes(q)))
      rows.push({ ...entry, cells })
  }
  return rows
}

// A filter always applies to a particular ending column. Preserve stable
// ending IDs across edits so a newly inserted ending cannot inherit a pick.
export function coverageView(rows: Row[], column: number, status?: Status) {
  const counts = new Map<Status, number>()
  for (const row of rows) {
    const cell = row.cells[column]
    counts.set(cell, (counts.get(cell) ?? 0) + 1)
  }
  return {
    counts,
    matches: status ? rows.filter((r) => r.cells[column] === status) : rows,
  }
}

export function scriptRoute(
  project: Project,
  index: Index,
  path: string[],
  name: string,
  beat: Entry["beat"],
) {
  const start = sceneStart(project)
  const scenes = [start]
  const steps = []
  const links = new Map<string, Map<string, Scene["choices"][number]>>()
  for (let i = 0; i <= path.length; i++) {
    const from = index.scenes.get(scenes[i])
    if (!from) return
    const scene = from.scene
    let exits = links.get(scene.id)
    if (!exits) {
      exits = new Map(scene.choices.map((c) => [c.id, c]))
      links.set(scene.id, exits)
    }
    const choice = exits.get(path[i])
    if (choice) scenes.push(choice.target)
    else if (i !== path.length || scene.choices.length) return
    const hit = scene.id === beat.sceneId && (beat.anchor?.kind !== "choice" || beat.anchor.id === choice?.id)
    steps.push({ scene, label: from.label, choice, hit })
  }
  const script: ScriptPath = {
    name,
    scenes,
    route: { path, start: "", initial: [], initialValues: {} },
  }
  return { steps, script }
}

export function coverageCsv(rows: Row[], columns: Scope[], t: Translate) {
  const { data, write } = arcCsvWriter()
  write([
    "Storyline ID",
    t("arcOne"),
    "Beat ID",
    t("arcBeats"),
    "Scene ID",
    t("scene"),
    "Anchor type",
    "Anchor ID",
    ...columns.map((col) => (col.id ? col.title + " [" + col.id + "]" : col.title)),
  ])
  for (const { story, beat, scene, cells } of rows)
    write([
      story.id,
      story.title,
      beat.id,
      beat.title,
      scene?.id,
      scene?.title,
      beat.anchor?.kind,
      beat.anchor?.id,
      ...cells.map((v) => t(labels[v])),
    ])
  return "\ufeff" + data.join("")
}
