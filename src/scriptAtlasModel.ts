import type { Asset, Project, Scene, World } from "./model"
import type { Target } from "./worldModel"
import type { EventLink, WorldReferences } from "./WorldLinks"

type Atlas = Pick<Project, "locations" | "floors" | "mapMarks" | "characters">
export type WorldPage = {
  id: string
  revision: number
  total: number
  offset: number
  rows: (Target | Scene)[]
  catalog?: {
    world: World
    targets: Target[]
    assets: Asset[]
    protected: string[]
    references: Record<string, WorldReferences>
    updatedAt: number
    atlas?: Atlas
    locationEvents?: Record<string, EventLink>
    state?: Pick<Project, "variables" | "responses">
    chronology?: Pick<Project, "characters" | "storylines" | "locations" | "events" | "calendarOrigin">
    continuity?: Pick<Project, "facts" | "worldTracks" | "characters" | "locations" | "startSceneId">
  }
}

// The World picker needs only titles. Open the heavier map projection
// explicitly, keeping the same saved revision throughout the scan.
export async function readWorld(
  id: string,
  title: string,
  revision: number,
  view: "world" | "locations" | "continuity" | "chronology" | "variables",
  read: (offset: number) => Promise<WorldPage>,
  progress: (text: string) => void,
) {
  const scenes: Scene[] = []
  const names: Target[] = []
  const seen = new Set<string>()
  let first: WorldPage["catalog"]
  let total: number | undefined
  do {
    const part = await read(seen.size)
    total ??= part.total
    if (!seen.size) first = part.catalog
    if (
      !first ||
      Boolean(first.atlas) !== (view === "locations") ||
      Boolean(first.continuity) !== (view === "continuity") ||
      Boolean(first.chronology) !== (view === "chronology") ||
      Boolean(first.state) !== (view === "variables") ||
      (part.offset > 0 && !!part.catalog) ||
      part.id !== id ||
      part.revision !== revision ||
      part.offset !== seen.size ||
      part.total !== total ||
      !Number.isSafeInteger(total) ||
      total < 1 ||
      seen.size + part.rows.length > total ||
      !part.rows.length
    )
      throw { code: "conflict" }
    for (const row of part.rows) {
      const key = "id" in row ? row.id : row.target
      if (!key || seen.has(key)) throw { code: "invalid" }
      if ("id" in row && view !== "world") scenes.push(row)
      else if ("target" in row && row.kind === "scene" && view === "world") names.push(row)
      else throw { code: "invalid" }
      seen.add(key)
    }
    progress(seen.size + " / " + total)
  } while (seen.size < total)
  const project = {
    id,
    title,
    revision,
    paged: true,
    updatedAt: first.updatedAt,
    world: first.world,
    assets: first.assets,
    scenes,
    characters: [],
    ...first.atlas,
    ...first.continuity,
    ...first.chronology,
    ...first.state,
    worldCatalog: [...first.targets, ...names],
  }
  return {
    project,
    dependencies: {
      protected: new Set(first.protected),
      references: new Map(Object.entries(first.references)),
      locationEvents: new Map(Object.entries(first.locationEvents ?? {})),
    },
  }
}

export function delta<T extends { id: string }>(original: T[] = [], next: T[] = []) {
  const prior = new Map(original.map((item) => [item.id, item]))
  const changed = next.filter((item) => {
    const before = prior.get(item.id)
    prior.delete(item.id)
    return before !== item
  })
  return { changed, removed: [...prior.keys()] }
}

// The variable inspector sees only world names and variable links. Never
// send those projected records as replacements for complete world entries.
export function variablePatch(base: Project, next: Project) {
  const links = delta(base.world?.entries, next.world?.entries)
  if (links.removed.length || links.changed.some((e) => e.links.some((l) => l.kind !== "variable")))
    throw { code: "invalid" }
  return {
    ...delta(base.variables, next.variables),
    entries: links.changed.map(({ id, links }) => ({ id, links })),
  }
}

function atlasPatch(base: Project, next: Project, used: Set<string>) {
  const locations = delta(base.locations, next.locations)
  const floors = delta(base.floors, next.floors)
  const marks = delta(base.mapMarks, next.mapMarks)
  for (const l of locations.changed) {
    if (l.mapId) used.add(l.mapId)
    for (const id of l.assetIds ?? []) used.add(id)
  }
  for (const f of floors.changed) if (f.assetId) used.add(f.assetId)
  const placements = []
  if (base.scenes.length !== next.scenes.length) throw { code: "invalid" }
  for (const [i, scene] of next.scenes.entries()) {
    const previous = base.scenes[i]
    if (previous.id !== scene.id) throw { code: "invalid" }
    if (scene === previous) continue
    const { id, locationId, floorId, pin } = scene
    placements.push({ id, locationId, floorId, pin })
  }
  return {
    locations: locations.changed,
    removeLocations: locations.removed,
    floors: floors.changed,
    removeFloors: floors.removed,
    floorOrder: next.floors !== base.floors ? next.floors?.map((f) => f.id) : undefined,
    marks: marks.changed,
    removeMarks: marks.removed,
    placements,
  }
}

export function worldPatch(base: Project, next: Project, atlas: boolean) {
  const templates = delta(base.world!.templates, next.world!.templates)
  const entries = delta(base.world!.entries, next.world!.entries)
  const used = new Set(entries.changed.flatMap((e) => e.assetIds))
  const changes = atlas ? atlasPatch(base, next, used) : undefined
  const existing = new Set(base.assets?.map((asset) => asset.id))
  const assets = (next.assets ?? []).filter((asset) => !existing.has(asset.id) && used.has(asset.id))
  return {
    entries: entries.changed,
    templates: templates.changed,
    removeEntries: entries.removed,
    removeTemplates: templates.removed,
    assets,
    atlas: changes,
  }
}
