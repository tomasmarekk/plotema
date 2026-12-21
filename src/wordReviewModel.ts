import type { Block, Kind, Project, Scene } from "./model"
import { groupIndex, outlineTree, type GroupEntry } from "./outline.ts"

export type Change = {
  id: string
  sceneId: string
  position: number
  kind: Kind
  speaker: string
  original: string
  proposed: string | null
  state: "ready" | "conflict" | "context" | "missing" | "gone" | "empty" | "unsupported" | "already"
  cell?: {
    lineId: string
    address: string
    field: "text" | "direction"
    invalid?: "literal" | "reference" | "invalid"
  }
  tracked?: boolean
  recheck: boolean
  context?: [
    (
      | "text"
      | "heading"
      | "parenthetical"
      | "listener"
      | "direction"
      | "speaker"
      | "scene"
      | "kind"
      | "chapter"
    ),
    string,
    string,
  ][]
}
type CurrentLine = { scene: Pick<Scene, "id" | "title">; block: Block; name: string }
export type Preview = {
  live?: CurrentLine[]
  originalRevision: number
  workbook?: { total: number; returned: number; hidden: number }
  first?: number
  last?: number
  comments?: boolean
  unlinked?: number
  other?: number
  unchanged: number
  scenes: [string, string][]
  speakers: [string, string][]
  rows: Change[]
}
export type Returned = { data: string; lineIds: string[]; overrideIds: string[] }
export type ChangeView = Change & {
  title: string
  name: string
  current?: CurrentLine
}
export const filters = ["all", "wrReady", "wrConflict", "wrSkipped", "wrIncluded"] as const
export type Filter = (typeof filters)[number]
export const states = {
  ready: "wrReady",
  conflict: "wrConflict",
  context: "wrContext",
  missing: "wrMissing",
  gone: "wrGone",
  empty: "wrEmpty",
  unsupported: "wrUnsupported",
  already: "wrAlready",
} as const
export function needsReview(row: Change) {
  return row.state === "conflict" || row.state === "context"
}
export const selectable = (row: Change) => row.state === "ready" || needsReview(row)
export function resolveEdits(project: Project, preview: Preview): ChangeView[] {
  const speakers = new Map(project.characters.map((c) => [c.id, c.name]))
  const oldNames = new Map(preview.speakers)
  const titles = new Map(preview.scenes)
  const current = new Map<string, ChangeView["current"]>()
  for (const line of preview.live ?? []) current.set(line.block.id, line)
  const wanted = new Set(preview.rows.map((r) => r.cell?.lineId ?? r.id))
  for (const scene of project.scenes) {
    if (!scene.omitted)
      for (const block of scene.blocks)
        if (wanted.has(block.id))
          current.set(block.id, { scene, block, name: speakers.get(block.speaker) ?? "" })
  }
  return preview.rows.map((row) => ({
    ...row,
    title: titles.get(row.sceneId) ?? "",
    name: oldNames.get(row.speaker) ?? "",
    current: current.get(row.cell?.lineId ?? row.id),
  }))
}
export function findEdits(
  rows: ChangeView[],
  filter: Filter,
  query: string,
  chosen: Set<string>,
  field?: "text" | "direction",
) {
  const q = query.trim().toLowerCase()
  const counts = { all: 0, wrReady: 0, wrConflict: 0, wrSkipped: 0, wrIncluded: 0 }
  const cache = new Map<string, boolean>()
  function named(text: string) {
    if (!cache.has(text)) cache.set(text, text.toLowerCase().includes(q))
    return cache.get(text)
  }
  const visible = rows.filter((row) => {
    if (field && row.cell?.field !== field) return false
    if (
      q &&
      !named(row.name) &&
      !named(row.title) &&
      !named(row.current?.scene.title ?? "") &&
      !named(row.current?.name ?? "") &&
      ![
        row.original,
        row.proposed,
        row.current?.block.text,
        row.current?.block.meta?.direction,
        row.cell?.address,
        row.cell?.lineId,
      ].some((s) => s?.toLowerCase().includes(q))
    )
      return false
    const group = row.state === "ready" ? "wrReady" : needsReview(row) ? "wrConflict" : "wrSkipped"
    counts.all++
    counts[group]++
    if (chosen.has(row.id)) counts.wrIncluded++
    return filter === "all" || filter === group || (filter === "wrIncluded" && chosen.has(row.id))
  })
  return { visible, counts }
}
export function addReady(chosen: Set<string>, rows: Change[]) {
  const next = new Set(chosen)
  for (const row of rows) if (row.state === "ready") next.add(row.id)
  return next
}
export function selection(rows: Change[], chosen: Set<string>) {
  const included = rows.filter((r) => chosen.has(r.id) && selectable(r))
  return {
    lineIds: included.map((r) => r.id),
    overrideIds: included.filter(needsReview).map((r) => r.id),
    recheck: new Set(included.filter((r) => r.recheck).map((r) => r.cell?.lineId ?? r.id)).size,
  }
}
// The outermost chapter owns nested working groups. Match the DOCX writer,
// including legacy section runs, without rescanning the tree for every scene.
export function reviewChapters(project: Project) {
  let end = 0
  const chapters = groupIndex(outlineTree(project)).filter(({ group, start, count }) => {
    if (group.kind !== "chapter" || !count || start < end) return false
    end = start + count
    return true
  })
  // Two parts can both contain a chapter called "Interlude". Disambiguate
  // identical picker labels without changing the headings sent to Word.
  const paths = new Map<string, number>()
  for (const chapter of chapters) {
    const label = chapter.path.join(" / ")
    paths.set(label, (paths.get(label) ?? 0) + 1)
  }
  for (const { path, start, count } of chapters) {
    if (paths.get(path.join(" / ")) === 1) continue
    const range = count === 1 ? String(start + 1) : start + 1 + "–" + (start + count)
    path[0] = range + " · " + path[0]
  }
  return chapters
}

export function sceneRange(
  mode: string,
  index: number,
  total: number,
  from: string,
  to: string,
  chapter?: GroupEntry,
) {
  if (mode === "chapter") {
    const first = (chapter?.start ?? -1) + 1
    const last = first + (chapter?.count ?? 0) - 1
    return { first, last, valid: first > 0 && last >= first && last <= total }
  }
  const first = mode === "all" ? 1 : mode === "current" ? index + 1 : Number(from)
  const last = mode === "all" ? total : mode === "current" ? index + 1 : Number(to)
  return {
    first,
    last,
    valid: Number.isInteger(first) && Number.isInteger(last) && first >= 1 && last >= first && last <= total,
  }
}

export function manuscriptSummary(project: Project, chapters: GroupEntry[], first: number, last: number) {
  const headings: { id: string; title: string; first: number; last: number }[] = []
  let scenes = 0
  let paragraphs = 0
  let cursor = 0
  for (let i = first - 1; i < last; i++) {
    const scene = project.scenes[i]
    if (scene.omitted || !scene.blocks.some((b) => b.text.trim())) continue
    scenes++
    paragraphs += scene.blocks.length
    while (cursor < chapters.length && chapters[cursor].start + chapters[cursor].count <= i) cursor++
    const chapter = chapters[cursor]
    if (!chapter || chapter.start > i) continue
    const { id, title } = chapter.group
    const prior = headings.at(-1)
    if (prior?.id === id) prior.last = i + 1
    else headings.push({ id, title, first: i + 1, last: i + 1 })
  }
  return { headings, scenes, paragraphs }
}

export type WorkbookBatch = { ids?: string[]; selected?: boolean }
export function workbookLines(
  project: Project,
  batch: WorkbookBatch,
  mode: string,
  index: number,
  speaker: string,
) {
  const people = new Map(project.characters.map((c) => [c.id, c.name]))
  const lines = new Map<string, { id: string; name: string; title: string; sceneId: string; text: string }>()
  const wanted = mode === "batch" ? new Set(batch.ids) : undefined
  let omitted = 0
  for (const [i, scene] of project.scenes.entries()) {
    if (mode === "current" && i !== index) continue
    for (const block of scene.blocks) {
      if (block.kind !== "dialogue" || (speaker && block.speaker !== speaker)) continue
      if (wanted && !wanted.has(block.id)) continue
      if (scene.omitted) {
        omitted++
        continue
      }
      lines.set(block.id, {
        id: block.id,
        title: scene.title,
        sceneId: scene.id,
        name: people.get(block.speaker) ?? "",
        text: block.text,
      })
    }
  }
  const visible = wanted ? [...wanted].flatMap((id) => lines.get(id) ?? []) : Array.from(lines.values())
  return { visible, omitted }
}
