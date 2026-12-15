import { useMemo, useRef, useState, type ReactNode } from "react"
import { Button, Input, Label, ListBox, Modal, Select, Spinner, TextField } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Bookmark as Ribbon,
  BookmarkMinus,
  ChevronDown,
  Columns2,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe2,
  Inbox,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Unlink,
  X,
} from "lucide-react"
import { failure, useT } from "./i18n"
import { uid } from "./model"
import type { Bookmark, BookmarkFolder, BookmarksData, Destination, Target } from "./navigation"
import { Field, Icon, Menu, Popup } from "./ui"
import { Windowed } from "./Windowed"
import {
  allFolders,
  bookmarkFor,
  bookmarkIndex,
  bookmarkLimit,
  bookmarkProblem,
  exceedsLimit,
  filterBookmarks,
  folderLimit,
  folderProblem,
  nudge,
  putBookmark,
  putFolder,
  refreshDraft,
  removeFolder,
  unavailable,
} from "./bookmarkModel"
import "./bookmarks.css"

type Props = {
  data: BookmarksData
  save: (next: BookmarksData) => Promise<BookmarksData>
  reload: () => Promise<BookmarksData>
  close: () => void
  open: (target: Target) => void
  alongside: (target: Destination) => void
  resolve: (target: Target) => Destination | undefined
  add?: Target
  shared: boolean
}

type Form =
  | { kind: "edit"; target: Target }
  | { kind: "folder"; folder?: BookmarkFolder }
  | { kind: "removeFolder"; folder: BookmarkFolder }
  | { kind: "remove"; item: Bookmark }

type Controls = {
  data: BookmarksData
  close: () => void
  save: (next: BookmarksData, folderId: string, itemId?: string) => Promise<void>
  locked: boolean
  notice: ReactNode
  reviewed: boolean
}

function Privacy({ shared }: { shared: boolean }) {
  const t = useT()
  return (
    <small className="bm-privacy">
      {shared ? <Globe2 /> : <Lock />}
      {t(shared ? "bmShared" : "bmPrivate")}
    </small>
  )
}

function FolderPicker({
  folders,
  value,
  choose,
  browse = false,
}: {
  folders: BookmarkFolder[]
  value: string
  choose: (v: string) => void
  browse?: boolean
}) {
  const t = useT()
  const rows = [
    ...(browse ? [{ id: allFolders, name: t("bmAll") }] : []),
    { id: "", name: t("bmLoose") },
    ...(browse ? [{ id: unavailable, name: t("bmMissing") }] : []),
    ...folders,
  ]
  const label = t(browse ? "bmFolders" : "bmMoveTo")
  const selection = rows.find((r) => r.id === value)
  return (
    <Select
      className="bm-select"
      fullWidth
      aria-label={browse ? label : undefined}
      value={selection ? value || "$root" : null}
      isInvalid={!selection}
      onChange={(v) => {
        if (v !== null) choose(v === "$root" ? "" : String(v))
      }}
    >
      {!browse && <Label>{label}</Label>}
      <Select.Trigger>
        <Select.Value>
          {() => (
            <span className="ellipsis" title={selection?.name}>
              {selection?.name ?? t("bmFolderGone")}
            </span>
          )}
        </Select.Value>
        <Select.Indicator>
          <ChevronDown size={15} />
        </Select.Indicator>
      </Select.Trigger>
      <Select.Popover className="bm-options">
        <ListBox>
          {rows.map((row) => (
            <ListBox.Item key={row.id} id={row.id || "$root"} textValue={row.name}>
              {row.id === allFolders ? (
                <Ribbon />
              ) : row.id === unavailable ? (
                <Unlink />
              ) : row.id ? (
                <Folder />
              ) : (
                <Inbox />
              )}
              <span>{row.name}</span>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  )
}

function EditBookmark({
  data,
  close,
  save,
  locked,
  notice,
  reviewed,
  target,
  destination,
  shared,
}: Controls & { target: Target; destination?: Destination; shared: boolean }) {
  const t = useT()
  const current = bookmarkFor(data.items, target)
  const [original] = useState(current)
  const [prior, remember] = useState(current)
  const [draft, set] = useState<Bookmark>(
    () =>
      current ?? {
        id: uid(),
        kind: target.kind,
        targetId: target.targetId,
        folderId: "",
        label: "",
        note: "",
      },
  )
  const [folder, create] = useState<BookmarkFolder>()
  const gone = original && original.id !== current?.id
  if (current !== prior && reviewed && !gone) {
    remember(current)
    set(refreshDraft(draft, prior, current))
  }
  // After reloading, keep the user's draft visible beside any newer saved text.
  // Concurrent additions to the same target must keep the existing bookmark ID.
  const item = { ...draft, id: current?.id ?? draft.id, folderId: folder?.id ?? draft.folderId }
  const problem = gone
    ? "bmGone"
    : !destination && !current
      ? "bmMissingHint"
      : (folder && folderProblem(data.folders, folder)) ||
        bookmarkProblem(data, folder ? { ...item, folderId: "" } : item)
  const heading = destination?.title || current?.label || target.targetId
  return (
    <Popup
      title={t(current || original ? "bookmarkEdit" : "bookmarkAdd")}
      close={close}
      disabled={locked || !!problem}
      submit={async () => {
        if (problem || locked) return
        const base = folder ? putFolder(data, folder) : data
        await save(putBookmark(base, item), item.folderId, item.id)
      }}
    >
      <div className="bm-form">
        <div className="bm-target" data-missing={!destination}>
          {destination ? <Ribbon /> : <Unlink />}
          <div>
            <strong title={heading}>{heading}</strong>
            <small>
              {destination
                ? [t(destination.page), destination.detail].filter(Boolean).join(" · ")
                : t("bmMissingHint")}
            </small>
          </div>
        </div>
        {shared && <Privacy shared />}
        <div>
          <TextField fullWidth autoFocus value={draft.label} onChange={(label) => set({ ...draft, label })}>
            <Label>{t("bmLabel")}</Label>
            <Input placeholder={heading} maxLength={256} autoComplete="off" />
          </TextField>
          <small>{t("bmLabelHint")}</small>
        </div>
        <div className="bm-destination">
          {folder ? (
            <Field
              label={t("name")}
              required
              focus
              value={folder.name}
              change={(name) => create({ ...folder, name })}
            />
          ) : (
            <FolderPicker
              folders={data.folders}
              value={draft.folderId}
              choose={(folderId) => set({ ...draft, folderId })}
            />
          )}
          <Icon
            label={t(folder ? "cancel" : "bmNew")}
            disabled={!folder && data.folders.length >= folderLimit}
            run={() => create(folder ? undefined : { id: uid(), name: "" })}
          >
            {folder ? <X /> : <FolderPlus />}
          </Icon>
        </div>
        <Field label={t("bmNote")} value={draft.note} change={(note) => set({ ...draft, note })} multi />
        {problem && problem !== "bmMissingHint" && !(problem === "bmInvalidFolder" && !folder?.name) && (
          <small role="alert">{t(problem)}</small>
        )}
        {reviewed && !gone && (
          <div className="bm-previous">
            <small>{t("bmReview")}</small>
            {current && (
              <>
                <b>
                  {t("bmSaved")} · {data.folders.find((f) => f.id === current.folderId)?.name ?? t("bmLoose")}
                </b>
                <span>{current.label || heading}</span>
                {current.note && <p>{current.note}</p>}
              </>
            )}
          </div>
        )}
        {notice}
        {!shared && <Privacy shared={false} />}
      </div>
    </Popup>
  )
}

function EditFolder({
  folder,
  data,
  close,
  save,
  locked,
  notice,
  reviewed,
}: Controls & { folder?: BookmarkFolder }) {
  const t = useT()
  const [draft, set] = useState(() => folder ?? { id: uid(), name: "" })
  const current = data.folders.find((f) => f.id === draft.id)
  const problem = folder && !current ? "bmGone" : folderProblem(data.folders, draft)
  return (
    <Popup
      title={t(folder ? "bmRename" : "bmNew")}
      close={close}
      disabled={locked || !!problem}
      submit={() => (!locked && !problem ? save(putFolder(data, draft), draft.id) : undefined)}
    >
      <Field focus required label={t("name")} value={draft.name} change={(name) => set({ ...draft, name })} />
      {problem && (draft.name || problem === "bmGone") && <small role="alert">{t(problem)}</small>}
      {reviewed && current && (
        <p>
          {t("bmSaved")} · {current.name}
        </p>
      )}
      {notice}
    </Popup>
  )
}

export function Bookmarks({
  data: initial,
  save,
  reload,
  close,
  open,
  alongside,
  resolve,
  add,
  shared,
}: Props) {
  const t = useT()
  const [data, set] = useState(initial)
  const [form, show] = useState<Form | undefined>(() => (add ? { kind: "edit", target: add } : undefined))
  const [scope, choose] = useState(allFolders)
  const [query, search] = useState("")
  const [jump, reveal] = useState({ id: "", serial: 0 })
  const [error, fail] = useState<unknown>()
  const [stale, block] = useState<"conflict" | "bookmarkConflict">()
  const [reviewed, review] = useState(false)
  const [busy, wait] = useState(false)
  const active = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const index = useMemo(() => (add ? undefined : bookmarkIndex(data, resolve)), [data, resolve, add])
  const folder = data.folders.find((f) => f.id === scope)
  const category = index?.get(scope) ?? []
  const rows = filterBookmarks(category, query, t)
  const reorder = !query.trim() && scope !== unavailable
  const locked = busy || !!stale
  function visit({ kind, targetId }: Target) {
    if (!active.current) open({ kind, targetId })
  }
  function select(id: string) {
    choose(id)
    search("")
    reveal({ id: "", serial: 0 })
  }
  function dialog(next?: Form) {
    if (busy) return
    if (!next && add) return close()
    review(false)
    show(next)
    fail(undefined)
  }
  async function run(task: () => Promise<void>) {
    if (active.current) return
    active.current = true
    wait(true)
    fail(undefined)
    try {
      await task()
    } catch (err) {
      const code = (err as { code?: string })?.code
      if (code === "conflict" || code === "bookmarkConflict") block(code)
      else fail(err)
    } finally {
      active.current = false
      wait(false)
    }
  }
  function refresh() {
    void run(async () => {
      const latest = await reload()
      if (latest.revision !== data.revision) throw { code: "conflict" }
      set(latest)
      block(undefined)
      if (
        scope &&
        scope !== allFolders &&
        scope !== unavailable &&
        !latest.folders.some((f) => f.id === scope)
      )
        select(allFolders)
      // A destructive confirmation must never carry over to another version.
      if (form?.kind === "remove" || form?.kind === "removeFolder") show(undefined)
      else if (form) review(true)
    })
  }
  function commit(next: BookmarksData, folderId: string, itemId = "") {
    if (locked) return Promise.resolve()
    return run(async () => {
      if (exceedsLimit(next)) throw { code: "bmPayload" }
      const updated = await save(next)
      set(updated)
      if (add) return close()
      show(undefined)
      review(false)
      choose(folderId)
      if (folderId !== scope || form?.kind === "edit") search("")
      reveal((prev) => ({ id: itemId, serial: prev.serial + 1 }))
    })
  }
  const notice =
    stale || error ? (
      <div role="alert" className="bm-error">
        {stale && <span>{t(stale === "conflict" ? "bmStale" : "bookmarkConflict")}</span>}
        {!!error && <span>{failure(t, error)}</span>}
        {stale === "bookmarkConflict" && (
          <Button size="sm" isDisabled={busy} variant="secondary" onPress={refresh}>
            <RefreshCw /> {t("bmReload")}
          </Button>
        )}
      </div>
    ) : null
  const controls = { data, close: () => dialog(), save: commit, locked, notice, reviewed }
  const edit = form?.kind === "edit" && (
    <EditBookmark {...controls} target={form.target} destination={resolve(form.target)} shared={shared} />
  )
  if (add) return edit
  const sections = [
    { id: allFolders, name: t("bmAll"), icon: Ribbon },
    { id: "", name: t("bmLoose"), icon: Inbox },
    { id: unavailable, name: t("bmMissing"), icon: Unlink },
  ]
  function folderMenu(value: BookmarkFolder) {
    const { id, name } = value
    const i = data.folders.indexOf(value)
    return (
      <Menu
        label={t("more") + " · " + name}
        items={[
          { id: "rename", label: t("bmRename"), icon: <Pencil />, disabled: locked },
          { id: "up", label: t("up"), icon: <ArrowUp />, disabled: locked || !i },
          {
            id: "down",
            label: t("down"),
            icon: <ArrowDown />,
            disabled: locked || i === data.folders.length - 1,
          },
          { id: "delete", label: t("bmRemove"), icon: <Trash2 />, danger: true, disabled: locked },
        ]}
        select={(action) => {
          if (action === "rename") dialog({ kind: "folder", folder: value })
          else if (action === "delete") dialog({ kind: "removeFolder", folder: value })
          else void commit({ ...data, folders: nudge(data.folders, id, action === "up" ? -1 : 1) }, id)
        }}
        style="bm-menu"
      >
        <Ellipsis />
      </Menu>
    )
  }
  const nav = ({ id, name, icon: Glyph }: { id: string; name: string; icon: typeof Ribbon }) => (
    <Button
      key={id}
      className="bm-category"
      size="sm"
      variant="ghost"
      isDisabled={busy}
      aria-label={name}
      aria-pressed={scope === id}
      onPress={() => select(id)}
    >
      <Glyph />
      <span className="ellipsis" title={name}>
        {name}
      </span>
      <small>{index?.get(id)?.length ?? 0}</small>
    </Button>
  )
  const create = (
    <Icon
      label={t("bmNew")}
      disabled={locked || data.folders.length >= folderLimit}
      run={() => dialog({ kind: "folder" })}
    >
      <FolderPlus />
    </Icon>
  )
  const deleting = form?.kind === "remove" ? form.item : undefined
  const deletedFolder = form?.kind === "removeFolder" ? form.folder : undefined
  const first = rows.findIndex((r) => r.item.id === jump.id)
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy && !form}
      isKeyboardDismissDisabled={busy || !!form}
      onOpenChange={(v) => {
        if (!v && !busy && !form) close()
      }}
    >
      <Modal.Container size="full" placement="center" className="bm-shell">
        <Modal.Dialog aria-label={t("bookmarks")} className="bm-dialog">
          <div className="bm-header row">
            <Ribbon />
            <h2>{t("bookmarks")}</h2>
            <small>
              {data.items.length} / {bookmarkLimit}
            </small>
            <span className="spacer" />
            {busy ? (
              <Spinner size="sm" />
            ) : (
              <Icon label={t("bmReload")} run={refresh}>
                <RefreshCw />
              </Icon>
            )}
            <Icon label={t("close")} disabled={busy} run={close}>
              <X />
            </Icon>
          </div>
          {!form && notice}
          <div className="bm-body">
            <nav className="bm-folders" aria-label={t("bmFolders")}>
              {sections.map(nav)}
              <div className="bm-heading row">
                <b>{t("bmFolders")}</b>
                <span className="spacer" />
                <small>{data.folders.length}</small>
                {create}
              </div>
              <div className="bm-organize">
                {data.folders.map((f) => (
                  <div className="row" data-active={scope === f.id} key={f.id}>
                    {nav({ ...f, icon: f.id === scope ? FolderOpen : Folder })}
                    {scope === f.id && folderMenu(f)}
                  </div>
                ))}
              </div>
            </nav>
            <div className="bm-results">
              <div className="bm-compact row">
                <FolderPicker browse folders={data.folders} value={scope} choose={select} />
                {folder && folderMenu(folder)}
                {create}
              </div>
              <div className="bm-filters row">
                <div className="search row">
                  <Search size={16} />
                  <Input
                    ref={input}
                    autoFocus={matchMedia("(pointer:fine)").matches}
                    aria-label={t("bmSearch")}
                    placeholder={t("bmSearch")}
                    autoComplete="off"
                    maxLength={256}
                    value={query}
                    onChange={(e) => search(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || busy || e.key !== "Enter") return
                      const first = rows.find((r) => r.target)
                      if (first) visit(first.item)
                    }}
                  />
                  {query && (
                    <Icon
                      label={t("clear")}
                      run={() => {
                        search("")
                        input.current?.focus()
                      }}
                    >
                      <X />
                    </Icon>
                  )}
                </div>
                <small aria-live="polite">
                  {rows.length} / {category.length}
                </small>
              </div>
              <section
                className="bm-list"
                aria-label={t("bookmarks")}
                key={scope + "/" + query + "/" + jump.serial}
              >
                {!rows.length && (
                  <div className="bm-empty">
                    {query ? <Search /> : <FolderOpen />}
                    <b>
                      {t(
                        query || scope === unavailable
                          ? "noResults"
                          : scope === allFolders
                            ? "bmEmpty"
                            : "bmEmptyFolder",
                      )}
                    </b>
                    {!query && scope !== unavailable && (
                      <small>{t(scope === allFolders ? "bmGuide" : "bmEmptyHint")}</small>
                    )}
                  </div>
                )}
                <Windowed items={rows} label={t("bookmarks")} size={20} initialIndex={first}>
                  {({ item, target, first, last, folder }) => {
                    const title = item.label || target?.title || item.targetId
                    const context = target
                      ? [t(target.page), item.label && target.title, target.detail]
                          .filter(Boolean)
                          .join(" · ")
                      : t("bmUnavailable")
                    const restricted = locked || !reorder
                    return (
                      <div
                        className="bm-entry"
                        key={item.id}
                        data-missing={!target}
                        ref={(node) => {
                          if (node && item.id === jump.id && !query) node.scrollIntoView({ block: "nearest" })
                        }}
                      >
                        <Button
                          variant="ghost"
                          className="bm-open"
                          aria-label={t("open") + " · " + title}
                          isDisabled={busy || !target}
                          onPress={() => visit(item)}
                        >
                          {target ? <ArrowUpRight /> : <Unlink />}
                          <span className="bm-details">
                            <span className="bm-name">
                              <strong className="ellipsis" title={title}>
                                {title}
                              </strong>
                              {folder && scope !== folder.id && (
                                <small className="ellipsis" title={folder.name}>
                                  <Folder />
                                  {folder.name}
                                </small>
                              )}
                            </span>
                            <small className="ellipsis" title={context}>
                              {context}
                            </small>
                            {item.note && <span className="bm-snippet">{item.note}</span>}
                          </span>
                        </Button>
                        <Icon
                          label={t("refAlongside") + " · " + title}
                          disabled={busy || !target}
                          run={() => {
                            if (target && !active.current) alongside(target)
                          }}
                        >
                          <Columns2 />
                        </Icon>
                        <Icon
                          label={t("edit") + " · " + title}
                          run={() => dialog({ kind: "edit", target: item })}
                          disabled={busy}
                        >
                          <Pencil />
                        </Icon>
                        <Menu
                          style="bm-menu"
                          label={t("more") + " · " + title}
                          items={[
                            { id: "up", label: t("up"), icon: <ArrowUp />, disabled: restricted || first },
                            {
                              id: "down",
                              label: t("down"),
                              icon: <ArrowDown />,
                              disabled: restricted || last,
                            },
                            {
                              id: "delete",
                              label: t("bmDelete"),
                              icon: <BookmarkMinus />,
                              danger: true,
                              disabled: locked,
                            },
                          ]}
                          select={(action) => {
                            if (action === "delete") dialog({ kind: "remove", item })
                            else
                              void commit(
                                { ...data, items: nudge(data.items, item.id, action === "up" ? -1 : 1) },
                                scope,
                                item.id,
                              )
                          }}
                        >
                          <Ellipsis />
                        </Menu>
                      </div>
                    )
                  }}
                </Windowed>
              </section>
            </div>
          </div>
          <div className="bm-footer">
            <Privacy shared={shared} />
            {data.folders.length >= folderLimit && <small>{t("bmFolderCap")}</small>}
          </div>
          {edit}
          {form?.kind === "folder" && <EditFolder {...controls} folder={form.folder} />}
          {(deleting || deletedFolder) && (
            <Popup
              title={t(deleting ? "bmDelete" : "bmRemove")}
              danger
              button={t("delete")}
              disabled={locked}
              close={() => dialog()}
              submit={() =>
                deleting
                  ? commit({ ...data, items: data.items.filter((b) => b.id !== deleting.id) }, scope)
                  : commit(removeFolder(data, deletedFolder!.id), "")
              }
            >
              <strong>
                {deleting
                  ? deleting.label || resolve(deleting)?.title || deleting.targetId
                  : deletedFolder?.name}
              </strong>
              <p>{t(deleting ? "bmDeleteHint" : "bmRemoveHint")}</p>
              {notice}
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
