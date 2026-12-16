import { withoutTarget } from "./worldModel.ts"
import { prunePayoffs } from "./payoffModel.ts"
import type { Beat, Project, Scene, Storyline } from "./model"

export type Appearance = { direct: boolean; beats: { beat: Beat; order: number }[] }
export type Track = {
  story: Storyline
  index: number
  appearances: Map<string, Appearance>
  loose: Appearance
  complete: number
}
export type Column = { scene: Scene; index: number; cast: string[]; location: string; search: string }

// Keep sparse tracks. A scene can be assigned explicitly, linked by a beat, or both.
export function storylineBoard(project: Project) {
  const cast = new Map(project.characters.map((c) => [c.id, c.name]))
  const locations = new Map(project.locations?.map((l) => [l.id, l.name]))
  const tracks: Track[] = (project.storylines ?? []).map((story, index) => ({
    story,
    index,
    appearances: new Map(),
    loose: { direct: false, beats: [] },
    complete: story.beats.filter((b) => b.status === "final").length,
  }))
  const byId = new Map(tracks.map((track) => [track.story.id, track]))
  const columns = project.scenes.map((scene, index) => {
    for (const id of scene.storylineIds ?? []) {
      byId.get(id)?.appearances.set(scene.id, { direct: true, beats: [] })
    }
    const ids = new Set(scene.castIds)
    for (const block of scene.blocks) {
      if (block.speaker) ids.add(block.speaker)
      if (block.meta?.listener) ids.add(block.meta.listener)
    }
    const participants = [...ids].map((id) => cast.get(id)).filter((name): name is string => !!name)
    const location = locations.get(scene.locationId ?? "") ?? scene.heading
    const search = [index + 1, scene.title, scene.section, scene.heading, location, ...participants]
      .join("\n")
      .toLocaleLowerCase()
    return { scene, index, cast: participants, location, search }
  })
  const scenes = new Map(columns.map((c) => [c.scene.id, c]))
  for (const track of tracks) {
    track.story.beats.forEach((beat, index) => {
      if (!beat.sceneId || !scenes.has(beat.sceneId)) {
        track.loose.beats.push({ beat, order: index + 1 })
        return
      }
      const cell = track.appearances.get(beat.sceneId) ?? { direct: false, beats: [] }
      cell.beats.push({ beat, order: index + 1 })
      track.appearances.set(beat.sceneId, cell)
    })
  }
  return { tracks, columns, scenes, byId }
}

export function visibleColumns(columns: Column[], query: string, track?: Track) {
  const q = query.trim().toLocaleLowerCase()
  return columns.filter((c) => (!track || track.appearances.has(c.scene.id)) && c.search.includes(q))
}

export function setStoryline(project: Project, story: Storyline): Project {
  const list = [...(project.storylines ?? [])]
  const index = list.findIndex((s) => s.id === story.id)
  if (index < 0) list.push(story)
  else {
    const previous = list[index]
    list[index] = story
    if (story.beats.length < previous.beats.length) {
      const removed = new Set(previous.beats.map((b) => b.id))
      story.beats.forEach((b) => removed.delete(b.id))
      return { ...project, storylines: prunePayoffs(list, removed) }
    }
  }
  return { ...project, storylines: list }
}

export function removeStoryline(project: Project, id: string): Project {
  const removed = new Set(project.storylines?.find((s) => s.id === id)?.beats.map((b) => b.id))
  return {
    ...withoutTarget(project, "storyline", id),
    characterArcs: project.characterArcs?.map((a) =>
      a.storylineId === id ? { ...a, storylineId: undefined } : a,
    ),
    storylines:
      project.storylines &&
      prunePayoffs(
        project.storylines.filter((s) => s.id !== id),
        removed,
      ),
    scenes: project.scenes.map((s) =>
      s.storylineIds?.includes(id) ? { ...s, storylineIds: s.storylineIds.filter((a) => a !== id) } : s,
    ),
  }
}

export function assignStorylines(project: Project, sceneId: string, ids: Set<string>): Project {
  const storylineIds = project.storylines?.map((s) => s.id).filter((id) => ids.has(id)) ?? []
  return { ...project, scenes: project.scenes.map((s) => (s.id === sceneId ? { ...s, storylineIds } : s)) }
}

// Beat order belongs to its storyline. Scene order and explicit scene links are independent.
export function setBeat(story: Storyline, beat: Beat, position: number): Storyline {
  const beats = story.beats.filter((b) => b.id !== beat.id)
  beats.splice(Math.max(0, position - 1), 0, beat)
  return { ...story, beats }
}

export function boardWindow(total: number, offset: number, size: number, viewport: number) {
  const start = Math.max(0, Math.min(total - 1, Math.floor(offset / size)) - 1)
  const end = Math.min(total, Math.ceil((offset + viewport) / size) + 1)
  return { start, end }
}

export function traceGroups(columns: Column[], track: Track, limit = 56) {
  const count = Math.min(limit, columns.length)
  return Array.from({ length: count }, (_, i) => {
    const start = Math.floor((columns.length * i) / count)
    const end = Math.floor((columns.length * (i + 1)) / count)
    let target = start,
      linked = 0
    for (let j = start; j < end; j++) {
      if (track.appearances.has(columns[j].scene.id)) {
        if (!linked) target = j
        linked++
      }
    }
    return { start, end, target, linked }
  })
}
