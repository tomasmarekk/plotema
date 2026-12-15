import { uid, type Scene, type Panel, type Shot, type Project } from "./model.ts"
import type { TimingPlan } from "./timing.ts"

export type Frame = {
  shot: Shot
  panel: Panel
  index: number
  s: number
  p: number
  start: number
  end: number
}

export const panelLimit = 3000,
  shotLimit = 1000,
  maximumMs = 3600000
export function validSpan(ms: number) {
  return Number.isInteger(ms) && ms > 0 && ms <= maximumMs
}
export function pictureTrack(shots: Shot[]) {
  const frames: Frame[] = []
  let duration = 0
  const byId = new Map<string, Frame>()
  const starts: Frame[] = []
  const setups = new Map<string, Frame[]>()
  let minutes = 0
  for (const [s, shot] of shots.entries()) {
    minutes += shot.minutes
    for (const [p, panel] of shot.panels.entries()) {
      const f = { shot, panel, s, p, index: frames.length, start: duration, end: duration + panel.durationMs }
      duration = f.end
      frames.push(f)
      if (!p) starts.push(f)
      byId.set(panel.id, f)
      const setup = shot.setup.trim()
      if (!setups.has(setup)) setups.set(setup, [])
      setups.get(setup)!.push(f)
    }
  }
  // The interval is half-open. During a sound tail the last picture is held.
  function at(ms: number) {
    let lo = 0,
      hi = frames.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (frames[mid].start <= ms) lo = mid + 1
      else hi = mid
    }
    return frames[Math.max(0, lo - 1)] as Frame | undefined
  }
  const unassigned = setups.get("") ?? []
  setups.delete("")
  return {
    frames,
    starts,
    minutes,
    byId,
    duration,
    at,
    bySetup: [...setups.values()].flat().concat(unassigned),
  }
}
export type Track = ReturnType<typeof pictureTrack>
export function withShots(project: Project, scene: Scene, shots: Shot[]): Project {
  if (scene.shots === shots) return project
  const next = { ...scene, shots: shots.length ? shots : undefined }
  return { ...project, scenes: project.scenes.map((x) => (x === scene ? next : x)) }
}
export function move<T>(rows: T[], from: number, to: number): T[] {
  if (from < 0 || to < 0 || from >= rows.length || to >= rows.length || from === to) return rows
  const next = rows.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}
function replace(shots: Shot[], f: Frame, ...items: Shot[]) {
  if (shots[f.s] !== f.shot || f.shot.panels[f.p] !== f.panel) return shots
  return [...shots.slice(0, f.s), ...items, ...shots.slice(f.s + 1)]
}
export function trim(shots: Shot[], f: Frame, ms: number) {
  if (!validSpan(ms) || ms === f.panel.durationMs) return shots
  const panels = f.shot.panels.slice()
  panels[f.p] = { ...f.panel, durationMs: ms }
  return replace(shots, f, { ...f.shot, panels })
}
export function splicePanel(shots: Shot[], f: Frame, at: number) {
  if (!validSpan(at - f.start) || !validSpan(f.end - at) || pictureTrack(shots).frames.length >= panelLimit)
    return shots
  const panels = f.shot.panels.slice()
  panels.splice(
    f.p,
    1,
    { ...f.panel, durationMs: at - f.start },
    { ...f.panel, id: uid(), durationMs: f.end - at },
  )
  return replace(shots, f, { ...f.shot, panels })
}
export type Revision =
  | "removePanel"
  | "removeShot"
  | "newShot"
  | "join"
  | "clone"
  | "earlier"
  | "later"
  | "panelLeft"
  | "panelRight"
export function revise(shots: Shot[], f: Frame, op: Revision) {
  const { shot, p, s } = f
  const panels = shot.panels
  if (shots[s] !== shot || panels[p] !== f.panel) return shots
  switch (op) {
    case "removePanel":
      return panels.length === 1
        ? shots
        : replace(shots, f, { ...shot, panels: panels.filter((x) => x !== f.panel) })
    case "removeShot":
      return replace(shots, f)
    case "newShot":
      return p === 0 || shots.length >= shotLimit
        ? shots
        : replace(
            shots,
            f,
            { ...shot, panels: panels.slice(0, p) },
            { ...shot, id: uid(), minutes: 0, panels: panels.slice(p) },
          )
    case "join": {
      if (!s) return shots
      const prev = shots[s - 1]
      return [
        ...shots.slice(0, s - 1),
        { ...prev, panels: [...prev.panels, ...panels] },
        ...shots.slice(s + 1),
      ]
    }
    case "clone":
      return shots.length >= shotLimit || pictureTrack(shots).frames.length + panels.length > panelLimit
        ? shots
        : replace(shots, f, shot, { ...shot, id: uid(), panels: panels.map((a) => ({ ...a, id: uid() })) })
    case "earlier":
    case "later":
      return move(shots, s, s + (op === "earlier" ? -1 : 1))
    case "panelLeft":
    case "panelRight": {
      const next = move(panels, p, p + (op === "panelLeft" ? -1 : 1))
      return next === panels ? shots : replace(shots, f, { ...shot, panels: next })
    }
  }
}
// A cut moves without changing the later panels or total picture duration.
export function roll(shots: Shot[], track: Track, f: Frame, at: number) {
  const prev = track.frames[f.index - 1]
  if (
    !prev ||
    prev.end === at ||
    !validSpan(at - prev.start) ||
    !validSpan(f.end - at) ||
    track.frames[f.index] !== f
  )
    return shots
  const next = trim(shots, prev, at - prev.start)
  if (next === shots) return shots
  return trim(next, { ...f, shot: next[f.s] }, f.end - at)
}
export function draftShots(scene: Scene, plan: TimingPlan, from: number, to: number): Shot[] {
  const cues = plan.cues.slice(from, to + 1)
  const shots = scene.shots ?? []
  if (
    from < 0 ||
    to >= plan.cues.length ||
    !cues.length ||
    shots.length + cues.length > shotLimit ||
    pictureTrack(shots).frames.length + cues.length > panelLimit
  )
    return []
  const end = Math.max(...cues.map((c) => c.endMs))
  // Resolve overlapping starts with a single picture edit. Simultaneous lines
  // share the time up to the next start, with no fractional milliseconds.
  const result: Shot[] = []
  let cursor = from === 0 ? 0 : cues[0].startMs
  for (let i = 0; i < cues.length;) {
    let j = i + 1
    while (j < cues.length && cues[j].startMs === cues[i].startMs) j++
    const start = cursor,
      stop = cues[j]?.startMs ?? end
    for (let k = i; k < j; k++) {
      const line = scene.blocks[from + k],
        cue = cues[k]
      const boundary = start + Math.floor(((stop - start) * (k - i + 1)) / (j - i))
      const durationMs = boundary - cursor
      if (!validSpan(durationMs) || line?.id !== cue.lineId) return []
      cursor = boundary
      result.push({
        id: uid(),
        title: "",
        framing: "",
        movement: "",
        setup: "",
        lens: "",
        minutes: 0,
        notes: "",
        castIds: line.speaker ? [line.speaker] : [],
        panels: [{ id: uid(), durationMs, action: "", lineId: line.id }],
      })
    }
    i = j
  }
  return result
}

// Collapse runs of indistinguishable cuts only for display. Hit tests and
// exports still use the full, millisecond-accurate edit. Cue ends may overlap.
export function timeBands<T extends { start: number; end: number } | { startMs: number; endMs: number }>(
  items: T[],
  scale: number,
  left: number,
  right: number,
) {
  const bands: { first: T; start: number; end: number; count: number }[] = []
  for (const item of items) {
    const start = ("start" in item ? item.start : item.startMs) * scale
    if (start > right) break
    const end = ("end" in item ? item.end : item.endMs) * scale
    if (end < left) continue
    const previous = bands.at(-1)
    if (
      previous &&
      start - previous.start < 8 &&
      start - previous.end < 2 &&
      end - start < 8 &&
      previous.end - previous.start < 12
    ) {
      previous.end = Math.max(previous.end, end)
      previous.count++
    } else if (previous && start === previous.start) {
      previous.end = Math.max(previous.end, end)
      previous.count++
    } else bands.push({ start, end, first: item, count: 1 })
  }
  return bands
}
