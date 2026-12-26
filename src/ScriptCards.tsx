import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Button, Modal, Spinner, TextArea } from "@heroui/react"
import { Columns3, FolderTree, Redo2, Save, Undo2, X } from "lucide-react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Project } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedRevision } from "./ScriptRewrite"
import type { Order, Stat } from "./cardModel"
import { collectCards, cardPatch, orderedCards, type CardPage } from "./scriptCardsModel"
import { SceneCards } from "./SceneCards"
import { Icon, Popup } from "./ui"
import "./script-cards.css"

const ScriptStructure = lazy(() => import("./ScriptStructure"))
const ScriptAssignments = lazy(() => import("./ScriptAssignments"))
type Props = {
  mode: "structure" | "cards"
  map: (group: string, start: string, revision: number) => void
  alongside?: (tab: import("./referenceModel").ReferenceTab, revision: number) => void
  id: string
  title: string
  revision: number
  current: string
  username?: string
  unsentEdits?: UnsentEdits
  saved: (receipt: SavedRevision) => void
  denied: () => void
  close: (refresh: boolean, scene?: string, block?: string) => void
}
type Frame = { project: Project; focus: string }

export default function ScriptCards({
  mode,
  map,
  alongside,
  id,
  title,
  revision,
  current,
  username,
  unsentEdits,
  saved,
  denied,
  close,
}: Props) {
  const t = useT()
  const structure = mode === "structure"
  const [base, setBase] = useState<Project>()
  const [draft, setDraft] = useState<Project>()
  // A table cell commits on blur. Ctrl+S can request a save in the same event.
  const pending = useRef<Project | undefined>(undefined)
  useLayoutEffect(() => {
    pending.current = draft
  }, [draft])
  const [measures, measure] = useState(new Map<string, Stat>())
  const [focus, choose] = useState(current)
  const [progress, report] = useState("")
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [busy, wait] = useState(false)
  const saving = useRef(false)
  const [before, push] = useState<Frame[]>([]),
    [after, ahead] = useState<Frame[]>([])
  const [undo, remember] = useState<Frame[]>([]),
    [redo, forward] = useState<Frame[]>([])
  const [leaving, confirm] = useState(false)
  const [recovery, show] = useState(false)
  const [selection, assign] = useState<string[]>()
  const last = useRef<string | undefined>(undefined)
  const request = useRef<{ target: Project; requestId: string } | undefined>(undefined)
  const guard = useRef<((finish: () => void) => boolean) | null>(null)
  const [cell, setCell] = useState<import("./SceneTable").CellDraft>()
  const dirty = draft !== base || !!cell
  const stale = (issue as Failure)?.code === "conflict"
  const changed = stale || (!!base && base.revision !== revision)

  useEffect(() => {
    const task = new AbortController()
    collectCards(
      id,
      revision,
      (offset) => call<CardPage>("scriptCards", { id, revision, offset, structure }, task.signal),
      (n, total) => {
        if (!task.signal.aborted) report(n + " / " + total)
      },
    )
      .then(({ project, metrics }) => {
        if (task.signal.aborted) return
        if (!metrics.has(current)) throw { code: "conflict" }
        setDraft(project)
        setBase(project)
        measure(metrics)
      })
      .catch((e) => {
        if (task.signal.aborted) return
        if ((e as Failure)?.code === "forbidden") return denied()
        fail(e)
      })
    return () => task.abort()
  }, [id, revision, current, attempt, structure])

  function exportDraft() {
    return JSON.stringify({ id, revision: base!.revision, ...cardPatch(base!, draft!), cell }, null, 2)
  }
  useLayoutEffect(() => {
    const previous = unsentEdits?.current
    if (dirty && unsentEdits) unsentEdits.current = exportDraft
    function prevent(e: Event) {
      if (e.type === "plotema:before-close" && guard.current?.(() => close(changed))) {
        e.preventDefault()
        return
      }
      if (!dirty && !saving.current) return
      e.preventDefault()
      if (!saving.current && e.type === "plotema:before-close") confirm(true)
    }
    window.addEventListener("beforeunload", prevent)
    window.addEventListener("plotema:before-close", prevent)
    return () => {
      if (dirty && unsentEdits) unsentEdits.current = previous
      window.removeEventListener("beforeunload", prevent)
      window.removeEventListener("plotema:before-close", prevent)
    }
  }, [draft, base, changed, dirty, cell, unsentEdits])

  function change(next: Project, key?: string) {
    if (!draft || saving.current || draft === next) return
    if (!key || key !== last.current) push([...before.slice(-39), { project: draft, focus }])
    if (next.scenes.length > draft.scenes.length) {
      // A new card starts with one empty action, the minimum source cue.
      const stats = new Map(measures)
      for (const { id } of next.scenes)
        if (!stats.has(id)) stats.set(id, { id, words: 0, lines: 0, durationMs: 1000, estimated: true })
      measure(stats)
    }
    ahead([])
    last.current = key
    pending.current = next
    setDraft(next)
  }
  function accept(next: Project, r: SavedRevision) {
    if (!base || r.id !== id || (r.revision !== base.revision + 1 && r.revision !== base.revision))
      throw { code: "conflict" }
    const project = { ...next, revision: r.revision, updatedAt: r.updatedAt }
    setBase(project)
    setDraft(project)
    last.current = undefined
    request.current = undefined
    push([])
    ahead([])
    fail(undefined)
    if (base.revision !== r.revision) saved(r)
    return project
  }
  function begin(target: Project) {
    if (saving.current || stale) throw { code: "conflict" }
    wait(true)
    saving.current = true
    if (request.current?.target !== target) request.current = { target, requestId: uid() }
    return { id, revision: base!.revision, requestId: request.current.requestId }
  }
  function end() {
    saving.current = false
    wait(false)
  }
  function invalid(e: unknown) {
    if ((e as Failure)?.code === "forbidden") denied()
    else fail(e)
  }
  async function persist(next: Project, order?: Order) {
    if (!base) throw { code: "conflict" }
    const token = begin(next)
    try {
      const data = order ? { order } : cardPatch(base, next)
      const r = await commitScriptRevision<SavedRevision>("saveScriptCards", { ...token, ...data })
      const head = accept(next, r)
      if (r.revision !== base.revision) {
        remember([...undo.slice(-39), { project: base, focus }])
        forward([])
      }
      return head
    } catch (error) {
      invalid(error)
      throw error
    } finally {
      end()
    }
  }
  async function flush() {
    const next = pending.current
    if (!base || !next || stale || saving.current) throw { code: "conflict" }
    return next !== base ? persist(next) : base
  }
  async function apply(expected: number, order: Order) {
    if (!base || dirty || base.revision !== expected) throw { code: "conflict" }
    return persist(orderedCards(base, order), order)
  }

  // Local drafts are reversible without a write. Once saved, a history step
  // is a guarded restore and can never silently replace a later team edit.
  async function travel(future: boolean) {
    if (!base || !draft || saving.current) return
    const frames = future ? after : before
    const step = frames.at(-1)
    if (step) {
      const other = { project: draft, focus }
      if (future) {
        ahead(frames.slice(0, -1))
        push([...before, other])
      } else {
        push(frames.slice(0, -1))
        ahead([...after, other])
      }
      setDraft(step.project)
      choose(step.focus)
      last.current = undefined
      return
    }
    const savedStep = (future ? redo : undo).at(-1)
    if (!savedStep || dirty || stale) return
    const token = begin(savedStep.project)
    try {
      const r = await commitScriptRevision<SavedRevision>("restoreScriptRevision", {
        ...token,
        fromRevision: savedStep.project.revision,
      })
      if (r.revision !== base.revision + 1) throw { code: "conflict" }
      accept(savedStep.project, r)
      const other = { project: base, focus }
      if (future) {
        forward(redo.slice(0, -1))
        remember([...undo, other])
      } else {
        remember(undo.slice(0, -1))
        forward([...redo, other])
      }
      choose(savedStep.focus)
    } catch (e) {
      invalid(e)
    } finally {
      end()
    }
  }
  function leave() {
    if (saving.current || guard.current?.(() => close(changed))) return
    if (dirty) confirm(true)
    else close(changed)
  }
  function run(complete?: (saved: Project) => void) {
    void flush()
      .then((project) => complete?.(project))
      .catch(invalid)
  }
  const scene = draft?.scenes.find((s) => s.id === focus) ?? draft?.scenes[0]
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || leaving || recovery || !!selection}
      onOpenChange={(v) => {
        if (!v) leave()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="script-cards" aria-label={t(mode)}>
          <div
            className="script-cards-body"
            onKeyDown={(e) => {
              if (
                !(e.ctrlKey || e.metaKey) ||
                e.nativeEvent.isComposing ||
                e.defaultPrevented ||
                (e.target as HTMLElement).closest('[role="dialog"]') !== e.currentTarget.parentElement
              )
                return
              const key = e.key.toLowerCase()
              if (key === "s") {
                e.preventDefault()
                if (!busy && dirty && !stale) run()
              } else if (
                (key === "z" || key === "y") &&
                !(e.target as HTMLElement).closest("input,textarea")
              ) {
                e.preventDefault()
                void travel(e.shiftKey || key === "y")
              }
            }}
          >
            <header className="row">
              {structure ? <FolderTree size={16} /> : <Columns3 size={16} />}
              <strong className="ellipsis">{structure ? t("structure") + " · " + title : title}</strong>
              <span className="spacer" />
              <small role="status">
                {dirty ? t("unsaved") : t("revision") + " " + (base?.revision ?? revision)}
              </small>
              <Icon
                label={t("undo")}
                disabled={busy || (!before.length && (!undo.length || stale || dirty))}
                run={() => void travel(false)}
              >
                <Undo2 />
              </Icon>
              <Icon
                label={t("redo")}
                disabled={busy || (!after.length && (!redo.length || stale || dirty))}
                run={() => void travel(true)}
              >
                <Redo2 />
              </Icon>
              <Button size="sm" isDisabled={busy || !dirty || stale || cell?.invalid} onPress={() => run()}>
                {busy ? <Spinner size="sm" /> : <Save />}
                {t("save")}
              </Button>
              <Icon label={t("close")} disabled={busy} run={leave}>
                <X />
              </Icon>
            </header>
            {!!issue && (
              <div className="row wrap" role="alert">
                {stale ? t("gpStale") : failure(t, issue)}
                {dirty && (
                  <Button variant="secondary" size="sm" onPress={() => show(true)}>
                    {t("pgCopyChanges")}
                  </Button>
                )}
                {stale ? (
                  <Button variant="secondary" size="sm" onPress={leave}>
                    {t("latest")}
                  </Button>
                ) : (
                  !base && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onPress={() => {
                        fail(undefined)
                        retry(attempt + 1)
                      }}
                    >
                      {t("retry")}
                    </Button>
                  )
                )}
              </div>
            )}
            {base && draft && scene ? (
              <div className="script-cards-content" inert={busy}>
                {structure ? (
                  <Suspense fallback={<Spinner aria-label={t("loading")} />}>
                    <ScriptStructure
                      source={base}
                      invalid={invalid}
                      cellDraft={setCell}
                      project={draft}
                      scene={scene}
                      choose={choose}
                      change={change}
                      measured={measures}
                      assign={(ids) => run(() => assign(ids))}
                      flush={flush}
                      run={run}
                      alongside={alongside}
                      map={map}
                      saved={saved}
                      denied={denied}
                      close={close}
                      unsentEdits={unsentEdits}
                    />
                  </Suspense>
                ) : (
                  <SceneCards
                    project={draft}
                    scene={scene}
                    choose={choose}
                    go={(target) => run(() => close(true, target))}
                    change={change}
                    measures={measures}
                    saved={!dirty}
                    guard={guard}
                    apply={apply}
                    assign={(ids) => run(() => assign(ids))}
                    flush={flush}
                  />
                )}
              </div>
            ) : (
              !issue && (
                <div role="status" className="script-cards-load">
                  <Spinner aria-label={t("loading")} />
                  {progress}
                </div>
              )
            )}
          </div>
          {selection && base && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ScriptAssignments
                id={id}
                title={title}
                revision={base.revision}
                account={username}
                selection={selection}
                unsentEdits={unsentEdits}
                close={() => assign(undefined)}
              />
            </Suspense>
          )}
          {leaving && (
            <Popup
              title={t("unsaved")}
              danger
              close={() => confirm(false)}
              button={t("takeReset")}
              submit={() => close(changed)}
            >
              <p>{title}</p>
            </Popup>
          )}
          {recovery && (
            <Popup title={t("pgCopyChanges")} close={() => show(false)} wide>
              <TextArea
                rows={12}
                readOnly
                aria-label={t("changes")}
                value={exportDraft()}
                onFocus={(e) => e.target.select()}
              />
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
