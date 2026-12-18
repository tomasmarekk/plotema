import { makeBlock, type Block, type Character, type Kind, type Project, type Scene } from "./model.ts"
import { recastLine, type DualLayout } from "./dualDialogue.ts"
import { clip } from "./emphasis.ts"
import { speakerAfter } from "./speakerModel.ts"
import type { TargetKind } from "./navigation"

export type ReferenceLabel = { kind: TargetKind; targetId: string; title: string }
export type Wording = "heading" | "synopsis" | "notes" | { kind: "block" | "choice"; targetId: string }

// Historical labels are scoped to one saved scene. An ID may exist in several
// namespaces or refer to a renamed or deleted record in the current draft.
export function referenceSceneNames(source: Project | ReferenceLabel[]) {
  const cast = new Map<string, { name: string; color?: string }>()
  const scenes = new Map<string, string>()
  const locations = new Map<string, string>()
  if (Array.isArray(source)) {
    for (const { kind, targetId, title } of source) {
      if (kind === "character") cast.set(targetId, { name: title })
      if (kind === "scene") scenes.set(targetId, title)
      if (kind === "location") locations.set(targetId, title)
    }
  } else {
    for (const c of source.characters) cast.set(c.id, c)
    for (const s of source.scenes) scenes.set(s.id, s.title)
    for (const l of source.locations ?? []) locations.set(l.id, l.name)
  }
  return { cast, scenes, locations }
}

// Resolve against the live render rather than spreading an old scene preview.
// The workspace applies the same approval transitions and undo as the manuscript.
export function editReference(project: Project, sceneId: string, field: Wording, text: string) {
  const index = project.scenes.findIndex((s) => s.id === sceneId)
  if (index < 0) return
  const scenes = project.scenes.slice()
  const scene = scenes[index]
  const prefix = "reference/scene/" + sceneId + "/"
  if (typeof field === "string") {
    if (field === "heading") text = text.replace(/[\r\n]+/g, " ")
    if (scene[field] === text) return
    scenes[index] = { ...scene, [field]: text }
    return { next: { ...project, scenes }, key: prefix + field }
  }
  if (field.kind === "block") {
    const blocks = scene.blocks.slice()
    const i = blocks.findIndex((b) => b.id === field.targetId)
    if (i < 0 || blocks[i].text === text) return
    blocks[i] = { ...blocks[i], text }
    scenes[index] = { ...scene, blocks }
  } else {
    const choices = scene.choices.slice()
    const i = choices.findIndex((c) => c.id === field.targetId)
    if (i < 0 || choices[i].label === text) return
    choices[i] = { ...choices[i], label: text }
    scenes[index] = { ...scene, choices }
  }
  return { next: { ...project, scenes }, key: prefix + field.kind + "/" + field.targetId }
}

export type LineEdit = { blocks: Block[]; active: string; offset?: number; person?: Character }

export function fixedParagraph(scene: Scene, layout: DualLayout, i: number) {
  const b = scene.blocks[i]
  return !b || !!(b.timing || b.cueExtension || b.dualWith || layout.paired[i])
}

export function changeKind(
  scene: Scene, layout: DualLayout, cast: ReadonlyMap<string, unknown>, i: number, kind: Kind,
): LineEdit | undefined {
  const b = scene.blocks[i]
  if (fixedParagraph(scene, layout, i) || b.kind === kind) return
  const blocks = scene.blocks.slice()
  const speaker = kind === "dialogue" ? b.speaker || speakerAfter(scene, i - 1, cast) : ""
  blocks[i] = { ...b, kind, speaker }
  return { blocks, active: b.id }
}

export function assignCue(
  scene: Scene, layout: DualLayout, i: number, speaker: string, person?: Character,
): LineEdit | undefined {
  const b = scene.blocks[i]
  if (b?.kind !== "dialogue" || b.speaker === speaker || b.dualWith || layout.paired[i]) return
  const blocks = recastLine(scene.blocks, b.id, speaker)
  return { blocks, active: b.id, person }
}

export type LineCommand = "add" | "up" | "down" | "delete" | { start: number; end: number }

// Moving either half of a simultaneous speech would invalidate the pair.
// Insertion is safe on the outside edges, including at the very first cue.
export function lineAllowed(layout: DualLayout, length: number, i: number, op: LineCommand) {
  if (i === -1) return op === "add" && length === 0
  if (i < 0 || i >= length) return false
  const pair = layout.paired[i]
  if (op === "add") return !pair || i + 1 === pair.end
  if (pair && typeof op === "object") return (i === pair.start && !op.end) || i + 1 === pair.end
  if (op === "up") return i > 0 && !pair && !layout.paired[i - 1]
  if (op === "down") return i + 1 < length && !pair && !layout.paired[i + 1]
  return !pair
}

export function editLine(
  scene: Scene, layout: DualLayout, cast: ReadonlyMap<string, unknown>, i: number, op: LineCommand,
): LineEdit | undefined {
  if (!lineAllowed(layout, scene.blocks.length, i, op)) return
  const blocks = scene.blocks.slice()
  const b = blocks[i]
  if (op === "delete") {
    blocks.splice(i, 1)
    return { blocks, active: blocks[Math.max(0, i - 1)]?.id ?? "" }
  }
  if (op === "up" || op === "down") {
    blocks.splice(i, 1)
    blocks.splice(i + (op === "up" ? -1 : 1), 0, b)
    return { blocks, active: b.id }
  }
  const insert = (index: number, line: Block) => {
    blocks.splice(index, 0, line)
    return { blocks, active: line.id, offset: 0 }
  }
  if (op === "add") return insert(i + 1, makeBlock())
  const { start, end } = op
  if (start < 0 || start > end || end > b.text.length) return
  // A caret can be positioned programmatically between UTF-16 surrogates.
  for (const at of [start, end]) {
    if (at && /[\uD800-\uDBFF]/.test(b.text[at - 1]) && /[\uDC00-\uDFFF]/.test(b.text[at])) return
  }
  if (layout.paired[i]) {
    if (!end && i === layout.paired[i].start) return insert(i, makeBlock())
    if (start === b.text.length) return insert(i + 1, makeBlock())
    return
  }
  if (!end && b.text) return insert(i, makeBlock())
  const tail = b.text.slice(end)
  const kind = tail ? b.kind : b.kind === "dialogue" || b.kind === "parenthetical" ? "dialogue" : "action"
  const speaker = tail ? b.speaker : kind === "dialogue" ? speakerAfter(scene, i, cast) : ""
  const line = makeBlock(kind, tail, speaker)
  if (start < b.text.length) {
    blocks[i] = { ...b, text: b.text.slice(0, start), emphasis: clip(b.emphasis, 0, start) }
    if (b.emphasis && tail) line.emphasis = clip(b.emphasis, end, b.text.length)
    if (b.cueExtension && tail) line.cueExtension = b.cueExtension
  }
  return insert(i + 1, line)
}
