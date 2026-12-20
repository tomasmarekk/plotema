import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react"
import { Button, Checkbox, Kbd, Label, Modal, Spinner, TextArea, TextField } from "@heroui/react"
import { Brain, Check, History as Clock, Save, Waypoints } from "lucide-react"
import { call, latestScene, type Failure } from "./api"
import { failure, useT } from "./i18n"
import type { Scene } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import { keys } from "./shortcuts"

const History = lazy(() => import("./History").then((m) => ({ default: m.History })))

type Content = { revision: number; scene: Scene; speakers: Record<string, string> }
export type SavedRevision = {
  id: string
  revision: number
  updatedAt: number
  scene?: Scene
  reconciledFrom?: number
}
export type SavedParagraph = SavedRevision & { scene: Scene }

// React Aria filters aria-keyshortcuts from Button props. Expose the
// shortcuts on the actual button without changing its accessible name.
function saveShortcuts(button: HTMLButtonElement | null) {
  button?.setAttribute("aria-keyshortcuts", "Control+S Meta+S Control+Enter Meta+Enter")
}

export function ScriptRewrite({
  id,
  position,
  current,
  paged,
  unsentEdits,
  lineId,
  continuity,
  cancel,
  saved,
}: {
  id: string
  position: number
  current: Content
  paged?: boolean
  unsentEdits?: UnsentEdits
  lineId: string
  continuity?: (initial: "knowledge" | "wctTitle") => void
  cancel: () => void
  saved: (previous: number, receipt: SavedParagraph, speakers: Content["speakers"]) => void
}) {
  const t = useT()
  const original = current.scene.blocks.find((b) => b.id === lineId)!
  const [text, set] = useState(original.text)
  const [latest, compare] = useState<Content & { position: number }>()
  const [approved, allow] = useState(false)
  const [history, inspect] = useState(false)
  const [confirm, ask] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState<unknown>()
  const base = latest ?? { ...current, position }
  const index = base.scene.blocks.findIndex((b) => b.id === lineId)
  const line = base.scene.blocks[index]
  const dirty = text !== original.text
  const changed = !!latest && line.text !== original.text && line.text !== text
  const disabled = busy || !dirty || (changed && !approved)
  const sceneId = current.scene.id
  useLayoutEffect(() => {
    if (!unsentEdits || !dirty) return
    unsentEdits.current = () =>
      JSON.stringify(
        {
          id,
          sceneId,
          position,
          revision: current.revision,
          changes: [{ id: lineId, text }],
        },
        null,
        2,
      )
    return () => {
      unsentEdits.current = undefined
    }
  }, [unsentEdits, id, sceneId, position, current.revision, dirty, lineId, text])
  useEffect(() => {
    if (!dirty && !busy) return
    const guard = (event: Event) => {
      event.preventDefault()
      if (event.type === "plotema:before-close" && !busy) ask(true)
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [dirty, busy])

  function close() {
    if (busy) return
    if (dirty) ask(true)
    else cancel()
  }

  async function submit() {
    if (disabled) return
    wait(true)
    fail(undefined)
    try {
      const receipt = await call<SavedParagraph>("saveParagraph", {
        id,
        revision: base.revision,
        reconcile: paged || undefined,
        sceneId,
        position: base.position,
        lineId,
        text,
      })
      saved(base.revision, receipt, base.speakers)
    } catch (e) {
      if ((e as Failure)?.code !== "conflict") {
        fail(e)
        return
      }
      allow(false)
      // A new revision can reorder scenes. Compare by both immutable IDs and
      // never target a neighbouring line when the original was removed.
      try {
        const content = await latestScene(id, sceneId)
        if (content.scene.omitted || !content.scene.blocks.some((b) => b.id === lineId)) throw e
        compare(content)
      } catch (problem) {
        fail(problem)
      }
    } finally {
      wait(false)
    }
  }
  if (history && paged)
    return (
      <Suspense fallback={<Spinner aria-label={t("loading")} />}>
        <History
          project={{
            id,
            title: base.scene.title,
            revision: base.revision,
            scenes: [base.scene],
            characters: Object.entries(base.speakers).map(([id, name]) => ({ id, name })),
            paged: true,
          }}
          initial={{ lineId }}
          close={() => inspect(false)}
          restoreText={async (revision, lineId, fromRevision, locale) => {
            const receipt = await call<SavedParagraph>("restoreScriptText", {
              id, revision, fromRevision, sceneId, position: base.position, lineId, locale,
            })
            saved(revision, receipt, base.speakers)
          }}
        />
      </Suspense>
    )
  return (
    <Modal.Backdrop
      className="pg-rewrite-layer"
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v) {
          if (confirm) ask(false)
          else close()
        }
      }}
    >
      <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog className="pg-rewrite" aria-label={t("pgRewrite")}>
          <Modal.Header>
            <Modal.Heading>{t("pgRewrite")}</Modal.Heading>
            {paged && (
              <Button size="sm" variant="ghost" isDisabled={busy || dirty} onPress={() => inspect(true)}>
                <Clock size={14} />
                {t("revLine")}
              </Button>
            )}
            <small>
              {t("revision")} {base.revision}
            </small>
          </Modal.Header>
          <Modal.Body>
            <div className="pg-at">
              <strong>{base.scene.title}</strong>
              <span>
                {base.speakers[line.speaker] || t(line.kind)} · {index + 1}
              </span>
            </div>
            {continuity && !latest && (
              <div className="row wrap">
                <Button size="sm" variant="tertiary" isDisabled={busy || dirty || confirm} onPress={() => continuity("knowledge")}>
                  <Brain size={14} />{t("knInspect")}
                </Button>
                <Button size="sm" variant="tertiary" isDisabled={busy || dirty || confirm} onPress={() => continuity("wctTitle")}>
                  <Waypoints size={14} />{t("wctInspect")}
                </Button>
              </div>
            )}
            {latest && (
              <section className="pg-compare" role="status">
                <strong>
                  {t("notePresent")} · #{latest.revision}
                </strong>
                <p>{line.text}</p>
                {changed && (
                  <>
                    <strong>{t("noteOriginal")}</strong>
                    <p>{original.text}</p>
                  </>
                )}
              </section>
            )}
            <TextField autoFocus fullWidth isReadOnly={busy || confirm} value={text} onChange={set}>
              <Label>{t("bdScript")}</Label>
              <TextArea
                rows={5}
                onKeyDown={(event) => {
                  if (
                    !confirm &&
                    !event.nativeEvent.isComposing &&
                    (event.ctrlKey || event.metaKey) &&
                    ["s", "enter"].includes(event.key.toLowerCase())
                  ) {
                    event.preventDefault()
                    event.stopPropagation()
                    if (!event.repeat) void submit()
                  }
                }}
              />
            </TextField>
            {confirm ? (
              <strong role="alert">{t("unsaved")}</strong>
            ) : changed ? (
              <Checkbox slot={null} isSelected={approved} onChange={allow} isDisabled={busy}>
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label>{t("pgReplaceLatest")}</Label>
                </Checkbox.Content>
              </Checkbox>
            ) : (
              <small>{t("pgReviewNote")}</small>
            )}
            {!!error && <p role="alert">{failure(t, error)}</p>}
          </Modal.Body>
          <Modal.Footer>
            {confirm ? (
              <>
                <Button variant="danger-soft" onPress={cancel}>
                  {t("recDrop")}
                </Button>
                <Button onPress={() => ask(false)}>{t("wcKeep")}</Button>
              </>
            ) : (
              <>
                <Button variant="ghost" isDisabled={busy} onPress={close}>
                  {t("cancel")}
                </Button>
                <Button ref={saveShortcuts} onPress={() => void submit()} isDisabled={disabled}>
                  {busy ? (
                    <Spinner size="sm" />
                  ) : latest && line.text === text ? (
                    <Check size={15} />
                  ) : (
                    <Save size={15} />
                  )}
                  {t(latest && line.text === text ? "latest" : "accessSave")}
                  <Kbd variant="light" aria-hidden="true">
                    {keys.save}
                  </Kbd>
                </Button>
              </>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
