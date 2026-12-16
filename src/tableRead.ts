import type { Scene } from "./model"

export type Part = { block: number | null; text: string; ms: number; missing: boolean }
export type Visit = { index: number; page: number; first: number }
export type ReadPlan = {
  visits: Visit[]
  pages: { cues: Part[]; ms: number; missing: number }[]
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

export function readIndex(plan: ReadPlan, order: Scene[]) {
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
      if (b?.timing?.audioId) clips += count
      if (b?.kind !== "dialogue" || !b.speaker) return
      const points = byPage[page].get(b.speaker)
      if (points) points.push(i)
      else byPage[page].set(b.speaker, [i])
      lines.set(b.speaker, (lines.get(b.speaker) ?? 0) + count)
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
  function at(n: number) {
    const visit = visitOf(n)
    const v = visits[visit]
    if (!v || n >= total) return
    const scene = order[v.index],
      cue = pages[v.page].cues[n - v.first]
    const block = cue.block === null ? undefined : scene.blocks[cue.block]
    return { scene, visit, index: v.index, cue, block, role: block?.kind === "dialogue" ? block.speaker : "" }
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
  return { position, at, roleCue, lines, clips }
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
