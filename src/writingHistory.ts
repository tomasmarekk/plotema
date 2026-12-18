import type { Project, Scene, Summary } from "./model.ts"
import type { ScriptPlace } from "./scriptPlace.ts"
import { begin, compareDraft, sameDraft, sameOrder, type Frame, type History } from "./sceneDraft.ts"
import { sceneChanges } from "./workspaceChange.ts"
import { trackChanges } from "./workflow.ts"

// Ephemeral editor state. Neither project serialization nor browser preferences
// should ever include a writer's previous drafts.
export type WritingHistory = { id: string; revision: number; history: History }
export type WritingVisit = { position?: ScriptPlace; write?: boolean; undo?: WritingHistory }
export type ScriptEntry = Summary & { initialVisit?: WritingVisit }

function active(scene: Scene, other: Scene) {
  return scene.blocks.find((block, i) => {
    const b = other.blocks[i]
    return block.text !== b.text || block.kind !== b.kind || block.speaker !== b.speaker
  })?.id ?? scene.blocks[0]?.id ?? ""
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
  if (!sameOrder(scene, draft) || sameDraft(scene, draft)) return
  const projected = compareDraft(scene, draft, scene)?.merged
  if (!projected) return
  const scenes = project.scenes.slice()
  scenes[index] = projected
  return trackChanges(project, { ...project, scenes })
}

// Unchanged blocks and scene metadata share identity in the full editor.
// Avoid repeatedly serializing long notes or an entire manuscript per step.
function sameEdit(expected: Scene, actual: Scene) {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)] as (keyof Scene)[])
  for (const key of keys) {
    if (key !== "blocks" && expected[key] !== actual[key]) return false
  }
  return expected.blocks.length === actual.blocks.length && expected.blocks.every((block, i) =>
    block === actual.blocks[i] || JSON.stringify(block) === JSON.stringify(actual.blocks[i]))
}

export function expandHistory(
  project: Project, sceneId: string, past: Project[], future: Project[], revision: number,
): WritingHistory | undefined {
  const index = project.scenes.findIndex((scene) => scene.id === sceneId)
  if (index < 0 || project.scenes[index].omitted || revision !== project.revision + 1) return
  const history = begin(project.scenes[index])
  function transfer(frames: Project[], redo: boolean) {
    let source = project
    return consecutive(frames, (candidate) => {
      const changes = sceneChanges(source, { ...candidate, revision: source.revision, updatedAt: source.updatedAt })
      if (changes?.scenes.length !== 1 || changes.scenes[0].id !== sceneId) return
      const previous = source.scenes[index]
      const scene = candidate.scenes[index]
      // Reject compound operations, even when they also changed some text.
      const expected = redo ? apply(source, index, scene) : apply(candidate, index, previous)
      if (!expected || !sameEdit(expected.scenes[index], redo ? scene : previous)) return
      source = candidate
      return { scene, active: active(scene, previous) }
    })
  }
  history.past = transfer(past, false)
  history.next = transfer(future, true)
  if (history.past.length || history.next.length) return { id: project.id, revision, history }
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
      if (!sameOrder(source, target)) return
      const merged = compareDraft(source, target, source)?.merged
      if (!merged) return
      source = merged
      return { scene: merged, active }
    })
  }
  return { ...result, past: transfer(stack.history.past), next: transfer(stack.history.next) }
}

export function compactHistory(project: Project, stack?: WritingHistory) {
  const index = stack ? project.scenes.findIndex((s) => s.id === stack.history.frame.scene.id) : -1
  if (!stack || index < 0 || !matches(stack, project.id, project.revision - 1, project.scenes[index]))
    return { past: [], future: [] }
  function transfer(frames: Frame[]) {
    let source = project
    return consecutive(frames, (frame) => {
      const next = apply(source, index, frame.scene)
      if (next) source = next
      return next
    })
  }
  return { past: transfer(stack.history.past), future: transfer(stack.history.next) }
}
