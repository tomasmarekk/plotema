import type { Key } from "./i18n"
import type { Project, Scene, WritingKind, WritingTerm } from "./model.ts"

export type WritingWord = { kind: WritingKind; text: string; source: Key; detail?: string; count: number }
export type VocabularyEntry = WritingWord & { term?: WritingTerm }
export const writingLabels: Record<WritingKind, Key> = {
  phrase: "wcPhrase",
  heading: "heading",
  intro: "wcIntro",
  place: "wcPlace",
  time: "wcTime",
  parenthetical: "parenthetical",
  transition: "transition",
}
export const writingKinds = Object.keys(writingLabels) as WritingKind[]
const encoder = new TextEncoder()
function valid(value: string, limit: number) {
  return (
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    !/[\p{Cc}\u2028\u2029\p{Cs}]/u.test(value) &&
    // A UTF-16 code unit needs at most three UTF-8 bytes.
    (value.length * 3 <= limit || encoder.encode(value).length <= limit)
  )
}
export function writingIssue(item: WritingTerm, terms: WritingTerm[]): Key | undefined {
  if (
    !Object.hasOwn(writingLabels, item.kind) ||
    !valid(item.text, 512) ||
    (item.shortcut !== undefined && (item.hidden || !valid(item.shortcut, 48)))
  )
    return "wcInvalid"
  if (terms.some((t) => t.id !== item.id && t.kind === item.kind && t.text === item.text))
    return "wcDuplicate"
  if (terms.length >= 2000 && !terms.some((t) => t.id === item.id)) return "wcLimit"
}
const identity = (word: Pick<WritingWord, "kind" | "text">) => word.kind + "\0" + word.text
// Keep the underlying record and its usage count visible when an editor
// hides an item or adds an abbreviation. Restoring it drops just the override.
export function vocabulary(learned: WritingWord[], terms: WritingTerm[]): VocabularyEntry[] {
  const rows = new Map<string, VocabularyEntry>()
  for (const word of learned) rows.set(identity(word), word)
  for (const term of terms) {
    const key = identity(term)
    const word = rows.get(key) ?? { kind: term.kind, text: term.text, source: "wcCustom", count: 0 }
    rows.set(key, { ...word, term })
  }
  return [...rows.values()]
}

export const introPattern = /^(?:INT\.?\s*\/\s*EXT|EXT\.?\s*\/\s*INT|I\/E|INT|EXT|EST)(?:\.|(?=\s|$))/i
export const headingSeparator = /\s+[-–—]\s+/gu
// Derive a reusable place and time only from screenplay-style headings.
// An arbitrary title containing a dash need not describe a time of day.
export function headingParts(raw: string) {
  const title = raw.trim().replace(/\s+#[^#\r\n]+#\s*$/u, "")
  const intro = title.match(introPattern)?.[0]
  if (!intro) return { title }
  const rest = title.slice(intro.length).trim()
  const separators = [...rest.matchAll(headingSeparator)]
  const last = separators.at(-1)
  if (!last) return { title, intro, place: rest }
  return { title, intro, place: rest.slice(0, last.index), time: rest.slice(last.index + last[0].length) }
}

export function aliasNames(value = "") {
  // A single untrusted alias field can occupy most of the project. Limit
  // tokenization before allocating individual strings. Never truncate a name.
  return value
    .split(/[,;，、\r\n]/, 96)
    .map((s) => s.trim())
    .filter(Boolean)
}

// These are author-facing spellings only. Do not extract dialogue, action,
// notes, file names, performer information or translated text.
export function writingWords(project: Project, skip?: { scene: string; line?: string }) {
  const words = new Map<string, WritingWord>()
  function add(kind: WritingKind, text: string | undefined, source: Key, detail?: string) {
    if (!text) return
    text = text.trim()
    if (text.length > 512) return
    const key = identity({ kind, text })
    const row = words.get(key)
    if (row) {
      if (source !== "wcDefault") row.count++
    } else if (valid(text, 512))
      words.set(key, { kind, text, source, detail, count: source === "wcDefault" ? 0 : 1 })
  }
  for (const c of project.characters) add("phrase", c.name, "character")
  for (const loc of project.locations ?? []) add("place", loc.name, "location")
  for (const w of project.world?.entries ?? []) add("phrase", w.name, "worldEntry")
  for (const item of project.elements ?? []) add("phrase", item.name, "beElement")
  for (const term of project.glossary ?? []) add("phrase", term.source, "locGlossary")
  let aliases = 0
  for (const c of project.characters) {
    if (aliases >= 20000) break
    for (const a of aliasNames(c.profile?.aliases)) {
      add("phrase", a, "character", c.name)
      aliases++
    }
  }
  for (const w of project.world?.entries ?? []) {
    if (aliases >= 20000) break
    for (const a of aliasNames(w.aliases)) {
      add("phrase", a, "worldEntry", w.name)
      aliases++
    }
  }
  for (const scene of project.scenes) {
    if (scene.omitted) continue
    const here = skip?.scene === scene.id
    if (scene.heading && (!here || skip.line) && scene.heading.length <= 1024) {
      const { title, intro, place, time } = headingParts(scene.heading)
      add("heading", title, "wcScript")
      add("intro", intro, "wcScript")
      add("place", place, "wcScript")
      add("time", time, "wcScript")
    }
    for (const b of scene.blocks) {
      if (here && b.id === skip.line) continue
      if (b.kind === "transition" || b.kind === "parenthetical") add(b.kind, b.text, "wcScript")
    }
  }
  for (const intro of ["INT.", "EXT.", "INT./EXT.", "I/E.", "EST."]) add("intro", intro, "wcDefault")
  for (const time of [
    "DAY",
    "NIGHT",
    "CONTINUOUS",
    "LATER",
    "MORNING",
    "EVENING",
    "DAWN",
    "DUSK",
    "SAME TIME",
  ])
    add("time", time, "wcDefault")
  for (const text of ["CUT TO:", "FADE IN:", "FADE OUT.", "DISSOLVE TO:", "MATCH CUT TO:", "SMASH CUT TO:"])
    add("transition", text, "wcDefault")
  return [...words.values()]
}

// An edit replaces its scene and block array. Identical sibling references let
// us reuse a dictionary without rescanning every line or retaining undo history.
export function sameVocabulary(a: Project, b: Project, scene?: Scene, active?: string) {
  if (a === b) return true
  if (
    a.id !== b.id ||
    a.characters !== b.characters ||
    a.locations !== b.locations ||
    a.world?.entries !== b.world?.entries ||
    a.glossary !== b.glossary ||
    a.elements !== b.elements ||
    a.writingTerms !== b.writingTerms ||
    a.scenes.length !== b.scenes.length
  )
    return false
  if (a.scenes === b.scenes) return true
  return a.scenes.every((prior, i) => {
    const next = b.scenes[i]
    if (next === prior) return true
    if (!scene) {
      // Prose isn't a word source. Typing, splitting or moving it can
      // change the row count without changing any learned spelling.
      if (next.id !== prior.id || next.omitted !== prior.omitted || prior.heading !== next.heading)
        return false
      if (prior.blocks === next.blocks) return true
      let i = 0
      for (const b of next.blocks) {
        if (b.kind !== "transition" && b.kind !== "parenthetical") continue
        while (
          i < prior.blocks.length &&
          prior.blocks[i].kind !== "transition" &&
          prior.blocks[i].kind !== "parenthetical"
        )
          i++
        const old = prior.blocks[i++]
        if (old?.kind !== b.kind || old.text !== b.text) return false
      }
      for (; i < prior.blocks.length; i++) {
        if (prior.blocks[i].kind === "transition" || prior.blocks[i].kind === "parenthetical") return false
      }
      return true
    }
    if (
      next !== scene ||
      prior.id !== scene.id ||
      prior.omitted !== scene.omitted ||
      prior.locationId !== scene.locationId ||
      prior.castIds !== scene.castIds
    )
      return false
    if (!active) return prior.blocks === scene.blocks
    if (prior.heading !== scene.heading || prior.blocks.length !== scene.blocks.length) return false
    return (
      prior.blocks === scene.blocks ||
      prior.blocks.every((p, j) => {
        const q = scene.blocks[j]
        return (
          p === q ||
          (q.id === active &&
            p.id === active &&
            p.kind === q.kind &&
            p.speaker === q.speaker &&
            p.meta?.listener === q.meta?.listener)
        )
      })
    )
  })
}
