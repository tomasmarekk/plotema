import type { Asset, Block, Character, Scene } from "./model"

export type Part = { block: number | null; text: string; ms: number; missing: boolean; dubAudioId?: string }
export type Visit = { index: number; page: number; first: number }
export type CueMark = { block: number | null; role?: string; recorded?: boolean; dubbed?: boolean }
export type Performance = {
  id: string
  revision: number
  sceneId: string
  cues: (Part & { line?: Omit<Block, "text"> })[]
  assets: Asset[]
}
export type SavedPlan = ReadPlan<CueMark> & {
  characters: Character[]
  assets: Asset[]
  languages: string[]
}
export type ReadPlan<T = Part> = {
  visits: Visit[]
  pages: { cues: T[]; ms: number; missing: number }[]
  missing: number
  durationMs: number
  total: number
}
export const narration = { headings: false, action: true, directions: true, transitions: false }
export type Anchor = { index: number; block: number }

// The same page can occur thousands of times. Never expand a loop to a flat
// array. Visits and paragraph indices are sorted by the core.
function lowerBound<T>(items: T[], test: (item: T) => boolean) {
  let lo = 0,
    hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (test(items[mid])) hi = mid
    else lo = mid + 1
  }
  return lo
}

export function readIndex(plan: ReadPlan | SavedPlan, order: Scene[], translated = false) {
  const { visits, pages, total } = plan
  const byPage = pages.map(() => new Map<string, number[]>())
  const repeats = new Map<number, { count: number; scene: Scene }>()
  for (const v of visits) {
    const row = repeats.get(v.page)
    if (row) row.count++
    else repeats.set(v.page, { count: 1, scene: order[v.index] })
  }
  const lines = new Map<string, number>()
  let clips = 0
  for (const [page, { count, scene }] of repeats) {
    pages[page].cues.forEach((part, i) => {
      const b = part.block === null ? undefined : scene.blocks[part.block]
      const linked = translated
        ? ("dubbed" in part && part.dubbed) || ("dubAudioId" in part && part.dubAudioId && !part.missing)
        : b?.timing?.audioId || ("recorded" in part && part.recorded)
      if (linked) clips += count
      const speaker = "role" in part ? part.role : b?.kind === "dialogue" ? b.speaker : undefined
      if (!speaker) return
      const points = byPage[page].get(speaker)
      if (points) points.push(i)
      else byPage[page].set(speaker, [i])
      lines.set(speaker, (lines.get(speaker) ?? 0) + count)
    })
  }
  function position(anchor: Anchor) {
    if (!total) return 0
    const index = lowerBound(visits, (v) => v.index >= anchor.index)
    const v = visits[index]
    if (!v) return total - 1
    if (v.index !== anchor.index) return v.first
    const offset = lowerBound(pages[v.page].cues, (c) => (c.block ?? -1) >= anchor.block)
    return Math.min(total - 1, v.first + offset)
  }
  function visitOf(n: number) {
    return lowerBound(visits, (v) => v.first > n) - 1
  }
  function mark(n: number) {
    const visit = visitOf(n)
    const v = visits[visit]
    if (!v || n >= total) return
    const scene = order[v.index]
    const offset = n - v.first
    const cue = pages[v.page].cues[offset]
    const block = cue.block === null ? undefined : scene.blocks[cue.block]
    const role = "role" in cue ? (cue.role ?? "") : block?.kind === "dialogue" ? block.speaker : ""
    return { scene, visit, index: v.index, page: v.page, offset, role, block: cue.block }
  }
  function audio(cue: Part, block?: Block) {
    if (translated)
      return cue.dubAudioId && !cue.missing ? { audioId: cue.dubAudioId, offsetMs: 0, ms: undefined } : undefined
    const timing = block?.timing
    return timing?.audioId ? { audioId: timing.audioId, offsetMs: timing.offsetMs ?? 0, ms: cue.ms } : undefined
  }
  function at(n: number, performance?: Performance) {
    const point = mark(n)
    if (!point) return
    const { scene, visit, index, page, offset, role } = point
    if ("characters" in plan) {
      if (!performance || performance.sceneId !== scene.id) return
      const cue = performance.cues[offset]
      const block = cue.line && { ...cue.line, text: cue.text }
      return { scene, visit, index, cue, block, role, clip: audio(cue, block) }
    }
    const cue = plan.pages[page].cues[offset]
    const block = cue.block === null ? undefined : scene.blocks[cue.block]
    return { scene, visit, index, cue, block, role, clip: audio(cue, block) }
  }
  function roleCue(role: string, n: number, direction: 1 | -1) {
    if (!lines.has(role)) return
    for (let i = visitOf(n); i >= 0 && i < visits.length; i += direction) {
      const v = visits[i],
        hits = byPage[v.page].get(role)
      if (!hits) continue
      const p =
        direction === 1
          ? lowerBound(hits, (h) => h + v.first > n)
          : lowerBound(hits, (h) => h + v.first >= n) - 1
      if (hits[p] !== undefined) return hits[p] + v.first
    }
  }
  return { position, at, mark, roleCue, lines, clips }
}

export type ReadingIndex = ReturnType<typeof readIndex>
export type Moment = NonNullable<ReturnType<ReadingIndex["at"]>>

export function voiceId(voice: SpeechSynthesisVoice) {
  return JSON.stringify([voice.voiceURI, voice.name, voice.lang])
}
export function localVoices(synth: SpeechSynthesis | undefined) {
  const found = new Map<string, SpeechSynthesisVoice>()
  try {
    for (const voice of synth?.getVoices() ?? [])
      if (voice.localService === true) found.set(voiceId(voice), voice)
  } catch {
    return new Map<string, SpeechSynthesisVoice>()
  }
  return found
}

// Treat script markup as plain words, including on engines that accept SSML.
// Keep utterances short and don't split a Unicode code point.
export function* speechParts(text: string) {
  const words = text.replace(/[<>]/g, " ").trim().split(/\s+/u)
  let phrase = ""
  for (const word of words) {
    if (phrase && phrase.length + word.length >= 190) {
      yield phrase
      phrase = ""
    }
    if (phrase) phrase += " "
    for (const c of word) {
      if (phrase.length + c.length > 190) {
        yield phrase
        phrase = ""
      }
      phrase += c
    }
    if (phrase.length >= 90 && /[.!?。！？]$/u.test(word)) {
      yield phrase
      phrase = ""
    }
  }
  if (phrase) yield phrase
}
