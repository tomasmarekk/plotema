import type { Project, ProductionElement, ProductionTag, Scene, TagAnchor } from "./model"
import { sceneLabel, uid } from "./model.ts"
import { hasTag, tagLimit, validTagAnchor } from "./breakdownModel.ts"
import type { Translate } from "./i18n"
import { categoryLabel } from "./breakdownModel.ts"

export type Check = {
  id: string
  sceneId?: string
  state: "scene" | "exact" | "shifted" | "changed" | "ambiguous" | "missing" | "unchecked"
  start?: number
  omitted: boolean
  line?: number
}
export const stateLabels = {
  scene: "bdScene",
  exact: "bdExact",
  shifted: "bdShifted",
  changed: "bdChanged",
  ambiguous: "bdAmbiguous",
  missing: "bdMissing",
  unchecked: "bdUnchecked",
} as const
export type Place = { scene: Scene; label: string; ordinal: number }
export type Row = { tag: ProductionTag; item: ProductionElement; check: Check; place?: Place; line?: number }
export type ElementRow = {
  item: ProductionElement
  tags: Row[]
  scenes: number
  peak: number
  issues: number
  search: string
}
export type Index = ReturnType<typeof indexBreakdown>
export const needsReview = (row: Row) => !["exact", "scene"].includes(row.check.state)
export const norm = (value: string) => value.trim().toLowerCase()
export function indexBreakdown(project: Project, checks: Check[]) {
  const byId = new Map(checks.map((check) => [check.id, check]))
  const byElement = new Map(project.elements?.map((e) => [e.id, e]))
  const scenes = new Map(
    project.scenes.map((scene, i) => [scene.id, { scene, label: sceneLabel(scene, i), ordinal: i }]),
  )
  const lines = new Map<string, number>()
  for (const { scene } of scenes.values()) scene.blocks.forEach((b, i) => lines.set(b.id, i + 1))
  const rows: Row[] = []
  for (const tag of project.breakdown ?? []) {
    const item = byElement.get(tag.elementId)
    const check = byId.get(tag.id)
    if (!item || !check) continue
    const place = check.sceneId ? scenes.get(check.sceneId) : undefined
    if (tag.anchor.blockId && check.line) lines.set(tag.anchor.blockId, check.line)
    const line = tag.anchor.blockId ? lines.get(tag.anchor.blockId) : undefined
    rows.push({ tag, item, check, place, line })
  }
  rows.sort(
    (a, b) =>
      (a.place?.ordinal ?? Infinity) - (b.place?.ordinal ?? Infinity) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      (a.check.start ?? 0) - (b.check.start ?? 0),
  )
  const byScene = new Map<string, Row[]>()
  const byBlock = new Map<string, Row[]>()
  for (const row of rows) {
    const { place, tag } = row
    if (place) append(byScene, place.scene.id, row)
    if (tag.anchor.blockId) append(byBlock, tag.anchor.blockId, row)
  }
  return { rows, scenes, byElement, byScene, byBlock, lines }
}
function append(map: Map<string, Row[]>, id: string, row: Row) {
  let list = map.get(id)
  if (!list) map.set(id, (list = []))
  list.push(row)
}

export type Filters = {
  query: string
  status: string
  category: string
  omitted: boolean
  scope?: ReadonlySet<string>
}
export function inventory(index: Index, filters: Filters, t: Translate) {
  const query = norm(filters.query)
  const list: ElementRow[] = []
  const tags = new Map<string, Row[]>()
  for (const row of index.rows) {
    if (!filters.omitted && row.check.omitted) continue
    if (filters.scope && (!row.place || !filters.scope.has(row.place.scene.id))) continue
    append(tags, row.item.id, row)
  }
  for (const item of index.byElement.values()) {
    if (
      (filters.category && norm(item.category) !== norm(filters.category)) ||
      (filters.status && filters.status !== item.status)
    )
      continue
    const search = norm(
      [item.name, item.category, categoryLabel(item.category, t), item.owner, item.id].join("\n"),
    )
    if (query && !search.includes(query)) continue
    const entries = tags.get(item.id) ?? []
    if (filters.scope && !entries.length) continue
    const scenes = new Set<string>()
    let issues = 0,
      peak = 0
    for (const row of entries) {
      if (needsReview(row)) issues++
      if (row.place) {
        scenes.add(row.place.scene.id)
        peak = Math.max(peak, row.tag.quantity)
      }
    }
    list.push({ item, tags: entries, scenes: scenes.size, peak, issues, search })
  }
  return list
}
export type Sort = "name" | "category" | "scenes" | "peak" | "owner" | "status" | "tags" | "issues"
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
export function sortInventory(rows: ElementRow[], sort: Sort, desc: boolean, t: Translate) {
  const sign = desc ? -1 : 1
  const order = { planned: 0, active: 1, ready: 2 }
  const compare = (a: ElementRow, b: ElementRow) => {
    switch (sort) {
      case "tags":
        return a.tags.length - b.tags.length
      case "scenes":
      case "peak":
      case "issues":
        return a[sort] - b[sort]
      case "category":
        return collator.compare(categoryLabel(a.item.category, t), categoryLabel(b.item.category, t))
      case "status":
        return order[a.item.status] - order[b.item.status]
      default:
        return collator.compare(a.item[sort], b.item[sort])
    }
  }
  return [...rows].sort((a, b) => sign * compare(a, b) || collator.compare(a.item.name, b.item.name))
}
export function groupTags(rows: Row[]) {
  const grouped = new Map<string, Row[]>()
  for (const row of rows) append(grouped, row.item.id, row)
  return [...grouped.values()]
    .map((tags) => ({
      item: tags[0].item,
      tags,
      peak: tags.reduce((peak, row) => Math.max(peak, row.tag.quantity), 0),
    }))
    .sort(
      (a, b) =>
        collator.compare(a.item.category, b.item.category) || collator.compare(a.item.name, b.item.name),
    )
}

// Split overlapping tags into disjoint text runs. Active indices are not copied
// for every span, so nested annotations cannot generate a quadratic tree.
export function markedRuns(text: string, rows: Row[]) {
  type Edge = { offset: number; open: boolean; row: Row }
  const edges: Edge[] = []
  for (const row of rows) {
    const start = row.check.start,
      quote = row.tag.anchor.quote
    if (start === undefined || !quote || !text.startsWith(quote, start)) continue
    edges.push({ offset: start, open: true, row }, { offset: start + quote.length, open: false, row })
  }
  edges.sort((a, b) => a.offset - b.offset || Number(a.open) - Number(b.open))
  const active = new Set<Row>()
  const runs: { start: number; text: string; top?: Row; count: number }[] = []
  let last = 0
  const write = (end: number) => {
    if (end > last)
      runs.push({
        start: last,
        text: text.slice(last, end),
        top: active.values().next().value,
        count: active.size,
      })
    last = end
  }
  for (const edge of edges) {
    write(edge.offset)
    if (edge.open) active.add(edge.row)
    else active.delete(edge.row)
  }
  write(text.length)
  return runs
}
export function passage(scene: Scene, blockId: string, start?: number, end?: number): TagAnchor | undefined {
  const block = scene.blocks.find((b) => b.id === blockId)
  if (
    !block ||
    start === undefined ||
    end === undefined ||
    start < 0 ||
    end > block.text.length ||
    end <= start
  )
    return
  const raw = block.text.slice(start, end)
  if (!raw.trim()) return
  const quote = raw.trim()
  const offset = start + raw.length - raw.trimStart().length
  return { sceneId: scene.id, blockId, start: offset, quote }
}
export function currentAnchor(row: Row): TagAnchor | undefined {
  if (!row.place || row.check.start === undefined || !row.tag.anchor.blockId) return
  return { ...row.tag.anchor, start: row.check.start, sceneId: row.place.scene.id }
}
export function canReattach(project: Project, tag: ProductionTag, anchor: TagAnchor) {
  return validTagAnchor(anchor) && !hasTag(project, tag.elementId, anchor, tag.id)
}
function anchorKey(a: TagAnchor) {
  return JSON.stringify([a.blockId, a.start, a.quote])
}
// Suggestions are a preview only. Revalidate source, duplicates and total size
// before applying the entire selection as one undoable edit.
export function acceptTags(
  project: Project,
  elementId: string,
  matches: TagAnchor[],
  preview?: { source: Project; matches: TagAnchor[] },
): Project {
  const tags = project.breakdown ?? []
  if (
    !matches.length ||
    matches.length + tags.length > tagLimit ||
    !project.elements?.some((item) => item.id === elementId)
  )
    return project
  const seen = new Set(tags.filter((tag) => tag.elementId === elementId).map((tag) => anchorKey(tag.anchor)))
  const blocks = new Map<string, { sceneId: string; text: string }>()
  for (const scene of project.scenes)
    for (const b of scene.blocks) blocks.set(b.id, { sceneId: scene.id, text: b.text })
  // Paged previews are bound to this exact draft. The server verifies each
  // new passage against the stored text again during the atomic save.
  const allowed = project.paged && preview?.source === project ? new Set(preview.matches) : undefined
  for (const a of matches) {
    const b = blocks.get(a.blockId ?? "")
    const k = anchorKey(a)
    if (
      !validTagAnchor(a) ||
      !a.quote ||
      a.start === undefined ||
      (project.paged
        ? !allowed?.has(a)
        : !b || a.sceneId !== b.sceneId || !b.text.startsWith(a.quote, a.start)) ||
      seen.has(k)
    )
      return project
    seen.add(k)
  }
  return {
    ...project,
    breakdown: [
      ...tags,
      ...matches.map((anchor) => ({ id: uid(), elementId, quantity: 1, notes: "", anchor })),
    ],
  }
}

// Readiness and ownership belong to the reusable element. A batch edit never
// rewrites quantities, anchors, world links or occurrence notes.
export function updateElements(
  project: Project,
  ids: ReadonlySet<string>,
  change: { status?: ProductionElement["status"]; owner?: string },
) {
  if (!ids.size || !project.elements) return project
  if (
    change.owner !== undefined &&
    (new TextEncoder().encode(change.owner).length > 1024 || /\p{Cc}/u.test(change.owner))
  )
    return project
  let count = 0,
    changed = false
  const elements = project.elements.map((item) => {
    if (!ids.has(item.id)) return item
    count++
    const status = change.status ?? item.status,
      owner = change.owner?.trim() ?? item.owner
    if (status === item.status && owner === item.owner) return item
    changed = true
    return { ...item, status, owner }
  })
  return changed && count === ids.size ? { ...project, elements } : project
}
