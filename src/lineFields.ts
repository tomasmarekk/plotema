import type { Key, Translate } from "./i18n"
import type { Block, LineField, LineValue, Project } from "./model"

export const lineKinds: Record<LineField["kind"], Key> = {
  text: "text",
  number: "varNumber",
  switch: "varSwitch",
  list: "varEnum",
}
export const fieldLimit = 32
export const itemLimit = 64
type Named = { id: string; name: string }
const norm = (name: string) => name.trim().toLowerCase()
export function invalidNames(items: Named[]) {
  const names = new Set<string>(),
    repeated = new Set<string>(),
    ids = new Set<string>()
  for (const item of items) {
    const name = norm(item.name)
    if (names.has(name)) repeated.add(name)
    names.add(name)
  }
  const invalid = new Set<string>()
  for (const { id, name } of items) {
    if (
      ids.has(id) ||
      !/^[a-zA-Z0-9._-]{1,128}$/.test(id) ||
      !name.trim() ||
      name.length > 128 ||
      [...name].length > 64 ||
      /[\p{Cc}\p{Cs}]/u.test(name) ||
      repeated.has(norm(name))
    )
      invalid.add(id)
    ids.add(id)
  }
  return invalid
}

export function valueOfField(block: Block, fieldId: string): LineValue | undefined {
  const values = block.meta?.values
  return values && Object.hasOwn(values, fieldId) ? values[fieldId] : undefined
}

export function lineValueLabel(field: LineField, value: LineValue | undefined, t: Translate): string {
  if (value === undefined) return ""
  if (field.kind === "list") return field.options?.find((o) => o.id === value)?.name ?? ""
  if (typeof value === "boolean") return t(value ? "onValue" : "offValue")
  return String(value)
}

export type FieldUse = { filled: number; mixed: boolean; value?: LineValue; options: Map<string, number> }
// Count all paragraph types for schema protection. The Dialogue editor only
// offers selected spoken lines, even if an old selection contains stale IDs.
export function lineFieldUsage(
  project: Project,
  ids?: ReadonlySet<string>,
  scope: "dialogue" | "paragraph" = "dialogue",
) {
  const counts = new Map<string, FieldUse>()
  const lists = new Set(project.lineFields?.filter((field) => field.kind === "list").map((f) => f.id))
  let total = 0
  for (const scene of project.scenes)
    for (const block of scene.blocks) {
      if (ids && ((scope === "dialogue" && block.kind !== "dialogue") || !ids.has(block.id))) continue
      total++
      if (!block.meta?.values) continue
      for (const [id, value] of Object.entries(block.meta.values)) {
        let use = counts.get(id)
        if (!use) {
          use = { filled: 0, mixed: false, value, options: new Map() }
          counts.set(id, use)
        }
        use.filled++
        if (use.value !== value) use.mixed = true
        if (lists.has(id) && typeof value === "string")
          use.options.set(value, (use.options.get(value) ?? 0) + 1)
      }
    }
  for (const use of counts.values()) {
    if (use.filled !== total) use.mixed = true
    if (use.mixed) delete use.value
  }
  return { total, counts }
}

export function invalidOptions(field: LineField) {
  const options = field.options
  return field.kind === "list"
    ? !options || options.length < 2 || options.length > itemLimit || invalidNames(options).size > 0
    : options !== undefined
}

export function schemaProblem(
  project: Project,
  fields: LineField[],
  counts = lineFieldUsage(project).counts,
): Key | undefined {
  return schemaIssue(project.lineFields, fields, counts)
}

export function schemaIssue(
  previous: LineField[] | undefined,
  fields: LineField[],
  counts: Map<string, FieldUse>,
): Key | undefined {
  if (fields.length > fieldLimit) return "worldLimit"
  if (invalidNames(fields).size) return "dvViewName"
  if (fields.some((field) => !Object.hasOwn(lineKinds, field.kind) || invalidOptions(field)))
    return "lfListHint"
  const prior = new Map(previous?.map((f) => [f.id, f.kind]))
  const next = new Map(fields.map((f) => [f.id, f]))
  for (const [id, use] of counts) {
    const field = next.get(id)
    if (!field || field.kind !== prior.get(id)) return "wtProtected"
    if (field.kind === "list") {
      const allowed = new Set(field.options?.map((o) => o.id))
      for (const option of use.options.keys()) if (!allowed.has(option)) return "wtProtected"
    }
  }
}

export function saveLineFields(project: Project, fields: LineField[]): Project {
  if (schemaProblem(project, fields)) return project
  return { ...project, lineFields: namedFields(fields) }
}

export function namedFields(fields: LineField[]): LineField[] {
  return fields.map((field) => ({
    ...field,
    name: field.name.trim(),
    ...(field.options ? { options: field.options.map((o) => ({ ...o, name: o.name.trim() })) } : {}),
  }))
}

function validValue(field: LineField, value: LineValue): boolean {
  switch (field.kind) {
    case "list":
      return !!field.options?.some((o) => o.id === value)
    case "switch":
      return typeof value === "boolean"
    case "number":
      return typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= 1_000_000_000
    case "text":
      return (
        typeof value === "string" &&
        value.length <= 8192 &&
        [...value].length <= 4096 &&
        !/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\n\r\t]/g, ""))
      )
  }
}

// A missing draft leaves the current value alone. Only an explicit null clears
// it. An empty string is distinct from a missing text field.
export function parseLineValue(field: LineField, raw: string | null): LineValue | null | undefined {
  if (raw === null) return null
  let value: LineValue = raw
  if (field.kind === "number") {
    if (!/^[+-]?\d+$/.test(raw.trim())) return undefined
    value = Number(raw)
  }
  if (field.kind === "switch") {
    if (raw !== "true" && raw !== "false") return undefined
    value = raw === "true"
  }
  return validValue(field, value) ? value : undefined
}

export function saveLineValues(
  project: Project,
  ids: ReadonlySet<string>,
  edits: ReadonlyMap<string, LineValue | null>,
  scope: "dialogue" | "paragraph" = "dialogue",
): Project {
  if (!ids.size || !edits.size) return project
  const fields = new Map(project.lineFields?.map((f) => [f.id, f]))
  for (const [id, value] of edits) {
    const field = fields.get(id)
    if (!field || (value !== null && !validValue(field, value))) return project
  }
  let matched = 0,
    changed = false
  const scenes = project.scenes.map((scene) => {
    let modified = false
    const blocks = scene.blocks.map((block) => {
      if ((scope === "dialogue" && block.kind !== "dialogue") || !ids.has(block.id)) return block
      matched++
      const values = new Map(Object.entries(block.meta?.values ?? {}))
      let touched = false
      for (const [id, value] of edits) {
        if (value === null ? !values.has(id) : values.get(id) === value) continue
        if (value === null) values.delete(id)
        else values.set(id, value)
        touched = true
      }
      if (!touched) return block
      modified = changed = true
      const next: Block = { ...block },
        meta = { ...block.meta }
      if (values.size) meta.values = Object.fromEntries(values)
      else delete meta.values
      if (Object.keys(meta).length) next.meta = meta
      else delete next.meta
      return next
    })
    return modified ? { ...scene, blocks } : scene
  })
  // A deleted line or changed paragraph type invalidates the entire selection.
  return matched === ids.size && changed ? { ...project, scenes } : project
}
