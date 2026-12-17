import { castCell } from "./castModel.ts"
import type { Translate } from "./i18n"
import type { Choice, Project } from "./model"
import { atVisit } from "./pacingModel.ts"
import type { ScriptPath } from "./scriptPathModel"
import type { Appearance, Column, Track } from "./storylineBoard"

export type Pair = [Track] | [Track, Track]
export type Scope = "all" | "both" | "a" | "b" | "neither"
export type LinkAction = "keep" | "add" | "remove"
type SceneVisits = { total: number; withBeat: number[] }
type Visit = { at: number; occurrence: number; exit?: Choice; destination?: string; visits: SceneVisits }
export type ComparisonRow = Column & {
  visit?: Visit
  cells: (Appearance | undefined)[]
  scope: Exclude<Scope, "all">
}

function classify(column: Column, cells: ComparisonRow["cells"]): ComparisonRow {
  const scope = cells[0] ? (cells[1] ? "both" : "a") : cells[1] ? "b" : "neither"
  return { ...column, cells, scope }
}

// Use only the visits verified by Rust. A broken route may have a recorded
// choice at the last arrival, but that exit has not been verified.
export function compareVisits(columns: Column[], pair: Pair, path: ScriptPath, sequence: number[]) {
  const scenes = new Map<
    number,
    { visits: SceneVisits; exits: Map<string, Choice>; variants: Map<string, ComparisonRow> }
  >()
  return sequence.map((index, at) => {
    const column = columns[index]
    let entry = scenes.get(index)
    if (!entry) {
      entry = {
        visits: { total: 0, withBeat: pair.map(() => 0) },
        exits: new Map(column.scene.choices.map((choice) => [choice.id, choice])),
        variants: new Map(),
      }
      scenes.set(index, entry)
    }
    const id = at + 1 < sequence.length ? path.route.path[at] : ""
    let row = entry.variants.get(id)
    if (!row) {
      row = classify(
        column,
        pair.map((track) => atVisit(track, column.scene.id, id)),
      )
      entry.variants.set(id, row)
    }
    // Each occurrence points to the same final totals. Count all arrivals
    // before filtering so a preview includes off-screen changes as well.
    const { visits } = entry
    row.cells.forEach((cell, i) => {
      if (cell?.beats.length) visits.withBeat[i]++
    })
    return {
      ...row,
      visit: {
        at,
        occurrence: ++visits.total,
        exit: entry.exits.get(id),
        destination: columns[sequence[at + 1]]?.scene.title,
        visits,
      },
    }
  })
}

export function compareStorylines(
  columns: Column[],
  pair: Pair,
  search: string,
  omitted: boolean,
  visits?: ComparisonRow[],
) {
  const needle = search.trim().toLocaleLowerCase()
  const counts = { all: 0, both: 0, a: 0, b: 0, neither: 0 }
  const rows: ComparisonRow[] = []
  const matches = new Map<ComparisonRow["cells"], boolean>()
  function include(row: ComparisonRow) {
    if (needle) {
      let found = matches.get(row.cells)
      if (found === undefined) {
        const { scene } = row
        found =
          row.search.includes(needle) ||
          (!!scene.productionNumber && ("#" + scene.productionNumber).toLocaleLowerCase().includes(needle)) ||
          scene.synopsis.toLocaleLowerCase().includes(needle) ||
          !!row.visit?.exit?.label.toLocaleLowerCase().includes(needle) ||
          row.cells.some((cell) =>
            cell?.beats.some(({ beat }) => beat.title.toLocaleLowerCase().includes(needle)),
          )
        if (visits) matches.set(row.cells, found)
      }
      if (!found) return
    }
    counts[row.scope]++
    counts.all++
    rows.push(row)
  }
  if (visits) visits.forEach(include)
  else
    for (const col of columns) {
      if (!omitted && col.scene.omitted) continue
      include(
        classify(
          col,
          pair.map((track) => track.appearances.get(col.scene.id)),
        ),
      )
    }
  return { rows, counts }
}

export function uniqueScenes(rows: ComparisonRow[]) {
  if (!rows[0]?.visit) return rows
  const seen = new Set<string>()
  return rows.filter(({ scene }) => {
    if (seen.has(scene.id)) return false
    seen.add(scene.id)
    return true
  })
}

export function planLinks(rows: ComparisonRow[], pair: Pair, actions: LinkAction[]) {
  return uniqueScenes(rows).flatMap(({ scene, index, cells, visit }) => {
    const changes = pair.flatMap(({ story }, i) => {
      const direct = !!cells[i]?.direct
      const add = actions[i] === "add"
      if ((!add && actions[i] !== "remove") || direct === add) return []
      const hasBeat = !!pair[i]?.appearances.get(scene.id)?.beats.length
      const after = visit && (add ? visit.visits.total : visit.visits.withBeat[i])
      return [{ id: story.id, track: i, add, hasBeat, after }]
    })
    return changes.length ? [{ scene, index, changes, total: visit?.visits.total }] : []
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
export function comparisonCsv(rows: ComparisonRow[], pair: Pair, t: Translate, path?: ScriptPath) {
  const header = [
    ...(path
      ? [t("trace"), t("qaStep"), t("cpStep"), "Choice ID", t("qaTaken"), "Destination ID", t("target")]
      : []),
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
  const lines: string[] = ["\ufeff"]
  const encoder = new TextEncoder()
  let bytes = 3
  function write(fields: (string | number)[]) {
    const line = fields.map(castCell).join(",") + "\r\n"
    bytes += encoder.encode(line).length
    if (bytes > 32 * 1024 * 1024) throw { code: "cpLimit" }
    lines.push(line)
  }
  write(header)
  for (const { scene, index, location, cast, cells, visit } of rows)
    write([
      ...(path && visit
        ? [
            path.name,
            visit.at + 1,
            visit.occurrence,
            visit.exit?.id ?? "",
            visit.exit?.label ?? "",
            visit.exit?.target ?? "",
            visit.destination ?? "",
          ]
        : []),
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
  return lines.join("")
}
