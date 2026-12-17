import type { ArcPoint, CharacterArc } from "./model.ts"

type Site = { sceneId: string; title: string | null; pointId: string; characterId: string }
type Check = { step: number; site: number; arrival: number; after: number }
type Test = { testId: string; version: number; name: string; visits: number[]; checks: Check[] }
export type ArcVisits = { revision: number; scenes: string[]; sites: Site[]; tests: Test[] }

type Placement = Pick<ArcPoint, "id" | "sceneId" | "value">
export type Proposal =
  | { kind: "arc"; initial: number; characterId: string }
  | { kind: "point"; point: Placement }
  | { kind: "removePoint"; pointId: string }
  | { kind: "removeArc" }

type Reading = { arrival: number; after: number; source?: number }
export type Effect = "ixNew" | "ixFixed" | "ixPass" | "ixFail" | "ixMiss" | "qaMoved"
export type Checkpoint = {
  test: Test
  check: Check
  site: Site
  point?: string
  before?: Reading
  proposed?: Reading
  effect: Effect
  changed: boolean
}

function arrange(points: Placement[], change?: Proposal) {
  const placed = new Map<string, Placement>()
  const replace =
    change?.kind === "point" ? change.point.id : change?.kind === "removePoint" ? change.pointId : undefined
  if (change?.kind !== "removeArc") {
    for (const point of points) if (point.id !== replace && point.sceneId) placed.set(point.sceneId, point)
    if (change?.kind === "point" && change.point.sceneId) placed.set(change.point.sceneId, change.point)
  }
  return placed
}

const matches = (check: Check, reading?: Reading) =>
  reading?.arrival === check.arrival && reading.after === check.after

// Character levels have no effect on choice eligibility. Evaluate both edits
// over exactly the same saved replay, including every unchecked intermediate
// visit. Read the entrance before applying this visit's exit, even on loops.
export function arcImpact(data: ArcVisits, original: CharacterArc, change: Proposal) {
  const before = arrange(original.points)
  const proposed = arrange(original.points, change)
  const owner = change.kind === "arc" ? change.characterId : original.characterId
  const titles = new Map(original.points.map((p) => [p.id, p.title]))
  const rows: Checkpoint[] = []
  for (const test of data.tests) {
    let oldLevel = original.initial,
      newLevel = change.kind === "arc" ? change.initial : original.initial
    let oldSource: number | undefined, newSource: number | undefined
    let cursor = 0
    for (const check of test.checks) {
      const site = data.sites[check.site]
      const row: Checkpoint = {
        test,
        check,
        site,
        point: titles.get(site.pointId),
        effect: "ixMiss",
        changed: false,
      }
      rows.push(row)
      if (check.step >= test.visits.length) continue
      while (cursor < check.step) {
        const scene = data.scenes[test.visits[cursor]]
        const was = before.get(scene),
          now = proposed.get(scene)
        if (was) {
          oldLevel = was.value
          oldSource = cursor
        }
        if (now) {
          newLevel = now.value
          newSource = cursor
        }
        cursor++
      }
      if (data.scenes[test.visits[check.step]] !== site.sceneId) {
        row.effect = "qaMoved"
        continue
      }
      const was = before.get(site.sceneId),
        now = proposed.get(site.sceneId)
      if (was?.id === site.pointId && site.characterId === original.characterId)
        row.before = { arrival: oldLevel, after: was.value, source: oldSource }
      if (now?.id === site.pointId && site.characterId === owner)
        row.proposed = { arrival: newLevel, after: now.value, source: newSource }
      const passed = matches(check, row.before)
      const willPass = matches(check, row.proposed)
      row.effect = passed ? (willPass ? "ixPass" : "ixNew") : willPass ? "ixFixed" : "ixFail"
      row.changed = row.before?.arrival !== row.proposed?.arrival || row.before?.after !== row.proposed?.after
    }
  }
  const changed = rows.filter((r) => r.changed)
  return {
    rows,
    changed,
    broken: changed.filter((r) => r.effect === "ixNew").length,
    fixed: changed.filter((r) => r.effect === "ixFixed").length,
    missed: rows.filter((r) => r.effect === "ixMiss" || r.effect === "qaMoved").length,
  }
}

export type ArcImpact = ReturnType<typeof arcImpact>

export function filterImpact(rows: Checkpoint[], query: string) {
  const needle = query.trim().toLocaleLowerCase()
  return !needle
    ? rows
    : rows.filter(
        ({ test, check, site, point }) =>
          String(check.step + 1) === needle ||
          [test.name, site.title, point, site.sceneId].some((text) =>
            text?.toLocaleLowerCase().includes(needle),
          ),
      )
}
