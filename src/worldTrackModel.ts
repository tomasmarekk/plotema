import { validFactNotes } from "./knowledgeModel.ts"
import type { Project, TrackEvent, TrackState, WorldKind, WorldTrack } from "./model"
import { validTitle } from "./outline.ts"

export const trackLimit = 1000
export const stateLimit = 64
export const trackStateLimit = 10000
export const trackEventLimit = 10000

export function trackStateCount(project: Project) {
  return project.worldTracks?.reduce((sum, track) => sum + track.states.length, 0) ?? 0
}

export function trackEventCount(project: Project) {
  return project.worldTracks?.reduce((sum, track) => sum + track.events.length, 0) ?? 0
}

export function entryTrackCount(project: Project, entryId: string) {
  return project.worldTracks?.filter((track) => track.entryId === entryId).length ?? 0
}

export function trackStateUses(track: WorldTrack, id: string) {
  let uses = Number(track.initial === id)
  for (const e of track.events) if (e.expected === id || e.next === id) uses++
  return uses
}

export function trackBlockUses(project: Project, ids: ReadonlySet<string>) {
  if (!ids.size) return 0
  let uses = 0
  for (const track of project.worldTracks ?? [])
    for (const event of track.events) if (event.blockId && ids.has(event.blockId)) uses++
  return uses
}

function stateUses(project: Project, match: (state: TrackState) => boolean) {
  let uses = 0
  for (const track of project.worldTracks ?? []) for (const state of track.states) if (match(state)) uses++
  return uses
}

export function trackTargetUses(project: Project, kind: WorldKind, id: string) {
  return stateUses(project, (state) => state.link?.kind === kind && state.link.target === id)
}

export function trackAssetUses(project: Project, id: string) {
  return stateUses(project, (state) => state.assetId === id)
}

const validId = (id: string) => /^[a-zA-Z0-9._-]{1,128}$/.test(id)

// Validate the replacement against the rest of the project. State and event
// identities are independent, but neither can be shared by two tracks.
export function trackProblem(project: Project, track: WorldTrack) {
  const tracks = project.worldTracks ?? []
  const old = tracks.find((t) => t.id === track.id)
  if (
    (!old && tracks.length >= trackLimit) ||
    track.states.length > stateLimit ||
    trackStateCount(project) - (old?.states.length ?? 0) + track.states.length > trackStateLimit ||
    trackEventCount(project) - (old?.events.length ?? 0) + track.events.length > trackEventLimit
  )
    return "worldLimit" as const
  if (!validId(track.id) || !validTitle(track.title)) return "wctInvalidTitle" as const
  if (!validFactNotes(track.notes)) return "wctInvalidNotes" as const
  const entries = new Set(project.world?.entries.map((e) => e.id))
  if (!entries.has(track.entryId)) return "wctInvalidLink" as const
  const labels = new Set<string>()
  const states = new Set<string>()
  const events = new Set<string>()
  const images = new Set(project.assets?.filter((a) => a.mime.startsWith("image/")).map((a) => a.id))
  const targets = {
    entry: entries,
    location: new Set(project.locations?.map((l) => l.id)),
    character: new Set(project.characters.map((c) => c.id)),
  }
  if (!track.states.length) return "wctInvalidLabels" as const
  for (const state of track.states) {
    const label = state.label.trim().toLowerCase()
    if (!validTitle(state.label) || labels.has(label) || !validId(state.id) || states.has(state.id))
      return "wctInvalidLabels" as const
    labels.add(label)
    states.add(state.id)
    const link = state.link
    if (
      (state.assetId !== undefined && !images.has(state.assetId)) ||
      (link &&
        (!targets[link.kind]?.has(link.target) || (link.kind === "entry" && link.target === track.entryId)))
    )
      return "wctInvalidLink" as const
  }
  if (!states.has(track.initial)) return "wctInvalidInitial" as const
  const anchors = new Set<string>()
  for (const event of track.events) {
    if (!validId(event.id) || events.has(event.id) || (!event.expected && !event.next))
      return "wctInvalidEvent" as const
    events.add(event.id)
    if (!validFactNotes(event.note)) return "wctInvalidNotes" as const
    if (
      (event.expected !== undefined && !states.has(event.expected)) ||
      (event.next !== undefined && !states.has(event.next))
    )
      return "wctUsed" as const
    if (event.blockId !== undefined) anchors.add(event.blockId)
  }
  for (const other of tracks) {
    if (other === old) continue
    if (other.states.some((s) => states.has(s.id))) return "wctInvalidLabels" as const
    if (other.events.some((e) => events.has(e.id))) return "wctInvalidEvent" as const
  }
  if (anchors.size) {
    for (const scene of project.scenes) {
      for (const block of scene.blocks) anchors.delete(block.id)
      if (!anchors.size) break
    }
    if (anchors.size) return "wctInvalidLink" as const
  }
}

export function setTrack(project: Project, track: WorldTrack): Project {
  if (trackProblem(project, track)) return project
  const worldTracks = project.worldTracks?.slice() ?? []
  const index = worldTracks.findIndex((t) => t.id === track.id)
  if (index < 0) worldTracks.push(track)
  else worldTracks[index] = track
  return { ...project, worldTracks }
}

export function removeTrack(project: Project, id: string): Project {
  if (!project.worldTracks?.some((track) => track.id === id)) return project
  return { ...project, worldTracks: project.worldTracks.filter((track) => track.id !== id) }
}

// Positions are zero-based among events attached to the same paragraph.
// Detached events retain their authored places but do not run as a group.
export function trackEventPosition(track: WorldTrack, event: TrackEvent) {
  if (!event.blockId) return 0
  let position = 0
  for (const item of track.events) {
    if (item.blockId !== event.blockId) continue
    if (item.id === event.id) break
    position++
  }
  return position
}

export function setTrackEvent(
  track: WorldTrack,
  event: TrackEvent,
  position = trackEventPosition(track, event),
): WorldTrack {
  const events = track.events.slice()
  const index = events.findIndex((e) => e.id === event.id)
  const peers = event.blockId ? events.filter((e) => e.id !== event.id && e.blockId === event.blockId) : []
  const slot = Math.max(0, Math.min(peers.length, position))
  if (
    index >= 0 &&
    (!peers.length || (events[index].blockId === event.blockId && trackEventPosition(track, event) === slot))
  ) {
    events[index] = event
  } else {
    if (index >= 0) events.splice(index, 1)
    const before = peers[slot]
    const at = before
      ? events.indexOf(before)
      : peers.length
        ? events.indexOf(peers.at(-1)!) + 1
        : events.length
    events.splice(at, 0, event)
  }
  return { ...track, events }
}

export function moveTrackEvent(track: WorldTrack, id: string, delta: number): WorldTrack {
  const event = track.events.find((e) => e.id === id)
  if (!event?.blockId || !Number.isInteger(delta) || !delta) return track
  const position = trackEventPosition(track, event) + delta
  if (position < 0 || position >= track.events.filter((e) => e.blockId === event.blockId).length) return track
  return setTrackEvent(track, event, position)
}

export function removeTrackEvent(track: WorldTrack, id: string): WorldTrack {
  const events = track.events.filter((e) => e.id !== id)
  return events.length === track.events.length ? track : { ...track, events }
}

function updateTracks(project: Project, change: (track: WorldTrack) => WorldTrack): Project {
  const tracks = project.worldTracks
  if (!tracks?.length) return project
  const worldTracks = tracks.map(change)
  return worldTracks.some((track, i) => track !== tracks[i]) ? { ...project, worldTracks } : project
}

export function detachTrackBlocks(project: Project, ids: ReadonlySet<string>): Project {
  if (!ids.size) return project
  const matches = (event: TrackEvent) => !!event.blockId && ids.has(event.blockId)
  return updateTracks(project, (track) => {
    if (!track.events.some(matches)) return track
    const events = track.events.map((event) => {
      if (!matches(event)) return event
      const { blockId, ...rest } = event
      return rest
    })
    return { ...track, events }
  })
}

function unlink(project: Project, key: "link" | "assetId", matches: (state: TrackState) => boolean) {
  return updateTracks(project, (track) => {
    if (!track.states.some(matches)) return track
    const states = track.states.map((state) => {
      if (!matches(state)) return state
      const copy = { ...state }
      delete copy[key]
      return copy
    })
    return { ...track, states }
  })
}

export function detachTrackTarget(project: Project, kind: WorldKind, id: string): Project {
  if (kind !== "character" && kind !== "location" && kind !== "entry") return project
  return unlink(project, "link", (state) => state.link?.kind === kind && state.link.target === id)
}

export function detachTrackAsset(project: Project, id: string): Project {
  return unlink(project, "assetId", (state) => state.assetId === id)
}
