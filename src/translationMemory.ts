import type { Segment } from "./localization"

export type Candidate = {
  text: string
  segment: Segment
  sameContext: boolean
  revision?: number
}

// Match the QA engine's Unicode whitespace trim on dialogue cues. JS trim()
// also strips BOM and leaves U+0085, unlike Rust's str::trim.
function trimCue(text: string) {
  let start = 0,
    end = text.length
  while (start < end && /\p{White_Space}/u.test(text[start])) start++
  while (end > start && /\p{White_Space}/u.test(text[end - 1])) end--
  return text.slice(start, end)
}

// Keep source words exact, including case, whitespace and format codes.
// Context mirrors Unit::context in crates/core/src/localization.rs.
function contextOf(s: Segment): string | undefined {
  if (s.kind === "objective") return "objective"
  if (s.kind === "stage") return s.objective && "stage:" + s.objective.id
  const row = s.row
  if (!row) return
  const entry = row.entry
  if ("label" in entry) return "choice:" + entry.target
  const previous = row.scene.blocks[row.index - 1]
  return JSON.stringify([
    entry.kind,
    entry.speaker,
    entry.cueExtension,
    entry.meta?.listener ?? "",
    entry.kind === "dialogue" && previous?.kind === "parenthetical" ? trimCue(previous.text) : "",
    entry.meta?.direction ?? "",
  ])
}

type Origin = { segment: Segment; revision?: number; historical: boolean }
// A query ignores its own live row. Two examples per distinct translation
// suffice even when the first is that row, irrespective of script length.
type Variants = Map<string, Origin[]>
type Group = { all: Variants; contexts: Map<string, Variants> }

function remember(variants: Variants, item: Origin) {
  const text = item.segment.text
  const examples = variants.get(text)
  if (!examples) variants.set(text, [item])
  else if (examples.length < 2) examples.push(item)
}

const visible = /[^\p{White_Space}\p{Cc}]/u
const matchLimit = 8

export function memoryIndex(segments: Segment[], past: Segment[] = [], revision?: number) {
  // The desk rebuilds this index as the translator types. Most source strings
  // appear only once. Group their contexts only if a lookup actually needs them.
  const index = new Map<string, Map<string, Origin[] | Group>>()

  function collect(items: Segment[], historical: boolean) {
    for (const segment of items) {
      if (
        segment.status !== "final" ||
        !visible.test(segment.text) ||
        !segment.locale ||
        !visible.test(segment.source)
      )
        continue
      const locale = segment.locale.toLowerCase()
      let sources = index.get(locale)
      if (!sources) {
        sources = new Map()
        index.set(locale, sources)
      }
      const origin = { segment, historical, revision: historical ? revision : undefined }
      const entries = sources.get(segment.source)
      if (Array.isArray(entries)) entries.push(origin)
      else sources.set(segment.source, [origin])
    }
  }
  collect(segments, false)
  collect(past, true)

  function groupOf(s: Segment) {
    const sources = index.get(s.locale.toLowerCase())
    if (!sources) return
    const entries = sources.get(s.source)
    if (!Array.isArray(entries)) return entries
    const group: Group = { all: new Map(), contexts: new Map() }
    for (const origin of entries) {
      remember(group.all, origin)
      const context = contextOf(origin.segment)
      if (context !== undefined) {
        let variants = group.contexts.get(context)
        if (!variants) {
          variants = new Map()
          group.contexts.set(context, variants)
        }
        remember(variants, origin)
      }
    }
    sources.set(s.source, group)
    return group
  }

  function matches(segment: Segment) {
    const result: Candidate[] = []
    const group = groupOf(segment)
    if (!group) return result
    const seen = new Set<string>()
    function add(variants: Variants | undefined, sameContext: boolean) {
      if (!variants) return
      for (const [text, examples] of variants) {
        if (result.length >= matchLimit) break
        if (seen.has(text)) continue
        const origin = examples.find((o) => o.historical || o.segment.key !== segment.key)
        if (!origin) continue
        seen.add(text)
        result.push({ text, segment: origin.segment, sameContext, revision: origin.revision })
      }
    }
    add(group.contexts.get(contextOf(segment) ?? ""), true)
    add(group.all, false)
    return result
  }

  function suggestion(segment: Segment): string | undefined {
    if (segment.status !== "missing" || visible.test(segment.text)) return
    const variants = groupOf(segment)?.contexts.get(contextOf(segment) ?? "")
    if (variants?.size !== 1) return
    return variants.keys().next().value
  }

  return { matches, suggestion }
}
