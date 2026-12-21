import type { DialogueSession } from "./ScriptDialogue"
import type { SavedRevision } from "./ScriptRewrite"

type Scope = DialogueSession["scope"]
export type RecordingEdit = { label: "recApply" | "waLink"; count: number; sessionId: string; version: number }
type Step = { revision: number; scope?: Scope; recording?: RecordingEdit }
export type Direction = "undo" | "redo"
export type DialogueHistory = {
  id: string
  revision: number
  undo: Step[]
  redo: Step[]
  focus?: Direction
}

// Only the open reader owns this chain. A new head from any other workspace
// invalidates it, even if it is only one revision away.
export function historyAt(
  history: DialogueHistory | undefined,
  id: string,
  revision: number,
): DialogueHistory {
  return history?.id === id && history.revision === revision ? history : { id, revision, undo: [], redo: [] }
}

function consecutive(history: DialogueHistory, receipt: SavedRevision) {
  return (
    receipt.id === history.id &&
    receipt.revision === history.revision + 1 &&
    receipt.reconciledFrom === undefined
  )
}

export function recordEdit(
  history: DialogueHistory,
  receipt: SavedRevision,
  schemaScope?: Scope,
  recording?: RecordingEdit,
): DialogueHistory | undefined {
  if (
    receipt.id === history.id &&
    receipt.revision === history.revision &&
    receipt.reconciledFrom === undefined
  )
    return history
  if (!consecutive(history, receipt)) return undefined
  return {
    id: history.id,
    revision: receipt.revision,
    undo: [...history.undo.slice(-39), { revision: history.revision, scope: schemaScope, recording }],
    redo: [],
  }
}

// A restore appends a new revision. Store the head we just left for the
// opposite operation. Only schema changes need the matching column layout.
export function recordRestore(
  history: DialogueHistory,
  direction: Direction,
  receipt: SavedRevision,
  scope?: Scope,
): DialogueHistory {
  const target = history[direction].at(-1)
  if (!target || !consecutive(history, receipt)) throw { code: "conflict" }
  const other = direction === "undo" ? "redo" : "undo"
  return {
    ...history,
    revision: receipt.revision,
    [direction]: history[direction].slice(0, -1),
    [other]: [
      ...history[other],
      { revision: history.revision, scope: target.scope ? scope : undefined, recording: target.recording },
    ],
    focus: history[direction].length > 1 ? direction : other,
  }
}
