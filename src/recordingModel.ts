import { uid, type Block, type Character, type Project, type Scene, type Voice, type VoiceTrack } from "./model.ts"
import { translation } from "./grid.ts"

export const frameRates = [24, 25, 30, 48, 50, 60] as const
export type Sync = "free" | "timed" | "lip"
export type Read = {
  readId: string
  lineId: string
  cueId: string
  direction: string
  listener: string
  variant: string
  sync: Sync
  inTime: string
  outTime: string
}
export type Plan = {
  alias: string
  role: string
  brief: string
  locale: string
  fps: number
  picture: string
  reads: Read[]
}
export type Row = Omit<Read, "lineId" | "cueId"> & {
  filename: string
  scene: number
  cue: string
  cueEmphasis?: Block["emphasis"]
  text: string
  emphasis?: Block["emphasis"]
}
export type Packet = Omit<Plan, "reads"> & { revision: number; reads: Row[] }
export type SessionSummary = {
  sessionId: string
  alias: string
  role: string
  locale: string
  revision: number
  createdAt: number
  version: number
  total: number
  selected: number
  pickups: number
}
export type TakeAudio = {
  hash: string
  cleanHash?: string
  bytes: number
  sampleRate: number
  channels: number
  bits: number
  float: boolean
  frames: number
  durationMs: number
  peak: number
  rms: number
  fullScale: number
  leadingMs: number
  trailingMs: number
  silent: boolean
  peaks?: number[]
}
export type Take = { takeId: string; actual: string; note: string; createdAt: number; audio?: TakeAudio }
export type Log = { takes: Take[]; chosen: string; pickup: string }
export type ChangeReason =
  "missing" | "speaker" | "text" | "translation" | "cue" | "direction" | "listener" | "scene"
export type Session = {
  speaker: string
  summary: SessionSummary
  plan: Plan
  packet: Packet
  currentRevision: number
  changes: Record<string, ChangeReason[]>
  logs: Record<string, Log>
}

export type DraftSummary = {
  draftId: string
  name: string
  version: number
  revision: number
  updatedAt: number
  total: number
}
export type Draft = { summary: DraftSummary; plan: Plan; speaker: string }
export type RecordingSeed = { ids: string[]; locale: string; speaker: string }
export type Source = {
  id: string
  scene: Scene
  sceneIndex: number
  block: Block
  ordinal: number
  speaker?: Character
}
export const maxReads = 2000

// Source order belongs to the script. Session order and every individual
// performance are independent of it, including variants of the same words.
export type RecordingSource = Pick<Project, "id" | "revision" | "characters" | "scenes" | "assets"> & {
  positions?: number[]
  ordinals?: number[][]
}
export function recordingIndex(project: RecordingSource) {
  const blocks = new Map<string, Source>()
  const bySpeaker = new Map<string, Source[]>()
  const incoming = new Map<string, Set<string>>()
  const characters = new Map(project.characters.map((c) => [c.id, c]))
  const clips = new Map(project.assets?.map((asset) => [asset.id, asset.hash]))
  const locales = new Map<string, string>()
  project.scenes.forEach((scene, sceneIndex) => {
    for (const choice of scene.choices) {
      const ids = incoming.get(choice.target) ?? new Set<string>()
      ids.add(scene.id)
      incoming.set(choice.target, ids)
    }
    scene.blocks.forEach((block, ordinal) => {
      const source = {
        id: block.id,
        scene,
        sceneIndex: project.positions?.[sceneIndex] ?? sceneIndex,
        block,
        ordinal: project.ordinals?.[sceneIndex]?.[ordinal] ?? ordinal,
        speaker: characters.get(block.speaker),
      }
      blocks.set(block.id, source)
      if (block.kind !== "dialogue" || !source.speaker) return
      const rows = bySpeaker.get(block.speaker) ?? []
      rows.push(source)
      bySpeaker.set(block.speaker, rows)
      for (const tag of Object.keys(block.meta?.translations ?? {})) locales.set(tag.toLowerCase(), tag)
    })
  })
  return { blocks, bySpeaker, characters, clips, locales, incoming, revision: project.revision, scenes: project.scenes }
}
export type RecordingIndex = ReturnType<typeof recordingIndex>
export type RecordingSelection = {
  speaker?: string
  locale: string
  sceneId?: string
  voice?: string
  query: string
  offset: number
  limit: number
}

export type QueueLine = { scene: number; text: string; voice: Voice }

// A translation never inherits the source take, even before its first session.
export function recordingTrack(block: Block, locale: string): VoiceTrack {
  return locale
    ? block.meta?.voiceTracks?.[locale.toLowerCase()] ?? {}
    : { voice: block.meta?.voice, audioId: block.timing?.audioId }
}

export type RecordingBatch = {
  total: number
  lineIds: string[]
  rows: QueueLine[]
  first: number | null
  last: number | null
  unapproved: number
}

// Match the paged recording queue against the open document, including edits
// that have not reached storage. Only the current page needs text previews.
export function recordingBatch(
  index: RecordingIndex,
  { speaker, locale, sceneId, voice, query, offset, limit }: RecordingSelection,
): RecordingBatch {
  const batch: RecordingBatch = { total: 0, unapproved: 0, lineIds: [], rows: [], first: null, last: null }
  // Rust folds each character independently, including a word-final capital sigma.
  const fold = (text: string) => text.normalize("NFC").replaceAll("Σ", "σ").toLowerCase()
  const needle = fold(query.trim())
  for (const { id, scene, sceneIndex, block } of index.bySpeaker.get(speaker ?? "") ?? []) {
    if (scene.omitted || (sceneId && scene.id !== sceneId) || !/[^\p{White_Space}\p{Cc}]/u.test(block.text))
      continue
    const status = recordingTrack(block, locale).voice ?? "pending"
    if (voice && voice !== status) continue
    if (needle && !fold(block.text).includes(needle)) {
      const target = locale ? translation(block, locale) : undefined
      if (!target || !fold(target.text).includes(needle)) continue
    }
    const text = locale ? wording(block, locale) : block.text
    if (!text) {
      batch.unapproved++
      continue
    }
    const position = batch.total++
    if (position < offset || batch.rows.length >= limit) continue
    batch.first ??= sceneIndex
    batch.last = sceneIndex
    const prefix = text.match(/^.{0,180}/su)![0]
    batch.lineIds.push(id)
    batch.rows.push({
      scene: sceneIndex + 1,
      text: prefix + (prefix.length < text.length ? "…" : ""),
      voice: status,
    })
  }
  return batch
}

export function wording(b: Block, locale: string) {
  if (!locale) return b.text.trim() ? b.text : ""
  if (b.kind !== "dialogue") return ""
  const tr = translation(b, locale)
  return tr?.status === "final" && tr.text.trim() ? tr.text : ""
}

export function asRead(lineId: string): Read {
  return {
    readId: uid(),
    lineId,
    cueId: "",
    direction: "",
    listener: "",
    variant: "",
    sync: "free",
    inTime: "",
    outTime: "",
  }
}
export function blankDraft(speaker: string, locale = "", ids: string[] = []): Draft {
  return {
    speaker,
    summary: { draftId: uid(), name: "", version: 0, revision: 0, updatedAt: 0, total: 0 },
    plan: { alias: "", role: "", brief: "", locale, fps: 24, picture: "", reads: ids.map(asRead) },
  }
}
export function seedDraft(index: RecordingIndex, seed: RecordingSeed): Draft {
  const { ids, speaker, locale } = seed
  const roles = new Set(ids.map((id) => index.blocks.get(id)?.speaker?.id).filter(Boolean))
  const selected = speaker || (roles.size === 1 ? [...roles][0] : "") || ""
  const eligible = ids.filter((id) => index.blocks.get(id)?.speaker?.id === selected)
  return blankDraft(selected, locale, eligible.length <= maxReads ? eligible : [])
}
export function addVariant(reads: Read[], index: number): Read[] {
  const prior = reads[index]
  if (!prior || reads.length >= maxReads) return reads
  const names = new Set(
    reads.filter((r) => r.lineId === prior.lineId).map((r) => r.variant.trim().toLowerCase()),
  )
  let n = 2
  while (names.has(String(n))) n++
  return [
    ...reads.slice(0, index + 1),
    { ...prior, readId: uid(), variant: String(n) },
    ...reads.slice(index + 1),
  ]
}
export function frameOffset(value: string, fps: number) {
  if (!/^\d{2}:\d{2}:\d{2}:\d{2}$/.test(value)) return -1
  const [hours, minutes, seconds, frames] = value.split(":").map(Number)
  return minutes >= 60 || seconds >= 60 || frames >= fps
    ? -1
    : ((hours * 60 + minutes) * 60 + seconds) * fps + frames
}
export function timeValid(read: Read, fps: number) {
  if (!read.inTime && !read.outTime && read.sync === "free") return true
  const start = frameOffset(read.inTime, fps)
  return start >= 0 && frameOffset(read.outTime, fps) > start
}

type ReadError = "recExclude" | "recDifferent" | "recTimeError" | "recDuplicate" | "recCueError"
export function checkReads(index: RecordingIndex, draft: Draft) {
  const issues = new Map<string, ReadError>()
  const variants = new Set<string>()
  const { plan, speaker } = draft
  for (const read of plan.reads) {
    const src = index.blocks.get(read.lineId)
    const cue = index.blocks.get(read.cueId)
    const variant = JSON.stringify([read.lineId, read.variant.trim().toLowerCase()])
    if (!src || src.block.kind !== "dialogue" || !src.speaker || !wording(src.block, plan.locale))
      issues.set(read.readId, "recExclude")
    else if (src.speaker.id !== speaker) issues.set(read.readId, "recDifferent")
    else if (
      read.cueId &&
      (!cue || cue.id === read.lineId || cue.block.kind === "transition" || !wording(cue.block, plan.locale))
    )
      issues.set(read.readId, "recCueError")
    else if (variants.has(variant)) issues.set(read.readId, "recDuplicate")
    else if (!timeValid(read, plan.fps)) issues.set(read.readId, "recTimeError")
    variants.add(variant)
  }
  return issues
}
export function pickups(session: Session) {
  return session.plan.reads.filter((r) => session.logs[r.readId]?.pickup || session.changes[r.readId]?.length)
}

export type VoiceUpdate = {
  line: Source
  text: string
  before: "pending" | "recorded" | "pickup"
  after: "recorded" | "pickup"
  needsLink: boolean
}

// Each language has its own status. A requested pickup supersedes any selected
// takes, while a changed variant makes the entire line ineligible.
export function voiceUpdates(session: Session, index: RecordingIndex): VoiceUpdate[] {
  const { locale } = session.plan
  if (
    session.currentRevision !== index.revision ||
    (session.packet.locale ?? "").toLowerCase() !== locale.toLowerCase()
  ) return []
  const groups = new Map<string, { valid: boolean; complete: boolean; pickup: boolean; clips: TakeAudio[] }>()
  for (const [i, read] of session.plan.reads.entries()) {
    const group = groups.get(read.lineId) ?? {
      valid: true,
      complete: true,
      pickup: false,
      clips: [] as TakeAudio[],
    }
    const log = session.logs[read.readId]
    const row = session.packet.reads[i]
    const block = index.blocks.get(read.lineId)?.block
    if (
      block?.kind !== "dialogue" ||
      block.speaker !== session.speaker ||
      row?.readId !== read.readId ||
      !row.text ||
      wording(block, locale) !== row.text ||
      session.changes[read.readId]?.length
    )
      group.valid = false
    group.complete &&= !!log?.chosen
    group.pickup ||= !!log?.pickup
    const selected = log?.takes?.find((take) => take.takeId === log.chosen)
    if (selected?.audio) group.clips.push(selected.audio)
    groups.set(read.lineId, group)
  }
  const eligible: VoiceUpdate[] = []
  for (const [id, group] of groups) {
    if (!group.valid || (!group.pickup && !group.complete)) continue
    const line = index.blocks.get(id)!
    const track = recordingTrack(line.block, locale)
    const before = track.voice ?? "pending"
    const after = group.pickup ? "pickup" : "recorded"
    const linked = index.clips.get(track.audioId ?? "")
    // Older takes lack a clean digest. Rust checks the original bytes on apply.
    const needsLink =
      after === "recorded" &&
      !!linked &&
      group.clips.length > 0 &&
      group.clips.every((clip) => !!clip.cleanHash && clip.hash !== linked && clip.cleanHash !== linked)
    if (before !== after) eligible.push({ line, text: wording(line.block, locale), before, after, needsLink })
  }
  return eligible
}
// Reissue keeps the stable read IDs and delivery filenames. A missing line
// stays visible for explicit removal. Never silently substitute a new line.
export function fromSession(session: Session, speaker: string, onlyChanges: boolean): Draft {
  const { plan } = session
  const copy = blankDraft(speaker)
  return { ...copy, plan: { ...plan, reads: onlyChanges ? pickups(session) : plan.reads } }
}
export function cueMatches(
  index: RecordingIndex,
  source: Source,
  locale: string,
  query: string,
  scope: "incoming" | "scene" | "all",
) {
  const text = query.trim().toLowerCase()
  const prior = index.incoming.get(source.scene.id)
  const rows: Source[] = []
  for (const c of index.blocks.values()) {
    if (c.id === source.id || c.block.kind === "transition") continue
    if (scope === "scene" && (c.scene.id !== source.scene.id || c.ordinal >= source.ordinal)) continue
    if (scope === "incoming" && !prior?.has(c.scene.id)) continue
    const line = wording(c.block, locale)
    if (!line) continue
    if (
      !text ||
      [c.id, c.scene.productionNumber, c.scene.title, c.speaker?.name, line].some((v) =>
        v?.toLowerCase().includes(text),
      )
    )
      rows.push(c)
  }
  return rows
}
