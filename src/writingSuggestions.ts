import type { Block, Kind, Project, Scene, WritingKind } from "./model.ts"
import { boundary } from "./emphasis.ts"
import { fold } from "./navigation.ts"
import {
  aliasNames,
  headingSeparator,
  introPattern,
  sameVocabulary,
  vocabulary,
  writingWords,
  type VocabularyEntry,
} from "./writingWords.ts"

export type WritingField = Kind | "heading"
export type WritingSuggestion = {
  word: VocabularyEntry
  start: number
  end: number
  insert: string
}
type Candidate = {
  word: VocabularyEntry
  folded: string
  shortcut?: string
  rank: number
}
function normalize(text: string) {
  return fold(text).replace(/\s+/gu, " ")
}
const token = /[\p{L}\p{N}\p{M}_]/u
const ideograph = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
function localTerms(project: Project, scene: Scene, active?: Block) {
  const local = new Map<string, number>()
  function high(name: string, score: number) {
    local.set(name, Math.max(score, local.get(name) ?? 0))
  }
  const speakers = new Set(scene.castIds)
  for (const b of scene.blocks) {
    if (b.kind === "dialogue") speakers.add(b.speaker)
    if (b.meta?.listener) speakers.add(b.meta.listener)
  }
  for (const c of project.characters)
    if (speakers.has(c.id)) {
      const score = c.id === active?.meta?.listener ? 55 : c.id === active?.speaker ? 35 : 40
      high(c.name, score)
      for (const a of aliasNames(c.profile?.aliases)) high(a, score)
    }
  for (const loc of project.locations ?? []) if (loc.id === scene.locationId) high(loc.name, 70)
  for (const w of project.world?.entries ?? [])
    if (w.links.some((l) => l.kind === "scene" && l.target === scene.id)) {
      high(w.name, 30)
      for (const a of aliasNames(w.aliases)) high(a, 30)
    }
  return local
}

function dictionary(project: Project, scene?: Scene, line?: Block) {
  const scope = !scene ? "prose" : line ? "directions" : "heading"
  const words = vocabulary(
    writingWords(project, scene && { scene: scene.id, line: line?.id }, scope),
    project.writingTerms ?? [],
  )
  const named = new Map<string, Candidate[]>()
  const buckets = new Map<string, Candidate[]>()
  function push(key: string, row: Candidate) {
    const bucket = buckets.get(key)
    if (bucket) bucket.push(row)
    else buckets.set(key, [row])
  }
  for (const word of words) {
    if (word.term?.hidden) continue
    if (scope === "prose" && word.kind !== "phrase" && word.kind !== "place") continue
    if (scope === "directions" && word.kind !== "transition" && word.kind !== "parenthetical") continue
    const folded = normalize(
      word.kind === "parenthetical" ? word.text.replace(/^\((.*)\)$/u, "$1") : word.text,
    )
    if (!folded) continue
    const shortcut = word.term?.shortcut ? normalize(word.term.shortcut) : undefined
    const rank = (word.term ? 80 : 0) + Math.min(16, word.count) + (word.source === "wcDefault" ? 0 : 5)
    const row = { word, folded, shortcut, rank }
    if (word.kind === "phrase" || word.kind === "place") {
      const group = named.get(word.text)
      if (group) group.push(row)
      else named.set(word.text, [row])
    }
    push(word.kind, row)
    if (shortcut) push(word.kind + "=" + shortcut, row)
    const keys = new Set<string>()
    for (const value of [folded, shortcut]) {
      if (!value) continue
      keys.add(value.slice(0, 1))
      keys.add(value.slice(0, 2))
    }
    for (const key of keys) push(word.kind + "/" + key, row)
  }
  for (const rows of buckets.values()) rows.sort((a, b) => b.rank - a.rank)
  return { buckets, named }
}

// Scene priorities are cheap to compute separately. Include local matches
// even when a popular prefix has thousands of earlier results.
function priorities(index: ReturnType<typeof dictionary>, project: Project, scene: Scene, line?: Block) {
  const preferred = new Map<WritingKind, Candidate[]>()
  for (const [text, bonus] of localTerms(project, scene, line)) {
    for (const row of index.named.get(text) ?? []) {
      const kind = row.word.kind
      const group = preferred.get(kind) ?? []
      group.push({ ...row, rank: row.rank + bonus })
      preferred.set(kind, group)
    }
  }
  for (const rows of preferred.values()) rows.sort((a, b) => b.rank - a.rank)
  return preferred
}

type Span = { start: number; kind: WritingKind; bias: number }
// All offsets into the original text are UTF-16 offsets. Folding, including
// accent removal, is solely for searching. Never translate a folded length
// into an offset in the manuscript.
function spans(before: string, field: WritingField, tail: string, manual: boolean) {
  const result: Span[] = []
  const start = Math.max(before.lastIndexOf("\n") + 1, before.length - 512)
  const raw = before.slice(start)
  const trimmed = raw.trimStart()
  const origin = before.length - trimmed.length
  const add = (kind: WritingKind, start: number, bias = 0) => {
    if (start >= 0 && start <= before.length && (manual || start < before.length))
      result.push({ start, kind, bias })
  }
  if (field === "heading") {
    const intro = trimmed.match(introPattern)?.[0]
    const first = intro
      ? origin + intro.length + (trimmed.slice(intro.length).match(/^\s*/u)?.[0].length ?? 0)
      : origin
    const last = [...trimmed.matchAll(headingSeparator)].at(-1)
    if (!tail.trim()) add("heading", origin, intro ? 0 : 15)
    if (!intro || (first === before.length && !/\s$/u.test(before))) add("intro", origin, 100)
    if (!last || first !== origin) add("place", first, intro ? 50 : 0)
    if (last) {
      const offset = origin + last.index + last[0].length
      add("time", offset, 195)
      add("place", offset, 5)
    }
    return result
  }
  if (field === "transition") {
    add("transition", origin)
    return result
  }
  if (field === "parenthetical") add("parenthetical", origin, 70)

  // Match a phrase already in progress, while preserving all text before it.
  // Limit probing to the last few words, including mixed Chinese/Latin prose.
  const starts: number[] = []
  let prev = ""
  for (let i = 0; i < raw.length;) {
    const next = String.fromCodePoint(raw.codePointAt(i)!)
    if (
      (!token.test(prev) && !/\s/u.test(next)) ||
      ideograph.test(next) ||
      (ideograph.test(prev) && token.test(next))
    ) {
      if (i > 0 || start === 0 || !token.test(before[start - 1])) starts.push(start + i)
    }
    prev = next
    i += next.length
  }
  if (manual && (!raw || /\s$/u.test(raw))) starts.push(before.length)
  for (const at of starts.slice(-10)) {
    add("phrase", at, 10)
    add("place", at)
  }
  return result
}

export function suggestionCache() {
  type Index = ReturnType<typeof dictionary>
  let prose: { project: Project; entries: Index } | undefined
  let fieldIndex: { project: Project; scene: string; line?: string; entries: Index } | undefined
  let context:
    { scene: Scene; line?: Block; index: Index; preferred: ReturnType<typeof priorities> } | undefined
  return function suggest(
    project: Project,
    scene: Scene,
    line: Block | undefined,
    caret: number,
    manual = false,
  ) {
    const value = line?.text ?? scene.heading
    const field = line?.kind ?? "heading"
    if (!boundary(value, caret)) return []
    const before = value.slice(0, caret),
      tail = value.slice(caret)
    if (tail && token.test(String.fromCodePoint(value.codePointAt(caret)!))) return []
    if (!manual && (!before || /\s$/u.test(before))) return []
    const ranges = spans(before, field, tail, manual)
    if (!ranges.length) return []
    // A direction may contain names. Reuse the prose index across the
    // dialogue and its parentheticals, excluding only the current direction.
    const needsNames = field !== "heading" && field !== "transition"
    if (needsNames && (!prose || !sameVocabulary(prose.project, project))) {
      prose = { project, entries: dictionary(project) }
    } else if (needsNames && prose) prose.project = project
    if (field !== "dialogue" && field !== "action") {
      if (
        !fieldIndex ||
        fieldIndex.scene !== scene.id ||
        fieldIndex.line !== line?.id ||
        !sameVocabulary(fieldIndex.project, project, scene, line?.id)
      ) {
        fieldIndex = { project, scene: scene.id, line: line?.id, entries: dictionary(project, scene, line) }
      } else fieldIndex.project = project
    }
    const index = needsNames ? prose!.entries : fieldIndex!.entries
    if (!context || context.index !== index || context.scene !== scene || context.line !== line)
      context = { scene, line, index, preferred: priorities(index, project, scene, line) }
    const matches = new Map<string, WritingSuggestion & { score: number }>()
    for (const { start, kind, bias } of ranges) {
      const prefix = before.slice(start)
      const wrapped = kind === "parenthetical" && prefix.startsWith("(")
      const query = normalize(wrapped ? prefix.slice(1) : prefix)
      const brief = !manual && query.length < (ideograph.test(query) ? 1 : 2)
      if (prefix && !query) continue
      const { buckets } = kind === "parenthetical" ? fieldIndex!.entries : index
      const exactRows = buckets.get(kind + "=" + query)
      const normal = brief ? undefined : buckets.get(query ? kind + "/" + query.slice(0, 2) : kind)
      if (!normal && !exactRows) continue
      for (const bucket of [exactRows, context.preferred.get(kind), normal]) {
        if (!bucket) continue
        let accepted = 0
        for (const row of bucket) {
          const { word, shortcut, folded } = row
          const short = !!(query && shortcut?.startsWith(query))
          if (!short && !folded.startsWith(query)) continue
          const exact = short && shortcut === query
          const space = kind === "intro" && !tail
          let insert = word.text + (space ? " " : "")
          if (kind === "place" && field === "heading" && before[start - 1] === ".") insert = " " + insert
          if (kind === "parenthetical") {
            if (wrapped && !insert.startsWith("(")) insert = "(" + insert + ")"
            if (tail.startsWith(")") && insert.endsWith(")")) insert = insert.slice(0, -1)
          }
          if ((kind === "intro" || kind === "transition") && /^[.:]/u.test(tail) && insert.endsWith(tail[0]))
            insert = insert.slice(0, -1)
          if (insert === prefix || (!manual && !short && folded === query && !space)) continue
          if (prefix.endsWith(" ") && !short && !folded.startsWith(query + " ")) continue
          if (tail && insert.startsWith(prefix) && tail.startsWith(insert.slice(prefix.length))) continue
          if (brief && !exact) continue
          const score = bias + row.rank + (exact ? 300 : 0) + Math.min(28, query.length * 2)
          const key = before.slice(Math.max(0, before.length - 512), start) + insert
          if ((matches.get(key)?.score ?? -1) < score)
            matches.set(key, { word, start, end: caret, insert, score })
          if (++accepted >= 8) break
        }
      }
    }
    return [...matches.values()].sort((a, b) => b.score - a.score).slice(0, 8)
  }
}
