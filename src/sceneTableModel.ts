import { makeScene, type Project, type Scene } from "./model.ts"
import {
  groupIndex,
  organize,
  outlineTree,
  sceneCapacity,
  siblings,
  validTitle,
  type GroupEntry,
} from "./outline.ts"
import type { Grid } from "./sheetModel"
import type { Key } from "./i18n"

export const fields = ["title", "heading", "synopsis", "notes"] as const
export type FieldName = (typeof fields)[number]
export const labels = {
  title: "sceneName",
  heading: "heading",
  synopsis: "synopsis",
  notes: "notes",
} as const satisfies Record<FieldName, Key>
export type SceneRow = { scene: Scene; index: number; group: string }
export type SceneCell = { id: string; field: FieldName }

export function tableRows(project: Project, groups: GroupEntry[], group: string, matches?: Set<string>) {
  const scope = groups.find((g) => g.group.id === group)
  if (group && !scope) return []
  const first = scope?.start ?? 0
  const end = first + (scope?.count ?? project.scenes.length)
  const paths = new Array<string>(project.scenes.length).fill("")
  for (const entry of groups) {
    const from = Math.max(first, entry.start),
      to = Math.min(end, entry.start + entry.count)
    if (from < to) paths.fill(entry.path.join(" / "), from, to)
  }
  const rows: SceneRow[] = []
  for (let i = first; i < end; i++) {
    const scene = project.scenes[i]
    if (!matches || matches.has(scene.id)) rows.push({ scene, index: i, group: paths[i] })
  }
  return rows
}

export function stepCell(
  rows: SceneRow[],
  row: number,
  field: FieldName,
  delta: number,
): SceneCell | undefined {
  const pos = row * fields.length + fields.indexOf(field) + delta
  const next = rows[Math.floor(pos / fields.length)]
  if (next) return { id: next.scene.id, field: fields[pos % fields.length] }
}

export type Edit = { field: FieldName; before: string; after: string }
export type Proposed = {
  n: number
  id?: string
  group?: string
  title: string
  index: number
  changes: Edit[]
}
type Request = {
  grid: Pick<Grid, "rows" | "width">
  header: boolean
  skipEmpty: boolean
  destination: { kind: "existing"; rows: SceneRow[]; start: SceneCell } | { kind: "append"; group: string }
}
export type Report = { rows: Proposed[]; skipped: number; cleared: number; group?: string }
type Issue = { error: Key; n?: number }

// sheetRead preserves source record numbers, but omits all-blank records.
// Keep these gaps in the positional mapping, including on filtered pages.
export function propose(project: Project, { grid, header, skipEmpty, destination }: Request): Report | Issue {
  const append = destination.kind === "append"
  const at = append ? 0 : destination.rows.findIndex((r) => r.scene.id === destination.start.id)
  if (at < 0) return { error: "staleEdit" }
  const columns = fields.slice(append ? 0 : fields.indexOf(destination.start.field))
  if (!grid.rows.length || !grid.width) return { error: "gpCount" }
  if (grid.width > columns.length) return { error: "gpWidth" }
  let end = project.scenes.length
  if (append && destination.group) {
    const entry = groupIndex(outlineTree(project)).find((e) => e.group.id === destination.group)
    if (!entry) return { error: "staleEdit" }
    end = entry.start + entry.count
  }
  const first = header ? 2 : 1
  const rows: Proposed[] = []
  let skipped = 0,
    cleared = 0,
    previous = first - 1
  for (const { n, cells } of grid.rows) {
    if (n < first) continue
    if (n <= previous || cells.length !== grid.width || cells.some((c) => c === null))
      return { error: "gpWidth", n }
    skipped += n - previous - 1
    previous = n
    const current = append ? undefined : destination.rows[at + n - first]
    if (!append && !current) return { error: "stRange", n }
    const changes: Edit[] = []
    for (const [i, cell] of cells.entries()) {
      const field = columns[i]
      if (!append && skipEmpty && cell === "") continue
      const after = field === "title" ? cell!.trim() : cell!.replace(/\r\n?/g, "\n")
      if (field === "title" && !validTitle(after)) return { error: "siBadName", n }
      const before = current?.scene[field] ?? ""
      if (after !== before) {
        if (!after) cleared++
        changes.push({ field, before, after })
      }
    }
    if (changes.length)
      rows.push({
        n,
        id: current?.scene.id,
        group: current?.group,
        title: current?.scene.title ?? cells[0]!.trim(),
        index: current?.index ?? end + rows.length,
        changes,
      })
    else skipped++
  }
  if (append && project.scenes.length + rows.length > sceneCapacity(project)) return { error: "stLimit" }
  if (!rows.length) return { error: "stSame" }
  return { rows, skipped, cleared, group: append ? destination.group : undefined }
}

export function applyTable(project: Project, changes: Report) {
  if (!changes.rows.length) return project
  const patch = (scene: Scene, row: Proposed) => {
    const next = { ...scene }
    for (const { field, after } of row.changes) next[field] = after
    return next
  }
  if (changes.group !== undefined) {
    if (project.scenes.length + changes.rows.length > sceneCapacity(project)) return project
    const tree = structuredClone(outlineTree(project))
    const target = siblings(tree, changes.group)
    if (!target) return project
    const added = changes.rows.map((row) => patch(makeScene(row.title), row))
    for (const scene of added) target.push({ type: "scene", id: scene.id })
    const all = { ...project, scenes: [...project.scenes, ...added] }
    const next = organize(all, tree)
    return next === all ? project : next
  }
  const edits = new Map(changes.rows.map((row) => [row.id, row]))
  let updated = 0
  const scenes = project.scenes.map((scene, index) => {
    const row = edits.get(scene.id)
    if (!row || row.index !== index || row.changes.some((c) => scene[c.field] !== c.before)) return scene
    updated++
    return patch(scene, row)
  })
  return updated === changes.rows.length ? { ...project, scenes } : project
}
