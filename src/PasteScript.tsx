import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { Button, Input, Modal, Spinner, TextArea, TextField } from "@heroui/react"
import { ArrowLeft, ArrowRight, Check, ClipboardPaste, FolderOpen, Undo2, X } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { Icon, Picker, Popup, SelectionMark } from "./ui"
import { number, type Project } from "./model"
import { Emphasized } from "./Emphasized"
import type { UnsentEdits } from "./sceneDraft"
import { useLargePaste } from "./useLargePaste"
import { MatchSpeaker, MatchList, CorrectParagraph, type EditTarget, type PendingEdit } from "./PasteCast"
import { PlacementPanel, ScriptPreview } from "./PastePreview"
import {
  assignCue,
  byteLength,
  destination,
  detectFormat,
  findInsertion,
  fromFile,
  insertion,
  prepare,
  replaceCorrection,
  sourceLimit,
  type Checked,
  type InputFormat,
  type PasteRequest,
  type PasteInsert,
  type PastePreview,
  type Speaker,
} from "./pasteModel"
import "./paste.css"

type Props = {
  project: Project
  sceneId: string
  blockId: string
  close: () => void
  done: (scene: string, block: string, count: number) => void
  apply: (revision: number, data: PasteInsert) => Promise<Project | { sceneId: string; blockId: string }>
  unsentEdits?: UnsentEdits
  guard: RefObject<((finish: () => void) => boolean) | null>
}
type Source = { text: string; format: InputFormat; filename?: string }

export function PasteScript({ project, sceneId, blockId, close, done, apply, guard, unsentEdits }: Props) {
  const t = useT(),
    { id, revision } = project
  const scene = project.scenes.find((s) => s.id === sceneId)
  const index = scene?.blocks.findIndex((b) => b.id === blockId) ?? -1
  const [source, set] = useState<Source>({ text: "", format: "auto" })
  const [keepCueExtensions, keep] = useState(false)
  const [previous, backup] = useState<Source>()
  const [data, show] = useState<Checked>()
  const [reading, review] = useState(false)
  const [busy, wait] = useState(false)
  const [error, warn] = useState<unknown>()
  const writeSource = (text: string) => {
    set((s) => ({ ...s, text }))
    warn(undefined)
  }
  const pasteInput = useLargePaste(writeSource, sourceLimit, () => warn({ code: "psEncoding" }))
  const [match, editMatch] = useState<Speaker>()
  const [target, edit] = useState<EditTarget>()
  const pending = useRef<PendingEdit>(undefined)
  const [leave, confirm] = useState<() => void>()
  const locked = useRef(false)
  const file = useRef<HTMLInputElement>(null)
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c])), [project.characters])
  const bytes = useMemo(() => byteLength(source.text), [source.text])
  const format = useMemo(
    () =>
      source.format === "auto" ? (bytes <= sourceLimit ? detectFormat(source.text) : "plain") : source.format,
    [source, bytes],
  )
  const valid = !!source.text.trim() && bytes <= sourceLimit
  const fresh =
    data &&
    data.request.text === source.text &&
    data.request.format === format &&
    !!data.request.keepCueExtensions === keepCueExtensions
  const overlay = !!leave || !!match || !!target
  const dirty = !!source.text || !!data
  useLayoutEffect(() => {
    if (!dirty || !unsentEdits) return
    // Recovery contains the writer's fragment and choices, never the saved
    // manuscript, character dossiers or the original target paragraph.
    const save = () => JSON.stringify({
      id, revision, sceneId, blockId, source, keepCueExtensions,
      pending: pending.current,
      adjustments: data && fresh ? {
        edits: data.request.edits, cast: data.request.cast, position: data.request.position,
        mode: data.request.mode, stripNumbers: data.request.stripNumbers,
      } : undefined,
    }, null, 2)
    unsentEdits.current = save
    return () => {
      if (unsentEdits.current === save) unsentEdits.current = undefined
    }
  }, [dirty, unsentEdits, id, revision, sceneId, blockId, source, keepCueExtensions, data, fresh])
  const plan = data && fresh ? insertion(data, revision) : undefined
  const formats = { auto: t("psAuto"), plain: t("psPlain"), fountain: "Fountain", fdx: t("psFdx") }

  function protect(next: () => void) {
    if (locked.current) return true
    if (!dirty) return false
    confirm(() => next)
    return true
  }
  function cancel() {
    if (!protect(close)) close()
  }
  useEffect(() => {
    guard.current = protect
    return () => {
      guard.current = null
    }
  })
  useEffect(() => {
    if (!dirty && !busy) return
    function protect(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener("beforeunload", protect)
    return () => window.removeEventListener("beforeunload", protect)
  }, [dirty, busy])

  async function perform(task: () => Promise<void>, nested = false) {
    if (locked.current) return
    locked.current = true
    wait(true)
    warn(undefined)
    try {
      await task()
    } catch (e) {
      if (nested) throw e
      warn(e)
    } finally {
      locked.current = false
      wait(false)
    }
  }
  async function preview(request: PasteRequest) {
    const response = await call<PastePreview>(project.paged ? "scriptInsertPreview" : "pastePreview", { id, revision, ...request })
    if (response.head !== revision) throw { code: "conflict" }
    show(prepare(response, request, data))
    review(true)
  }
  function check() {
    if (!valid) return
    if (fresh) {
      review(true)
      return
    }
    const request: PasteRequest = {
      sceneId,
      text: source.text,
      format,
      keepCueExtensions,
      position: index < 0 ? "append" : "after",
      blockId: index < 0 ? undefined : blockId,
    }
    void perform(() => preview(request))
  }
  function revise(patch: Partial<PasteRequest>, nested = false) {
    return perform(async () => {
      if (!data) return
      await preview({ ...data.request, ...patch })
      edit(undefined)
      editMatch(undefined)
    }, nested)
  }
  function load(f?: File) {
    if (!f) return
    void perform(async () => {
      if (f.size > sourceLimit || !/[.](txt|fountain|fdx)$/i.test(f.name)) throw { code: "psEncoding" }
      const bytes = await f.arrayBuffer()
      let text: string
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      } catch {
        throw { code: "psEncoding" }
      }
      if (text.includes("\u0000")) throw { code: "psEncoding" }
      backup(source.text ? source : undefined)
      set({ text, format: fromFile(f.name), filename: f.name })
    })
  }
  function insert() {
    if (!plan || !data) return
    void perform(async () => {
      const result = await apply(revision, plan)
      const first = "scenes" in result ? findInsertion(project, result, sceneId, plan.mode) : result
      done(first.sceneId, first.blockId, plan.mode === "scenes" ? data.preview.scenes.length : data.preview.scenes[0].blocks.length)
    })
  }
  function back() {
    if (locked.current) return
    if (reading) {
      review(false)
      warn(undefined)
    } else cancel()
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || overlay}
      onOpenChange={(v) => {
        if (!v && !overlay) back()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog aria-label={t("pasteScript")} className="ps-editor">
          <header className="ps-bar">
            <ClipboardPaste size={18} />
            <strong>{t("pasteScript")}</strong>
            <small className="ellipsis">
              {project.title} · #{revision}
            </small>
            <span className="spacer" />
            {busy && <Spinner aria-label={t("loading")} size="sm" />}
            <Icon label={t("close")} run={cancel} disabled={busy}>
              <X />
            </Icon>
          </header>
          {(!!error || !scene) && (
            <p role="alert" className="ps-error">
              {!scene || (error as Failure)?.code === "conflict" ? t("revConflict") : failure(t, error)}
            </p>
          )}
          {reading && data && scene ? (
            <div className="ps-layout" aria-busy={busy}>
              <MatchList speakers={data.preview.cast} cast={cast} busy={busy} match={editMatch} />
              <ScriptPreview data={data} cast={cast} busy={busy} edit={edit} />
              <PlacementPanel
                data={data}
                scene={scene}
                blockId={blockId}
                busy={busy}
                set={revise}
                move={(place) => void revise(destination(sceneId, blockId, place))}
              />
            </div>
          ) : (
            <div className="ps-source">
              <section>
                <h2>{t("psInput")}</h2>
                <p>{t("psSourceHint")}</p>
                <TextField
                  fullWidth
                  aria-label={t("psInput")}
                  value={source.text}
                  onChange={writeSource}
                  isReadOnly={busy}
                >
                  <TextArea
                    ref={pasteInput}
                    autoFocus
                    rows={12}
                    spellCheck={false}
                    dir="auto"
                    placeholder={t("psFormatHint")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey)) {
                        e.preventDefault()
                        check()
                      }
                    }}
                  />
                </TextField>
                <div className="ps-meta">
                  <small className="ellipsis">{source.filename}</small>
                  <small>
                    {t("lines")} · {source.text ? source.text.split(/\r\n?|\n/).length : 0} ·{" "}
                    {Math.ceil(bytes / 1024)} / 1024 KiB
                  </small>
                </div>
                {bytes > sourceLimit && <p role="alert">{t("psEncoding")}</p>}
                {data && !fresh && <p className="ps-warning">{t("psReset")}</p>}
              </section>
              <aside>
                <Input
                  hidden
                  aria-label={t("chooseFile")}
                  type="file"
                  ref={file}
                  accept=".txt,.fountain,.fdx"
                  onChange={(e) => {
                    load(e.target.files?.[0])
                    e.target.value = ""
                  }}
                />
                <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => file.current?.click()}>
                  <FolderOpen />
                  {t("chooseFile")}
                </Button>
                {previous && (
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={busy}
                    onPress={() => {
                      set(previous)
                      backup(source)
                      warn(undefined)
                    }}
                  >
                    <Undo2 />
                    {t("restore")}
                  </Button>
                )}
                <Picker
                  label={t("psFormat")}
                  value={source.format}
                  options={formats}
                  change={(s) => {
                    if (!busy) {
                      set((v) => ({ ...v, format: s as InputFormat }))
                      warn(undefined)
                    }
                  }}
                />
                <div className="ps-format">
                  <strong>{formats[format]}</strong>
                  <p>
                    {format === "fdx" ? t("psCheckHint") : t(format === "plain" ? "psLines" : "psFountain")}
                  </p>
                </div>
                <div className="ps-cue-option">
                  <SelectionMark
                    caption
                    label={t("cePaste")}
                    checked={keepCueExtensions}
                    set={(v) => {
                      if (!busy) keep(v)
                    }}
                  />
                </div>
                <div className="ps-context">
                  <small>{t("psDestination")}</small>
                  <strong dir="auto">{scene?.title}</strong>
                  {scene && index >= 0 && (
                    <p className="ps-anchor" dir="auto">
                      {number(index)} ·{" "}
                      <Emphasized
                        text={scene.blocks[index].text || t(scene.blocks[index].kind)}
                        emphasis={scene.blocks[index].emphasis}
                      />
                    </p>
                  )}
                </div>
              </aside>
            </div>
          )}
          <footer className="ps-bar">
            <Button size="sm" variant="tertiary" isDisabled={busy} onPress={back}>
              {reading && <ArrowLeft />}
              {t(reading ? "psChange" : "cancel")}
            </Button>
            <span className="spacer" />
            <small>{t(reading ? "psOneStep" : "psCheckHint")}</small>
            {reading ? (
              <Button size="sm" isDisabled={busy || !plan || !scene} onPress={insert}>
                <Check />
                {t("insert")}
              </Button>
            ) : (
              <Button
                size="sm"
                isDisabled={busy || !valid || !scene}
                onPress={check}
                aria-keyshortcuts="Control+Enter Meta+Enter"
              >
                {t(fresh ? "psReview" : "psCheck")}
                <ArrowRight />
              </Button>
            )}
          </footer>
          {match && data && (
            <MatchSpeaker
              pending={pending}
              speaker={match}
              project={project}
              close={() => editMatch(undefined)}
              save={(assignment) => revise(assignCue(data.request, match.cue, assignment), true)}
            />
          )}
          {target && data && (
            <CorrectParagraph
              pending={pending}
              target={target}
              project={project}
              speakers={data.preview.cast}
              close={() => edit(undefined)}
              save={(replacement) =>
                revise(
                  { edits: replaceCorrection(data.request.edits, target.scene, target.block, replacement) },
                  true,
                )
              }
            />
          )}
          {leave && (
            <Popup
              title={t("psDiscard")}
              close={() => confirm(undefined)}
              button={t("confirm")}
              danger
              submit={() => {
                confirm(undefined)
                leave()
              }}
            >
              <p className="ps-lead">
                {scene?.title} · {Math.ceil(bytes / 1024)} KiB
              </p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
