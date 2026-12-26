import type { Block, Project, Scene, Timing } from "./model"
import { translation } from "./grid.ts"

// The Rust clock validates the same project shape for playback and export.
// Only the requested scene bodies, audio links, speakers and selected wording
// are needed. Repeated visits stay in the separate subtitle sequence.
export function timingSource(project: Project, scenes: Scene[], locale: string, mode: "clock" | "dubs" = "clock"): Project {
  const cast = new Set<string>()
  const linked = new Set<string>()
  const seen = new Set<string>()
  const selected: Scene[] = []
  for (const scene of scenes) {
    if (seen.has(scene.id)) continue
    seen.add(scene.id)
    const blocks = scene.blocks.map((block) => {
      const { id, kind, speaker, text, timing } = block
      if (speaker) cast.add(speaker)
      const row: Block = { id, kind, speaker, text }
      if (mode === "clock" && timing) {
        row.timing = timing
        if (timing.audioId) linked.add(timing.audioId)
      }
      const value = locale && translation(block, locale)
      if (value) {
        row.meta = { translations: { [locale]: value } }
        if (mode === "dubs") {
          const tag = locale.toLowerCase()
          const track = block.meta?.voiceTracks?.[tag]
          if (track?.audioId && track.voice === "recorded") {
            row.meta.voiceTracks = { [tag]: track }
            linked.add(track.audioId)
          }
        }
      }
      return row
    })
    selected.push({
      id: scene.id, title: scene.title, status: scene.status, heading: "", synopsis: "", notes: "",
      blocks, choices: [],
    })
  }
  return {
    id: project.id, title: project.title, revision: project.revision, updatedAt: project.updatedAt,
    scenes: selected,
    characters: project.characters.filter((c) => cast.has(c.id))
      .map(({ id, name, color }) => ({ id, name, color, description: "" })),
    assets: linked.size ? project.assets?.filter((a) => linked.has(a.id))
      .map(({ id, name, mime, hash, bytes }) => ({ id, name, mime, hash, bytes, description: "" })) : [],
  }
}

export type TimingCue = {
  lineId: string
  startMs: number
  endMs: number
  text: string
  missing: boolean
  estimated: boolean
  clamped: boolean
  // Preview only. Absent keeps the source clip, null silences missing dialogue.
  dubHash?: string | null
}
export type TimingPlan = { durationMs: number; cues: TimingCue[] }

export function dubPlan(plan: TimingPlan, blocks: Block[], dubs: ReadonlyMap<string, string>): TimingPlan {
  return {
    ...plan,
    cues: plan.cues.map((cue, i) => blocks[i].kind === "dialogue"
      ? { ...cue, dubHash: dubs.get(cue.lineId) ?? null }
      : cue),
  }
}

export function hasCueAudio(cue: TimingCue, block: Block) {
  return cue.dubHash === undefined ? !!block.timing?.audioId : !!cue.dubHash
}

export function formatClock(ms: number) {
  const value = Math.max(0, Math.round(ms))
  const pad = (n: number) => String(Math.floor(n)).padStart(2, "0")
  const hours = Math.floor(value / 3600000)
  return (
    (hours ? hours + ":" : "") +
    pad((value / 60000) % 60) +
    ":" +
    pad((value / 1000) % 60) +
    "." +
    String(value % 1000).padStart(3, "0")
  )
}

export function parseClock(text: string): number | undefined {
  const match = /^(?:(?:(\d{1,8}):)?(\d{1,2}):)?(\d{1,9})(?:[.,](\d{1,3}))?$/.exec(text.trim())
  if (!match) return
  const [, hours, minutes, seconds, fraction = ""] = match
  if (
    (minutes !== undefined && (+seconds > 59 || seconds.length !== 2)) ||
    (hours !== undefined && (+minutes > 59 || minutes.length !== 2))
  )
    return
  return (
    ((Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * 60 + Number(seconds)) * 1000 +
    Number(fraction.padEnd(3, "0"))
  )
}

export function sameTiming(a?: Timing, b?: Timing) {
  return (
    a?.durationMs === b?.durationMs &&
    a?.gapMs === b?.gapMs &&
    a?.audioId === b?.audioId &&
    a?.offsetMs === b?.offsetMs
  )
}

export function patchTiming(block: Block, patch: Partial<Timing>): Block {
  const timing = { ...block.timing, ...patch }
  if (!timing.audioId || !timing.offsetMs) delete timing.offsetMs
  if (!timing.gapMs) delete timing.gapMs
  if (!timing.durationMs) delete timing.durationMs
  if (!timing.audioId) delete timing.audioId
  if (sameTiming(block.timing, timing)) return block
  return { ...block, timing: Object.keys(timing).length ? timing : undefined }
}
export function unlinkAudio(scene: Scene, id: string) {
  let changed = false
  const blocks = scene.blocks.map((block) => {
    let next = block.timing?.audioId === id ? patchTiming(block, { audioId: undefined }) : block
    const tracks = block.meta?.voiceTracks
    if (tracks && Object.values(tracks).some((t) => t.audioId === id)) {
      const voiceTracks = { ...tracks }
      for (const [locale, track] of Object.entries(tracks)) {
        if (track.audioId === id) voiceTracks[locale] = { voice: track.voice === "recorded" ? "pickup" : track.voice }
      }
      next = { ...next, meta: { ...next.meta, voiceTracks } }
    }
    if (next !== block) changed = true
    return next
  })
  return changed ? { ...scene, blocks } : scene
}

// For a drag, reuse the engine's exact durations. The next server response
// also resolves new estimates and language changes from the current script.
export function retime(plan: TimingPlan, scene: Scene, id: string, patch: Partial<Timing>): TimingPlan {
  let durationMs = 0,
    previousEnd = 0,
    previousStart = 0
  const cues = plan.cues.map((cue, i) => {
    const block = scene.blocks[i]
    const edit = cue.lineId === id
    const timing = edit ? { ...block?.timing, ...patch } : block?.timing
    const desired = previousEnd + (timing?.gapMs ?? 0)
    const startMs = Math.max(previousStart, desired)
    const endMs = startMs + (edit ? (patch.durationMs ?? cue.endMs - cue.startMs) : cue.endMs - cue.startMs)
    previousStart = startMs
    previousEnd = endMs
    durationMs = Math.max(durationMs, endMs)
    const estimated = edit && patch.durationMs !== undefined ? false : cue.estimated
    if (
      startMs === cue.startMs &&
      endMs === cue.endMs &&
      cue.clamped === (startMs !== desired) &&
      estimated === cue.estimated
    )
      return cue
    return { ...cue, startMs, endMs, clamped: startMs !== desired, estimated }
  })
  return { durationMs, cues }
}

// Prefix maxima let playback skip expired spans while retaining earlier
// voices that extend past intervening shorter cues.
export function indexTimes(cues: TimingCue[]) {
  const last: number[] = []
  for (const cue of cues) last.push(Math.max(last.at(-1) ?? 0, cue.endMs))
  return (time: number, limit = 32) => {
    let lo = 0,
      hi = cues.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (cues[mid].startMs <= time) lo = mid + 1
      else hi = mid
    }
    const indices: number[] = []
    for (let i = lo - 1; i >= 0 && last[i] > time && indices.length < limit; i--) {
      if (cues[i].endMs > time) indices.push(i)
    }
    return indices.reverse()
  }
}

const graphemes =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null
export function graphemeCount(text: string) {
  if (!/[^\x00-\x7f]|\r\n/.test(text)) return text.length
  if (!graphemes) return Array.from(text.replace(/\r\n/g, "\n")).length
  let count = 0
  for (const _ of graphemes.segment(text)) count++
  return count
}

export function characterCount(text: string) {
  return graphemeCount(text.trim().replace(/\s+/gu, " "))
}

export function subtitleLocales(scenes: Scene[]) {
  const options = new Map<string, string>()
  for (const scene of scenes)
    for (const block of scene.blocks)
      if (block.kind === "dialogue") {
        for (const name of Object.keys(block.meta?.translations ?? {})) {
          if (!options.has(name.toLowerCase())) options.set(name.toLowerCase(), name)
        }
      }
  return [...options.values()].sort((a, b) => a.localeCompare(b))
}

export function subtitleStats(scenes: Scene[], locale: string) {
  let spoken = 0,
    missing = 0,
    unapproved = 0,
    estimated = 0
  for (const s of scenes)
    for (const b of s.blocks) {
      if (b.timing?.durationMs === undefined) estimated++
      if (b.kind !== "dialogue" || !b.text.trim()) continue
      spoken++
      if (locale) {
        const target = translation(b, locale)
        if (!target?.text.trim()) missing++
        else if (target.status !== "final") unapproved++
      }
    }
  return { spoken, missing, unapproved, estimated }
}
