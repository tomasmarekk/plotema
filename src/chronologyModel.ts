import type { Project, Scene, StoryEvent, WorldKind } from "./model"
import { palette, uid } from "./model.ts"

export type ContinuityIssue = {
  kind: "overlap" | "order" | "undated"
  eventId: string
  otherId: string
  characterId?: string
  delta?: number
}
export type Continuity = { issues: ContinuityIssue[]; truncated: boolean }
export type Move = { id: string; start: number }
export const eventLimit = 5_000_000 * 1440
const minute = 60_000
const pad = (n: number) => String(n).padStart(2, "0")

// Use UTC only as calendar arithmetic. Story time is independent of the editor's time zone.
function midnight(date: string) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)) return
  const ms = Date.parse(date + "T00:00:00Z")
  if (Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date) return ms / minute
}
export function storyMinute(date: string, origin: string) {
  const d = midnight(date),
    o = midnight(origin)
  if (d !== undefined && o !== undefined) return d - o
}
export function storyDate(start: number, origin?: string) {
  const o = origin && midnight(origin)
  if (typeof o !== "number" || !Number.isSafeInteger(start) || Math.abs(start) > 2 * eventLimit) return ""
  const date = new Date((o + start) * minute)
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return ""
  return date.toISOString().slice(0, 10)
}
export function formatStoryTime(start: number, origin: string | undefined, dayLabel: string) {
  const days = Math.floor(start / 1440)
  const time = start - days * 1440
  return (
    (storyDate(start, origin) || dayLabel + " " + (days + 1)) +
    " " +
    pad(Math.floor(time / 60)) +
    ":" +
    pad(time % 60)
  )
}
export function span(minutes: number, daysLabel: string) {
  return (
    (minutes >= 1440 ? Math.floor(minutes / 1440) + " " + daysLabel + " " : "") +
    pad(Math.floor(minutes / 60) % 24) +
    ":" +
    pad(minutes % 60)
  )
}
export function successorIds(events: StoryEvent[], id: string) {
  const edges = new Map<string, string[]>()
  for (const e of events)
    for (const prev of e.after) {
      if (!edges.has(prev.eventId)) edges.set(prev.eventId, [])
      edges.get(prev.eventId)!.push(e.id)
    }
  const found = new Set([id])
  for (const key of found) for (const next of edges.get(key) ?? []) found.add(next)
  found.delete(id)
  return found
}
export function detachEventTarget(project: Project, kind: WorldKind, id: string) {
  if (!project.events?.length || kind === "variable" || kind === "entry") return project
  const events = project.events.map((e) => {
    if (kind === "scene" && e.sceneId === id) return { ...e, sceneId: undefined }
    if (kind === "location" && e.locationId === id) return { ...e, locationId: undefined }
    if (kind === "character" && e.characterIds.includes(id))
      return { ...e, characterIds: e.characterIds.filter((c) => c !== id) }
    if (kind === "storyline" && e.storylineIds.includes(id))
      return { ...e, storylineIds: e.storylineIds.filter((a) => a !== id) }
    return e
  })
  return events.some((e, i) => e !== project.events![i]) ? { ...project, events } : project
}
export function deleteEvent(project: Project, id: string) {
  return {
    ...project,
    events: project.events
      ?.filter((e) => e.id !== id)
      .map((e) =>
        e.after.some((a) => a.eventId === id) ? { ...e, after: e.after.filter((a) => a.eventId !== id) } : e,
      ),
  }
}
export function applyMoves(project: Project, moves: Move[]) {
  const times = new Map(moves.map((m) => [m.id, m.start]))
  return {
    ...project,
    events: project.events?.map((e) => (times.has(e.id) ? { ...e, start: times.get(e.id) } : e)),
  }
}
export function withinEventLimits(events: Pick<StoryEvent, "characterIds" | "storylineIds" | "after">[]) {
  return (
    events.length <= 10_000 &&
    events.reduce((n, e) => n + e.after.length + e.storylineIds.length + e.characterIds.length, 0) <= 100_000
  )
}
export function draftEvent(start?: number, previous?: StoryEvent): StoryEvent {
  return {
    id: uid(),
    title: "",
    description: "",
    color: previous?.color ?? palette[0],
    status: "draft",
    start,
    duration: 60,
    characterIds: previous?.characterIds ?? [],
    storylineIds: previous?.storylineIds ?? [],
    branch: previous?.branch ?? "",
    locationId: previous?.locationId,
    after: previous ? [{ eventId: previous.id, delay: 0 }] : [],
  }
}
export function eventSources(project: Project) {
  const arcs = new Map(project.storylines?.map((a) => [a.id, a]))
  const beats = new Map<string, Set<string>>()
  for (const a of arcs.values())
    for (const b of a.beats)
      if (b.sceneId) {
        if (!beats.has(b.sceneId)) beats.set(b.sceneId, new Set())
        beats.get(b.sceneId)!.add(a.id)
      }
  const known = new Set(project.events?.map((e) => e.sceneId))
  function details(s: Scene) {
    const characterIds = new Set(s.castIds)
    for (const b of s.blocks) {
      if (b.speaker) characterIds.add(b.speaker)
      if (b.meta?.listener) characterIds.add(b.meta.listener)
    }
    const storylineIds = Array.from(new Set([...(s.storylineIds ?? []), ...(beats.get(s.id) ?? [])]))
    return {
      sceneId: s.id,
      title: s.title,
      description: s.synopsis,
      status: s.status,
      locationId: s.locationId,
      characterIds: [...characterIds],
      storylineIds,
      color: arcs.get(storylineIds[0])?.color ?? palette[0],
    }
  }
  return {
    missing: project.scenes.filter((s) => !known.has(s.id) && !s.omitted),
    details,
    fromScene(s: Scene): StoryEvent {
      return { ...draftEvent(), ...details(s) }
    },
  }
}

export const clearLens = {
  q: "",
  scene: "",
  location: "",
  character: "",
  arc: "",
  branch: "",
  status: "",
  scope: "",
}
export type Lens = typeof clearLens
export function chronologyIndex(project: Project) {
  const scenes = new Map(project.scenes.map((s, i) => [s.id, { ...s, index: i }]))
  const locations = new Map(project.locations?.map((l) => [l.id, l.name]))
  const cast = new Map(project.characters.map((c) => [c.id, c.name]))
  const arcs = new Map(project.storylines?.map((a) => [a.id, a.title]))
  const events = new Map(project.events?.map((e) => [e.id, e]))
  const branches = [...new Set(project.events?.map((e) => e.branch).filter(Boolean))].sort()
  const byTime = (a: StoryEvent, b: StoryEvent) => (a.start ?? Infinity) - (b.start ?? Infinity) || 0
  const sceneIndex = (e: StoryEvent) => scenes.get(e.sceneId ?? "")?.index ?? Infinity
  const byScene = (a: StoryEvent, b: StoryEvent) => sceneIndex(a) - sceneIndex(b) || byTime(a, b)
  const reverse = new Set<string>()
  const last = new Map<string, StoryEvent>()
  let shared: StoryEvent | undefined
  for (const e of [...events.values()].sort(byScene)) {
    if (e.start === undefined || !e.sceneId) continue
    const branch = last.get(e.branch)
    const previous = branch && (!shared || sceneIndex(branch) > sceneIndex(shared)) ? branch : shared
    if (previous && previous.sceneId !== e.sceneId && previous.start! > e.start) reverse.add(e.id)
    if (e.branch) last.set(e.branch, e)
    else shared = e
  }
  return { scenes, locations, cast, arcs, events, branches, reverse, byTime, byScene }
}
export type ChronologyIndex = ReturnType<typeof chronologyIndex>
export function visibleEvents(
  index: ChronologyIndex,
  lens: Lens,
  warnings: Set<string>,
  scriptOrder: boolean,
) {
  const { events, scenes, locations, cast, arcs } = index
  const q = lens.q.trim().toLocaleLowerCase()
  const match = (s?: string) => s?.toLocaleLowerCase().includes(q)
  return [...events.values()]
    .filter(
      (e) =>
        (!lens.scene || e.sceneId === lens.scene) &&
        (!lens.location || e.locationId === lens.location) &&
        (!lens.character || e.characterIds.includes(lens.character)) &&
        (!lens.arc || e.storylineIds.includes(lens.arc)) &&
        (!lens.branch || !e.branch || e.branch === lens.branch) &&
        (!lens.status || e.status === lens.status) &&
        (lens.scope === "unscheduled"
          ? e.start === undefined
          : lens.scope === "outsideScript"
            ? !e.sceneId
            : lens.scope === "continuity"
              ? warnings.has(e.id)
              : true) &&
        (!q ||
          match(e.title) ||
          match(e.description) ||
          match(e.branch) ||
          match(scenes.get(e.sceneId ?? "")?.title) ||
          match(locations.get(e.locationId ?? "")) ||
          e.characterIds.some((c) => match(cast.get(c))) ||
          e.storylineIds.some((a) => match(arcs.get(a)))),
    )
    .sort(scriptOrder ? index.byScene : index.byTime)
}
export function suggestedDelay(index: ChronologyIndex, issue: ContinuityIssue) {
  if (issue.kind === "order") return issue.delta
  if (issue.kind !== "overlap") return
  const earlier = index.events.get(issue.otherId),
    later = index.events.get(issue.eventId)
  if (earlier?.start === undefined || later?.start === undefined) return
  // A point occupies its minute. A contained interval must clear the full remaining span.
  const delay = earlier.start + Math.max(1, earlier.duration) - later.start
  if (delay > 0 && later.start + delay <= eventLimit) return delay
}
