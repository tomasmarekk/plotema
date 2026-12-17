import type { Block, Character, Project } from "./model"
import type { Index, Snapshot } from "./knowledgeTrace"
import { sameRules } from "./scriptPathModel.ts"

type Origin = NonNullable<Snapshot["origin"]>
export type Perspective = Snapshot & {
  sources: { characterId: string; before?: Origin; after?: Origin }[]
}
export type Moment = "before" | "after"

// Dialogue wording and scene notes cannot affect knowledge. The
// selected speaker and listener are supplied separately in each request.
export function sameKnowledge(a: Project, b: Project) {
  if (a === b) return true
  if (a.id !== b.id || a.facts !== b.facts || a.characters !== b.characters || !sameRules(a, b)) return false
  return a.scenes.every((s, i) => {
    const next = b.scenes[i]
    return (
      s === next ||
      (s.omitted === next.omitted &&
        s.productionNumber === next.productionNumber &&
        (s.blocks === next.blocks ||
          (s.blocks.length === next.blocks.length &&
            s.blocks.every((block, j) => block.id === next.blocks[j].id))))
    )
  })
}

// Only infer the other side of an actual exchange. A silent bystander
// must not be presented as the intended recipient.
export function counterpart(people: Map<string, Character>, person: string, block?: Block, chosen?: string) {
  if (chosen && chosen !== person && people.has(chosen)) return chosen
  if (block?.kind !== "dialogue") return
  const other = block.speaker === person ? block.meta?.listener : block.speaker
  if (other && other !== person && people.has(other)) return other
}

// Events are appended by default. Suggest a disclosure only when it will
// teach the recipient something at that position in the paragraph.
export function disclosure(row: Perspective) {
  if (row.sources.length !== 2 || row.after.length !== 1) return
  const [a, b] = row.sources
  const characterId = row.after[0]
  return {
    kind: "tell" as const,
    characterId,
    recipientId: characterId === a.characterId ? b.characterId : a.characterId,
  }
}

export function comparisonRows(
  index: Index,
  rows: Perspective[],
  moment: Moment,
  query: string,
  gapsOnly: boolean,
) {
  const term = query.trim().toLowerCase()
  const results = new Map(rows.map((row) => [row.factId, row]))
  return index.facts
    .flatMap((item) => {
      const row = results.get(item.fact.id)
      if (!row || (term && !item.search.includes(term))) return []
      const gap = row.sources.length === 2 && row[moment].length === 1
      if (gapsOnly && !gap) return []
      const entries = new Map(item.entries.map((entry) => [entry.event.id, entry]))
      const events = row.events.map((result) => ({ ...result, event: entries.get(result.eventId)!.event }))
      const people = row.sources.map((source) => {
        const origin = source[moment]
        const entry = origin && entries.get(origin.eventId)
        const person = index.people.get(source.characterId)!
        const known = row[moment].includes(person.id)
        return { person, known, origin, entry }
      })
      const priority = events.some((e) => !e.passed) ? 3 : events.length ? 2 : gap ? 1 : 0
      return [{ fact: item.fact, people, events, priority, disclose: disclosure(row) }]
    })
    .sort((a, b) => b.priority - a.priority)
}
