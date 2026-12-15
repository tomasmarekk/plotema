import type { Block, Kind, Project, Scene } from "./model"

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
    "text" | "heading" | "parenthetical" | "listener" | "direction" | "speaker" | "scene" | "kind",
    string,
    string,
  ][]
}
export type Preview = {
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
  current?: { scene: Scene; block: Block; name: string }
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
export function sceneRange(mode: string, index: number, total: number, from: string, to: string) {
  const first = mode === "all" ? 1 : mode === "current" ? index + 1 : Number(from)
  const last = mode === "all" ? total : mode === "current" ? index + 1 : Number(to)
  return {
    first,
    last,
    valid: Number.isInteger(first) && Number.isInteger(last) && first >= 1 && last >= first && last <= total,
  }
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
