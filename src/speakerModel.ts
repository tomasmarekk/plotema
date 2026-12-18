import type { Character, Scene } from "./model"
import { fold } from "./navigation.ts"

type Cast = ReadonlyMap<string, Character>

// Only infer a speaker for a new cue. A split belongs to its original
// speaker, including when that line deliberately has no speaker.
export function speakerAfter(scene: Scene, at: number, cast: ReadonlyMap<string, unknown>): string {
  const { blocks } = scene
  const before = blocks[at]
  if (before?.kind === "parenthetical") {
    // Imported cues can carry their own speaker. Otherwise use the same
    // following dialogue as the screenplay formatter, then continue a turn.
    if (cast.has(before.speaker)) return before.speaker
    const following = blocks[at + 1]
    if (following?.kind === "dialogue" && cast.has(following.speaker)) return following.speaker
  }
  const listener = before?.kind === "dialogue" && before.meta?.listener
  if (listener && listener !== before.speaker && cast.has(listener)) return listener
  let last = ""
  for (let i = at; i >= 0; i--) {
    const { kind, speaker } = blocks[i]
    if (kind !== "dialogue" || !cast.has(speaker)) continue
    if (before?.kind === "parenthetical" || (last && speaker !== last)) return speaker
    last = speaker
  }
  for (const id of scene.castIds ?? []) if (id !== last && cast.has(id)) return id
  for (let i = at + 1; i < blocks.length; i++) {
    const { kind, speaker } = blocks[i]
    if (kind === "dialogue" && speaker !== last && cast.has(speaker)) return speaker
  }
  for (const id of cast.keys()) if (id !== last) return id
  return last
}

export type SpeakerGroup = "spkRecent" | "sceneCast" | "spkOther" | "sgSuggestions"

// Build the sorted roster once per open picker, never for every paragraph.
export function speakerRoster(scene: Scene, at: number, cast: Cast) {
  const recent = new Set<string>()
  for (let i = at - 1; i >= 0 && recent.size < 4; i--) {
    const b = scene.blocks[i]
    if (b.kind === "dialogue" && cast.has(b.speaker)) recent.add(b.speaker)
  }
  const sceneCast = new Set(scene.castIds)
  for (const b of scene.blocks) {
    if (b.kind !== "dialogue") continue
    sceneCast.add(b.speaker)
    if (b.meta?.listener) sceneCast.add(b.meta.listener)
  }
  const names = new Map<string, number>()
  const ordered = new Map<string, SpeakerGroup>()
  for (const id of recent) ordered.set(id, "spkRecent")
  for (const id of sceneCast) if (cast.has(id) && !ordered.has(id)) ordered.set(id, "sceneCast")
  for (const person of cast.values()) {
    if (!ordered.has(person.id)) ordered.set(person.id, "spkOther")
    const name = fold(person.name)
    names.set(name, (names.get(name) ?? 0) + 1)
  }
  return Array.from(ordered, ([id, group]) => {
    const person = cast.get(id)!
    const name = fold(person.name)
    const aliases = (person.profile?.aliases ?? "")
      .split(/[,;|，、\r\n]/)
      .map(fold)
      .filter(Boolean)
    return { person, group, id: fold(id), name, aliases, duplicate: names.get(name)! > 1 }
  })
}

export function matchSpeakers(roster: ReturnType<typeof speakerRoster>, query: string) {
  const q = fold(query)
  if (!q) return roster
  // Keep the roster order for equal matches. Exact names and aliases should
  // beat incidental substrings in IDs, even when the latter were used recently.
  const exact: typeof roster = [],
    prefix: typeof roster = [],
    contains: typeof roster = []
  for (const row of roster) {
    const { name, aliases, id } = row
    if (name === q || aliases.includes(q) || id === q) exact.push(row)
    else if (name.startsWith(q) || aliases.some((a) => a.startsWith(q))) prefix.push(row)
    else if (name.includes(q) || aliases.some((a) => a.includes(q)) || id.includes(q)) contains.push(row)
  }
  return [...exact, ...prefix, ...contains]
}
