import type { Project } from "./model.ts"
import type { PlanRequest } from "./planSource.ts"
import type { Key } from "./i18n.ts"
import { markTypes } from "./atlasModel.ts"

type Kind = "scenes" | keyof typeof markTypes
export const planKinds = { scenes: "scenes", ...markTypes } as const
export type Item = { kind: Kind; id: string; key: string; floor: string; name: string }
export type Scope = {
  floors: Set<string>
  excluded: Set<string>
  artwork: boolean
  notes: boolean
  links: boolean
  choices: boolean
}
export function initialScope(floor: string): Scope {
  return {
    floors: new Set([floor]),
    excluded: new Set(),
    artwork: false,
    notes: false,
    links: false,
    choices: false,
  }
}
export function toggleRows(set: Set<string>, ids: string[], add: boolean) {
  const next = new Set(set)
  for (const id of ids) {
    if (add) next.add(id)
    else next.delete(id)
  }
  return next
}
export function listPlans(project: Project, locationId: string) {
  const location = project.locations?.find((l) => l.id === locationId)
  if (!location) throw { code: "not_found" }
  const rows: Item[] = []
  const counts = new Map<string, number>()
  function add(item: Item) {
    rows.push(item)
    counts.set(item.floor, (counts.get(item.floor) ?? 0) + 1)
  }
  project.scenes.forEach((s, i) => {
    if (s.locationId === locationId && !s.omitted)
      add({
        kind: "scenes",
        id: s.id,
        key: "s." + s.id,
        floor: s.floorId ?? "",
        name:
          (s.productionNumber ? "#" + s.productionNumber : String(i + 1).padStart(2, "0")) + " · " + s.title,
      })
  })
  for (const m of project.mapMarks ?? [])
    if (m.locationId === locationId)
      add({ kind: m.kind, id: m.id, key: "m." + m.id, floor: m.floorId ?? "", name: m.label })
  const floors = [
    { name: "", id: "", assetId: location.mapId },
    ...(project.floors ?? []).filter((f) => f.locationId === locationId),
  ]
  const sizes = new Map(project.assets?.map((a) => [a.id, a.bytes]))
  return {
    rows,
    location: location.name,
    id: project.id,
    locationId,
    revision: project.revision,
    floors: floors.map((f) => ({
      name: f.name,
      id: f.id,
      count: counts.get(f.id) ?? 0,
      bytes: sizes.get(f.assetId ?? "") ?? 0,
    })),
  }
}
export type Catalog = ReturnType<typeof listPlans>
export function planSelection(catalog: Catalog, scope: Scope) {
  const { id, revision, locationId } = catalog
  const floors = catalog.floors.filter((f) => scope.floors.has(f.id))
  const rows = catalog.rows.filter((r) => scope.floors.has(r.floor))
  const counts = new Map<string, number>()
  const { artwork, links, notes, choices } = scope
  const request: PlanRequest = {
    id,
    revision,
    locationId,
    floorIds: floors.map((f) => f.id),
    markIds: [],
    sceneIds: [],
    artwork,
    links,
    notes,
    choices,
  }
  for (const r of rows) {
    if (scope.excluded.has(r.key)) continue
    counts.set(r.floor, (counts.get(r.floor) ?? 0) + 1)
    if (r.kind === "scenes") request.sceneIds.push(r.id)
    else request.markIds.push(r.id)
  }
  const total = request.sceneIds.length + request.markIds.length
  let problem: Key | undefined
  if (!floors.length) problem = "lpEmpty"
  else if (total > 2000 || [...counts.values()].some((n) => n > 250)) problem = "lpTooMany"
  else if (artwork && floors.reduce((n, f) => n + f.bytes, 0) > 48 * 1024 * 1024) problem = "lpBig"
  return { rows, request, total, problem }
}
