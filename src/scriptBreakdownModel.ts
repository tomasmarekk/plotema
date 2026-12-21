import type { Project } from "./model.ts"
import { delta } from "./scriptAtlasModel.ts"

type Records = Pick<Project, "elements" | "breakdown">
type Saved = Project & { breakdownBase?: Records }

export function savedBreakdown(project: Project): Saved {
  return { ...project, breakdownBase: { elements: project.elements, breakdown: project.breakdown } }
}

export function breakdownPatch(base: Records, next: Records) {
  const elements = delta(base.elements, next.elements)
  const tags = delta(base.breakdown, next.breakdown)
  return {
    elements: elements.changed,
    removeElements: elements.removed,
    tags: tags.changed,
    removeTags: tags.removed,
  }
}

type Query =
  | { kind: "breakdownCheck" }
  | { kind: "breakdownSuggest"; elementId: string; sceneIds: string[]; phrase?: string }
  | { kind: "breakdownReport"; ids: string[]; format: string; quotes: boolean; notes: boolean }

// A paged desk holds summaries. Neither previews nor exports may treat them
// as complete scenes or replace a stored world entry with a picker label.
export function breakdownRequest(project: Saved, query: Query) {
  if (!project.paged) {
    const { kind, ...options } = query
    return { action: kind, payload: { project, ...options } }
  }
  if (!project.breakdownBase) throw { code: "invalid" }
  return {
    action: "scriptBreakdown",
    payload: {
      id: project.id,
      revision: project.revision,
      draft: breakdownPatch(project.breakdownBase, project),
      query,
    },
  }
}
