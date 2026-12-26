import type { Asset, Block } from "./model"
import { indexTimes, type TimingCue } from "./timing.ts"

export type AudioChoice = Asset & { position: number; duplicate: boolean }

// Keep the original catalog order across searches, including intervening artwork.
export function audioChoices(assets: Asset[] = []): AudioChoice[] {
  const names = new Map<string, number>()
  for (const a of assets) {
    if (a.mime.startsWith("audio/")) names.set(a.name, (names.get(a.name) ?? 0) + 1)
  }
  const clips = []
  for (const [position, a] of assets.entries()) {
    if (a.mime.startsWith("audio/")) clips.push({ ...a, position, duplicate: names.get(a.name)! > 1 })
  }
  return clips
}

export function clipLabel(clip: AudioChoice) {
  return clip.duplicate ? clip.name + " · #" + (clip.position + 1) : clip.name
}

type Clip = TimingCue & { hash: string; offset: number }

export function cueAudio(assets: Asset[] | undefined, blocks: Block[], cues: TimingCue[]) {
  const sounds = new Map(assets?.filter((a) => a.mime.startsWith("audio/")).map((a) => [a.id, a.hash]))
  const clips: Clip[] = []
  // A timing plan may still reflect the previous edit while the next plan loads.
  for (const [i, c] of cues.entries()) {
    const b = blocks[i]
    if (b?.id !== c.lineId) continue
    if (c.dubHash !== undefined) {
      if (c.dubHash) clips.push({ ...c, hash: c.dubHash, offset: 0 })
    } else if (b.timing?.audioId) {
      clips.push({ ...c, hash: sounds.get(b.timing.audioId) ?? "", offset: b.timing.offsetMs ?? 0 })
    }
  }
  return clips
}

export function remainingAudio(ms: number, offset: number) {
  const duration = Math.round(ms) - offset
  return Number.isInteger(duration) && duration >= 100 && duration <= 3600000 ? duration : undefined
}

// Use the peak over every channel to keep quiet transients and avoid phase cancellation.
export function waveform(channels: Float32Array[], columns = 144) {
  const count = channels[0]?.length ?? 0
  const width = Math.min(count, columns)
  const peaks = new Float32Array(width)
  for (const samples of channels) {
    for (let i = 0; i < width; i++) {
      const to = Math.floor(((i + 1) * count) / width)
      for (let j = Math.floor((i * count) / width); j < to; j++) {
        const v = Math.abs(samples[j])
        if (v > peaks[i]) peaks[i] = Math.min(1, v)
      }
    }
  }
  return peaks
}

export function releaseAudio(audio: HTMLAudioElement) {
  audio.onloadedmetadata = audio.onerror = audio.onended = audio.onpause = null
  audio.pause()
  audio.removeAttribute("src")
  audio.load()
}

type Source = { url?: string; failed?: boolean; loading?: boolean }
type Voice = { clip: Clip; audio?: HTMLAudioElement; failed?: boolean; starting?: boolean }
const voiceLimit = 16

// Share a blob only while referenced by this transport. Each cue has its own
// playback cursor, including two overlapping reads of the same recording.
export function soundtrack(
  clips: Clip[],
  load: (hash: string) => Promise<string>,
  report: () => void,
  create: () => HTMLAudioElement = () => new Audio(),
) {
  const active = indexTimes(clips)
  const voices = new Map<Clip, Voice>()
  const sources = new Map<string, Source>()
  let position = 0,
    rate = 1,
    requests = 0,
    reported = false

  function warn() {
    if (!reported) {
      reported = true
      report()
    }
  }
  function sync(voice: Voice, rewound = false) {
    const { clip, audio } = voice
    if (position < clip.startMs) {
      if (audio && !audio.paused) audio.pause()
      return
    }
    if (voice.failed || !clip.hash || sources.get(clip.hash)?.failed) {
      warn()
      return
    }
    if (!audio || audio.readyState < 1) return
    const ms = position - clip.startMs + clip.offset
    const duration = audio.duration * 1000
    if (ms >= duration) {
      if (!audio.paused) audio.pause()
      if (clip.offset >= duration) warn()
      return
    }
    try {
      if (audio.playbackRate !== rate) audio.playbackRate = rate
      const drift = Math.abs(audio.currentTime * 1000 - ms)
      if (audio.ended && !rewound && drift < 80) return
      if (rewound || audio.paused || (!audio.seeking && drift > 80)) audio.currentTime = ms / 1000
      if (!audio.paused || voice.starting) return
      voice.starting = true
      void audio
        .play()
        .catch(() => {
          if (voices.get(clip) === voice && position >= clip.startMs && position < clip.endMs) {
            voice.failed = true
            warn()
          }
        })
        .finally(() => {
          voice.starting = false
        })
    } catch {
      voice.failed = true
      audio.pause()
      warn()
    }
  }

  // Four reads in flight, including abandoned reads during rapid scrubbing.
  function prepare() {
    for (const [hash, source] of sources) {
      if (requests >= 4) break
      if (source.url || source.loading || source.failed) continue
      source.loading = true
      requests++
      void load(hash)
        .then(
          (url) => {
            if (sources.get(hash) !== source) URL.revokeObjectURL(url)
            else source.url = url
          },
          () => {
            source.failed = true
          },
        )
        .finally(() => {
          requests--
          prepare()
          for (const voice of voices.values()) if (voice.clip.hash === hash) attach(voice)
        })
    }
  }
  function attach(voice: Voice) {
    const { clip } = voice
    const source = sources.get(clip.hash)
    if (voice.audio || !source?.url) {
      if (source?.failed) sync(voice)
      return
    }
    const audio = (voice.audio = create())
    audio.preload = "auto"
    audio.onloadedmetadata = () => sync(voice)
    audio.onerror = () => {
      voice.failed = true
      if (position >= clip.startMs) warn()
    }
    audio.src = source.url
  }
  function retain(keep: Set<Clip>) {
    for (const [clip, voice] of voices) {
      if (keep.has(clip)) continue
      voices.delete(clip)
      if (voice.audio) releaseAudio(voice.audio)
    }
    const hashes = new Set<string>()
    for (const clip of keep) if (clip.hash) hashes.add(clip.hash)
    for (const [hash, source] of sources) {
      if (hashes.has(hash)) continue
      sources.delete(hash)
      if (source.url) URL.revokeObjectURL(source.url)
    }
    for (const hash of hashes) if (!sources.has(hash)) sources.set(hash, {})
  }
  return {
    seek(ms: number, speed = 1) {
      const rewind = ms < position
      position = ms
      rate = speed
      const indices = active(ms, voiceLimit + 1)
      if (indices.length > voiceLimit) warn()
      const keep = new Set(indices.slice(-voiceLimit).map((i) => clips[i]))
      // Prime only the two closest clips within the next second.
      let lo = 0,
        hi = clips.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (clips[mid].startMs <= ms) lo = mid + 1
        else hi = mid
      }
      for (let i = lo; i < lo + 2 && i < clips.length && clips[i].startMs <= ms + 1000 * rate; i++)
        keep.add(clips[i])
      retain(keep)
      prepare()
      for (const clip of keep) {
        const voice = voices.get(clip) ?? { clip }
        if (!voices.has(clip)) {
          voices.set(clip, voice)
          attach(voice)
        }
        sync(voice, rewind)
      }
    },
    stop() {
      retain(new Set())
      reported = false
    },
  }
}
