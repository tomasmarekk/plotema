import { useState, useEffect, useMemo, useRef } from "react"
import { Button, Input, Modal, Spinner, TextField, TextArea, Label } from "@heroui/react"
import { ArrowLeft, Check, History as Clock, X } from "lucide-react"
import { failure, useT } from "./i18n"
import { call, type Failure } from "./api"
import { Icon, Popup } from "./ui"
import { markerColors, type LineSource, type LineTarget, type Marker, type RestoreText, type Revision } from "./historyModel"
import type { Project } from "./model"
import { RevisionBrowser } from "./RevisionBrowser"
import { LineHistory } from "./LineHistory"
import "./merge.css"
import "./history.css"

type Props = { close: () => void } & (
  | {
      project: Project
      open: (p: Project) => void
      initial?: LineTarget
      restoreText: RestoreText
      reopenPaged: (fromRevision: number, requestId: string) => Promise<void>
    }
  | {
      project: Project
      open?: never
      initial?: never
      restorePaged: (fromRevision: number, requestId: string) => Promise<void>
      restorePagedText: (...args: [...Parameters<RestoreText>, string]) => Promise<void>
    }
  | { project: LineSource; open?: never; initial: LineTarget; restoreText: (...args: Parameters<RestoreText>) => Promise<void> }
)

export function History(props: Props) {
  const { project, close, initial } = props
  const t = useT()
  const [line, inspect] = useState(initial)
  const recovery = useRef<{ revision: number; fromRevision: number; requestId: string } | null>(null)
  const [context, showContext] = useState<LineSource>()
  const [rows, load] = useState<Revision[]>()
  const [error, fail] = useState<unknown>()
  const [busy, wait] = useState(false)
  const [filing, file] = useState<Revision>()
  const { id, revision } = project
  useEffect(() => {
    let active = true
    call<Revision[]>("history", { id })
      .then((result) => {
        if (active) load(result)
      })
      .catch((e) => {
        if (active) fail(e)
      })
    return () => {
      active = false
    }
  }, [id])
  const stale = (rows?.[0]?.revision ?? 0) > revision || (error as Failure)?.code === "conflict"
  const visible = useMemo(() => rows?.filter((r) => r.revision <= revision), [rows, revision])
  async function save(fn: () => Promise<unknown>, whole: boolean) {
    if (stale || busy) return
    wait(true)
    fail(undefined)
    try {
      await fn()
      if (!whole) close()
    } catch (e) {
      fail(e)
      wait(false)
    }
  }
  async function inspectLine(target: LineTarget) {
    if ("restorePaged" in props) {
      wait(true)
      fail(undefined)
      try {
        const snapshot = await call<LineSource>("scriptLineSnapshot", { id, revision, lineId: target.lineId })
        showContext({ ...project, ...snapshot })
      } catch (e) {
        fail(e)
        return
      } finally {
        wait(false)
      }
    }
    inspect(target)
  }
  const goBack = () => {
    if (line && !initial) inspect(undefined)
    else close()
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!filing}
      onOpenChange={(v) => {
        if (!v && !busy && !filing) goBack()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="rev-editor" aria-label={t(line ? "revLine" : "history")}>
          <header className="rev-bar row">
            {line && !initial && (
              <Icon label={t("back")} run={goBack} disabled={busy}>
                <ArrowLeft />
              </Icon>
            )}
            <Clock size={17} className="rev-accent" />
            <strong>{t(line ? "revLine" : "history")}</strong>
            <span className="rev-project ellipsis">{project.title}</span>
            <span className="spacer" />
            {busy && <Spinner size="sm" aria-label={t("loading")} />}
            <span className="rev-meta">
              {t("revHead")} · #{revision}
            </span>
            <Icon label={t("close")} run={close} disabled={busy}>
              <X />
            </Icon>
          </header>
          {(stale || !!error) && (
            <p className="rev-alert" role="alert">
              {stale ? t("revConflict") : failure(t, error)}
            </p>
          )}
          {!visible && !error && <Spinner className="rev-spinner" aria-label={t("loading")} />}
          {visible && (
            <>
              {(props.open || "restorePaged" in props) && !initial && (
                <div className="rev-body" hidden={!!line}>
                  <RevisionBrowser
                    rows={visible}
                    project={props.project}
                    inspect={inspectLine}
                    file={file}
                    busy={busy}
                    blocked={busy || stale}
                    restore={(fromRevision, reopenPaged) =>
                      save(async () => {
                        if ("restorePaged" in props || reopenPaged) {
                          if (recovery.current?.revision !== revision || recovery.current.fromRevision !== fromRevision) {
                            recovery.current = { revision, fromRevision, requestId: crypto.randomUUID() }
                          }
                          const restore = "restorePaged" in props ? props.restorePaged : props.reopenPaged
                          await restore(fromRevision, recovery.current.requestId)
                        } else props.open(await call<Project>("restore", { id, revision, fromRevision }))
                      }, true)
                    }
                  />
                </div>
              )}
              {line && (
                <div className="rev-body">
                  <LineHistory
                    rows={visible}
                    project={context ?? project}
                    target={line}
                    busy={busy}
                    blocked={busy || stale}
                    restore={(source, locale) =>
                      save(() => {
                        if ("restorePaged" in props) {
                          const sceneId = context?.scenes[0]?.id
                          if (!sceneId) throw { code: "conflict" }
                          return props.restorePagedText(revision, line.lineId, source, locale, sceneId)
                        }
                        return props.restoreText(revision, line.lineId, source, locale)
                      }, false)
                    }
                  />
                </div>
              )}
            </>
          )}
          {filing && (
            <Checkpoint
              row={filing}
              id={id}
              close={() => file(undefined)}
              done={(updated) => {
                load((all) => all?.map((r) => (r.revision === updated.revision ? updated : r)))
                file(undefined)
              }}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function Checkpoint({
  row,
  id,
  close,
  done,
}: {
  row: Revision
  id: string
  close: () => void
  done: (updated: Revision) => void
}) {
  const t = useT()
  const [name, setName] = useState(""),
    [note, write] = useState("")
  const [color, pick] = useState<Marker["color"]>("blue")
  return (
    <Popup
      title={t("revCheckpoint") + " · #" + row.revision}
      close={close}
      disabled={!name.trim()}
      button={t("revCreate")}
      submit={async () => {
        try {
          done(await call<Revision>("checkpointCreate", { id, revision: row.revision, name, note, color }))
        } catch (e) {
          if ((e as Failure)?.code === "conflict") throw { code: "revFiled" }
          throw e
        }
      }}
    >
      <TextField autoFocus fullWidth isRequired value={name} onChange={setName}>
        <Label>{t("revCheckpointName")}</Label>
        <Input maxLength={80} placeholder={t("revCheckpointHint")} />
      </TextField>
      <TextField fullWidth value={note} onChange={write}>
        <Label>{t("revNote")}</Label>
        <TextArea maxLength={500} rows={3} />
      </TextField>
      <div>
        <Label>{t("revColor")}</Label>
        <div className="rev-swatches row" role="group" aria-label={t("revColor")}>
          {(Object.keys(markerColors) as Marker["color"][]).map((c) => (
            <Button
              type="button"
              key={c}
              size="sm"
              variant="ghost"
              aria-pressed={c === color}
              aria-label={t(markerColors[c])}
              data-marker={c}
              onPress={() => pick(c)}
              isIconOnly
            >
              <span>{color === c && <Check size={14} />}</span>
            </Button>
          ))}
          <span className="rev-meta">{t(markerColors[color])}</span>
        </div>
      </div>
      <small>{t("revLocked")}</small>
    </Popup>
  )
}
