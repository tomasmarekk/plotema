import type { Asset, Character, Project, Relationship } from "./model.ts"
import { mergeFields, valueOf } from "./castMergeModel.ts"

export type CastSource = Pick<Project, "id" | "title" | "revision" | "characters"> & {
  assets: Asset[]
  relationships: Relationship[]
}
export const copyLimit = 500
export const copyLabels = { ...mergeFields, aliases: "castAliases", color: "color" } as const
export type Detail = keyof typeof copyLabels
export type CopyChoice = {
  sourceId: string
  targetId: string
  name: string
  allowDuplicateName: boolean
  fields: Detail[]
  custom: number[]
  assetIds: string[]
}
export type CopyPlan = {
  sourceId: string
  sourceRevision: number
  characters: CopyChoice[]
  relationshipIds: string[]
}
export type CopyResult = { project: Project; characterIds: string[] }
export type ApplyCopy = (revision: number, plan: CopyPlan) => Promise<Project>
export type Choices = Map<string, CopyChoice>

export function selected<T>(values: T[], item: T, include: boolean) {
  return include ? (values.includes(item) ? values : [...values, item]) : values.filter((v) => v !== item)
}

export function detail(person: Character | undefined, key: Detail) {
  if (!person) return ""
  if (key === "color") return person.color
  if (key === "aliases") return person.profile?.aliases ?? ""
  return valueOf(person, key)
}

const order: Detail[] = [
  "role",
  "description",
  "aliases",
  "age",
  "gender",
  "occupation",
  "goals",
  "conflict",
  "arc",
  "backstory",
  "personality",
  "voice",
  "pronunciation",
  "actor",
  "notes",
  "color",
  "portrait",
]
const explicit = new Set<Detail>(["portrait", "notes", "actor", "color"])
export function details(person: Character, local?: Character) {
  return order.filter((f) => (f !== "color" || local) && detail(person, f).trim())
}

export function blankFields(person: Character, local?: Character) {
  return details(person, local).filter((k) => !explicit.has(k) && !detail(local, k).trim())
}

export function newChoice(person: Character, local?: Character): CopyChoice {
  return {
    sourceId: person.id,
    targetId: local?.id ?? "",
    name: local ? "" : person.name,
    allowDuplicateName: false,
    fields: local ? [] : blankFields(person),
    custom: [],
    assetIds: [],
  }
}

// Identity is always chosen by the author. A spelling match only triggers
// a warning. A source ID has no meaning in the destination project.
export function normalized(name: string) {
  return name.trim().normalize("NFC").toLowerCase()
}

export function conflicts(choices: Choices, destination: Character[]) {
  const names = new Set(destination.map((c) => normalized(c.name)))
  const duplicate = new Set<string>(),
    invalid = new Set<string>()
  for (const [id, c] of choices) {
    if (c.targetId) continue
    const name = normalized(c.name)
    if (names.has(name)) {
      duplicate.add(id)
      if (!c.allowDuplicateName) invalid.add(id)
    }
    if (!name || new TextEncoder().encode(c.name.trim()).length > 1024 || /\p{Cc}/u.test(c.name.trim()))
      invalid.add(id)
    names.add(name)
  }
  return { duplicate, invalid }
}

export function assetKey(a: Asset) {
  return JSON.stringify([a.hash, a.mime, a.bytes, a.name, a.description])
}
export function catalog(project: Pick<Project, "assets" | "characters">) {
  return {
    people: new Map(project.characters.map((c) => [c.id, c])),
    media: new Map(project.assets?.map((a) => [a.id, a])),
  }
}
export type Catalog = ReturnType<typeof catalog>
export function sameMedia(a?: Asset, b?: Asset) {
  return !!a && !!b && assetKey(a) === assetKey(b)
}

type Custom = { name: string; value: string }
function byName(items: Custom[]) {
  const map = new Map<string, Custom | null>()
  for (const field of items) {
    const key = normalized(field.name)
    map.set(key, map.has(key) ? null : field)
  }
  return map
}

export function extraFields(incoming: Character, local?: Character) {
  const fields = incoming.profile?.fields ?? []
  const before = byName(local?.profile?.fields ?? [])
  const source = byName(fields)
  return fields.map(({ name, value }, index) => {
    const key = normalized(name),
      current = before.get(key)
    return {
      name,
      value,
      old: current?.value ?? "",
      index,
      ambiguous: !key || !value.trim() || !source.get(key) || current === null,
    }
  })
}

function edge(from: string, to: string, label: string) {
  return JSON.stringify([from, to, normalized(label)])
}

export function eligibleLinks(
  source: Relationship[],
  local: Relationship[],
  choices: Choices,
  chosen: string[],
) {
  const existing = new Set(local.map((r) => edge(r.from, r.to, r.label)))
  const rows = []
  const taken = new Map<string, string>()
  const marked = new Set(chosen)
  for (const r of source) {
    const from = choices.get(r.from),
      to = choices.get(r.to)
    if (!from || !to) continue
    const key = edge(r.from, r.to, r.label)
    if (marked.has(r.id)) taken.set(key, r.id)
    rows.push({
      link: r,
      key,
      exists: !!from.targetId && !!to.targetId && existing.has(edge(from.targetId, to.targetId, r.label)),
    })
  }
  return rows.map(({ link, key, exists }) => ({
    link,
    disabled: exists || (taken.has(key) && taken.get(key) !== link.id),
  }))
}

export function copyPlan(source: CastSource, choices: Choices, relationshipIds: string[]): CopyPlan {
  return {
    sourceId: source.id,
    sourceRevision: source.revision,
    characters: [...choices.values()],
    relationshipIds,
  }
}

// Bulk controls never touch a populated destination field, even when the
// author has explicitly picked a replacement in the individual profile.
export function batchFields(choices: Choices, source: Catalog, local: Catalog) {
  const groups = new Map<Detail, CopyChoice[]>()
  for (const item of choices.values()) {
    const person = source.people.get(item.sourceId)!
    const target = local.people.get(item.targetId)
    for (const field of details(person, target)) {
      if (field === "actor" || field === "notes" || field === "color" || detail(target, field).trim())
        continue
      if (!groups.has(field)) groups.set(field, [])
      groups.get(field)!.push(item)
    }
  }
  return order.flatMap((field) => {
    const items = groups.get(field)
    if (!items) return []
    const count = items.filter((c) => c.fields.includes(field)).length
    return [{ field, items, count }]
  })
}
export function batchUpdate(choices: Choices, group: ReturnType<typeof batchFields>[number], on: boolean) {
  const next = new Map(choices)
  for (const c of group.items) next.set(c.sourceId, { ...c, fields: selected(c.fields, group.field, on) })
  return next
}

export const copyMediaLimit = 128 * 1024 * 1024

// A portrait and a linked attachment may be two uses of the same original.
export function mediaBytes(choices: Choices, source: Catalog) {
  const seen = new Set<string>()
  let total = 0
  function include(id: string) {
    const file = source.media.get(id)!
    if (seen.has(file.hash)) return
    seen.add(file.hash)
    total += file.bytes
  }
  for (const item of choices.values()) {
    if (item.fields.includes("portrait")) include(source.people.get(item.sourceId)!.profile!.portrait!)
    item.assetIds.forEach(include)
  }
  return total
}

export function hasChanges(c: CopyChoice) {
  return !c.targetId || c.fields.length > 0 || c.custom.length > 0 || c.assetIds.length > 0
}

// Follow an explicit local counterpart, or the first newly inserted profile
// on the saved revision. Preview IDs only belong to that preview.
export function focusAfterCopy(first: CopyChoice, before: Project, after: Project) {
  if (first.targetId) return first.targetId
  const known = new Set(before.characters.map((c) => c.id))
  return after.characters.find((c) => !known.has(c.id))?.id ?? ""
}
