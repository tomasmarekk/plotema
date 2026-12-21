import type { Task } from "./assignments"
import type { SceneContent } from "./draftJournal"
import type { ScriptPlace } from "./scriptPlace"

export type WritingRow = Pick<Task, "id" | "index" | "title" | "version">
export type WritingSet = { label: string; rows: WritingRow[]; path?: boolean }
export type WritingStep = WritingSet & { index: number }
export type WritingVisit = {
  step: WritingStep
  content: SceneContent
  place?: ScriptPlace
  leave: (
    revision: number,
    position?: ScriptPlace,
    next?: number,
    visible?: Pick<WritingRow, "id" | "title">,
  ) => void
}

// Checked IDs take precedence over filters. Never silently narrow a selection
// when a row moved, was omitted, or acquired a new brief on a different page.
export function writingOrder(rows: WritingRow[], checked: readonly WritingRow[]) {
  const result = rows.slice().sort((a, b) => a.index - b.index)
  const expected = new Map(checked.map((row) => [row.id, row]))
  const ids = new Set<string>()
  if (
    !rows.length ||
    (checked.length && (checked.length !== rows.length || expected.size !== checked.length))
  )
    throw { code: "conflict" }
  let previous = -1
  for (const row of result) {
    const old = expected.get(row.id)
    if (
      !row.id ||
      ids.has(row.id) ||
      !Number.isSafeInteger(row.index) ||
      row.index <= previous ||
      !Number.isSafeInteger(row.version) ||
      row.version < 0 ||
      (checked.length && (!old || old.version !== row.version || old.index !== row.index))
    )
      throw { code: "conflict" }
    ids.add(row.id)
    previous = row.index
  }
  return result
}

export function writingScene(row: WritingRow, revision: number, content: SceneContent, place?: ScriptPlace) {
  const { scene } = content
  if (
    content.revision !== revision ||
    scene.id !== row.id ||
    scene.omitted ||
    (content.position !== undefined && content.position !== row.index)
  )
    throw { code: "conflict" }
  if (place?.sceneId === scene.id && (!place.blockId || scene.blocks.some((b) => b.id === place.blockId)))
    return place
}
