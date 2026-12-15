import type { Block, Project, Scene } from "./model"

export type Criteria = {
  mode: "filter"
  storyline: string
  character: string
  partner: string
  role: "present" | "speaks" | "listens" | "silent" | "exchange"
  location: string
  status: Scene["status"] | null
  query: string
  omitted: boolean
}
export type Recipe = Criteria | { mode: "list"; ids: string[] }
export type Summary = {
  viewId: string
  version: number
  name: string
  shared: boolean
  author: string
  canEdit: boolean
}
export type SavedCollection = Summary & { settings: Recipe }
export type Seed = { character?: string; storyline?: string }
export type Reading = {
  saved?: SavedCollection
  settings: Recipe
  // Freeze membership for the writing session. Removing a search term or
  // changing a speaker must not unmount the textarea under the caret.
  ids: Set<string>
  name: string
  context: boolean
}
export type ReadingControls = {
  reading?: Reading
  open: () => void
  end: () => void
  context: () => void
}
export function emptyCriteria(seed?: Seed): Criteria {
  return {
    mode: "filter",
    storyline: seed?.storyline ?? "",
    character: seed?.character ?? "",
    partner: "",
    role: "present",
    location: "",
    status: null,
    query: "",
    omitted: false,
  }
}

export function updateCriteria(f: Criteria, patch: Partial<Criteria>): Criteria {
  const next = { ...f, ...patch }
  if (!next.character || next.partner === next.character) next.partner = ""
  if (!next.character || (!next.partner && next.role === "exchange")) next.role = "present"
  return next
}

export function missingFields(p: Project, f: Criteria) {
  const has = (id: string) => !id || p.characters.some((c) => c.id === id)
  return (
    !has(f.character) ||
    !has(f.partner) ||
    (!!f.location && !p.locations?.some((l) => l.id === f.location)) ||
    (!!f.storyline && !p.storylines?.some((s) => s.id === f.storyline))
  )
}
export function inReading(scenes: Scene[], index: number, r: Reading) {
  return (
    r.ids.has(scenes[index].id) ||
    (r.context &&
      ((index > 0 && r.ids.has(scenes[index - 1].id)) ||
        (index + 1 < scenes.length && r.ids.has(scenes[index + 1].id))))
  )
}
export function readingOrder(scenes: Scene[], r: Reading) {
  const indices: number[] = []
  for (let i = 0; i < scenes.length; i++) if (inReading(scenes, i, r)) indices.push(i)
  return indices
}
export function nearestScene(scenes: Scene[], index: number, ids: ReadonlySet<string>) {
  for (let d = 0; d < scenes.length; d++) {
    if (index + d < scenes.length && ids.has(scenes[index + d].id)) return scenes[index + d].id
    if (d && index >= d && ids.has(scenes[index - d].id)) return scenes[index - d].id
  }
  return undefined
}

// The preview can point at a line, even when the scene also matches by
// location or synopsis. This does not decide which scenes belong to a filter.
export function relevantLine(block: Block, f?: Recipe) {
  if (f?.mode !== "filter") return false
  const query = f.query.trim().toLowerCase()
  if (query) return block.text.toLowerCase().includes(query)
  if (!f.character || block.kind !== "dialogue" || !block.text.trim()) return false
  const speaker = block.speaker === f.character,
    listener = block.meta?.listener === f.character
  if (f.role === "exchange")
    return (speaker && block.meta?.listener === f.partner) || (listener && block.speaker === f.partner)
  if (f.role === "speaks") return speaker
  if (f.role === "listens" || f.role === "silent") return listener
  return speaker || listener
}

export function previewText(scene: Scene, filter: Criteria | undefined, people: ReadonlyMap<string, string>) {
  const query = filter?.query.trim().toLowerCase()
  const block =
    filter && (filter.character || query) ? scene.blocks.find((b) => relevantLine(b, filter)) : undefined
  const caption = query ? scene.choices.find((c) => c.label.toLowerCase().includes(query))?.label : undefined
  const fallback = !block && !caption && !scene.synopsis ? scene.blocks.find((b) => b.text.trim()) : undefined
  const quote = block ?? fallback
  const speaker = quote?.kind === "dialogue" ? people.get(quote.speaker) : undefined
  const text = quote?.text || caption || scene.synopsis
  let start = query ? Math.max(0, text.toLowerCase().indexOf(query) - 34) : 0
  if (start > 0 && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start--
  const sample = text.slice(start, start + 280).replace(/[\ud800-\udbff]$/, "")
  return { speaker, text: (start ? "…" : "") + sample + (text.length > start + sample.length ? "…" : "") }
}
