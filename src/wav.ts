import { frameOffset, type Session, type TakeAudio, type Row, type Log, type Take } from "./recordingModel.ts"
import type { RecordingSource } from "./recordingModel.ts"
import { castCell } from "./castModel.ts"

export type ApplyAudio = (
  sessionId: string,
  version: number,
  revision: number,
  readIds: string[],
  fit: boolean,
) => Promise<RecordingSource>

export const packLimit = 32 * 1024 * 1024
export const sizeMiB = (bytes: number) => (bytes / 1048576).toFixed(2) + " MiB"
export function slot(row: Row, fps: number) {
  const start = frameOffset(row.inTime, fps)
  const end = frameOffset(row.outTime, fps)
  return start >= 0 && end > start ? Math.round(((end - start) * 1000) / fps) : 0
}

export function concerns(audio: TakeAudio, row: Row, fps: number) {
  const flags: ("waSilent" | "waFull" | "waOver" | "waShort")[] = []
  const length = slot(row, fps)
  if (audio.silent) flags.push("waSilent")
  if (audio.fullScale) flags.push("waFull")
  if (length && audio.durationMs > length) flags.push("waOver")
  if (audio.durationMs < 100) flags.push("waShort")
  return flags
}

export type ImportFile = {
  file: File
  readId: string
  takeId: string
  attach: string
  skip: boolean
  error?: "waLarge" | "waBad"
  info?: TakeAudio
  done?: boolean
  actual?: string
  note?: string
}

// Only the complete issued basename is a key. Take numbers from an external
// recording system are never interpreted as an index in our existing log.
export function matchFilenames(rows: Row[], files: File[]) {
  const names = new Map(rows.map((row) => [row.filename.toLowerCase(), row.readId]))
  return files.map((file) => {
    const name = file.name.toLowerCase()
    return names.get(name) ?? names.get(name.replace(/_t\d{1,4}\.wav$/, ".wav")) ?? ""
  })
}

type Issue =
  | "waDuplicate"
  | "waUsed"
  | "waLimit"
  | "waUnknown"
  | "waWaiting"
  | "waBad"
  | "waLarge"
  | "waChanged"
  | "takeTooLong"
  | "invalid"
export function assignments(session: Session, files: ImportFile[]) {
  const reads = new Set(session.plan.reads.map((r) => r.readId))
  const hashes = new Set<string>()
  const claimed = new Set<string>()
  const counts = new Map<string, number>()
  for (const [id, log] of Object.entries(session.logs)) {
    counts.set(id, log.takes.length)
    for (const t of log.takes) if (t.audio) hashes.add(id + "/" + t.audio.hash)
  }
  function issue(f: ImportFile): Issue | undefined {
    if (f.error) return f.error
    if (!f.info) return "waWaiting"
    if (!reads.has(f.readId)) return "waUnknown"
    const key = f.readId + "/" + f.info.hash
    if (hashes.has(key)) return "waDuplicate"
    const count = counts.get(f.readId) ?? 0
    if (f.attach) {
      const t = session.logs[f.readId]?.takes.find((t) => t.takeId === f.attach)
      if (!t || t.audio) return "waChanged"
      if (claimed.has(f.attach)) return "waUsed"
    } else if (count >= 128) return "waLimit"
    if (!f.attach && (f.note || f.actual)) {
      const encode = new TextEncoder()
      if (encode.encode(f.note ?? "").length > 4096 || encode.encode(f.actual ?? "").length > 16384)
        return "takeTooLong"
      if (/\p{Cc}/u.test(((f.note ?? "") + (f.actual ?? "")).replace(/[\r\n\t]/g, ""))) return "invalid"
    }
    if (!f.skip) {
      if (f.attach) claimed.add(f.attach)
      else counts.set(f.readId, count + 1)
      hashes.add(key)
    }
  }
  return files.map((f) => {
    const problem = f.done ? undefined : issue(f)
    return { f, problem, include: !problem && !f.skip && !f.done }
  })
}

export function ready(log?: Log, changed?: string[]) {
  if (!log?.chosen || log.pickup || changed?.length) return
  const take = log.takes.find((t) => t.takeId === log.chosen)
  if (take?.audio) return { take, audio: take.audio }
}

export function selections(session: Session) {
  return session.packet.reads.flatMap((row, index) => {
    const pick = ready(session.logs[row.readId], session.changes[row.readId])
    if (!pick) return []
    const { lineId } = session.plan.reads[index]
    return [{ row, lineId, index, ...pick, warnings: concerns(pick.audio, row, session.packet.fps) }]
  })
}
export type Selection = ReturnType<typeof selections>[number]

export function delivery(rows: Selection[], selected: Set<string>, link: boolean) {
  const group = rows.filter(({ row }) => selected.has(row.readId))
  const bytes = group.reduce((sum, r) => sum + r.audio.bytes, 0)
  const variants = link && new Set(group.map((r) => r.lineId)).size !== group.length
  const reason: "waConflict" | "waZipLimit" | undefined = variants
    ? "waConflict"
    : bytes > packLimit
      ? "waZipLimit"
      : undefined
  return { bytes, group, reason }
}

// Technical data only. The session alias, performer, filenames from the
// incoming computer, script, actual dialogue and private notes stay out.
export function audioCsv(session: Session) {
  const header = [
    "filename",
    "locale",
    "take",
    "selected",
    "pickup",
    "changed",
    "duration_ms",
    "slot_ms",
    "sample_rate",
    "bits",
    "format",
    "channels",
    "peak",
    "rms",
    "full_scale_samples",
    "leading_ms",
    "trailing_ms",
    "silent",
    "original_bytes",
    "original_sha256",
  ]
  const lines = [header.map(castCell).join(",")]
  for (const row of session.packet.reads) {
    const log = session.logs[row.readId]
    const emit = (take?: Take, i?: number) => {
      const audio = take?.audio
      lines.push(
        [
          row.filename,
          session.plan.locale,
          i === undefined ? "" : i + 1,
          Number(!!take && log?.chosen === take.takeId),
          Number(!!log?.pickup),
          Number(!!session.changes[row.readId]?.length),
          audio?.durationMs ?? "",
          slot(row, session.plan.fps) || "",
          audio?.sampleRate ?? "",
          audio?.bits ?? "",
          audio ? (audio.float ? "float" : "PCM") : "",
          audio?.channels ?? "",
          audio?.peak ?? "",
          audio?.rms ?? "",
          audio?.fullScale ?? "",
          audio?.leadingMs ?? "",
          audio?.trailingMs ?? "",
          audio ? Number(audio.silent) : "",
          audio?.bytes ?? "",
          audio?.hash ?? "",
        ]
          .map(castCell)
          .join(","),
      )
    }
    if (!log?.takes.length) emit()
    else log.takes.forEach(emit)
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n"
}
