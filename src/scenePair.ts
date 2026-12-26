import type { SceneContent } from "./draftJournal.ts"
import type { Scene } from "./model.ts"
import type { ScriptPlace } from "./scriptPlace.ts"
import type { LineEdit, Wording } from "./referenceSceneModel.ts"
import type { ReferenceTab, SavedReference } from "./referenceModel.ts"
import { change, compareDraft, sameDraft, separateEdits, type History, type ParagraphSources } from "./sceneDraft.ts"
import { reword } from "./emphasis.ts"

export type PositionedScene = SceneContent & { position: number }
export type Companion = { base: PositionedScene; history: History; sources?: ParagraphSources; place?: ScriptPlace }
export type MainView = (tab: ReferenceTab, swap: boolean, scene?: Scene, origin?: PositionedScene) => void
export type LineTool = "history" | "alternates"
export type LineRequest = { kind: LineTool; lineId: string; sceneId: string; position: number }
export type Alongside = {
  tools?: {
    counts: ReadonlyMap<string, number>
    open: (kind: LineTool, lineId: string, sceneId: string, origin?: PositionedScene) => void
  }
  draft?: Scene
  original: (sceneId: string) => Scene | undefined
  dirty: boolean
  paused: boolean
  restructure: (base: PositionedScene | undefined, scene: Scene, edit: LineEdit) => void
  focus: (base: PositionedScene) => void
  edit: (base: PositionedScene | undefined, field: Wording, text: string) => void
}

export function ownsReference(scene: Scene, tab: ReferenceTab) {
  if (tab.revision) return false
  if (tab.kind === "scene") return tab.targetId === scene.id
  if (tab.kind === "block") return scene.blocks.some((b) => b.id === tab.targetId)
  if (tab.kind === "choice") return scene.choices.some((c) => c.id === tab.targetId)
  return false
}

// A text hit's ordinal identifies its paragraph, never its scene. Use only
// coordinates attached to the exact snapshot the writer is looking at.
export function companionBase(
  saved: SavedReference | undefined,
  revision: number,
  tab: ReferenceTab,
): PositionedScene | undefined {
  if (!saved || tab.revision || saved.version.revision !== revision || !saved.record) return
  const scene = tab.kind === "scene" ? (saved.record as Scene) : saved.context.scene
  if (!scene || scene.omitted || !ownsReference(scene, tab)) return
  const position = tab.kind === "scene" ? (saved.context.ordinal ?? 0) - 1 : saved.context.scenePosition
  if (position === undefined || !Number.isSafeInteger(position) || position < 0) return
  const speakers = Object.fromEntries(
    saved.context.labels.filter((row) => row.kind === "character").map((row) => [row.targetId, row.title]),
  )
  return { scene, position, revision, updatedAt: saved.version.updatedAt, speakers }
}

// A restored paragraph has no counterpart in the current scene. Read only
// the revisions needed for styled returns, one scene at a time. Never attach
// the historical text or its production fields to the save or recovery data.
export async function restoredSources(
  draft: Scene, sources: ParagraphSources | undefined, read: (revision: number) => Promise<SavedReference>,
) {
  if (!sources?.size) return sources
  const groups = new Map<number, Scene["blocks"]>()
  for (const block of draft.blocks) {
    const source = sources.get(block.id)
    if (!source || !block.emphasis?.length) continue
    const group = groups.get(source.revision)
    if (group) group.push(block)
    else groups.set(source.revision, [block])
  }
  if (!groups.size) return sources
  const result = new Map(sources)
  const tab = { kind: "scene", targetId: draft.id, title: "" } as const
  for (const [revision, lines] of groups) {
    const prior = companionBase(await read(revision), revision, tab)
    if (!prior) throw { code: "conflict" }
    const original = new Map(prior.scene.blocks.map((block) => [block.id, block]))
    for (const line of lines) {
      const source = sources.get(line.id)!
      const before = original.get(line.id)
      if (!before || prior.position !== source.position) throw { code: "conflict" }
      const textEdits = separateEdits(before, line)
      if (textEdits) result.set(line.id, { ...source, textEdits })
    }
  }
  return result
}

export function writeAlongside(history: History, field: Wording, text: string) {
  const { scene, active } = history.frame
  if (typeof field === "string") {
    if (field === "heading") text = text.replace(/[\r\n]+/g, " ")
    if (scene[field] === text) return history
    return change(history, { scene: { ...scene, [field]: text }, active }, field)
  }
  if (field.kind === "choice") {
    const index = scene.choices.findIndex((c) => c.id === field.targetId)
    if (index < 0 || scene.choices[index].label === text) return history
    const choices = scene.choices.slice()
    choices[index] = { ...choices[index], label: text }
    return change(history, { scene: { ...scene, choices }, active }, "choice/" + field.targetId)
  }
  const blocks = scene.blocks.slice()
  const at = blocks.findIndex((b) => b.id === field.targetId)
  if (at < 0 || blocks[at].text === text) return history
  const block = blocks[at]
  blocks[at] = { ...block, ...reword(block, text) }
  return change(history, { scene: { ...scene, blocks }, active: block.id }, "text/" + block.id)
}

// Reconcile independently in each pane. A reply sometimes arrives after
// another keystroke or after undo has returned to the original wording.
export function acceptWording(history: History, sent: Scene, saved: Scene): History {
  const scene =
    history.frame.scene === sent
      ? saved
      : (compareDraft(sent, history.frame.scene, saved)?.merged ?? history.frame.scene)
  return { ...history, group: undefined, frame: { ...history.frame, scene } }
}

export function changedCompanion(other?: Companion) {
  return !!other && !sameDraft(other.base.scene, other.history.frame.scene)
}

// A wording transaction can affect several paragraphs and choices at once.
// Translation-only restores refresh the scene without adding an empty undo.
export function adoptWording(history: History, scene: Scene): History {
  const frame = { ...history.frame, scene }
  return sameDraft(history.frame.scene, scene)
    ? { ...history, frame, group: undefined }
    : change(history, frame)
}
