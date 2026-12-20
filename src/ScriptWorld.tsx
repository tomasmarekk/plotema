import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner, TextArea } from "@heroui/react"
import { Globe2, Redo2, Save, Undo2, X } from "lucide-react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Asset, type Project, type World as Catalog } from "./model"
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
import type { Target as LinkTarget } from "./worldModel"

const ScriptLibrary = lazy(() => import("./ScriptLibrary"))

type Page = {
  id: string
  revision: number
  total: number
  offset: number
  rows: LinkTarget[]
  catalog?: {
    world: Catalog
    targets: LinkTarget[]
    assets: Asset[]
    protected: string[]
    references: Record<string, WorldReferences>
    updatedAt: number
  }
}
type Props = {
  id: string
  title: string
  revision: number
  username?: string
  unsentEdits?: UnsentEdits
  saved: (receipt: SavedRevision) => void
  close: (reload: boolean, scene?: string, block?: string, choice?: string) => void
  denied: () => void
}
export type WorldEdit = Catalog & { removeTemplates: string[]; removeEntries: string[]; assets: Asset[] }

function delta<T extends { id: string }>(original: T[], next: T[]) {
  const prior = new Map(original.map((item) => [item.id, item]))
  const changed = next.filter((item) => {
    const before = prior.get(item.id)
    prior.delete(item.id)
    return before !== item
  })
  return { changed, removed: [...prior.keys()] }
}

function patch(base: Project, next: Project): WorldEdit {
  const templates = delta(base.world!.templates, next.world!.templates)
  const entries = delta(base.world!.entries, next.world!.entries)
  const used = new Set(entries.changed.flatMap((e) => e.assetIds))
  const existing = new Set(base.assets?.map((asset) => asset.id))
  const assets = (next.assets ?? []).filter((asset) => !existing.has(asset.id) && used.has(asset.id))
  return {
    entries: entries.changed,
    templates: templates.changed,
    removeEntries: entries.removed,
    removeTemplates: templates.removed,
    assets,
  }
}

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

export default function ScriptWorld({ id, title, revision, username, saved, denied, close, unsentEdits }: Props) {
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
  const [leaving, confirm] = useState<{ scene?: string; block?: string; choice?: string }>()
  const [related, inspect] = useState<Target>()
  const [jump, select] = useState({ id: "", key: 0 })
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
  useEffect(() => {
    const task = new AbortController()
    const { signal } = task
    async function read() {
      const scenes: LinkTarget[] = []
      let first: Page["catalog"]
      let total: number | undefined
      do {
        const part = await call<Page>("scriptWorld", { id, revision, offset: scenes.length }, signal)
        if (signal.aborted) return
        total ??= part.total
        if (!scenes.length) first = part.catalog
        if (
          !first ||
          part.id !== id ||
          part.revision !== revision ||
          part.offset !== scenes.length ||
          part.total !== total ||
          !Number.isSafeInteger(total) ||
          scenes.length + part.rows.length > total ||
          (!part.rows.length && total !== 0)
        )
          throw { code: "invalid" }
        scenes.push(...part.rows)
        update(scenes.length + " / " + total)
      } while (scenes.length < total)
      const loaded = {
        id,
        title,
        revision,
        paged: true,
        updatedAt: first.updatedAt,
        world: first.world,
        assets: first.assets,
        scenes: [],
        characters: [],
        worldCatalog: [...first.targets, ...scenes],
      }
      index({
        protected: new Set(first.protected),
        references: new Map(Object.entries(first.references)),
      })
      setBase(loaded)
      setDraft(loaded)
    }
    void read().catch((error) => {
      if (signal.aborted) return
      if ((error as Failure)?.code === "forbidden") denied()
      else fail(error)
    })
    return () => task.abort()
  }, [id, revision, title, attempt])

  function exportDraft() {
    return JSON.stringify({ id, revision: base!.revision, ...patch(base!, draft!) }, null, 2)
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
      const edit = patch(base, draft)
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
      return true
    } catch (e) {
      if ((e as Failure)?.code === "forbidden") return denied()
      fail(e)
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
  function leave(scene?: string, block?: string, choice?: string) {
    if (saving.current) return
    if (dirty) confirm({ scene, block, choice })
    else close(changed, scene, block, choice)
  }
  function visit(target: Target, block?: string, choice?: string) {
    inspect(undefined)
    if (target.kind === "entry") select({ id: target.targetId, key: jump.key + 1 })
    else if (target.kind === "scene") leave(target.targetId, block, choice)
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
        <Modal.Dialog className="script-world" aria-label={t("world")}>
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
              <Globe2 size={16} />
              <strong>{t("world")}</strong>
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
              <Icon label={t("close")} disabled={busy} run={() => leave()}>
                <X />
              </Icon>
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
                  <World
                    key={jump.key}
                    initial={jump.id}
                    remember={(id) => select((old) => ({ ...old, id }))}
                  />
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
                leading={leaving.scene && !stale && (
                  <Button
                    type="button"
                    onPress={async () => {
                      confirm(undefined)
                      if (await save()) close(true, leaving.scene, leaving.block, leaving.choice)
                    }}
                  >
                    <Save />
                    {t("save")}
                  </Button>
                )}
                submit={() => close(changed, leaving.scene, leaving.block, leaving.choice)}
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
