import { gridSettings } from "./productionViewModel.ts"
import type { SheetSession } from "./Production"
import type { DialogueSession } from "./ScriptDialogue"

// These handoffs live only for the open editor. The original revision tells
// the reader to validate all checked IDs and locate the anchor after growth.
export const dialoguePageSize = 40

export function toPagedDialogue(id: string, revision: number, sheet?: SheetSession): DialogueSession | undefined {
  if (sheet?.projectId !== id) return
  const { view, page, anchor, checked } = sheet
  return {
    id,
    revision,
    scope: {
      query: view.settings.query,
      omitted: sheet.includeOmitted ?? true,
      offset: page * dialoguePageSize,
      view,
    },
    selected: new Set(checked),
    unavailable: [],
    anchor: anchor ? { id: anchor, translation: !!view.settings.locale } : undefined,
    resumePage: true,
  }
}

export function toFullDialogue(id: string, session?: DialogueSession): SheetSession | undefined {
  if (session?.id !== id) return
  const { scope, selected, anchor } = session
  return {
    projectId: id,
    view: scope.view ?? { settings: gridSettings(scope.query, scope.filter) },
    includeOmitted: scope.omitted,
    page: Math.floor(scope.offset / dialoguePageSize),
    // Keep unavailable IDs. The full grid must still block a partial batch.
    checked: new Set(selected),
    selected: anchor?.id ?? "",
    anchor: anchor?.id,
    transferred: true,
  }
}
