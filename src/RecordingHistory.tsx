import { useEffect, useEffectEvent, useRef } from "react"
import { Button, Tooltip } from "@heroui/react"
import { Redo2, Undo2 } from "lucide-react"
import { commitScriptRevision } from "./api"
import { historyAt, recordRestore, type DialogueHistory, type Direction } from "./dialogueHistory"
import { useT } from "./i18n"
import { uid } from "./model"
import type { RecordingSource } from "./recordingModel"
import type { SavedRevision } from "./ScriptRewrite"

export type RecordingTravel = {
  history: React.RefObject<DialogueHistory | undefined>
  restored: (receipt: SavedRevision & RecordingSource) => void
}

type Props = {
  id: string
  revision: number
  disabled: boolean
  run: (task: () => Promise<void>) => void
} & (
  | (RecordingTravel & { session: { sessionId: string; version: number } })
  | { history: RecordingTravel["history"]; session?: undefined; restored: (receipt: SavedRevision) => void }
)

// Only expose the adjacent recording steps here. The dialogue table owns
// the complete stack, including edits that also restore a column layout.
export function RecordingHistory(props: Props) {
  const { id, revision, history, session, disabled, run } = props
  const t = useT()
  const pending = useRef<{ revision: number; fromRevision: number; requestId: string }>(undefined)
  const timeline = historyAt(history.current, id, revision)
  function step(direction: Direction) {
    const target = timeline[direction].at(-1)
    const edit = target?.recording
    if (!edit || (session && (edit.sessionId !== session.sessionId || edit.version !== session.version))) return
    return { fromRevision: target.revision, label: t(edit.label) + " · " + edit.count }
  }

  const undo = step("undo")
  const redo = step("redo")
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      disabled || event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) ||
      !(event.target instanceof HTMLElement) ||
      !event.target.closest("[role=dialog]")?.matches(session ? ".pg-studio" : ".script-browser") ||
      event.target.closest("input, textarea, [contenteditable=true], [role=menu], [role=combobox]")
    ) return
    const key = event.key.toLowerCase()
    if (key !== "z" && key !== "y") return
    const direction = key === "y" || event.shiftKey ? "redo" : "undo"
    const target = direction === "undo" ? undo : redo
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) run(() => restore(direction, target.fromRevision))
  })
  useEffect(() => {
    const handle = (event: KeyboardEvent) => shortcut(event)
    window.addEventListener("keydown", handle, true)
    return () => window.removeEventListener("keydown", handle, true)
  }, [])

  if (!undo && !redo) return null
  async function restore(direction: Direction, fromRevision: number) {
    if (history.current !== timeline) throw { code: "conflict" }
    if (pending.current?.revision !== revision || pending.current.fromRevision !== fromRevision)
      pending.current = { revision, fromRevision, requestId: uid() }
    const receipt = await commitScriptRevision<SavedRevision & Partial<RecordingSource>>("restoreScriptRevision", {
      id, ...pending.current, recordingSessionId: session?.sessionId,
    })
    const next = recordRestore(timeline, direction, receipt)
    if (props.session) {
      const { scenes, characters, positions, ordinals } = receipt
      if (!scenes || !characters || !positions || !ordinals) throw { code: "conflict" }
      history.current = next
      props.restored({ ...receipt, scenes, characters, positions, ordinals })
    } else {
      history.current = next
      props.restored(receipt)
    }
  }

  return (
    <div className={session ? "wa-row wa-notice" : "pg-wording row"}>
      <span className="ellipsis spacer" role="status">
        {t("script")} · {t("revision")} {revision} · {undo?.label ?? (t("redo") + " · " + redo?.label)}
      </span>
      {(["undo", "redo"] as const).map((direction) => {
        const target = direction === "undo" ? undo : redo
        return target && (
          <Tooltip key={direction} delay={500}>
            <Button
              size="sm"
              variant="tertiary"
              isDisabled={disabled}
              onPress={() => run(() => restore(direction, target.fromRevision))}
            >
              {direction === "undo" ? <Undo2 /> : <Redo2 />}
              {t(direction)}
            </Button>
            <Tooltip.Content>{target.label}</Tooltip.Content>
          </Tooltip>
        )
      })}
    </div>
  )
}
