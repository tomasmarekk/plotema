import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { ArrowLeft, FileCheck2, Images, Link2, Pencil, Replace, Redo2, Trash2, Undo2, Unlink, Upload, X } from "lucide-react"
import { call, commitScriptRevision } from "./api"
import { prepareScriptAssets } from "./media"
import { uid } from "./model"
import { failure, useT } from "./i18n"
import { AssetOutside, AssetPreview, AssetResults, KindFilter, MediaUpload, UsageRow, assetFilters, type ListedAsset } from "./AssetBrowser"
import { mediaSize, refKey, usageOffset, type AssetFilter, type AssetLocation, type MediaUse, type UsagePage } from "./assetIndex"
import { AssetLinks } from "./AssetLinks"
import type { LinkMode, SavedLinks } from "./PagedLinks"
import MediaCheck from "./MediaCheck"
import { Pager } from "./ScriptRoster"
import { Field, Icon, Popup } from "./ui"
import { WorldSearch } from "./WorldLinks"
import "./assets.css"
import "./assetLinks.css"
import "./script-assets.css"

type Pin = { id: string; revision: number }
type Props = Pin & {
  position: AssetLocation
  title: string
  saved: (revision: number) => void
  unsentEdits?: import("./sceneDraft").UnsentEdits
  close: () => void
  navigate: (usage: MediaUse) => void
}
type Selection = { query: string; offset: number }
type Request = Pin & Selection & { assetId?: string; filter?: AssetFilter; locateId?: string }
type Page<T> = { offset?: number; rows: T[]; matches: number; total: number; pageSize: number; description?: string }
const start = { query: "", offset: 0 }
const searchTerm = (s: string) => Array.from(s).slice(0, 192).join("")

// Keep search controls mounted. An old reply must never supply navigation
// targets for another asset, query, page or revision.
function usePage<T>(
  { id, revision, query, offset, filter, assetId, locateId }: Request,
  enabled = true,
): { page?: Page<T>; error?: unknown } {
  const key = JSON.stringify([id, revision, query, offset, filter, assetId, locateId])
  const [result, receive] = useState<{ key: string; page?: Page<T>; error?: unknown }>()
  useEffect(() => {
    if (!enabled) return
    let live = true
    const timer = window.setTimeout(() => {
      call<Page<T>>("scriptAssets", { id, revision, query, offset, filter, assetId, locateId })
        .then((page) => { if (live) receive({ key, page }) })
        .catch((error) => { if (live) receive({ key, error }) })
    }, query && !offset && !locateId ? 160 : 0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [enabled, key, id, revision, query, offset, filter, assetId, locateId])
  return enabled && result?.key === key ? result : {}
}

function Usage({
  id, revision, asset, selection, select, navigate, links,
}: Pin & Pick<Props, "navigate"> & {
  asset: ListedAsset
  selection: UsagePage
  select: (next: UsagePage) => void
  links: (mode: LinkMode) => void
}) {
  const t = useT()
  const { page: result, error } = usePage<MediaUse>({ id, revision, ...selection })
  const offset = result ? usageOffset(selection.offset, result.matches, result.pageSize) : selection.offset
  const page = offset === selection.offset ? result : undefined
  useLayoutEffect(() => {
    if (offset !== selection.offset) select({ ...selection, offset })
  }, [selection, offset, select])
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [page])
  return (
    <aside className="media-info">
      <div className="ar-actions">
        <Button size="sm" variant="secondary" onPress={() => links("attach")}>
          <Link2 />{t("arAttach")}
        </Button>
        {asset.usage > 0 && (
          <>
            <Button size="sm" variant="secondary" onPress={() => links("replace")}>
              <Replace />{t("arReplace")}
            </Button>
            <Button size="sm" variant="secondary" onPress={() => links("detach")}>
              <Unlink />{t("arDetach")}
            </Button>
          </>
        )}
      </div>
      <h2>{t("usage")} · {asset.usage}</h2>
      {(asset.usage > 1 || selection.query) && (
        <WorldSearch label={t("arFind")} value={selection.query}
          update={(s) => select({ assetId: asset.id, query: searchTerm(s), offset: 0 })} />
      )}
      <div className="pg-media-uses" ref={list}>
        {error ? <p role="alert">{failure(t, error)}</p> : !page ? <Spinner size="sm" aria-label={t("loading")} /> :
          page.rows.length ? page.rows.map((row) => (
            <UsageRow
              key={refKey(row.ref)}
              row={row}
              open={["scene", "cue", "character", "panel", "location", "entry"].includes(row.ref.kind) ||
                (row.ref.kind === "floor" && row.context) ? () => navigate(row) : undefined}
            />
          )) : <small>{t(selection.query ? "noResults" : "varUnused")}</small>}
      </div>
      {page && (page.matches > page.pageSize || !!selection.query) && (
        <Pager roster step={page.pageSize} count={page.matches} offset={selection.offset}
          move={(offset) => select({ ...selection, offset })} />
      )}
      {page?.description && <p className="pg-media-description" dir="auto">{page.description}</p>}
      <div className="pg-media-hash"><small>SHA-256</small><code>{asset.hash}</code></div>
    </aside>
  )
}

type CatalogSelection = Selection & { filter: AssetFilter }
type Position = { selection: CatalogSelection; focus: string }
type FileEdit = { added: boolean; name: string; count: number; revision: number }
type FileChange = FileEdit & { before: Position; after: Position; redo: boolean }
type FileDialog = { kind: "add" } | { kind: "remove"; asset: ListedAsset; requestId: string }

function AddFiles({ id, revision, close, finish }: Pin & {
  close: () => void
  finish: (after: Position, change?: FileEdit) => void
}) {
  type Batch = Awaited<ReturnType<typeof prepareScriptAssets>>
  const ready = useRef<{ files: File[]; batch: Batch; requestId: string } | undefined>(undefined)
  return (
    <MediaUpload close={close} submit={async (files, report) => {
      // A retry after a lost response must reuse the exact same generated IDs.
      if (ready.current?.files !== files) {
        ready.current = { files, batch: await prepareScriptAssets(id, revision, files, report), requestId: uid() }
      }
      const { batch: { assets, focus, offset }, requestId } = ready.current
      const after: Position = { selection: { query: "", filter: "all", offset }, focus }
      if (assets.length) {
        const receipt = await commitScriptRevision<{ revision: number }>("addScriptAssets", {
          id, revision, assets, requestId,
        })
        finish(after, { added: true, name: assets[0].name, count: assets.length, revision: receipt.revision })
      } else finish(after)
    }} />
  )
}

type LinkChange = SavedLinks & { source: ListedAsset; redo: boolean }
type Details = { name: string; description: string }
type Change = { asset: ListedAsset; before: Details; redo: boolean }
type Draft = Pick<Props, "unsentEdits"> & Pin & {
  asset: ListedAsset
  reverse?: Change
  cancel: () => void
  saved: (change: Change, revision: number) => void
}

function EditAsset({ id, revision, asset, reverse, cancel, saved, unsentEdits }: Draft) {
  const t = useT()
  const [base, receive] = useState<Details>()
  const [draft, set] = useState<Details>()
  const [error, fail] = useState<unknown>()
  const [dropping, ask] = useState(false)
  const [busy, wait] = useState(false)
  const [requestId, identify] = useState(uid)
  const assetId = asset.id
  useEffect(() => {
    let live = true
    call<Details>("scriptAsset", { id, revision, assetId })
      .then((data) => {
        if (!live) return
        receive(data)
        set(reverse?.before ?? data)
      })
      .catch((e) => { if (live) fail(e) })
    return () => { live = false }
  }, [id, revision, assetId, reverse])
  const dirty = draft && base && (draft.name !== base.name || draft.description !== base.description)
  useLayoutEffect(() => {
    if (!unsentEdits || !dirty || reverse) return
    const previous = unsentEdits.current
    unsentEdits.current = () => {
      const prior = previous?.()
      return JSON.stringify({
        ...(prior ? { scene: JSON.parse(prior) } : {}),
        asset: { id, revision, assetId, ...draft },
      }, null, 2)
    }
    return () => { unsentEdits.current = previous }
  }, [id, revision, assetId, dirty, draft, reverse, unsentEdits])

  function update(patch: Partial<Details>) {
    if (!busy && draft) {
      identify(uid())
      set({ ...draft, ...patch })
    }
  }
  async function submit() {
    if (!draft || !base || !dirty || busy) return
    const after = { ...draft, name: reverse || draft.name === base.name ? draft.name : draft.name.trim() }
    if (after.name === base.name && after.description === base.description) return cancel()
    wait(true)
    try {
      const receipt = await commitScriptRevision<{ revision: number }>("saveScriptAsset", {
        id, revision, assetId, requestId, ...after,
      })
      saved({ asset: { ...asset, name: after.name }, before: base, redo: reverse ? !reverse.redo : false }, receipt.revision)
    } finally {
      wait(false)
    }
  }
  const action = reverse && t(reverse.redo ? "redo" : "undo")
  return (
    <Popup title={action ?? t("details")} button={action}
      close={() => {
        if (dropping || busy) return
        if (dirty && !reverse) ask(true)
        else cancel()
      }}
      disabled={!dirty || !draft?.name.trim()} submit={submit}>
      {error ? <p role="alert">{failure(t, error)}</p> : !draft ? <Spinner aria-label={t("loading")} /> :
        reverse ? (
          <>
            <strong dir="auto">{draft.name}</strong>
            <p className="pg-media-note" dir="auto">{draft.description}</p>
          </>
        ) : (
          <>
            <Field label={t("name")} focus value={draft.name} change={(name) => update({ name })} />
            <Field label={t("description")} multi value={draft.description} change={(description) => update({ description })} />
          </>
        )}
      {dropping && (
        <Popup title={t("unsaved")} danger button={t("recDrop")} close={() => ask(false)} submit={cancel}>
          <strong dir="auto">{draft?.name || asset.name}</strong>
        </Popup>
      )}
    </Popup>
  )
}

export default function ScriptAssets({ position, id, title, revision, close, navigate, saved, unsentEdits }: Props) {
  const t = useT()
  const [resume] = useState(() => position.current)
  const [request, select] = useState<CatalogSelection & { locateId?: string }>(() => ({
    filter: resume?.filter ?? "all",
    query: searchTerm(resume?.query ?? ""),
    offset: 0,
    locateId: resume?.focus || undefined,
  }))
  const [active, pick] = useState(resume?.focus ?? "")
  const [usage, setUsage] = useState<UsagePage | undefined>(() => {
    const saved = resume?.usage
    if (!saved) return
    const query = searchTerm(saved.query)
    return { ...saved, query, offset: query === saved.query ? saved.offset : 0 }
  })
  const [detail, showDetail] = useState(!!resume?.detail)
  const workbench = useRef<HTMLElement>(null)
  const moveFocus = useRef(false)
  const reveal = useRef("")
  function switchPane(open: boolean) {
    moveFocus.current = true
    showDetail(open)
  }
  useLayoutEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    const root = workbench.current
    if (!root || !window.matchMedia("(max-width: 640px)").matches) return
    const target = detail ? root.querySelector(".pg-media-back") :
      root.querySelector('.ar-file[aria-pressed="true"]') ?? root.querySelector(".media-index input")
    if (target instanceof HTMLElement) target.focus()
  })
  const [checking, check] = useState(false)
  const [editing, edit] = useState<"details" | "reverse">()
  const [last, remember] = useState<Change>()
  const [linkMode, links] = useState<LinkMode>()
  const [linkChange, mark] = useState<LinkChange>()
  const [undoing, confirm] = useState(false)
  const [files, fileDialog] = useState<FileDialog>()
  const [fileChange, trackFiles] = useState<FileChange>()
  const undoId = useRef("")
  const nested = !!files || checking || !!editing || !!linkMode || undoing
  const { page, error } = usePage<ListedAsset>({ id, revision, ...request })
  // Page controls and undo snapshots use the resolved offset, never the
  // original lookup. Paging or changing a filter ends the lookup.
  const selection = { query: request.query, filter: request.filter, offset: page?.offset ?? request.offset }
  useLayoutEffect(() => {
    if (page && active) {
      workbench.current?.querySelector('.ar-file[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" })
    }
  }, [page, active])
  // A rename can remove the selected item from the current search. Keep
  // its detail and undo action until the author changes the selection.
  const retained = last?.asset.id === active ? last.asset :
    linkChange?.source.id === active ? linkChange.source : undefined
  const listed = page?.rows.find((a) => a.id === active)
  // An edit can leave the inspector open outside the filter. Resolve that
  // file at the current revision without adding it to the filtered results.
  const lookup = !!(page && !listed && !retained && resume?.outsideFilter && active &&
    active === request.locateId && active === resume.focus)
  const outside = usePage<ListedAsset>({ id, revision, ...start, locateId: active }, lookup)
  const resolving = lookup && !outside.page
  const inspected = outside.page?.rows.find((row) => row.id === active)
  const asset = listed ?? retained ?? inspected ?? (resolving ? undefined : page?.rows[0])
  const hidden = page && !listed && (retained ?? inspected)
  const filtered = !!selection.query || selection.filter !== "all"
  const current = usage && usage.assetId === asset?.id ? usage : undefined
  const uses = current ?? (asset?.matchedUse && asset.usage > 1
    ? { assetId: asset.id, query: request.query, offset: 0 }
    : undefined)
  useLayoutEffect(() => {
    // Closing immediately after a save can precede the refreshed catalog.
    if ((!page && !retained) || resolving) return
    position.current = {
      focus: asset?.id ?? "", detail: detail && !!asset, query: request.query, filter: request.filter,
      outsideFilter: !!asset && !page?.rows.some((row) => row.id === asset.id),
      usage: uses,
    }
    if (!asset && detail) showDetail(false)
    if (usage && !current) setUsage(undefined)
  }, [page, resolving, retained, asset, detail, position, request, usage, current, uses])
  const undo = linkChange?.source.id === asset?.id ? linkChange : undefined
  function commitLinks(change: SavedLinks, source: ListedAsset, redo = false) {
    // All changes are scoped to this source. Keep its inspector available
    // even if the last use matching the current search has just gone away.
    const delta = change.mode === "attach" ? change.count : -change.count
    const usage = source.usage + (redo ? -delta : delta)
    mark({ ...change, source: { ...source, usage }, redo })
    remember(undefined)
    trackFiles(undefined)
    links(undefined)
    confirm(false)
    pick(source.id)
    saved(change.revision)
  }
  function locate(position: Position) {
    select(position.selection)
    pick(position.focus)
    showDetail(false)
  }
  function commitFiles(change: FileChange) {
    trackFiles(change)
    remember(undefined)
    mark(undefined)
    confirm(false)
    fileDialog(undefined)
    locate(change.redo ? change.before : change.after)
    saved(change.revision)
  }
  async function removeFile(asset: ListedAsset, requestId: string) {
    const receipt = await commitScriptRevision<{ revision: number }>("removeScriptAsset", {
      id, revision, assetId: asset.id, expected: asset.usage, requestId,
    })
    // Keep the search and page. Move back one page only when the final
    // matching entry on the last page disappears.
    const rows = page?.rows ?? []
    const index = rows.findIndex((a) => a.id === asset.id)
    const offset = page && index === 0 && rows.length === 1
      ? Math.max(0, selection.offset - page.pageSize) : selection.offset
    const neighbor = rows[index + 1] ?? rows[index - 1]
    commitFiles({
      added: false, name: asset.name, count: 1, revision: receipt.revision, redo: false,
      before: { selection, focus: asset.id },
      after: { selection: { ...selection, offset }, focus: neighbor?.id ?? "" },
    })
  }
  async function reverse(change: LinkChange | FileChange) {
    // The pair of snapshots differs only in this reviewed edit. A write
    // from anyone else invalidates the revision guard and prevents undo.
    const result = await commitScriptRevision<{ revision: number }>("restoreScriptRevision", {
      id, revision: change.revision, fromRevision: change.revision - 1, requestId: undoId.current,
    })
    if (result.revision !== change.revision + 1) throw { code: "conflict" }
    if ("added" in change) return commitFiles({ ...change, revision: result.revision, redo: !change.redo })
    commitLinks({ ...change, revision: result.revision }, change.source, !change.redo)
  }
  const update = (patch: Partial<typeof selection>) => {
    reveal.current = ""
    select({ ...selection, offset: 0, ...patch })
    pick("")
    setUsage(undefined)
    showDetail(false)
  }
  return (
    <Modal.Backdrop isOpen isDismissable={false} isKeyboardDismissDisabled={nested}
      onOpenChange={(v) => { if (!v && !nested) close() }}>
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="pg-media-dialog" aria-label={t("assets")}>
          <header className="pg-media-bar row">
            <Images size={17} />
            <strong>{t("assets")}</strong>
            <span className="ellipsis">{title}</span>
            <small>{t("revision")} {revision}</small>
            <div className="spacer" />
            {fileChange && (
              <Icon label={t(fileChange.redo ? "redo" : "undo")} run={() => { undoId.current = uid(); confirm(true) }}>
                {fileChange.redo ? <Redo2 /> : <Undo2 />}
              </Icon>
            )}
            <Button size="sm" variant="primary" aria-label={t("addAsset")} onPress={() => fileDialog({ kind: "add" })}>
              <Upload size={15} /><span>{t("addAsset")}</span>
            </Button>
            <Button size="sm" variant="secondary" aria-label={t("mcCheck")} onPress={() => check(true)}>
              <FileCheck2 size={15} /><span>{t("mcCheck")}</span>
            </Button>
            <Icon label={t("close")} run={close}><X /></Icon>
          </header>
          <section ref={workbench} className="media-workbench" data-detail={detail && !!asset}>
            <aside className="media-index">
              <div className="asset-list">
                <WorldSearch label={t("arSearch")} value={selection.query} update={(s) => update({ query: searchTerm(s) })} />
                <div className="row ar-filter">
                  <KindFilter items={assetFilters} value={selection.filter}
                    set={(filter) => update({ filter })} label={t("arFilter")} />
                  <small>{page && page.matches + " / " + page.total}</small>
                </div>
                {hidden && (
                  <AssetOutside name={hidden.name} reveal={() => {
                    reveal.current = hidden.id
                    select({ ...start, filter: "all", locateId: hidden.id })
                  }} />
                )}
                <div className="ar-list" key={JSON.stringify(selection)}>
                  {error ? <p role="alert">{failure(t, error)}</p> : !page ? <Spinner size="sm" aria-label={t("loading")} /> :
                    page.matches ? (
                      <AssetResults paged reveal={reveal} matches={page.rows} selected={asset?.id} select={(a) => {
                        pick(a.id)
                        switchPane(true)
                      }} />
                    ) : (
                      <div className="ar-none">
                        <small>{t(filtered ? "noResults" : "fileTypes")}</small>
                        {!hidden && filtered && (
                          <Button size="sm" variant="tertiary" onPress={() => update({ ...start, filter: "all" })}>
                            {t("ctClear")}
                          </Button>
                        )}
                      </div>
                    )}
                </div>
                {page && page.matches > page.pageSize && (
                  <Pager roster step={page.pageSize} offset={selection.offset} count={page.matches}
                    move={(offset) => update({ offset })} />
                )}
              </div>
            </aside>
            {asset ? (
              <>
                <div className="media-stage">
                  <div className="row">
                    <Button className="pg-media-back" size="sm" variant="ghost" onPress={() => switchPane(false)}>
                      <ArrowLeft />{t("back")}
                    </Button>
                    <strong className="ellipsis" dir="auto" title={asset.name}>{asset.name}</strong>
                    <Icon label={t("edit") + " · " + asset.name} run={() => edit("details")}><Pencil /></Icon>
                    <Icon label={t("delete") + " · " + asset.name}
                      run={() => fileDialog({ kind: "remove", asset, requestId: uid() })}><Trash2 /></Icon>
                    {undo && (
                      <Icon label={t(undo.redo ? "redo" : "undo")} run={() => { undoId.current = uid(); confirm(true) }}>
                        {undo.redo ? <Redo2 /> : <Undo2 />}
                      </Icon>
                    )}
                    {last && last.asset.id === asset.id && (
                      <Icon label={t(last.redo ? "redo" : "undo")} run={() => edit("reverse")}>
                        {last.redo ? <Redo2 /> : <Undo2 />}
                      </Icon>
                    )}
                    <span className="spacer" />
                    <small>{asset.mime} · {mediaSize(asset.bytes)}</small>
                  </div>
                  <div className="media-preview"><AssetPreview asset={asset} /></div>
                </div>
                <Usage id={id} revision={revision} key={asset.id + "/" + revision} asset={asset} navigate={navigate} links={links}
                  select={setUsage} selection={uses ?? { assetId: asset.id, ...start }} />
              </>
            ) : resolving ? (
              <div className="media-empty">
                {outside.error ? <p role="alert">{failure(t, outside.error)}</p> : <Spinner aria-label={t("loading")} />}
              </div>
            ) : <div className="media-empty"><Images size={32} /><strong>{t("assets")}</strong></div>}
          </section>
          {files?.kind === "add" && (
            <AddFiles id={id} revision={revision} close={() => fileDialog(undefined)}
              finish={(after, change) => {
                if (!change) return locate(after)
                const before = { selection, focus: asset?.id ?? "" }
                commitFiles({ ...change, before, after, redo: false })
              }} />
          )}
          {files?.kind === "remove" && (
            <Popup title={t("delete")} button={t("delete")} danger close={() => fileDialog(undefined)}
              submit={() => removeFile(files.asset, files.requestId)}>
              <strong className="pg-media-note" dir="auto">{files.asset.name}</strong>
              <p>{t("usage")} · {files.asset.usage}</p>
              <p>{t("removeReference")}</p>
            </Popup>
          )}
          {undoing && fileChange && (
            <Popup title={t(fileChange.redo ? "redo" : "undo")} button={t(fileChange.redo ? "redo" : "undo")}
              close={() => confirm(false)} submit={() => reverse(fileChange)}>
              <strong>{t(fileChange.added ? "addAsset" : "delete")} · {fileChange.count}</strong>
              <p className="pg-media-note" dir="auto">{fileChange.name}{fileChange.count > 1 && " …"}</p>
            </Popup>
          )}
          {editing && asset && (
            <EditAsset id={id} revision={revision} asset={asset} unsentEdits={unsentEdits}
              reverse={editing === "reverse" ? last : undefined} cancel={() => edit(undefined)}
              saved={(change, next) => {
                remember(change)
                trackFiles(undefined)
                mark(undefined)
                pick(change.asset.id)
                edit(undefined)
                saved(next)
              }} />
          )}
          {linkMode && asset && (
            <AssetLinks asset={asset} mode={linkMode} close={() => links(undefined)}
              paged={{ id, revision, finish: (changes) => commitLinks(changes, asset) }} />
          )}
          {undoing && undo && (
            <Popup title={t(undo.redo ? "redo" : "undo")} button={t(undo.redo ? "redo" : "undo")}
              close={() => confirm(false)} submit={() => reverse(undo)}>
              <strong>{t(undo.mode === "detach" ? "arDetach" : undo.mode === "replace" ? "arReplace" : "arAttach")} · {undo.count}</strong>
              <p className="pg-media-note">
                <bdi>{undo.source.name}</bdi>
                {undo.mode === "replace" && <> → <bdi>{undo.target.name}</bdi></>}
              </p>
            </Popup>
          )}
          {checking && <MediaCheck id={id} revision={revision} close={() => check(false)} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
