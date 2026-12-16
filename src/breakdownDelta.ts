import type { Key, Translate } from "./i18n"
import { sceneLabel, type ProductionElement } from "./model.ts"
import type { Revision } from "./historyModel"
import { categoryLabel } from "./breakdownModel.ts"
import { norm, type Check } from "./breakdownIndex.ts"

export type ChangePlace = {
  order: number
  productionNumber: string | null
  title: string
  heading: string
  location: string
  floor: string
  omitted: boolean
}
export type ChangeItem = Pick<ProductionElement, "name" | "category" | "owner" | "status"> & { entry: string }
type Snapshot = {
  scenes: Record<string, ChangePlace>
  elements: Record<string, ChangeItem>
}
export type Use = Pick<Check, "state" | "id"> & {
  paragraph: number | null
  quantity: number
}
type Requirement = { peak: number; review: number; tags: Use[] }
export const reasons = {
  number: "spNumber",
  scene: "inspector",
  location: "location",
  name: "name",
  category: "beCategory",
  owner: "beOwner",
  status: "status",
  entry: "beWorld",
  quantity: "beQuantity",
  tags: "bdUses",
  passage: "bdSource",
  notes: "bcNotes",
  resumed: "bcResumed",
  newScene: "newScene",
  omitted: "spOmitted",
  deletedScene: "bcDeleted",
} as const satisfies Record<string, Key>
export const kinds = {
  added: "added",
  changed: "recChanged",
  removed: "removed",
} as const
type Kind = keyof typeof kinds
type Difference = {
  sceneId: string
  elementId: string
  kind: Kind
  fields: (keyof typeof reasons)[]
  before: Requirement | null
  after: Requirement | null
}
export type Report = { before: Snapshot; after: Snapshot; rows: Difference[] }
export function placeLabel(scene: ChangePlace) {
  return sceneLabel({ productionNumber: scene.productionNumber ?? undefined }, scene.order - 1)
}

export function startingPair(history: Revision[], target?: number) {
  // History arrives newest first. Skip intermediate saves when a checkpoint exists.
  const to = target ?? history[0]?.revision
  const earlier = history.filter((row) => row.revision < to)
  return {
    fromRevision: (earlier.find((row) => row.checkpoint) ?? earlier[0])?.revision,
    toRevision: to,
  }
}

export function indexChanges(report: Report, t: Translate) {
  const categories = new Map<string, string>()
  const owners = new Map<string, string>()
  function part(snapshot: Snapshot, row: Difference, value: Requirement | null) {
    if (!value) return
    const item = snapshot.elements[row.elementId]
    const scene = snapshot.scenes[row.sceneId]
    const category = norm(item.category)
    const owner = norm(item.owner)
    categories.set(category, categoryLabel(item.category, t))
    owners.set(owner, item.owner.trim() || t("bdOwner"))
    return { ...value, item, scene, category, owner }
  }
  const rows = report.rows.map((row, index) => {
    const before = part(report.before, row, row.before)
    const after = part(report.after, row, row.after)
    return { ...row, index, before, after, display: (after ?? before)! }
  })
  const options = (values: Map<string, string>) =>
    Array.from(values, ([id, label]) => ({ id: "=" + id, label })).sort((a, b) =>
      a.label.localeCompare(b.label),
    )
  return { rows, categories: options(categories), owners: options(owners) }
}
export type ComparedRow = ReturnType<typeof indexChanges>["rows"][number]
export type Part = ComparedRow["display"]
export type FilterKind = Kind | "all" | "review"
export const initial = {
  query: "",
  category: "",
  owner: "",
  kind: "all" as FilterKind,
}
export function filterChanges(rows: ComparedRow[], filter: typeof initial, t: Translate) {
  const q = norm(filter.query)
  const visible: ComparedRow[] = []
  const counts = { all: 0, added: 0, changed: 0, removed: 0, review: 0 }
  function matchSide(part: Part | undefined) {
    return (
      part &&
      (!filter.category || filter.category === "=" + part.category) &&
      (!filter.owner || filter.owner === "=" + part.owner)
    )
  }
  function text(part: Part | undefined) {
    if (!part) return false
    const { scene, item } = part
    return [
      item.name,
      item.category,
      categoryLabel(item.category, t),
      item.owner,
      item.entry,
      scene.title,
      scene.heading,
      scene.location,
      scene.floor,
      placeLabel(scene),
    ].some((s) => norm(s).includes(q))
  }
  for (const row of rows) {
    if (!matchSide(row.before) && !matchSide(row.after)) continue
    if (
      q &&
      !text(row.before) &&
      !text(row.after) &&
      !norm(row.sceneId).includes(q) &&
      !norm(row.elementId).includes(q) &&
      !row.fields.some((f) => norm(t(reasons[f])).includes(q))
    )
      continue
    counts.all++
    counts[row.kind]++
    if (row.after?.review) counts.review++
    if (filter.kind === "all" || filter.kind === row.kind || (filter.kind === "review" && row.after?.review))
      visible.push(row)
  }
  return { visible, counts }
}

export function compareUses(row: ComparedRow) {
  const before = new Map(row.before?.tags.map((tag) => [tag.id, tag]))
  const after = new Map(row.after?.tags.map((tag) => [tag.id, tag]))
  return Array.from(new Set([...after.keys(), ...before.keys()]), (id) => ({
    id,
    before: before.get(id),
    after: after.get(id),
  }))
}
