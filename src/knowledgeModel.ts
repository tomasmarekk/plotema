import type { Block, Fact, KnowledgeEvent, Project } from "./model"

export const factLimit = 1000
export const knowledgeEventLimit = 10000
export const factPeopleLimit = 128
export const knowledgeKinds = ["learn", "forget", "tell", "knows", "unaware"] as const
export const knowledgeLabels = {
  learn: "keLearn",
  forget: "keForget",
  tell: "keTell",
  knows: "keKnows",
  unaware: "keUnaware",
} as const

export function validFactNotes(notes: string) {
  return !/\p{Cc}/u.test(notes.replace(/[\r\n\t]/g, "")) && new TextEncoder().encode(notes).length <= 65536
}

export function knowledgeEventCount(project: Project): number {
  return project.facts?.reduce((total, fact) => total + fact.events.length, 0) ?? 0
}

export function factPeople(fact: Fact, exceptEventId?: string): Set<string> {
  const people = new Set(fact.initial)
  for (const event of fact.events) {
    if (event.id === exceptEventId) continue
    people.add(event.characterId)
    if (event.recipientId) people.add(event.recipientId)
  }
  return people
}

export function setFact(project: Project, fact: Fact): Project {
  const facts = project.facts?.slice() ?? []
  const i = facts.findIndex((f) => f.id === fact.id)
  const delta = fact.events.length - (facts[i]?.events.length ?? 0)
  if (delta > 0 && knowledgeEventCount(project) + delta > knowledgeEventLimit) return project
  if (factPeople(fact).size > factPeopleLimit) return project
  if (i < 0) {
    if (facts.length >= factLimit) return project
    facts.push(fact)
  } else facts[i] = fact
  return { ...project, facts }
}

export function removeFact(project: Project, id: string): Project {
  if (!project.facts?.some((fact) => fact.id === id)) return project
  return { ...project, facts: project.facts.filter((fact) => fact.id !== id) }
}

function involves(event: KnowledgeEvent, id: string) {
  return event.characterId === id || event.recipientId === id
}

export function factCharacterUses(project: Project, id: string): number {
  let count = 0
  for (const fact of project.facts ?? []) {
    if (fact.initial.includes(id)) count++
    for (const event of fact.events) if (involves(event, id)) count++
  }
  return count
}

export function factBlockUses(project: Project, ids: ReadonlySet<string>): number {
  if (!ids.size) return 0
  let count = 0
  for (const fact of project.facts ?? []) {
    for (const event of fact.events) if (event.blockId && ids.has(event.blockId)) count++
  }
  return count
}

function changeFacts(project: Project, change: (fact: Fact) => Fact) {
  if (!project.facts?.length) return project
  const facts = project.facts.map(change)
  return facts.some((f, i) => f !== project.facts![i]) ? { ...project, facts } : project
}

export function removeFactCharacter(project: Project, id: string): Project {
  return changeFacts(project, (fact) => {
    const initial = fact.initial.filter((holder) => holder !== id)
    const events = fact.events.filter((event) => !involves(event, id))
    if (initial.length === fact.initial.length && events.length === fact.events.length) return fact
    return { ...fact, initial, events }
  })
}

export function detachFactBlocks(project: Project, ids: ReadonlySet<string>): Project {
  if (!ids.size) return project
  return changeFacts(project, (fact) => {
    if (!fact.events.some((event) => event.blockId && ids.has(event.blockId))) return fact
    const events = fact.events.map((event) => {
      if (!event.blockId || !ids.has(event.blockId)) return event
      const copy = { ...event }
      delete copy.blockId
      return copy
    })
    return { ...fact, events }
  })
}

// A paragraph suggests participants once. Editing its wording or its cast later cannot
// change the participants explicitly saved by the author.
export function knowledgePair(block?: Block, person?: string) {
  const sender = person || block?.speaker || ""
  const listener = block?.meta?.listener
  return { sender, recipient: listener && listener !== sender ? listener : "" }
}

export function eventPosition(fact: Fact, event: KnowledgeEvent): number {
  if (!event.blockId) return 1
  let position = 1
  for (const item of fact.events) {
    if (item.blockId !== event.blockId) continue
    if (item.id === event.id) break
    position++
  }
  return position
}

// Position is one-based within this paragraph and fact. Preserve the relative order of
// unrelated events, including interleaved anchors and detached work in progress.
export function setKnowledgeEvent(fact: Fact, event: KnowledgeEvent, position: number): Fact {
  const events = fact.events.slice()
  const old = events.findIndex((e) => e.id === event.id)
  const siblings = event.blockId ? events.filter((e) => e.id !== event.id && e.blockId === event.blockId) : []
  const slot = Math.max(1, Math.min(siblings.length + 1, position))
  if (
    old >= 0 &&
    (!siblings.length || (eventPosition(fact, event) === slot && events[old].blockId === event.blockId))
  ) {
    events[old] = event
  } else {
    if (old >= 0) events.splice(old, 1)
    const before = siblings[slot - 1]
    const index = before
      ? events.indexOf(before)
      : siblings.length
        ? events.indexOf(siblings.at(-1)!) + 1
        : events.length
    events.splice(index, 0, event)
  }
  return { ...fact, events }
}
