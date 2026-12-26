import { useEffect, useLayoutEffect, useState, useContext, type RefObject } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { Layers2, Plus, FileDown, RefreshCw, X, ArrowRight } from "lucide-react"
import { call, download, type Failure } from "./api"
import { Language, failure, useT } from "./i18n"
import { Icon, Popup, SelectionMark } from "./ui"
import { Emphasized } from "./Emphasized"
import { useAlternateLibrary } from "./useAlternateLibrary"
import { AlternatePreview, AlternateReview } from "./AlternatePreview"
import { AlternateForm, AlternateList, AddLine, LineBrowser, type Editing } from "./AlternateOptions"
import {
  alternateEmphasis,
  nextSelection,
  orderPicks,
  sameDraft,
  type Alternate,
  type AlternatePick,
} from "./alternateModel"
import { ScriptAlternatePicker } from "./ScriptAlternatePicker"
import { comparisonSheet, includesAlternate } from "./alternateReport"
import type { LineSource } from "./historyModel"
import type { UnsentEdits } from "./sceneDraft"
import "./alternates.css"

type Props = {
  project: LineSource
  lineId: string
  unsentEdits?: UnsentEdits
  scope?: { sceneId: string; position: number }
  apply: (revision: number, picks: AlternatePick[]) => Promise<unknown>
  guard: RefObject<((finish: () => void) => boolean) | null>
  close: () => void
  refresh?: () => void
  shared: boolean
  jump: (sceneId: string, lineId: string) => void
}

const versionOf = ({ altId, version }: Alternate): AlternatePick => ({ altId, version })

export function Alternates({ project, lineId, unsentEdits, apply, guard, close, refresh, shared, jump, scope }: Props) {
  const t = useT(),
    language = useContext(Language)
  const { id, revision } = project
  const library = useAlternateLibrary(project, lineId, scope?.position)
  const { all, index, filter, options, rows, line, busy, perform, error, reload } = library
  const [inspected, inspect] = useState("")
  const [picked, stage] = useState(new Map<string, Alternate>())
  const [edit, compose] = useState<Editing>()
  const [review, showReview] = useState<Awaited<ReturnType<typeof library.prepare>>>()
  const [add, showAdd] = useState<false | true | Alternate>(false)
  const [report, showReport] = useState(false)
  const [notes, include] = useState(false)
  const [deleting, confirmDelete] = useState<Alternate>()
  const [leave, confirmLeave] = useState<() => void>()
  const dirty = !!edit && !sameDraft(edit.value, edit.initial)
  const overlay = !!add || report || !!deleting || !!leave
  const visible = options?.filter((a) => includesAlternate(a, filter))
  const active = visible?.find((a) => a.altId === inspected) ?? visible?.[0]
  const conflict = (error as Failure)?.code === "alternateConflict"
  const pairs = review ? orderPicks(review.lines, picked) : []

  useLayoutEffect(() => {
    if (!unsentEdits || !edit || !dirty) return
    // Keep the intended line even if a refresh no longer resolves it.
    // A changed note alone must not export the script or a copied proposal.
    const recover = () => {
      const { value, initial, item, copied } = edit
      const original = copied ?? initial
      return JSON.stringify({
        id, revision, lineId: edit.lineId,
        ...(item && versionOf(item)),
        copiedFrom: copied && versionOf(copied),
        text: value.text !== original.text ? value.text : undefined,
        note: value.note !== original.note ? value.note : undefined,
        shared: value.shared !== initial.shared ? value.shared : undefined,
      }, null, 2)
    }
    unsentEdits.current = recover
    return () => {
      if (unsentEdits.current === recover) unsentEdits.current = undefined
    }
  }, [unsentEdits, id, revision, edit, dirty])

  function guardExit(next: () => void) {
    if (busy) return true
    if (!dirty) return false
    confirmLeave(() => next)
    return true
  }
  function run(next: () => void) {
    if (!guardExit(next)) next()
  }
  useEffect(() => {
    guard.current = guardExit
    return () => {
      guard.current = null
    }
  })
  useEffect(() => {
    if (!dirty && !busy) return
    function block(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener("beforeunload", block)
    return () => window.removeEventListener("beforeunload", block)
  }, [dirty, busy])

  function resetFilters() {
    library.search("")
    library.narrow("all")
  }
  function open(target: string) {
    compose(undefined)
    showAdd(false)
    library.select(target)
    inspect(picked.get(target)?.altId ?? "")
  }
  function chooseLine(target: string) {
    resetFilters()
    open(target)
    if (typeof add === "object") {
      const value = { text: add.text, note: add.note, shared: false }
      compose({ lineId: target, copied: add, initial: { text: "", note: "", shared: false }, value })
    }
  }
  function begin(a?: Alternate, copy = false) {
    if (!line) return
    const value = { text: a?.text ?? line.text, note: a?.note ?? "", shared: !copy && !!a?.shared }
    compose({ lineId: line.id, item: copy ? undefined : a, copied: copy ? a : undefined, initial: value, value })
  }
  function pick(a: Alternate) {
    const next = nextSelection(picked, a)
    stage(next)
    inspect(a.altId)
    if (!next.size) showReview(undefined)
  }
  function forget(a: Alternate) {
    if (picked.get(a.lineId)?.altId === a.altId) pick(a)
  }
  async function update() {
    refresh?.()
    return reload()
  }
  function save() {
    if (!edit || !line) return
    void perform(async () => {
      const { text, note, shared } = edit.value
      const target =
        library.paged && line.scene ? { sceneId: line.scene.id, position: line.sceneIndex } : scope
      const item = await call<Alternate>("alternateSave", {
        id,
        revision,
        lineId: line.id,
        text,
        note,
        shared,
        ...(edit.item ? versionOf(edit.item) : { scope: target }),
      })
      forget(item)
      inspect(item.altId)
      compose(undefined)
      resetFilters()
      await update()
    })
  }
  function prefer(a: Alternate) {
    void perform(async () => {
      await call("alternatePrefer", {
        id,
        lineId: a.lineId,
        ...(a.preferred ? { altId: null } : versionOf(a)),
      })
      inspect(a.altId)
      await update()
    })
  }
  function remove(a: Alternate) {
    confirmDelete(undefined)
    void perform(async () => {
      await call("alternateDelete", { id, ...versionOf(a) })
      forget(a)
      await update()
    })
  }
  function refreshAll() {
    void perform(async () => {
      // A shared proposal may now have a new owner-visible version.
      // Never silently substitute its new wording in an existing selection.
      if (edit?.item && conflict && line?.scene) {
        compose({ ...edit, item: undefined, value: { ...edit.value, shared: false } })
      }
      const snapshot = await update()
      if (snapshot && picked.size && snapshot.version !== index?.version) {
        showReview(undefined)
        stage(new Map())
      }
    })
  }
  function exportSheet() {
    if (!index) return
    showReport(false)
    void perform(async () => {
      const html = await comparisonSheet(library.fetchPage, {
        title: project.title,
        head: revision,
        version: index.version,
        rows: await library.reportRows(),
        scoped: !!scope || library.paged,
        filter,
        notes,
        language,
        t,
      })
      await download(project.title + " - " + t("altTitle"), "html", html)
    })
  }
  function adopt() {
    void perform(async () => {
      await apply(
        revision,
        pairs.map(({ alt }) => versionOf(alt)),
      )
      refresh?.()
      close()
    })
  }
  function escape() {
    if (review) showReview(undefined)
    else if (edit) run(() => compose(undefined))
    else run(close)
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || overlay}
      onOpenChange={(v) => {
        if (!v && !overlay && !busy) escape()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="alt-editor" aria-label={t("altTitle")}>
          <header className="alt-bar">
            <Layers2 className="alt-logo" size={18} />
            <strong>{t("altTitle")}</strong>
            <small className="ellipsis">
              {project.title} · #{revision}
            </small>
            <span className="spacer" />
            {(busy || library.matching) && !error && <Spinner size="sm" aria-label={t("loading")} />}
            <Icon label={t("altRefresh")} run={refreshAll} disabled={busy || (!!edit && !line?.scene)}>
              <RefreshCw />
            </Icon>
            {!review && !!library.anchor && (
              <>
                <Icon
                  label={t("altReport")}
                  disabled={busy || library.matching || !rows.some((r) => r.summary)}
                  run={() => {
                    include(false)
                    showReport(true)
                  }}
                >
                  <FileDown />
                </Icon>
                <Button
                  size="sm"
                  variant={picked.size ? "primary" : "tertiary"}
                  isDisabled={busy || !picked.size}
                  onPress={() =>
                    run(() => {
                      compose(undefined)
                      void perform(async () => showReview(await library.prepare(picked)))
                    })
                  }
                >
                  {t("altReview")} · {picked.size}
                  <ArrowRight />
                </Button>
              </>
            )}
            <Icon label={t("close")} run={() => run(close)} disabled={busy}>
              <X />
            </Icon>
          </header>
          {!!error && (
            <p role="alert" className="alt-error">
              {(error as Failure)?.code === "conflict" ? t("revConflict") : failure(t, error)}{" "}
              {edit && conflict && line?.scene && t("altConflictHint")}
            </p>
          )}
          {shared && <p className="alt-shared">{t("altUnshared")}</p>}
          {!index && !error && <Spinner aria-label={t("loading")} className="alt-wait" />}
          {index &&
            (review ? (
              <AlternateReview
                project={review.source}
                pairs={pairs}
                remove={pick}
                back={() => showReview(undefined)}
                apply={adopt}
                busy={busy}
              />
            ) : !library.anchor ? (
              <section className="alt-start">
                <Layers2 size={26} />
                <h2 dir="auto">{project.title}</h2>
                <p>{t("altEmpty")}</p>
                <Button isDisabled={busy} onPress={() => showAdd(true)}>
                  <Plus />
                  {t("altAdd")}
                </Button>
              </section>
            ) : (
              <div className="alt-layout">
                <LineBrowser
                  {...library}
                  scoped={!!scope}
                  open={(target) => run(() => open(target))}
                  selected={library.anchor}
                  picked={picked}
                  add={() =>
                    run(() => {
                      compose(undefined)
                      showAdd(true)
                    })
                  }
                />
                {line ? (
                  <>
                    <AlternatePreview
                      key={line.id}
                      project={library.source}
                      line={line}
                      alt={edit ? edit.item : active}
                      draft={edit?.value.text}
                      jump={() =>
                        run(() => {
                          if (line.scene)
                            jump(line.scene.id, !project.paged && line.kind === "choices" ? "" : line.id)
                        })
                      }
                    />
                    {edit ? (
                      <AlternateForm
                        edit={edit}
                        busy={busy}
                        set={compose}
                        save={save}
                        cancel={() => run(() => compose(undefined))}
                        original={line.scene && line.text}
                      />
                    ) : visible ? (
                      <AlternateList
                        key={line.id + "-" + filter + "-" + index.version}
                        line={line}
                        options={visible}
                        active={active}
                        limit={picked.size >= 256}
                        picked={picked.get(line.id)}
                        busy={busy}
                        inspect={inspect}
                        write={begin}
                        reuse={showAdd}
                        remove={confirmDelete}
                        prefer={prefer}
                        pick={pick}
                      />
                    ) : (
                      !error && <Spinner className="alt-wait" aria-label={t("loading")} />
                    )}
                  </>
                ) : (
                  !error && <Spinner className="alt-wait" aria-label={t("loading")} />
                )}
              </div>
            ))}
          {add && library.paged && (
            <ScriptAlternatePicker
              project={project}
              open={(row) => {
                library.add(row)
                chooseLine(row.id)
              }}
              close={() => showAdd(false)}
            />
          )}
          {add && !library.paged && <AddLine all={all} open={chooseLine} close={() => showAdd(false)} />}
          {report && (
            <Popup
              title={t("altReport")}
              close={() => showReport(false)}
              submit={exportSheet}
              button={t("export")}
            >
              <p>{t("altReportHint")}</p>
              <strong>
                {t(filter)} · {rows.filter((r) => r.summary).length} {t("lines")}
              </strong>
              <SelectionMark label={t("altInclude")} checked={notes} set={include} caption />
            </Popup>
          )}
          {deleting && (
            <Popup
              title={t("altDelete")}
              close={() => confirmDelete(undefined)}
              submit={() => remove(deleting)}
              button={t("delete")}
              danger
            >
              <p>{t("altDeleteHint")}</p>
              <p dir="auto" className="alt-excerpt">
                <Emphasized text={deleting.text} emphasis={alternateEmphasis(line, deleting)} />
              </p>
            </Popup>
          )}
          {leave && (
            <Popup title={t("altDiscard")} close={() => confirmLeave(undefined)}>
              <div className="row">
                <Button variant="tertiary" onPress={() => confirmLeave(undefined)}>
                  {t("altKeep")}
                </Button>
                <Button
                  variant="danger"
                  onPress={() => {
                    confirmLeave(undefined)
                    leave()
                  }}
                >
                  {t("confirm")}
                </Button>
              </div>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
