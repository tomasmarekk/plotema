import type { Block, Project, Scene } from "./model"

export type Selection = { anchor: number; cursor: number; start: number; end: number; blockIds: string[] }
export type Action = "move" | "duplicate" | "delete"
export type Edit = {
  action: Action
  sceneId: string
  blockIds: string[]
  destination?: { sceneId: string; beforeId?: string }
}
export type ApplyRange = (revision: number, edit: Edit & { acknowledge: boolean }) => Promise<Project>
export type Preview = {
  index: number
  impact: {
    dialogue: number
    translations: number
    audio: number
    recorded: number
    panels: number
    breakdown: number
    knowledge: number
    worldEvents?: number
    beats?: number
    reviews: number
    pickups: number
    translationReviews: number
  }
  affectedIds: string[]
  requiresConfirmation: boolean
}

export function selectRange(blocks: Block[], anchor: number, cursor = anchor): Selection {
  const start = Math.min(anchor, cursor)
  const end = Math.max(anchor, cursor)
  return { anchor, cursor, start, end, blockIds: blocks.slice(start, end + 1).map((b) => b.id) }
}

// Start a mouse selection with the direction and the line it describes.
// A keyboard extension and all subsequent endpoints are always exact.
export function cueRange(blocks: Block[], index: number) {
  if (blocks[index].kind === "parenthetical" && blocks[index + 1]?.kind === "dialogue")
    return selectRange(blocks, index, index + 1)
  if (blocks[index].kind === "dialogue" && blocks[index - 1]?.kind === "parenthetical")
    return selectRange(blocks, index - 1, index)
  return selectRange(blocks, index)
}
export function fits(blocks: Block[], range: Selection) {
  return range.blockIds.every((id, i) => blocks[range.start + i]?.id === id)
}

export function nudge(scene: Scene, range: Selection, delta: -1 | 1): Edit | undefined {
  if (delta === -1 ? range.start === 0 : range.end >= scene.blocks.length - 1) return
  return {
    sceneId: scene.id,
    blockIds: range.blockIds,
    action: "move",
    destination: {
      sceneId: scene.id,
      beforeId: scene.blocks[delta === -1 ? range.start - 1 : range.end + 2]?.id,
    },
  }
}

export function stationary(edit: Edit, range: Selection, scene: Scene) {
  if (edit.action !== "move" || edit.destination?.sceneId !== scene.id) return false
  const before = edit.destination.beforeId
  return !before
    ? range.end === scene.blocks.length - 1
    : range.blockIds.includes(before) || scene.blocks[range.end + 1]?.id === before
}

export function nextRange(scene: Scene, range: Selection, index: number) {
  const last = index + range.blockIds.length - 1
  return range.anchor <= range.cursor
    ? selectRange(scene.blocks, index, last)
    : selectRange(scene.blocks, last, index)
}

export function caption(b: Block, cast: Map<string, string>) {
  const speaker = cast.get(b.speaker)
  return (speaker ? speaker + " · " : "") + b.text.replace(/\s+/gu, " ").slice(0, 140)
}
