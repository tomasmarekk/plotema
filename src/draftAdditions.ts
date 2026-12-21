import type { Books, Plan } from "./draftModel.ts"
import type { Project } from "./model.ts"

type Common = { source: number; destination: string }
export type Insertion = Common &
  (
    | { mode: "blocks"; start: number; end: number; at: number }
    | { mode: "scene"; before: boolean; number?: string; path?: string }
  )
export type Binding = { source: string; existing?: string; name?: string }
export type Queue = { items: Map<string, Insertion>; cast: Map<string, Binding> }
export type Changes = { insertions: Insertion[]; cast: Binding[]; stamp?: string }
export type Report = {
  blocks: number
  scenes: number
  characters: number
  paths: number
  cues: string[]
  stamp: string
  tests: { id: string; name: string; version: number; counts: Record<string, number> }[]
}
export type Passage = { id: string; source: number; start: number; end: number; whole: boolean }
export const emptyQueue = (): Queue => ({ items: new Map(), cast: new Map() })

// Keep imported paragraphs together up to the next matched anchor. Matching
// and the source order are independent of the active list filter or page.
export function additions(books: Books, plan: Plan) {
  const existing = new Set(books.current.p.scenes.map((s) => s.id))
  const groups: Passage[] = []
  const byLine = new Map<number, Passage>()
  const byId = new Map<string, Passage>()
  books.incoming.p.scenes.forEach((s, source) => {
    if (s.omitted) return
    const indices = books.incoming.groups[source]
    const eligible = (i: number) =>
      plan.rows[indices[i]].state === "added" && !books.current.byId.has(s.blocks[i].id)
    const whole = !plan.scenes[source] && !existing.has(s.id) && s.blocks.every((_, i) => eligible(i))
    function add(start: number, end: number) {
      const g = { id: [source, start, end, +whole].join("."), source, start, end, whole }
      groups.push(g)
      byId.set(g.id, g)
      for (let j = start; j < end; j++) byLine.set(indices[j], g)
    }
    if (whole) {
      add(0, s.blocks.length)
      return
    }
    let i = 0
    while (i < s.blocks.length) {
      if (!eligible(i)) {
        i++
        continue
      }
      const start = i++
      while (i < s.blocks.length && eligible(i)) i++
      add(start, i)
    }
  })
  return { groups, byLine, byId }
}
export type Additions = ReturnType<typeof additions>

export function placement(books: Books, plan: Plan, g: Passage) {
  const { base, current, incoming } = books
  const indices = incoming.groups[g.source]
  const scenes = current.p.scenes
  const usable = new Map(scenes.map((s, i) => [s.id, i]))
  const mapped = (n: number) => {
    const link = plan.scenes[n]
    return link ? usable.get(base.p.scenes[link[0]].id) : undefined
  }
  const neighbor = (first: number, step: number) => {
    for (let i = first; i >= 0 && i < plan.scenes.length; i += step) {
      const scene = mapped(i)
      if (scene !== undefined) return scene
    }
  }
  const prev = neighbor(g.source - 1, -1),
    next = neighbor(g.source + 1, 1)
  const anchor = prev ?? next ?? scenes.length - 1
  const before = prev === undefined && next !== undefined
  const line = (start: number, step: number) => {
    for (let j = start; j >= 0 && j < incoming.p.scenes[g.source].blocks.length; j += step) {
      const old = plan.rows[indices[j]]?.base
      if (old == null) continue
      const live = current.byId.get(base.lines[old].id)
      if (live && live.kind !== "choice" && !scenes[live.scene].omitted)
        return { destination: scenes[live.scene].id, at: live.index + Number(step === -1) }
    }
  }
  // A saved line can have moved into another scene during a split.
  const proposed = line(g.end, 1) ?? line(g.start - 1, -1)
  const local = scenes[mapped(g.source) ?? anchor]
  const fallback = local.omitted ? scenes.find((s) => !s.omitted) : local
  return {
    scene: { destination: scenes[anchor].id, before },
    blocks: proposed ?? { destination: fallback?.id ?? "", at: fallback?.blocks.length ?? 0 },
  }
}
export function range(item: Insertion, p: Project) {
  const s = p.scenes[item.source]
  return item.mode === "scene" ? s.blocks : s.blocks.slice(item.start, item.end)
}
export function castIds(item: Insertion, p: Project) {
  return [
    ...new Set(
      range(item, p)
        .map((b) => b.speaker)
        .filter(Boolean),
    ),
  ]
}
export function filteredQueue(queue: Queue, p: Project, keep: (id: string) => boolean) {
  const items = new Map([...queue.items].filter(([id]) => keep(id)))
  const needed = new Set([...items.values()].flatMap((i) => castIds(i, p)))
  return { items, cast: new Map([...queue.cast].filter(([id]) => needed.has(id))) }
}
export function additionsRequest(queue: Queue): Changes {
  const insertions = [...queue.items.values()].sort(
    (a, b) =>
      a.source - b.source || (a.mode === "blocks" ? a.start : 0) - (b.mode === "blocks" ? b.start : 0),
  )
  return { insertions, cast: [...queue.cast.values()] }
}
export function queuedLines(queue: Queue, books: Books) {
  const ids = new Set<number>()
  for (const item of queue.items.values()) {
    const indices = books.incoming.groups[item.source]
    const start = item.mode === "blocks" ? item.start : 0
    const end = item.mode === "blocks" ? item.end : books.incoming.p.scenes[item.source].blocks.length
    for (let i = start; i < end; i++) ids.add(indices[i])
  }
  return ids
}

export const nameKey = (s: string) => s.trim().replace(/\s+/gu, " ").normalize("NFC").toLowerCase()
export function castIndex(head: import("./draftSource").Manuscript) {
  const names = new Map<string, string | null>()
  const known = new Set<string>()
  for (const c of head.characters) {
    known.add(c.id)
    for (const name of [c.name, ...(c.profile?.aliases ?? "").split(/[,;，、\r\n]/)]) {
      const key = nameKey(name)
      if (!key) continue
      names.set(key, names.has(key) && names.get(key) !== c.id ? null : c.id)
    }
  }
  return { names, known }
}
export function suggestCast(
  c: { id: string; name: string },
  index: ReturnType<typeof castIndex>,
): Binding | undefined {
  const existing = index.known.has(c.id) ? c.id : index.names.get(nameKey(c.name))
  if (existing === null) return
  return existing ? { source: c.id, existing } : { source: c.id, name: c.name }
}
export function checkCast(
  needed: string[],
  bindings: Map<string, Binding>,
  index: ReturnType<typeof castIndex>,
) {
  const names = new Set(index.names.keys())
  const problems = new Set<string>()
  for (const id of needed) {
    const b = bindings.get(id)
    if (b?.existing && index.known.has(b.existing)) continue
    const name = b?.name?.trim() ?? ""
    const key = nameKey(name)
    if (!name || /\p{Cc}/u.test(name) || names.has(key) || new TextEncoder().encode(name).length > 1024)
      problems.add(id)
    names.add(key)
  }
  return problems
}
