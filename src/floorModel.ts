import type { Key, Translate } from "./i18n"
import type { Floor, MapMark, Project, Scene } from "./model"
import { withoutTarget } from "./worldModel.ts"

// Coordinates belong to one image or grid. Selecting the same place again
// must not discard an existing pin or the floor chosen within that place.
export function setSceneLocation(scene: Scene, locationId?: string): Scene {
  if ((scene.locationId || undefined) === (locationId || undefined)) return scene
  return { ...scene, locationId: locationId || undefined, floorId: undefined, pin: undefined }
}

export function setSceneFloor(scene: Scene, floorId?: string): Scene {
  if (!scene.locationId || (scene.floorId || undefined) === (floorId || undefined)) return scene
  return { ...scene, floorId: floorId || undefined, pin: undefined }
}

export function removeLocation(project: Project, id: string): Project {
  if (!project.locations?.some((location) => location.id === id)) return project
  const next = withoutTarget(project, "location", id)
  return {
    ...next,
    locations: project.locations.filter((location) => location.id !== id),
    scenes: project.scenes.map((scene) => (scene.locationId === id ? setSceneLocation(scene) : scene)),
    ...(next.floors?.some((floor) => floor.locationId === id) && {
      floors: next.floors.filter((floor) => floor.locationId !== id),
    }),
    ...(next.mapMarks?.some((mark) => mark.locationId === id) && {
      mapMarks: next.mapMarks.filter((mark) => mark.locationId !== id),
    }),
  }
}

// A floor without an image is still a valid grid. Keep its markers, links
// and scene positions, even if several floors shared the deleted image.
export function detachPlanAsset(project: Project, id: string): Project {
  const { locations, floors } = project
  const used = locations?.some((l) => l.mapId === id || l.assetIds?.includes(id))
  const mapped = floors?.some((floor) => floor.assetId === id)
  if (!used && !mapped) return project
  const next = { ...project }
  if (used && locations) {
    next.locations = locations.map((l) => {
      const attached = l.assetIds?.includes(id)
      if (!attached && l.mapId !== id) return l
      return {
        ...l,
        ...(attached && { assetIds: l.assetIds?.filter((asset) => asset !== id) }),
        ...(l.mapId === id && { mapId: undefined }),
      }
    })
  }
  if (mapped && floors) {
    next.floors = floors.map((floor) => (floor.assetId === id ? { ...floor, assetId: undefined } : floor))
  }
  return next
}

// Keep authored notes out of the history summary. Labels are only unique
// within a location, so include the location and floor on each side.
export function floorHistory(before: Project, after: Project, t: Translate) {
  const rows: { key: Key; name: string }[] = []
  if (before.floors === after.floors && before.mapMarks === after.mapMarks) return rows
  function index(p: Project) {
    const locations = new Map(p.locations?.map((l) => [l.id, l.name]))
    const floors = new Map(p.floors?.map((f) => [f.id, f.name]))
    return (row: Floor | MapMark) =>
      [
        locations.get(row.locationId),
        ...("label" in row ? [row.floorId ? floors.get(row.floorId) : t("atMain"), row.label] : [row.name]),
      ].join(" · ")
  }
  const oldName = index(before)
  const newName = index(after)
  for (const key of ["floors", "mapMarks"] as const) {
    const title = t(key === "floors" ? "atFloor" : "atMark") + " · "
    const old = new Map((before[key] ?? []).map((row, i) => [row.id, { row, i }]))
    for (const [i, row] of (after[key] ?? []).entries()) {
      const prev = old.get(row.id)
      old.delete(row.id)
      if (!prev) rows.push({ key: "added", name: title + newName(row) })
      else if (JSON.stringify(prev.row) !== JSON.stringify(row)) {
        const from = oldName(prev.row)
        const to = newName(row)
        rows.push({ key: "edited", name: title + (from === to ? from : from + " → " + to) })
      } else if (prev.i !== i && before[key]?.length === after[key]?.length) {
        rows.push({ key: "edited", name: title + newName(row) + " · " + (prev.i + 1) + " → " + (i + 1) })
      }
    }
    for (const { row } of old.values()) rows.push({ key: "removed", name: title + oldName(row) })
  }
  return rows
}
