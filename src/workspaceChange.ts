import type { Project } from "./model"
import { carryRecordingPickups, trackChanges } from "./workflow.ts"

// Each edit, undo and redo gets a fresh identity. A save acknowledgment can
// advance the revision more than once while the same local edit is visible.
export function localEdit(project: Project) {
  return { project, identity: Symbol() }
}
type Snapshot = ReturnType<typeof localEdit>

export function acknowledgeSave(
  current: Snapshot,
  { revision, updatedAt }: Pick<Project, "revision" | "updatedAt">,
): Snapshot {
  return { ...current, project: { ...current.project, revision, updatedAt } }
}

// Undo restores source approvals from history. A translated recording still
// has to match the final words and clip on the last acknowledged revision,
// just as it does in the core's on_save. Keep callbacks valid on a pure ack.
export function reviewSavedTracks(persisted: Project, current: Snapshot, ...history: Project[][]): Snapshot {
  const project = trackChanges(persisted, current.project, "tracks")
  if (project === current.project) return current
  for (const frames of history) carryRecordingPickups(current.project, project, frames)
  return localEdit(project)
}

export function workspaceChange(base: Snapshot, current: Snapshot, draft: Project): Snapshot | undefined {
  if (
    base.identity !== current.identity ||
    draft.id !== base.project.id ||
    draft.revision !== base.project.revision ||
    draft.updatedAt !== base.project.updatedAt
  )
    return
  const { revision, updatedAt } = current.project
  return localEdit(trackChanges(current.project, { ...draft, revision, updatedAt }))
}

// A changed scene is a complete replacement, never a fragment. Limit this
// shortcut to immutable edits of a known head with an unchanged scene order.
// Compare the keys on both sides so a removed optional field forces a full save.
export function sceneChanges(base: Project, draft: Project) {
  if (base.revision < 1 || base.scenes.length !== draft.scenes.length) return
  const keys = new Set([...Object.keys(base), ...Object.keys(draft)] as (keyof Project)[])
  for (const key of keys) if (key !== "scenes" && base[key] !== draft[key]) return
  const scenes: Project["scenes"] = []
  for (let i = 0; i < draft.scenes.length; i++) {
    const next = draft.scenes[i]
    if (base.scenes[i].id !== next.id) return
    if (base.scenes[i] !== next) scenes.push(next)
  }
  if (scenes.length) return { id: draft.id, revision: draft.revision, scenes }
}

// A response can be lost after the server commits. Object order can change
// across serialization, while the order of scenes, choices and blocks matters.
function content(document: Project | Project["scenes"][number]) {
  return JSON.stringify(document, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  )
}

export function confirmsSave(sent: Project, head: Project) {
  if (head.id !== sent.id || head.revision !== sent.revision + 1) return false
  return content({ ...sent, revision: head.revision, updatedAt: head.updatedAt }) === content(head)
}

export type SaveReceipt = Pick<Project, "id" | "revision" | "updatedAt"> & {
  incoming?: Project["scenes"]
}

// Only use this recovery path after a failed transport on the explicit
// reconciliation request. Every submitted scene must already be durable.
export function recoverReconciled(base: Project, sent: Project, head: Project): SaveReceipt | undefined {
  if (head.revision <= sent.revision || !sceneChanges(base, sent)) return
  const metadata = (p: Project) => content({ ...p, scenes: [], revision: 0, updatedAt: 0 })
  if (head.scenes.length !== sent.scenes.length || metadata(sent) !== metadata(head)) return
  const incoming: Project["scenes"] = []
  for (const [i, local] of sent.scenes.entries()) {
    const saved = head.scenes[i]
    if (saved.id !== local.id) return
    if (content(local) === content(saved)) continue
    if (local !== base.scenes[i]) return
    incoming.push(saved)
  }
  return { id: head.id, revision: head.revision, updatedAt: head.updatedAt, incoming }
}

// Undo must never republish an old copy of a colleague's scene. Project the
// incoming changes into every safe undo/redo step, stopping at a step that
// changed the same scene, project settings, cast or story structure.
export function reconcileSave(
  base: Project,
  sent: Snapshot,
  current: Snapshot,
  receipt: SaveReceipt,
  past: Project[],
  future: Project[],
) {
  const { id, revision, updatedAt, incoming } = receipt
  if (id !== base.id || revision <= base.revision || !incoming) return
  const byId = new Map(incoming.map((scene) => [scene.id, scene]))
  const slots: number[] = []
  base.scenes.forEach((scene, i) => {
    if (byId.has(scene.id)) slots.push(i)
  })
  if (slots.length !== incoming.length || byId.size !== incoming.length) return
  function project(frame: Project) {
    const keys = new Set([...Object.keys(frame), ...Object.keys(base)] as (keyof Project)[])
    for (const key of keys) {
      if (key !== "revision" && key !== "updatedAt" && key !== "scenes" && frame[key] !== base[key]) return
    }
    if (frame.scenes.length !== base.scenes.length || frame.scenes.some((s, i) => s.id !== base.scenes[i].id))
      return
    const scenes = frame.scenes.slice()
    for (const i of slots) {
      if (scenes[i] !== base.scenes[i]) return
      scenes[i] = byId.get(scenes[i].id)!
    }
    return { ...frame, revision, updatedAt, scenes }
  }
  function history(frames: Project[]) {
    const next: Project[] = []
    for (let i = frames.length - 1; i >= 0; i--) {
      const frame = project(frames[i])
      if (!frame) break
      next.push(frame)
    }
    return next.reverse()
  }
  const persisted = project(sent.project)
  const draft = current === sent ? persisted : project(current.project)
  if (!persisted || !draft) return
  return { persisted, view: localEdit(draft), past: history(past), future: history(future) }
}
