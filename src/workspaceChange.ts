import type { Project } from "./model"
import { trackChanges } from "./workflow.ts"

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

// A response can be lost after the server commits. Compare the actual JSON
// draft, including fields outside the edited scene. Object order can change
// across serialization, while the order of scenes, choices and blocks matters.
export function confirmsSave(sent: Project, head: Project) {
  if (head.id !== sent.id || head.revision !== sent.revision + 1) return false
  const content = (project: Project) =>
    JSON.stringify(project, (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
    )
  return content({ ...sent, revision: head.revision, updatedAt: head.updatedAt }) === content(head)
}
