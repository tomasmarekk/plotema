import { Button, Spinner, TextArea } from "@heroui/react"
import { ArrowDown, ArrowUp } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { call, type Failure } from "./api"
import { failure, useGridLabels, useT } from "./i18n"
import { Icon } from "./ui"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedParagraph } from "./ScriptRewrite"

type Props = {
  id: string
  revision: number
  row: { id: string; sceneId: string; position: number; text: string; translation: string }
  locale?: string
  unsentEdits?: UnsentEdits
  cancel: (error?: Failure) => void
  previous?: string | null
  next?: string | null
  move: (target: string) => void
  remove?: () => void
  saved: (receipt: SavedParagraph, target?: string) => void
}

export function ScriptDialogueEdit({
  id, revision, row, locale, unsentEdits, cancel, saved, previous, next, move, remove,
}: Props) {
  const t = useT()
  const labels = useGridLabels()
  const original = locale ? row.translation : row.text
  const [text, setText] = useState(original)
  const [busy, wait] = useState(false)
  const [confirm, ask] = useState(false)
  const [error, fail] = useState<Failure>()
  const field = useRef<HTMLTextAreaElement>(null)
  const sending = useRef(false)
  const dirty = text !== original
  const invalid = locale && dirty && !/[^\p{White_Space}\p{Cc}]/u.test(text)
  const conflict = error?.code === "conflict"
  const blocked = busy || confirm || !!invalid || conflict || error?.code === "forbidden"
  const disabled = blocked || !dirty

  function payload() {
    const scene = { id, revision, sceneId: row.sceneId, position: row.position, reconcile: true }
    return locale
      ? { ...scene, locale, changes: [{ lineId: row.id, source: row.text, text, status: "draft" }] }
      : { ...scene, lineId: row.id, text }
  }
  useLayoutEffect(() => {
    const input = field.current
    if (!input || confirm) return
    // React Aria can restore the old row or table when its editor unmounts.
    // Let that handoff finish, but never take focus from another control.
    const active = document.activeElement
    const reveal = () => {
      const current = document.activeElement
      const grid = current?.matches("tr, table") && current.closest("table") === input.closest("table")
      if (current !== active && current !== document.body && current !== input.closest("[role=dialog]") && !grid)
        return
      if (current !== input) {
        input.focus({ preventScroll: true })
        if (!dirty) input.setSelectionRange(input.value.length, input.value.length)
      }
      input.closest(".pd-editor")?.scrollIntoView({ block: "nearest", inline: "center" })
    }
    let frame = requestAnimationFrame(() => {
      reveal()
      // The grid may schedule its own focus restoration in the same frame.
      frame = requestAnimationFrame(() => {
        if (document.activeElement !== input) reveal()
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [confirm])
  useLayoutEffect(() => {
    if (!unsentEdits || !dirty) return
    unsentEdits.current = () => JSON.stringify(payload(), null, 2)
    return () => {
      unsentEdits.current = undefined
    }
  }, [unsentEdits, dirty, id, revision, row, locale, text])
  useEffect(() => {
    if (!dirty && !busy) return
    function guard(event: Event) {
      event.preventDefault()
      if (event.type === "plotema:before-close" && !sending.current) ask(true)
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [dirty, busy])

  function leave() {
    if (sending.current) return
    if (dirty) ask(true)
    else cancel(error)
  }
  async function submit(target?: string) {
    if (blocked || sending.current) return
    if (!dirty) {
      if (target) move(target)
      return
    }
    sending.current = true
    wait(true)
    fail(undefined)
    try {
      const result = await call<SavedParagraph>(locale ? "saveScriptTranslations" : "saveParagraph", payload())
      saved(result, target)
    } catch (reason) {
      sending.current = false
      wait(false)
      fail(reason as Failure)
    }
  }
  return (
    <div className="pd-editor" onFocus={(event) => event.stopPropagation()}>
      <TextArea
        ref={field}
        rows={3}
        dir="auto"
        aria-label={labels("editHint") + " · " + (locale || labels("source")) + " · " + row.id}
        value={text}
        readOnly={busy || confirm}
        onChange={(event) => {
          setText(event.target.value)
          if (error && !conflict && error.code !== "forbidden") fail(undefined)
        }}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.nativeEvent.isComposing) return
          if (event.key === "Escape") {
            event.preventDefault()
            if (!event.repeat) confirm ? ask(false) : leave()
          } else if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
            const target = event.shiftKey ? previous : next
            if (target && !blocked && !error) {
              event.preventDefault()
              if (!event.repeat) void submit(target)
            }
          } else if (
            (event.key === "Enter" && !event.shiftKey) ||
            ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s")
          ) {
            event.preventDefault()
            if (!event.repeat) void submit()
          }
        }}
      />
      {confirm ? (
        <strong role="alert">{t("unsaved")}</strong>
      ) : error ? (
        <span role="alert">{conflict ? t("pgChangedTranslation") : failure(t, error)}</span>
      ) : invalid ? (
        <span role="alert">{t("csvEmpty")}</span>
      ) : (
        <small>{locale ? t("draft") : t("pgReviewNote")}</small>
      )}
      <div className="row wrap">
        {confirm ? (
          <>
            <Button size="sm" variant="danger-soft" onPress={() => cancel(error)}>{t("recDrop")}</Button>
            <Button size="sm" autoFocus onPress={() => ask(false)}>{t("wcKeep")}</Button>
          </>
        ) : (
          <>
            {previous && (
              <Icon
                label={[dirty && t("accessSave"), t("vpPrevious"), "Shift+Tab"].filter(Boolean).join(" · ")}
                disabled={blocked}
                run={() => void submit(previous)}
              >
                <ArrowUp />
              </Icon>
            )}
            {next && (
              <Icon
                label={[dirty && t("accessSave"), t("vpNext"), "Tab"].filter(Boolean).join(" · ")}
                disabled={blocked}
                run={() => void submit(next)}
              >
                <ArrowDown />
              </Icon>
            )}
            <Button size="sm" variant="ghost" isDisabled={busy} onPress={leave}>{t("cancel")}</Button>
            {remove && !text && !busy && !error && (
              <Button size="sm" variant="danger-soft" onPress={remove}>{t("pdRemove")}</Button>
            )}
            <Button
              size="sm"
              isDisabled={disabled}
              ref={(button) => {
                // React Aria filters these attributes from the Button props.
                button?.setAttribute("aria-busy", String(busy))
                button?.setAttribute("aria-keyshortcuts", "Control+S Meta+S Control+Enter Meta+Enter")
              }}
              onPress={() => void submit()}
            >
              {busy && <Spinner size="sm" aria-hidden="true" />}
              {t("accessSave")}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
