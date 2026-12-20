import type { Analysis, Fact, KnowledgeEvent, Project, Block, Scene } from "./model"
import { sceneLabel } from "./model.ts"
import { lineIndex } from "./scriptContinuityModel.ts"
import { factPeople } from "./knowledgeModel.ts"

type Result = {
  factId: string
  eventId: string
  sceneId: string
  success?: number
  failure?: number
  complete: boolean
  issue?: "unknown" | "alreadyKnown" | "unreachable" | "unplaced"
}
export type Report = { complete: boolean; results: Result[]; routes: Analysis["routes"] }
export type Check = { result: Result; routes: Report["routes"] }
export type Snapshot = {
  factId: string
  origin?: { eventId: string; step: number }
  before: string[]
  after: string[]
  events: { eventId: string; passed: boolean }[]
}
export type Anchor = { scene: Scene; label: string; block: Block; line: number; order: number }

export function knowledgeIndex(project: Project) {
  const scenes = new Map(project.scenes.map((scene, i) => [scene.id, { scene, label: sceneLabel(scene, i) }]))
  const people = new Map(project.characters.map((c) => [c.id, c]))
  const assets = new Map(project.assets?.map((a) => [a.id, a]))
  const anchors = new Map<string, Anchor>()
  const marked = new Set<string>()
  for (const fact of project.facts ?? [])
    for (const event of fact.events) if (event.blockId) marked.add(event.blockId)
  for (const { scene, label } of scenes.values()) {
    scene.blocks.forEach((block, i) => {
      if (marked.has(block.id))
        anchors.set(block.id, { scene, label, block, line: lineIndex(block, i) + 1, order: anchors.size })
    })
  }
  const facts = (project.facts ?? []).map((fact) => {
    const cast = factPeople(fact)
    const search = [fact.title, fact.notes, fact.id, ...Array.from(cast, (id) => people.get(id)?.name)]
      .join("\n")
      .toLowerCase()
    const counts = new Map<string, number>()
    const entries = fact.events
      .map((event) => {
        const id = event.blockId ?? ""
        const position = (counts.get(id) ?? 0) + 1
        counts.set(id, position)
        return { event, position, anchor: anchors.get(id) }
      })
      .sort((a, b) => (a.anchor?.order ?? Infinity) - (b.anchor?.order ?? Infinity))
    return { fact, cast, search, entries, counts }
  })
  return { scenes, people, assets, facts, anchors }
}
export type Index = ReturnType<typeof knowledgeIndex>
export type Entry = Index["facts"][number]["entries"][number]

// A narrower retry has its own route table, even when both reports use the same witness number.
export function checksByFact(all?: Report, single?: Report) {
  const facts = new Map<string, Map<string, Check>>()
  for (const report of [all, single]) {
    if (!report) continue
    for (const result of report.results) {
      let entries = facts.get(result.factId)
      if (!entries) facts.set(result.factId, (entries = new Map()))
      entries.set(result.eventId, { result, routes: report.routes })
    }
  }
  return facts
}
export function concerns(check?: Check) {
  return !!check && (!check.result.complete || !!check.result.issue)
}
export function factMatches(row: Index["facts"][number], query: string, person: string) {
  return (!person || row.cast.has(person)) && row.search.includes(query.trim().toLowerCase())
}
export function eventDescription(event: KnowledgeEvent) {
  if (event.kind === "tell") return "knNoTell"
  return event.kind === "unaware" ? "knAlready" : "knUnknown"
}

// A snapshot describes the whole paragraph. Replay its ordered operations up
// to the selected event using the engine's pass/fail decision for each one.
export function eventState(fact: Fact, eventId: string, row?: Snapshot) {
  if (!row || row.factId !== fact.id) return
  const byId = new Map(fact.events.map((event) => [event.id, event]))
  const known = new Set(row.before)
  for (const { eventId: id, passed } of row.events) {
    const event = byId.get(id)
    if (!event) return
    const before = id === eventId ? [...known] : undefined
    if (passed) {
      if (event.kind === "forget") known.delete(event.characterId)
      if (event.kind === "learn") known.add(event.characterId)
      if (event.kind === "tell" && event.recipientId) known.add(event.recipientId)
    }
    if (before) return { before, after: [...known], passed }
  }
}
