import type { Block, Project, Scene } from "./model"
import type { Preview } from "./passageModel"
import { boundary, clip } from "./emphasis.ts"

export type CutDetails = { title: string; note: string; shared: boolean }
export type SaveCut = CutDetails & {
  cutId: string
  sceneId: string
  blockIds: string[]
  remove: boolean
  acknowledge: boolean
}
export type Summary = CutDetails & {
  cutId: string
  author: string
  owned: boolean
  archived: boolean
  version: number
  createdAt: number
  updatedAt: number
  revision: number
  sceneId: string
  sceneTitle: string
  index: number
  count: number
  excerpt: string
  remove: boolean
}
export type SavedPassage = {
  omitted: boolean
  summary: Summary
  blocks: Block[]
  characters: { id: string; name: string; color: string }[]
}
export type CutInsert = {
  cutId: string
  version: number
  mode: "copy" | "restore"
  destination?: { sceneId: string; beforeId?: string }
  bindings: { sourceId: string; targetId: string }[]
}
export type CutPreview = {
  canApply: boolean
  requiresConfirmation: boolean
  restoreIssue?: "copy" | "inUse" | "scene" | "gap"
  sceneId: string
  index: number
  missing: { id: string; name: string; speakers: number; listeners: number }[]
  impact: Preview["impact"] & {
    droppedFields: number
    droppedAudio: number
    unassigned: number
    removedListeners: number
  }
  affectedIds: string[]
}
export type ApplyCut = (revision: number, save: SaveCut) => Promise<Project>
export type InsertCut = (revision: number, insert: CutInsert) => Promise<Project>
export type CutEditor = { named: boolean; save: ApplyCut; open: (id?: string) => void }
export type CutFilter = "all" | "scene" | "mine" | "copies" | "removed" | "shared" | "archive"

export function cutExcerpt(b: Block, limit: number) {
  let end = Math.min(b.text.length, limit)
  if (!boundary(b.text, end)) end--
  return { text: b.text.slice(0, end), emphasis: clip(b.emphasis, 0, end) }
}

export function filterCuts(rows: Summary[], filter: CutFilter, sceneId: string) {
  return rows.filter((s) => {
    if (s.archived !== (filter === "archive")) return false
    switch (filter) {
      case "mine":
        return s.owned
      case "scene":
        return s.sceneId === sceneId
      case "copies":
        return !s.remove
      case "removed":
        return s.remove
      case "shared":
        return s.shared
      default:
        return true
    }
  })
}
export function validDetails({ title, note }: CutDetails) {
  return !!title.trim() && Array.from(title).length <= 120 && Array.from(note).length <= 2048
}
export function defaultTitle(scene: string, index: number, count: number) {
  const suffix = " · " + span(index, count)
  return (
    Array.from(scene)
      .slice(0, 120 - suffix.length)
      .join("") + suffix
  )
}
export function span(index: number, count: number) {
  const fmt = (n: number) => String(n).padStart(2, "0")
  return fmt(index + 1) + (count > 1 ? "–" + fmt(index + count) : "")
}

export function insertionPoint(scene: Scene, active: string) {
  const i = scene.blocks.findIndex((b) => b.id === active)
  return { sceneId: scene.id, beforeId: i < 0 ? undefined : scene.blocks[i + 1]?.id }
}

// Prefer the live line if the source passage moved to another scene. If it
// was removed, navigate to the first surviving paragraph at the old location.
export function origin(project: Project, cut: SavedPassage) {
  const source = project.scenes.find((s) => s.id === cut.summary.sceneId)
  const ids = new Set(cut.blocks.map((b) => b.id))
  const direct = source?.blocks.find((b) => ids.has(b.id))
  if (source && direct) return { id: source.id, block: direct.id }
  for (const s of project.scenes) {
    if (s === source) continue
    const other = s.blocks.find((b) => ids.has(b.id))
    if (other) return { id: s.id, block: other.id }
  }
  if (!source) return undefined
  return {
    id: source.id,
    block: source.blocks[Math.min(cut.summary.index, source.blocks.length - 1)]?.id ?? "",
  }
}

export function bindPerson(edit: CutInsert, sourceId: string, targetId: string | undefined) {
  const bindings = edit.bindings.filter((b) => b.sourceId !== sourceId)
  if (targetId !== undefined) bindings.push({ sourceId, targetId })
  return { ...edit, bindings }
}
