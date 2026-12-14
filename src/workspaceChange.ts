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
