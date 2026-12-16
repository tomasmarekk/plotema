import type { Beat, Project, Scene, Storyline } from "./model"
import type { Entry, Index } from "./continuityModel"
import { anchorKey } from "./beatAnchors.ts"
import { fold } from "./navigation.ts"

export type Moment = NonNullable<Beat["anchor"]>
export type Place = { sceneId: string; anchor?: Moment }

// Built only when the scene or its storylines change, never for every keystroke.
export function sceneMarks(stories: Project["storylines"], sceneId: string) {
  const marks = new Map<string, { color: string; names: string[] }>()
  for (const story of stories ?? []) {
    for (const beat of story.beats) {
      if (beat.sceneId !== sceneId || !beat.anchor) continue
      const key = anchorKey(beat.anchor)
      const mark = marks.get(key) ?? { color: story.color, names: [] }
      mark.names.push(beat.title + " · " + story.title)
      marks.set(key, mark)
    }
  }
  return marks
}

export function accepts(scene: Scene, anchor?: Moment) {
  if (!anchor) return true
  const rows = anchor.kind === "line" ? scene.blocks : scene.choices
  return rows.some((row) => row.id === anchor.id)
}

export function atPlace(beat: Beat, place: Place) {
  return beat.sceneId === place.sceneId && anchorKey(beat.anchor) === anchorKey(place.anchor)
}

export function needsMove(beat: Beat, place: Place) {
  return !!beat.sceneId && !atPlace(beat, place) && (beat.sceneId !== place.sceneId || !!beat.anchor)
}

// An existing beat keeps its owner, order, authoring state and dependency links.
export function placeBeat(story: Storyline, beatId: string, scene: Scene, anchor?: Moment) {
  const index = story.beats.findIndex((beat) => beat.id === beatId)
  if (index < 0 || !accepts(scene, anchor)) return story
  const beat = story.beats[index]
  if (atPlace(beat, { sceneId: scene.id, anchor })) return story
  const beats = story.beats.slice()
  const placed = { ...beat, sceneId: scene.id }
  if (anchor) placed.anchor = anchor
  else delete placed.anchor
  beats[index] = placed
  return { ...story, beats }
}

export function nearbyBeats(index: Index, place: Place, storyId: string, query: string) {
  const linked: Entry[] = [],
    scene: Entry[] = [],
    loose: Entry[] = [],
    local: Entry[] = [],
    elsewhere: Entry[] = []
  const q = fold(query)
  for (const entry of index.entries) {
    const { beat, story } = entry
    if (atPlace(beat, place)) {
      linked.push(entry)
      continue
    }
    if (storyId && story.id !== storyId) continue
    if (q && !fold(entry.search).includes(q)) continue
    if (!beat.sceneId) loose.push(entry)
    else if (beat.sceneId !== place.sceneId) elsewhere.push(entry)
    else if (beat.anchor) local.push(entry)
    else scene.push(entry)
  }
  return { linked, candidates: scene.concat(loose, local, elsewhere) }
}

export function preferredStory(stories: Project["storylines"], scene: Scene, selected?: string) {
  const tracks = stories ?? []
  const present = tracks.filter(
    (s) => scene.storylineIds?.includes(s.id) || s.beats.some((b) => b.sceneId === scene.id),
  )
  const pool = present.length ? present : tracks
  return pool.find((s) => s.id === selected) ?? pool[0]
}
