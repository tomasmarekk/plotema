import { Button, Spinner, TextArea } from "@heroui/react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { call, type Failure } from "./api"
import { failure, useGridLabels, useT } from "./i18n"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedParagraph } from "./ScriptRewrite"

type Props = {
  id: string
  revision: number
  row: { id: string; sceneId: string; position: number; text: string; translation: string }
  locale?: string
  unsentEdits?: UnsentEdits
  cancel: (error?: Failure) => void
  saved: (receipt: SavedParagraph) => void
}

export function ScriptDialogueEdit({ id, revision, row, locale, unsentEdits, cancel, saved }: Props) {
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
  const disabled = busy || confirm || !dirty || !!invalid || conflict || error?.code === "forbidden"

  function payload() {
    const scene = { id, revision, sceneId: row.sceneId, position: row.position, reconcile: true }
    return locale
      ? { ...scene, locale, changes: [{ lineId: row.id, source: row.text, text, status: "draft" }] }
      : { ...scene, lineId: row.id, text }
  }
  useLayoutEffect(() => {
    const input = field.current
    if (!input || confirm) return
    // React Aria restores a previously focused row after the editor mounts.
    // Wait for that handoff, without taking focus back from a new control.
    const active = document.activeElement
    const frame = requestAnimationFrame(() => {
      const current = document.activeElement
      if (current !== active && current !== document.body && current !== input.closest("tr")) return
      input.focus({ preventScroll: true })
      if (!dirty) input.setSelectionRange(input.value.length, input.value.length)
      input.closest(".pd-editor")?.scrollIntoView({ block: "nearest", inline: "center" })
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
  async function submit() {
    if (disabled || sending.current) return
    sending.current = true
    wait(true)
    fail(undefined)
    try {
      const result = await call<SavedParagraph>(locale ? "saveScriptTranslations" : "saveParagraph", payload())
      saved(result)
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
            <Button size="sm" variant="ghost" isDisabled={busy} onPress={leave}>{t("cancel")}</Button>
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
