import type { Block, Character, Project, Scene, Status, Voice } from "./model"

export type DialogueRow = {
  id: string
  scene: Scene
  sceneIndex: number
  speaker?: Character
  listener?: Character
  block: Block
}
export type LineColumn =
  | "scene"
  | "id"
  | "speaker"
  | "text"
  | "translation"
  | "status"
  | "voice"
  | "assignee"
  | "tags"
  | "listener"
  | "direction"
  | `field/${string}`
export type LineSort = { column: LineColumn; direction: "ascending" | "descending" }
export type LineFilter = {
  query: string
  speaker: string
  status: Status | "" | "missing"
  voice: Voice | ""
  locale: string
}

export function dialogueRows(project: Project, sceneId?: string) {
  const cast = new Map(project.characters.map((c) => [c.id, c]))
  const rows: DialogueRow[] = []
  project.scenes.forEach((scene, sceneIndex) => {
    if (sceneId && scene.id !== sceneId) return
    for (const block of scene.blocks) {
      if (block.kind !== "dialogue") continue
      rows.push({
        id: block.id,
        scene,
        sceneIndex,
        block,
        speaker: cast.get(block.speaker),
        listener: cast.get(block.meta?.listener ?? ""),
      })
    }
  })
  return rows
}

// Locale tags are case-insensitive, but keep the author's original key on disk.
function localeKey(block: Block, locale: string) {
  const entries = block.meta?.translations
  if (!entries || !locale || Object.hasOwn(entries, locale)) return locale
  const normalized = locale.toLowerCase()
  return Object.keys(entries).find((key) => key.toLowerCase() === normalized) ?? locale
}

export function translation(block: Block, locale: string) {
  return block.meta?.translations?.[localeKey(block, locale)]
}

export function lineStatus(row: DialogueRow, locale: string) {
  if (!locale) return row.block.meta?.status ?? row.scene.status
  const target = translation(row.block, locale)
  return target?.text.trim() ? target.status : "missing"
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })

export function sortValue(row: DialogueRow, column: LineColumn, locale: string) {
  switch (column) {
    case "scene":
      return row.sceneIndex
    case "id":
      return row.id
    case "speaker":
      return row.speaker?.name ?? ""
    case "listener":
      return row.listener?.name ?? ""
    case "text":
      return row.block.text
    case "translation":
      return translation(row.block, locale)?.text ?? ""
    case "status":
      return ["missing", "draft", "review", "final"].indexOf(lineStatus(row, locale))
    case "voice":
      return ["pending", "pickup", "recorded"].indexOf(row.block.meta?.voice ?? "pending")
    case "assignee":
    case "direction":
    case "tags":
      return row.block.meta?.[column] ?? ""
    default: {
      const values = row.block.meta?.values
      const key = column.slice(6)
      return values && Object.hasOwn(values, key) ? values[key] : undefined
    }
  }
}

export function filterLines(
  rows: DialogueRow[],
  filter: LineFilter,
  sort?: LineSort,
  extra?: (row: DialogueRow, query: string) => boolean,
) {
  const { speaker, status, voice, locale } = filter
  const query = filter.query.toLocaleLowerCase().trim()
  const matches = rows.filter((row) => {
    const meta = row.block.meta
    if (speaker && row.block.speaker !== speaker) return false
    if (status && lineStatus(row, locale) !== status) return false
    if (voice && (meta?.voice ?? "pending") !== voice) return false
    return (
      !query ||
      [
        row.id,
        row.scene.title,
        row.scene.productionNumber,
        row.scene.section,
        row.speaker?.name,
        row.listener?.name,
        row.block.text,
        meta?.tags,
        meta?.assignee,
        meta?.direction,
        translation(row.block, locale)?.text,
      ].some((s) => s?.toLocaleLowerCase().includes(query)) ||
      extra?.(row, query)
    )
  })
  if (sort) {
    const order = sort.direction === "ascending" ? 1 : -1
    matches.sort((a, b) => {
      const left = sortValue(a, sort.column, locale),
        right = sortValue(b, sort.column, locale)
      return (
        order *
        (typeof left === "number" && typeof right === "number"
          ? left - right
          : collator.compare(String(left), String(right)))
      )
    })
  }
  return matches
}

// Keep the original structure and identities when committing a sorted, cross-scene selection.
export function updateLines(project: Project, ids: Set<string>, edit: (block: Block) => Block): Project {
  let modified = false
  const scenes = project.scenes.map((scene) => {
    let updated = false
    const blocks = scene.blocks.map((block) => {
      if (block.kind !== "dialogue" || !ids.has(block.id)) return block
      const result = edit(block)
      if (result !== block) updated = modified = true
      return result
    })
    return updated ? { ...scene, blocks } : scene
  })
  return modified ? { ...project, scenes } : project
}

export function editText(block: Block, text: string, locale: string): Block {
  if (!locale) return block.text === text ? block : { ...block, text }
  const key = localeKey(block, locale)
  const translations = { ...block.meta?.translations }
  if ((translations[key]?.text ?? "") === text) return block
  if (!text.trim()) delete translations[key]
  else translations[key] = { text, status: "draft" }
  return { ...block, meta: { ...block.meta, translations } }
}

export function editStatus(block: Block, status: Status, locale: string): Block {
  if (!locale) return { ...block, meta: { ...block.meta, status } }
  const key = localeKey(block, locale)
  const target = block.meta?.translations?.[key]
  if (!target?.text.trim() || target.status === status) return block
  return {
    ...block,
    meta: { ...block.meta, translations: { ...block.meta?.translations, [key]: { ...target, status } } },
  }
}
