import { arcCsvWriter, arcSequence } from "./characterArc.ts"
import type { Translate } from "./i18n"
import type { CharacterArc, Project } from "./model"
import type { ScriptPath } from "./scriptPathModel"
import type { Column, Track } from "./storylineBoard"
import { compareStorylines, compareVisits } from "./storylineComparison.ts"

export const maxArcColumns = 4
export const arcScopes = ["all", "scxLinked", "relTurns", "sagOutside", "caMismatch"] as const
export type ArcScope = (typeof arcScopes)[number]

export function storyArcs(project: Project, storyId: string, selected?: string[]) {
  const arcs = project.characterArcs ?? []
  if (!selected) return arcs.filter((a) => a.storylineId === storyId).slice(0, maxArcColumns)
  const byId = new Map(arcs.map((a) => [a.id, a]))
  return [...new Set(selected)].flatMap((id) => byId.get(id) ?? []).slice(0, maxArcColumns)
}

// Resolve the full route before searching or paging. A turn in a hidden
// scene can still determine the arrival at every later beat.
export function arcGrid(
  project: Project,
  columns: Column[],
  active: Track,
  arcs: CharacterArc[],
  path?: { source: ScriptPath; sequence: number[] },
) {
  const visits = path && compareVisits(columns, [active], path.source, path.sequence)
  const { rows } = compareStorylines(columns, [active], "", false, visits)
  const ids = rows.map((r) => r.scene.id)
  const people = new Map(project.characters.map((c) => [c.id, c]))
  const lanes = arcs.map((arc) => {
    const trace = arcSequence(project, arc, ids)
    const previous: number[] = []
    let last = -1
    for (const visit of trace.rows) {
      previous.push(last)
      if (visit.point) last = visit.step
    }
    return { arc, person: people.get(arc.characterId)!, trace, previous }
  })
  const entries = rows.map(({ scene, index, visit, cells, search }, step) => {
    const link = cells[0]
    const turns = lanes.map((lane) => lane.trace.rows[step])
    const hasTurn = turns.some((v) => v.point)
    return {
      scene,
      index,
      visit,
      step,
      link,
      search,
      turns,
      flags: {
        all: true,
        scxLinked: !!link,
        relTurns: hasTurn,
        sagOutside: !link && hasTurn,
        caMismatch: turns.some((v) => v.mismatch),
      },
    }
  })
  return { entries, lanes }
}

export type ArcGrid = ReturnType<typeof arcGrid>
export type ArcRow = ArcGrid["entries"][number]

export function filterArcGrid(grid: ArcGrid, query: string, scope: ArcScope) {
  const counts = { all: 0, scxLinked: 0, relTurns: 0, sagOutside: 0, caMismatch: 0 }
  const needle = query.trim().toLocaleLowerCase()
  const match = (s: string | undefined) => !!s && s.toLocaleLowerCase().includes(needle)
  const named = grid.lanes.map(({ arc, person }) => match(person.name) || match(arc.title))
  const results = new Map<ArcRow["link"], boolean>()
  function matches(row: ArcRow) {
    const { link, scene, visit } = row
    if (row.search.includes(needle) || match(scene.productionNumber) || match(visit?.exit?.label)) return true
    if (link && !results.has(link))
      results.set(
        link,
        link.beats.some(({ beat }) => match(beat.title)),
      )
    return results.get(link) || row.turns.some(({ point }, i) => point && (named[i] || match(point.title)))
  }
  const rows = grid.entries.filter((row) => {
    if (needle && !matches(row)) return false
    for (const key of arcScopes) if (row.flags[key]) counts[key]++
    return row.flags[scope]
  })
  return { rows, counts }
}

// Keep a fixed set of columns per arc so even a row with no turn has
// useful arrival and exit values. Never include private writing notes.
export function arcGridCsv(story: Track, grid: ArcGrid, rows: ArcRow[], source: string, t: Translate) {
  const { data, write } = arcCsvWriter()
  write([
    t("caOrder"),
    "Storyline ID",
    t("arcOne"),
    t("qaStep"),
    t("cpStep"),
    "Scene ID",
    t("scene"),
    "Choice ID",
    t("scxDirect"),
    "Beat IDs",
    t("arcBeats"),
    ...grid.lanes.flatMap((_, i) =>
      [
        "Character ID",
        t("character"),
        "Arc ID",
        t("caName"),
        "Point ID",
        t("relTurn"),
        t("caArrival"),
        t("caExpected"),
        t("caAfter"),
        t("caMismatch"),
      ].map((label) => i + 1 + " · " + label),
    ),
  ])
  const links = new Map<ArcRow["link"], string[]>()
  for (const row of rows) {
    const { link, scene, visit } = row
    if (!links.has(link))
      links.set(link, [
        link?.beats.map((b) => b.beat.id).join(" ") ?? "",
        link?.beats.map((b) => b.beat.title).join("\n") ?? "",
      ])
    write([
      source,
      story.story.id,
      story.story.title,
      row.step,
      visit?.occurrence ?? 1,
      scene.id,
      scene.title,
      visit?.exit?.id,
      link?.direct ? 1 : 0,
      ...links.get(link)!,
      ...row.turns.flatMap(({ point, before, after, mismatch }, i) => {
        const { arc, person } = grid.lanes[i]
        return [
          person.id,
          person.name,
          arc.id,
          arc.title,
          point?.id,
          point?.title,
          before,
          point?.expected,
          after,
          mismatch ? 1 : 0,
        ]
      }),
    ])
  }
  return "\ufeff" + data.join("")
}
