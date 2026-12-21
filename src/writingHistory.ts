import type { Project, Scene, Summary } from "./model.ts"
import type { ScriptPlace } from "./scriptPlace.ts"
import { begin, compareDraft, sameDraft, type Frame, type History, type ParagraphSource, type ParagraphSources } from "./sceneDraft.ts"
import { sceneChanges } from "./workspaceChange.ts"
import { trackChanges } from "./workflow.ts"

// Ephemeral editor state. Neither project serialization nor browser preferences
// should ever include a writer's previous drafts.
export type WritingHistory = { id: string; revision: number; history: History; sources?: ParagraphSources }
export type WritingVisit = {
  position?: ScriptPlace
  write?: boolean
  assets?: import("./assetIndex").AssetPlace
  openAssets?: boolean
  recording?: import("./Recordings").RecordingPlace
  openRecording?: boolean
  dialogue?: import("./ScriptDialogue").DialogueSession
  openDialogue?: boolean
  undo?: WritingTimeline
  navigation?: import("./navigation").Trail
  reviews?: import("./reviewPlace").ReviewPlace
  replyDrafts?: import("./reviewPlace").ReplyDrafts
  references?: { state: import("./referenceModel").ReferenceState; scrolls: Map<string, number> }
}
export type ScriptEntry = Summary & { initialVisit?: WritingVisit }

// The Full editor walks the project in edit order. A paged writer sees
// only its own scene, so undo cannot change text in an unloaded scene.
type Head = { scene: Scene; sources?: ParagraphSources; length: number }
export type WritingTimeline = {
  id: string
  revision: number
  heads: Map<string, Head>
  past: Frame[]
  next: Frame[]
}
type Origins = { id: string; revision: number; sources: Map<string, ParagraphSources> }

export function sceneHistory(timeline: WritingTimeline | undefined, sceneId: string): WritingHistory | undefined {
  const head = timeline?.heads.get(sceneId)
  if (!timeline || !head) return
  const includes = (frame: Frame) => frame.scene.id === sceneId
  const history = { ...begin(head.scene), past: timeline.past.filter(includes), next: timeline.next.filter(includes) }
  return { id: timeline.id, revision: timeline.revision, history, sources: head.sources }
}

// Interleave the surviving prefix at its old positions. New edits, including
// a redo in a previously visited scene, come after the other scenes' work.
function updateFrames(before: Frame[], sceneId: string, frames: Frame[]) {
  const result: Frame[] = []
  let index = 0
  let diverged = false
  for (const prior of before) {
    if (prior.scene.id !== sceneId) result.push(prior)
    else if (!diverged && index < frames.length && sameDraft(prior.scene, frames[index].scene))
      result.push(frames[index++])
    else diverged = true
  }
  return result.concat(frames.slice(index))
}

// Keep the full 80 steps for ordinary scripts. Large paged projects also
// have a budget for distinct resident scenes. Estimate their combined text
// once per visit, outside the typing loop. This is not a JS heap limit.
function bounded(timeline: WritingTimeline): WritingTimeline | undefined {
  const { past, next, heads } = timeline
  const keep = new Set<string>()
  let budget = 80
  let units = 16 * 1024 * 1024
  function retain(frames: Frame[]) {
    let i = frames.length
    while (i && budget) {
      const id = frames[i - 1].scene.id
      if (!keep.has(id)) {
        const length = heads.get(id)!.length
        if (length > units && keep.size) break
        units -= length
        keep.add(id)
      }
      budget--
      i--
    }
    return frames.slice(i)
  }
  const undo = retain(past)
  const redo = retain(next)
  if (!keep.size) return
  return { ...timeline, past: undo, next: redo, heads: new Map([...heads].filter(([id]) => keep.has(id))) }
}

// Only chain receipts from this scene editor. A gap may be a peer edit,
// cast change, new reservation or review. Never advance an unverified stack.
export function rememberScene(
  prior: WritingTimeline | undefined, stack: WritingHistory, fromRevision?: number,
): WritingTimeline | undefined {
  const { id, revision, history, sources } = stack
  const { scene } = history.frame
  const known = prior?.id === id && prior.revision === fromRevision && revision >= fromRevision ? prior : undefined
  const heads = new Map(known?.heads)
  heads.set(scene.id, { scene, sources, length: JSON.stringify(scene).length })
  return bounded({
    id, revision, heads,
    past: updateFrames(known?.past ?? [], scene.id, history.past),
    next: updateFrames(known?.next ?? [], scene.id, history.next),
  })
}

// Prefer the changed line, or the nearest remaining line after a removal.
function active(scene: Scene, other: Scene) {
  const index = scene.blocks.findIndex((block, i) => {
    const b = other.blocks[i]
    return block.id !== b?.id || block.text !== b.text || block.kind !== b.kind || block.speaker !== b.speaker
  })
  if (index >= 0) return scene.blocks[index].id
  return (scene.blocks.length < other.blocks.length ? scene.blocks.at(-1) : scene.blocks[0])?.id ?? ""
}

// In the manuscript, reveal a single off-screen writing change. Project
// operations and multi-scene edits have no unambiguous paragraph target.
export function undoTarget(
  before: Project, after: Project, current: string, reference?: import("./referenceModel").ReferenceTab,
) {
  const change = sceneChanges(before, after)
  if (change?.scenes.length !== 1) return
  const scene = change.scenes[0]
  if (scene.id === current || scene.omitted) return
  // The live second pane already displays the affected scene. Jumping there
  // would replace the main manuscript and steal focus from the working line.
  if (reference && !reference.revision) {
    const { kind, targetId } = reference
    if ((kind === "scene" && targetId === scene.id) ||
      (kind === "block" && scene.blocks.some((b) => b.id === targetId)) ||
      (kind === "choice" && scene.choices.some((c) => c.id === targetId))) return
  }
  const prior = before.scenes.find((s) => s.id === scene.id)
  if (!prior || sameDraft(prior, scene)) return
  return { sceneId: scene.id, blockId: active(scene, prior) }
}

// Remember only immutable coordinates. Delete, undo, edit and delete again
// must refer to the most recently removed version of a given paragraph.
export function afterSceneSave(
  previous: ParagraphSources, before: Scene, saved: Scene, origin: ParagraphSource, history: History,
): ParagraphSources {
  const ids = new Set(saved.blocks.map((b) => b.id))
  const sources = new Map(previous)
  for (const id of ids) sources.delete(id)
  for (const block of before.blocks) if (!ids.has(block.id)) sources.set(block.id, origin)
  if (sources.size) {
    // Drop references once typing has evicted a cut, or replaced a redo branch.
    const retained = new Map<string, ParagraphSource>()
    for (const { scene } of [history.frame, ...history.past, ...history.next]) {
      for (const { id } of scene.blocks) {
        const source = sources.get(id)
        if (source) retained.set(id, source)
      }
    }
    return retained
  }
  return sources
}

// Walk from the top of each stack. Skipping an unsupported step could turn
// the next Undo into two unrelated edits or republish a colleague's scene.
function consecutive<T, U>(rows: T[], project: (row: T) => U | undefined) {
  const result: U[] = []
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = project(rows[i])
    if (!row) break
    result.push(row)
  }
  return result.reverse()
}

// Only editable fields can cross a save. Keep current approvals, cue metadata,
// translations and timing, applying normal review rules to changed wording.
function apply(project: Project, index: number, draft: Scene): Project | undefined {
  const scene = project.scenes[index]
  if (sameDraft(scene, draft)) return
  const projected = compareDraft(scene, draft, scene)?.merged
  if (!projected) return
  const scenes = project.scenes.slice()
  scenes[index] = projected
  return trackChanges(project, { ...project, scenes })
}

// Unchanged blocks and scene metadata share identity in the full editor.
// Avoid repeatedly serializing long notes or an entire manuscript per step.
function sameEdit(expected: Scene, actual: Scene, from: Scene) {
  // A rebuilt choice list is eligible only when the projected wording
  // actually changed it. Replacing a scene wholesale breaks the chain.
  if (expected.choices === from.choices && actual.choices !== expected.choices) return false
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)] as (keyof Scene)[])
  for (const key of keys) {
    if (key !== "blocks" && key !== "choices" && expected[key] !== actual[key]) return false
  }
  // Both lists may be rebuilt by approval tracking. Compare their complete
  // records so a rule or destination edit cannot masquerade as wording.
  return (["blocks", "choices"] as const).every((key) => {
    const rows = expected[key]
    const saved = actual[key]
    return rows === saved || (rows.length === saved.length && rows.every((row, i) =>
      row === saved[i] || JSON.stringify(row) === JSON.stringify(saved[i])))
  })
}

export function expandHistory(
  project: Project, past: Project[], future: Project[], revision: number, origins?: Origins,
): WritingTimeline | undefined {
  if (revision !== project.revision + 1 || (!past.length && !future.length)) return
  const heads = new Map<string, { scene: Scene; sources: Map<string, ParagraphSource>; length: number }>()
  const present = new Map<string, Set<string>>()
  function transfer(frames: Project[], redo: boolean) {
    let source = project
    return consecutive(frames, (candidate) => {
      const changes = sceneChanges(source, { ...candidate, revision: source.revision, updatedAt: source.updatedAt })
      if (changes?.scenes.length !== 1) return
      const scene = changes.scenes[0]
      const index = source.scenes.findIndex((s) => s.id === scene.id)
      const previous = source.scenes[index]
      if (scene.omitted || previous.omitted) return
      // Reject compound operations, even when they also changed some text.
      const from = redo ? previous : scene
      const to = redo ? scene : previous
      const expected = apply(redo ? source : candidate, index, to)
      if (!expected || !sameEdit(expected.scenes[index], to, from)) return
      if (!heads.has(scene.id)) {
        const head = project.scenes[index]
        heads.set(scene.id, { scene: head, sources: new Map(), length: JSON.stringify(head).length })
        present.set(scene.id, new Set(head.blocks.map((b) => b.id)))
      }
      const { sources } = heads.get(scene.id)!
      const ids = present.get(scene.id)!
      for (const b of scene.blocks) {
        if (ids.has(b.id) || sources.has(b.id)) continue
        // A projected Full editor frame has the compacted revision even
        // when the paragraph only existed in an earlier paged revision.
        const origin = origins?.id === project.id && candidate.revision === origins.revision
          ? origins.sources.get(scene.id)?.get(b.id) : undefined
        if (origin) sources.set(b.id, origin)
        else if (b.meta || b.timing || b.emphasis?.length || b.dualWith || b.pageBreakBefore || b.cueExtension)
          sources.set(b.id, { revision: candidate.revision, position: index })
      }
      source = candidate
      return { scene, active: active(scene, previous) }
    })
  }
  return bounded({ id: project.id, revision, heads, past: transfer(past, false), next: transfer(future, true) })
}

function matches(stack: WritingHistory, id: string, revision: number, scene: Scene) {
  return stack.id === id && stack.revision === revision && stack.history.frame.scene.id === scene.id &&
    !scene.omitted && sameDraft(stack.history.frame.scene, scene)
}

export function reopenHistory(
  stack: WritingHistory | undefined, id: string, revision: number, scene: Scene, focus?: string,
): History {
  const result = begin(scene, focus)
  if (!stack || !matches(stack, id, revision, scene)) return result
  function transfer(frames: Frame[]) {
    let source = scene
    return consecutive(frames, ({ scene: target, active }) => {
      const merged = compareDraft(source, target, source)?.merged
      if (!merged) return
      source = merged
      return { scene: merged, active }
    })
  }
  return { ...result, past: transfer(stack.history.past), next: transfer(stack.history.next) }
}

export function compactHistory(project: Project, timeline?: WritingTimeline) {
  if (!timeline || timeline.id !== project.id || timeline.revision !== project.revision - 1)
    return { past: [], future: [] }
  const positions = new Map<string, number>()
  const sources = new Map<string, ParagraphSources>()
  for (const [id, head] of timeline.heads) {
    const index = project.scenes.findIndex((s) => s.id === id)
    if (index < 0 || project.scenes[index].omitted || !sameDraft(head.scene, project.scenes[index])) continue
    positions.set(id, index)
    if (head.sources?.size) sources.set(id, head.sources)
  }
  function transfer(frames: Frame[]) {
    let source = project
    return consecutive(frames, (frame) => {
      const index = positions.get(frame.scene.id)
      if (index === undefined) return
      const next = apply(source, index, frame.scene)
      if (next) source = next
      return next
    })
  }
  return {
    past: transfer(timeline.past), future: transfer(timeline.next),
    ...(sources.size ? { origins: { id: project.id, revision: project.revision, sources } } : {}),
  }
}
