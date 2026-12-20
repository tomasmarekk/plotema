import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner, TextArea } from "@heroui/react"
import { ArrowLeft, Globe2, MapPin, Redo2, Save, Undo2, X } from "lucide-react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Project } from "./model"
import type { Target } from "./navigation"
import { recordTitle, referenceNames, type Details, type SavedReference } from "./referenceModel"
import { ReferenceDetails } from "./ReferenceDetails"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedRevision } from "./ScriptRewrite"
import { Icon, Popup } from "./ui"
import { World } from "./World"
import { ScriptCopyNotice, restoreCopy, type CopyUndo } from "./ScriptCopyNotice"
import type { Receipt } from "./worldCopyModel"
import { WorldContext, type WorldReferences } from "./WorldLinks"
import { readWorld, worldPatch, type WorldPage } from "./scriptAtlasModel"

const ScriptLibrary = lazy(() => import("./ScriptLibrary"))

const Locations = lazy(() => import("./Locations").then((m) => ({ default: m.Locations })))

type View = { initial: "world" | "locations"; targetId?: string; sceneId: string; floorId?: string }
type Departure = { scene?: string; block?: string; choice?: string; view?: View }
type Props = View & {
  fromAssets?: boolean
  id: string
  title: string
  revision: number
  username?: string
  unsentEdits?: UnsentEdits
  saved: (receipt: SavedRevision) => void
  close: (reload: boolean, scene?: string, block?: string, choice?: string) => void
  denied: () => void
}
export type WorldEdit = ReturnType<typeof worldPatch>

function Related({
  id,
  revision,
  target,
  close,
  open,
}: {
  id: string
  revision: number
  target: Target
  close: () => void
  open: (target: Target) => void
}) {
  const t = useT()
  const [data, receive] = useState<SavedReference>()
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    const task = new AbortController()
    call<SavedReference>("referenceRead", { id, revision, ...target }, task.signal).then(
      (value) => {
        if (!task.signal.aborted) receive(value)
      },
      (error) => {
        if (!task.signal.aborted) fail(error)
      },
    )
    return () => task.abort()
  }, [id, revision, target])
  return (
    <Popup
      title={data?.record ? recordTitle(data.record) : t(referenceNames[target.kind])}
      close={close}
      wide
    >
      {error ? (
        <p role="alert">{failure(t, error)}</p>
      ) : !data ? (
        <Spinner aria-label={t("loading")} />
      ) : data.record ? (
        <ReferenceDetails
          details={{ kind: target.kind, record: data.record } as Details}
          context={data.context}
          readOnly
          open={open}
        />
      ) : (
        <p>{t("noResults")}</p>
      )}
    </Popup>
  )
}

export default function ScriptWorld(props: Props) {
  const [view, switchTo] = useState<View & { revision: number }>({
    initial: props.initial,
    targetId: props.targetId,
    floorId: props.floorId,
    sceneId: props.sceneId,
    revision: props.revision,
  })
  return (
    <Editor
      key={view.initial}
      {...props}
      {...view}
      targetId={view.targetId}
      floorId={view.floorId}
      switchTo={(next, revision) => switchTo({ ...next, revision })}
      close={(changed, ...target) => props.close(changed || view.revision !== props.revision, ...target)}
    />
  )
}

function Editor({
  id, title, revision, username, saved, denied, close, unsentEdits,
  initial, targetId, floorId, fromAssets, sceneId, switchTo,
}: Props & { switchTo: (view: View, revision: number) => void }) {
  const atlas = initial === "locations"
  const [selected, choose] = useState(sceneId)
  const [place, showPlace] = useState(targetId ?? "")
  const t = useT()
  const [base, setBase] = useState<Project>()
  const [draft, setDraft] = useState<Project>()
  const [dependencies, index] = useState({
    protected: new Set<string>(),
    references: new Map<string, WorldReferences>(),
  })
  const [before, undoStack] = useState<Project[]>([])
  const [after, redoStack] = useState<Project[]>([])
  const [busy, wait] = useState(false)
  const [error, fail] = useState<unknown>()
  const [leaving, confirm] = useState<Departure>()
  const [related, inspect] = useState<Target>()
  const [jump, select] = useState({ id: targetId ?? "", key: 0 })
  const [recovery, copy] = useState(false)
  const [library, showLibrary] = useState(false)
  const [transfer, remember] = useState<CopyUndo<Project>>()
  const [attempt, retry] = useState(0)
  const [progress, update] = useState("")
  const last = useRef<string | undefined>(undefined)
  const request = useRef<{ draft: Project; requestId: string } | undefined>(undefined)
  const saving = useRef(false)
  const dirty = draft !== base
  const stale = (error as Failure)?.code === "conflict"
  const changed = stale || (!!base && base.revision !== revision)
  const paged = useMemo(() => ({
    ...dependencies,
    dirty,
    scanFailed: (error: unknown) => {
      const code = (error as Failure)?.code
      if (code === "forbidden") denied()
      else if (code === "conflict") fail(error)
    },
  }), [dependencies, dirty, denied])
  async function load(version: number, signal?: AbortSignal) {
    const { project, dependencies } = await readWorld(
      id, title, version, atlas,
      (offset) => {
        signal?.throwIfAborted()
        return call<WorldPage>("scriptWorld", { id, revision: version, offset, ...(atlas && { atlas }) }, signal)
      },
      (text) => { if (!signal?.aborted) update(text) },
    )
    signal?.throwIfAborted()
    index(dependencies)
    setBase(project)
    setDraft(project)
    if (atlas && !targetId && version === revision) {
      showPlace(project.scenes.find((s) => s.id === sceneId)?.locationId ?? "")
    }
    return project
  }
  useEffect(() => {
    const task = new AbortController()
    const { signal } = task
    void load(revision, signal).catch((error) => {
      if (signal.aborted) return
      if ((error as Failure)?.code === "forbidden") denied()
      else fail(error)
    })
    return () => task.abort()
  }, [id, revision, title, atlas, attempt])

  function exportDraft() {
    return JSON.stringify({ id, revision: base!.revision, ...worldPatch(base!, draft!, atlas) }, null, 2)
  }
  useLayoutEffect(() => {
    if (!dirty) return
    if (unsentEdits) unsentEdits.current = exportDraft
    function prevent(e: Event) {
      e.preventDefault()
      if (e.type === "plotema:before-close" && !saving.current) confirm({})
    }
    window.addEventListener("plotema:before-close", prevent)
    window.addEventListener("beforeunload", prevent)
    return () => {
      if (unsentEdits) unsentEdits.current = undefined
      window.removeEventListener("plotema:before-close", prevent)
      window.removeEventListener("beforeunload", prevent)
    }
  }, [dirty, draft, base, unsentEdits])
  function change(next: Project, key?: string) {
    if (!draft || saving.current || draft === next) return
    if (!key || key !== last.current) undoStack([...before.slice(-39), draft])
    last.current = key
    redoStack([])
    setDraft(next)
  }
  function travel(redo: boolean) {
    const list = redo ? after : before
    if (saving.current || !list.length || !draft) return
    last.current = undefined
    if (redo) {
      undoStack([...before, draft])
      redoStack(after.slice(0, -1))
    } else {
      redoStack([...after, draft])
      undoStack(before.slice(0, -1))
    }
    setDraft(list.at(-1))
  }
  async function save() {
    if (!dirty || !base || !draft || stale || saving.current) return
    saving.current = true
    wait(true)
    fail(undefined)
    try {
      if (request.current?.draft !== draft) request.current = { draft, requestId: uid() }
      const edit = worldPatch(base, draft, atlas)
      const receipt = await commitScriptRevision<SavedRevision>("saveScriptWorld", {
        id,
        revision: base.revision,
        requestId: request.current.requestId,
        ...edit,
      })
      const next = {
        ...draft,
        revision: receipt.revision,
        updatedAt: receipt.updatedAt,
        assets: [...(base.assets ?? []), ...edit.assets],
      }
      setDraft(next)
      setBase(next)
      last.current = undefined
      undoStack([])
      redoStack([])
      request.current = undefined
      if (receipt.revision !== base.revision) {
        remember(undefined)
        saved(receipt)
      }
      return next
    } catch (e) {
      if ((e as Failure)?.code === "forbidden") return denied()
      fail(e)
    } finally {
      saving.current = false
      wait(false)
    }
  }
  async function flush(reload = false): Promise<Project> {
    if (!base || !draft || stale || saving.current) throw { code: "conflict" }
    if (dirty) {
      const result = await save()
      if (!result) throw { code: "storage" }
      return result
    }
    if (!reload) return base
    saving.current = true
    wait(true)
    try {
      const latest = await call<{ revision: number }>("scriptPage", { id })
      if (latest.revision === base.revision) return base
      const project = await load(latest.revision)
      remember(undefined)
      last.current = undefined
      undoStack([])
      redoStack([])
      return project
    } catch (e) {
      paged.scanFailed(e)
      throw e
    } finally {
      saving.current = false
      wait(false)
    }
  }
  async function importLibrary() {
    if (busy || saving.current || stale) return
    if (!dirty || await save()) showLibrary(true)
  }
  function displayTransfer(next: Project, focus = "") {
    setDraft(next)
    setBase(next)
    undoStack([])
    redoStack([])
    last.current = undefined
    fail(undefined)
    select((old) => ({ id: focus, key: old.key + 1 }))
    saved({ id, revision: next.revision, updatedAt: next.updatedAt })
  }
  function copied({ project, entryIds, locationIds }: Receipt) {
    showLibrary(false)
    remember({ previous: base!, requestId: uid() })
    // A transfer receipt contains the new library but no scene bodies.
    // Keep the existing map projection and cast across a library import.
    if (atlas) {
      displayTransfer({ ...project, scenes: base!.scenes, characters: base!.characters })
      if (locationIds.length) showPlace(locationIds[0])
      return
    }
    displayTransfer(project, entryIds[0])
    if (!entryIds.length && locationIds.length) {
      inspect({ kind: "location", targetId: locationIds[0] })
    }
  }
  async function undoCopy() {
    if (!transfer || dirty || stale || !base || saving.current) return
    saving.current = true
    wait(true)
    try {
      displayTransfer(await restoreCopy(transfer, base.revision))
      remember(undefined)
    } catch (error) {
      if ((error as Failure)?.code === "forbidden") return denied()
      fail(error)
    } finally {
      wait(false)
      saving.current = false
    }
  }
  function depart(to: Departure, version = base?.revision ?? revision) {
    if (to.view) switchTo(to.view, version)
    else close(changed || version !== revision, to.scene, to.block, to.choice)
  }
  function leave(to: Departure = {}) {
    if (saving.current) return
    if (dirty) confirm(to)
    else depart(to)
  }
  function visit(target: Target, block?: string, choice?: string) {
    inspect(undefined)
    const { kind, targetId } = target
    if (kind === "entry" && !atlas) select({ id: targetId, key: jump.key + 1 })
    else if (kind === "location" && atlas) showPlace(targetId)
    else if (kind === "entry" || kind === "location") {
      leave({ view: { initial: atlas ? "world" : "locations", targetId, sceneId: selected } })
    } else if (kind === "scene") leave({ scene: targetId, block, choice })
    else inspect(target)
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!leaving || !!related || recovery || library}
      onOpenChange={(open) => {
        if (!open) leave()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="script-world" aria-label={t(initial)}>
          <div
            className="script-world-body"
            onKeyDown={(e) => {
              if (
                !(e.ctrlKey || e.metaKey) ||
                e.nativeEvent.isComposing ||
                e.defaultPrevented ||
                (e.target as HTMLElement).closest('[role="dialog"]') !== e.currentTarget.parentElement
              )
                return
              if (e.key.toLowerCase() === "s") {
                e.preventDefault()
                void save()
              } else if (
                e.key.toLowerCase() === "z" &&
                !(e.target as HTMLElement).closest("input,textarea")
              ) {
                e.preventDefault()
                travel(e.shiftKey)
              }
            }}
          >
            <header className="row">
              {fromAssets && (
                <Icon label={t("back") + " · " + t("assets")} disabled={busy} run={() => leave()}>
                  <ArrowLeft />
                </Icon>
              )}
              {atlas ? <MapPin size={16} /> : <Globe2 size={16} />}
              <strong>{t(initial)}</strong>
              <Button
                variant="ghost"
                size="sm"
                isDisabled={busy || !draft || stale}
                onPress={() => leave({ view: { initial: atlas ? "world" : "locations", sceneId: selected } })}
              >
                {atlas ? <Globe2 size={15} /> : <MapPin size={15} />}
                {t(atlas ? "world" : "locations")}
              </Button>
              <span className="ellipsis">{title}</span>
              <span className="spacer" />
              <small role="status">
                {dirty ? t("unsaved") : t("revision") + " " + (base?.revision ?? revision)}
              </small>
              <Icon label={t("undo")} disabled={busy || !before.length} run={() => travel(false)}>
                <Undo2 />
              </Icon>
              <Icon label={t("redo")} disabled={busy || !after.length} run={() => travel(true)}>
                <Redo2 />
              </Icon>
              <Button size="sm" isDisabled={busy || !dirty || stale} onPress={() => void save()}>
                {busy ? <Spinner size="sm" /> : <Save />}
                {t("save")}
              </Button>
              {!fromAssets && (
                <Icon label={t("close")} disabled={busy} run={() => leave()}>
                  <X />
                </Icon>
              )}
            </header>
            {transfer && base?.revision === transfer.previous.revision + 1 && (
              <ScriptCopyNotice world disabled={busy || dirty || stale} undo={undoCopy} close={() => remember(undefined)} />
            )}
            {!!error && (
              <div className="row wrap" role="alert">
                {stale ? t("gpStale") : failure(t, error)}
                {dirty && (
                  <Button variant="secondary" size="sm" onPress={() => copy(true)}>
                    {t("pgCopyChanges")}
                  </Button>
                )}
                {stale ? (
                  <Button size="sm" variant="secondary" onPress={() => leave()}>
                    {t("latest")}
                  </Button>
                ) : (
                  !base && (
                    <Button
                      size="sm"
                      variant="secondary"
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
            {draft ? (
              <div className="script-world-content" inert={busy}>
                <WorldContext.Provider
                  value={{
                    project: draft,
                    change,
                    library: importLibrary,
                    open: (kind, targetId, block, choice) => visit({ kind, targetId }, block, choice),
                    paged,
                  }}
                >
                  {atlas ? (
                    <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                      <Locations
                        project={draft}
                        change={change}
                        flush={flush}
                        selected={place}
                        jump={targetId && floorId !== undefined ? {
                          kind: "location",
                          id: targetId,
                          field: floorId ? "floorName" : "mapId",
                          parentId: floorId || undefined,
                        } : undefined}
                        select={showPlace}
                        sceneId={selected}
                        choose={choose}
                        go={(scene) => leave({ scene })}
                      />
                    </Suspense>
                  ) : (
                    <World
                      key={jump.key}
                      initial={jump.id}
                      remember={(id) => select((old) => ({ ...old, id }))}
                    />
                  )}
                </WorldContext.Provider>
              </div>
            ) : (
              !error && (
                <div className="script-world-wait">
                  <Spinner aria-label={t("loading")} />
                  {progress}
                </div>
              )
            )}
            {leaving && (
              <Popup
                title={t("unsaved")}
                danger
                close={() => confirm(undefined)}
                button={t("takeReset")}
                leading={(leaving.scene || leaving.view) && !stale && (
                  <Button
                    type="button"
                    onPress={async () => {
                      confirm(undefined)
                      const result = await save()
                      if (result) depart(leaving, result.revision)
                    }}
                  >
                    <Save />
                    {t("save")}
                  </Button>
                )}
                submit={() => depart(leaving)}
              >
                <p>{title}</p>
              </Popup>
            )}
            {recovery && (
              <Popup title={t("pgCopyChanges")} close={() => copy(false)} wide>
                <TextArea
                  rows={12}
                  readOnly
                  aria-label={t("changes")}
                  value={exportDraft()}
                  onFocus={(e) => e.target.select()}
                />
              </Popup>
            )}
            {library && base && (
              <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                <ScriptLibrary kind="world" project={base} username={username} done={copied} close={() => showLibrary(false)} />
              </Suspense>
            )}
            {related && draft && (
              <Related
                key={related.kind + related.targetId}
                id={id}
                revision={draft.revision}
                target={related}
                open={visit}
                close={() => inspect(undefined)}
              />
            )}
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
