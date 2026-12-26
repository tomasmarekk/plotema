import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react"
import { flushSync } from "react-dom"
import { Button, Input, Pagination, Spinner, Table } from "@heroui/react"
import {
  Archive,
  ArchiveRestore,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Folder,
  FolderOpen,
  Inbox,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Upload,
  Users,
  X,
} from "lucide-react"
import { call, download, type TeamUser } from "./api"
import { Settings } from "./dialogs"
import { example } from "./example"
import { failure, Language, useGridLabels, useT, type Key } from "./i18n"
import { ImportProject, NewProject, ScriptPreview, WritingInbox } from "./Library"
import { asCopy, type Project, type Summary } from "./model"
import { CopyProject } from "./ScriptFormat"
import { roleKey, type Access, type Entry, type Opened } from "./projectAccess"
import { ProjectAccessDialog } from "./ProjectAccessDialog"
import { Reviewer } from "./Reviewer"
import { paletteShortcut, type PaletteShortcut } from "./shortcuts"
import { Icon, Menu, Popup } from "./ui"
import { Workspace, type AccessDrafts } from "./Workspace"
import type { ResumedDraft } from "./useWorkspace"
import { confirmsSave } from "./workspaceChange"
import type { ScriptEntry, WritingVisit } from "./writingHistory"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedReference } from "./referenceModel"
import { restoreWriting, type Interrupted, type Rejoined } from "./interruptedWriting"
import "./access.css"

type Props = { user: TeamUser; settings: Omit<ComponentProps<typeof Settings>, "close"> }
type Destination = Opened & { palette?: PaletteShortcut; visit?: WritingVisit; resumed?: ResumedDraft }
type Preview = Entry & ScriptEntry & { writing?: Rejoined }
type View = Destination & { instance: number; sceneId?: string; origin?: import("./WritingInbox").ReviewOrigin }
type Board = AccessDrafts & {
  paged?: Preview
  view?: View
  notice?: Key
}

function ResumeProject({ recovery, enter, leave }: {
  recovery: NonNullable<AccessDrafts["recovery"]>
  enter: (next: Destination, sceneId: string) => void
  leave: () => void
}) {
  const t = useT()
  const [discard, confirmDiscard] = useState(false)
  const [opening, wait] = useState(false)
  const { draft, base, sceneId } = recovery
  async function resume() {
    wait(true)
    try {
      // Only ask for the current snapshot. Never send the draft to check access.
      const current = await call<Opened>("openProject", { id: draft.id })
      if (current.access !== "editor" && current.access !== "owner") throw { code: "forbidden" }
      const head = current.project
      if (head.id !== draft.id || head.revision < draft.revision) throw { code: "conflict" }
      // A receipt may have been lost just before the editor closed.
      if (confirmsSave(draft, head)) enter(current, sceneId)
      else {
        const resumed = { base, conflict: head.revision !== draft.revision }
        enter({ project: draft, access: current.access, resumed }, sceneId)
      }
    } finally {
      wait(false)
    }
  }
  return discard ? (
    <Popup
      key="discard"
      title={t("unsaved")}
      button={t("recDrop")}
      danger
      close={() => confirmDiscard(false)}
      submit={leave}
    >
      <p>{t("drDiscardHint")}</p>
    </Popup>
  ) : (
    <Popup
      key="resume"
      title={t("accessChanged")}
      button={t("drResumeScene")}
      close={() => confirmDiscard(true)}
      submit={resume}
    >
      <p>{t("accessResumeHint")}</p>
      <Button
        type="button"
        variant="secondary"
        isDisabled={opening}
        onPress={async () => {
          await download(draft.title, "json", JSON.stringify(draft))
          leave()
        }}
      >
        {t("accessDownload")}
      </Button>
    </Popup>
  )
}

export function ManagedStudio({ user, settings }: Props) {
  const t = useT()
  const counter = useRef(0)
  const [{ view, paged, notice, recovery, edits, comments, wording }, set] = useState<Board>({})
  useEffect(() => {
    if (!recovery && !edits && !comments && !wording) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [recovery, edits, comments, wording])
  function enter(next: Destination, sceneId?: string, origin?: View["origin"]) {
    set({ view: { ...next, sceneId, origin, instance: ++counter.current } })
  }
  if (!view)
    return (
      <>
        <Projects
          initialPreview={paged}
          recoveringNotes={!!comments}
          user={user}
          settings={settings}
          enter={enter}
          notice={notice}
          dismiss={() => set({})}
          lost={(comments, edits) =>
            set((previous) => ({
              notice: "accessChanged",
              comments: comments || previous.comments,
              edits: edits || previous.edits,
            }))
          }
        />
        {wording ? (
          <Popup
            title={t("accessChanged")}
            button={t("mergeDownload")}
            close={() => set({ notice, recovery, comments, edits })}
            submit={async () => {
              await download(t("mergeCustom"), "txt", wording)
              set({ notice, recovery, comments, edits })
            }}
          >
            <p>{t("mergeRecover")}</p>
          </Popup>
        ) : comments ? (
          <Popup
            title={t("accessChanged")}
            button={t("accessNotes")}
            close={() => set({ notice, recovery, edits })}
            submit={async () => {
              await download(t("notePanel"), "txt", comments)
              set({ notice, recovery, edits })
            }}
          >
            <p>{t("accessNotesHint")}</p>
          </Popup>
        ) : edits ? (
          <Popup
            key="edits"
            title={t("accessChanged")}
            button={t("accessDownload")}
            close={() => set({ notice, recovery })}
            submit={async () => {
              await download(t("pgWrite"), "json", edits)
              set({ notice, recovery })
            }}
          >
            <p>{t("accessRecover")}</p>
          </Popup>
        ) : (
          recovery && <ResumeProject recovery={recovery} enter={enter} leave={() => set({ notice })} />
        )}
      </>
    )
  const { project, access, instance } = view
  function check(next: Access | null, drafts: AccessDrafts) {
    set((previous) => {
      const current = previous.view
      if (current?.instance !== instance || current.access === next) return previous
      if (next && current.access !== "reviewer" && next !== "reviewer")
        return { view: { ...current, access: next } }
      return {
        notice: next ? "accessChanged" : "forbidden",
        ...drafts,
      }
    })
  }
  if (access === "reviewer")
    return (
      <Reviewer
        key={instance}
        user={user}
        settings={settings}
        managed={{
          initial: project,
          onAccess: (next, comments) => check(next, { comments }),
          home: () => set({}),
        }}
      />
    )
  return (
    <Workspace
      key={instance}
      initial={project}
      expanded={(entry) => set({ paged: { ...entry, access } })}
      settings={settings}
      initialScene={view.sceneId}
      initialVisit={view.visit}
      initialReview={view.origin}
      initialPalette={view.palette}
      open={(p, sceneId, granted, origin, visit) =>
        p
          ? enter(
              { project: p, visit, access: granted ?? (p.id === project.id ? access : "owner") },
              sceneId,
              origin,
            )
          : set({})
      }
      managed={{
        access, user, resumed: view.resumed, onAccess: check,
        openPaged: (entry) => set({ paged: { ...entry, access: entry.access ?? "owner" } }),
      }}
    />
  )
}

type Dialog = "inbox" | "new" | "import" | "settings" | { kind: "share" | "archive" | "copy"; entry: Entry }
type Filter = "all" | Access
const filters: Filter[] = ["all", "owner", "editor", "reviewer"]
const pageSize = 30
const columns = [
  ["title", "projectName"],
  ["access", "accessRole"],
  ["revision", "revision"],
  ["updatedAt", "accessUpdated"],
] as const
type Sort = { column: (typeof columns)[number][0]; direction: "ascending" | "descending" }
function Projects({
  initialPreview,
  recoveringNotes,
  user,
  settings,
  enter,
  notice,
  dismiss,
  lost,
}: Props & {
  initialPreview?: Preview
  recoveringNotes: boolean
  lost: (comments: string, edits?: string) => void
  enter: (next: Destination, sceneId?: string, origin?: View["origin"]) => void
  notice?: Key
  dismiss: () => void
}) {
  const t = useT()
  const locale = useContext(Language)
  const grid = useGridLabels()
  const writing = user.role !== "reviewer"
  const [dialog, show] = useState<Dialog>()
  const [archive, archived] = useState(false)
  const [preview, read] = useState<Preview | undefined>(initialPreview)
  const unsent = useRef("")
  const unsentEdits = useRef<UnsentEdits["current"]>(undefined)
  const [interruption, hold] = useState<{ draft: Interrupted; edits: string }>()
  const [discarding, confirmDiscard] = useState(false)
  useEffect(() => {
    if (!interruption) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [interruption])

  function closePreview(interrupted = false) {
    if (interrupted) {
      const local = unsentEdits.current
      // A pending reply and a scene draft can coexist. Recover the reply
      // first and keep the writer's rejoin option until access is restored.
      if (local?.writing) {
        hold({ draft: local.writing(), edits: local() })
        if (unsent.current) lost(unsent.current)
      } else lost(unsent.current, local?.())
    }
    unsent.current = ""
    read(undefined)
    refresh()
  }
  const [entries, list] = useState<Entry[]>()
  const [query, search] = useState("")
  const [filter, select] = useState<Filter>("all")
  const [sort, order] = useState<Sort>({ column: "updatedAt", direction: "descending" })
  const [page, go] = useState(0)
  const [error, fail] = useState<unknown>()
  const [pending, wait] = useState(false)
  const opening = useRef<{ palette?: PaletteShortcut } | null>(null)
  useLayoutEffect(() => {
    // In WebKit the disabled project button can retain focus and swallow
    // bubbling key events. Capture only palette requests during this open.
    const remember = (e: KeyboardEvent) => {
      if (!opening.current || e.repeat || e.defaultPrevented || e.isComposing) return
      if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable="true"]')) return
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]:not([hidden] *)')) return
      if (e.key === "Escape") opening.current.palette = undefined
      const palette = paletteShortcut(e)
      if (!palette) return
      e.preventDefault()
      opening.current.palette = palette
    }
    window.addEventListener("keydown", remember, true)
    return () => window.removeEventListener("keydown", remember, true)
  }, [])
  const [reload, retry] = useState(0)
  const refresh = () => retry((x) => x + 1)
  const close = () => show(undefined)
  const label = (value: Filter) => t(value === "all" ? "all" : roleKey[value])
  useEffect(() => {
    let cancelled = false
    let token = 0
    const load = async () => {
      const current = ++token
      try {
        const data = await call<Entry[]>("list", { archived: archive })
        if (!cancelled && current === token) {
          list(data)
        }
      } catch (e) {
        if (!cancelled && current === token) fail(e)
      }
    }
    const focus = () => {
      if (!document.hidden) void load()
    }
    const timer = window.setInterval(focus, 30000)
    document.addEventListener("visibilitychange", focus)
    void load()
    return () => {
      cancelled = true
      document.removeEventListener("visibilitychange", focus)
      window.clearInterval(timer)
    }
  }, [archive, reload])
  useEffect(() => {
    if (!preview || !entries) return
    const access = entries.find((p) => p.id === preview.id)?.access
    if (!access || (access === "reviewer") !== (preview.access === "reviewer")) closePreview(true)
  }, [entries, preview])
  const visible = useMemo(() => {
    const text = query.toLocaleLowerCase().trim()
    const { column, direction } = sort
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" })
    return (entries ?? [])
      .filter((p) => (filter === "all" || p.access === filter) && p.title.toLocaleLowerCase().includes(text))
      .sort((a, b) => {
        const result =
          column === "revision" || column === "updatedAt"
            ? a[column] - b[column]
            : collator.compare(
                column === "access" ? label(a.access) : a.title,
                column === "access" ? label(b.access) : b.title,
              )
        return (direction === "ascending" ? result : -result) || collator.compare(a.title, b.title)
      })
  }, [entries, filter, query, sort, locale])
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1))
  const start = pageIndex * pageSize
  const items = visible.slice(start, start + pageSize)
  const dates = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  )
  const save = async (project: Project) =>
    enter({ project: await call<Project>("save", { project }), access: "owner" })
  const run = async (task: () => Promise<void>) => {
    if (pending) return
    wait(true)
    fail(null)
    try {
      await task()
    } catch (e) {
      fail(e)
      refresh()
    } finally {
      wait(false)
    }
  }
  const created = (p: Summary & { access?: Access }) => {
    close()
    archived(false)
    list(undefined)
    refresh()
    if (p.paged) read({ ...p, access: p.access ?? "owner" })
    else void run(async () => enter(await call<Opened>("openProject", { id: p.id })))
  }
  const open = (p: Entry) =>
    void run(async () => {
      if (p.paged) {
        if (archive) created(await call<Summary>("unarchive", { id: p.id, revision: p.revision }))
        else read(p)
        return
      }
      opening.current = p.access === "reviewer" ? null : {}
      try {
        if (archive) await call("unarchive", { id: p.id, revision: p.revision })
        const loaded = await call<Opened>("openProject", { id: p.id })
        // Install the editor's keyboard listener before releasing the request.
        flushSync(() => enter({ ...loaded, palette: opening.current?.palette }))
      } finally {
        opening.current = null
      }
    })
  const sample = () => {
    const p = example()
    return save(
      asCopy(p, entries?.some((v) => v.title === p.title) ? p.title + " – " + t("copyTitle") : p.title),
    )
  }
  async function rejoin() {
    if (!interruption) return
    const { draft } = interruption
    const projects = await call<Entry[]>("list", { archived: false })
    const entry = projects.find((p) => p.id === draft.main.patch.id)
    if (!entry || (entry.access !== "editor" && entry.access !== "owner")) throw { code: "forbidden" }
    if (!entry.paged) throw { code: "conflict" }
    const writing = await restoreWriting(draft, (id, targetId, revision) =>
      call<SavedReference>("referenceRead", { id, kind: "scene", targetId, revision }))
    list(projects)
    refresh()
    read({ ...entry, initialScene: writing.main.base.scene.id, writing })
    hold(undefined)
  }
  const canFilterByRole = user.role === "editor"
  const screen = t(archive ? "archived" : "projects")
  return (
    <div className="project-desk">
      <header className="main-head">
        <div className="brand row">
          <img src="/plotema.svg" width="26" alt="" />
          <strong>Plotema</strong>
        </div>
        <span className="spacer" />
        <span className="ellipsis" title={"@" + user.username}>
          {user.displayName}
        </span>
        <small>{t(roleKey[user.role])}</small>
        <Icon label={t("settings")} run={() => show("settings")}>
          <Settings2 />
        </Icon>
      </header>
      <main>
        <div className="row wrap project-top">
          <h1>{screen}</h1>
          <span className="spacer" />
          {writing && !archive && (
            <div className="row wrap">
              <Button size="sm" isDisabled={pending} variant="tertiary" onPress={() => show("inbox")}>
                <Inbox />
                {t("ibTitle")}
              </Button>
              <Button size="sm" isDisabled={pending} variant="ghost" onPress={() => void run(sample)}>
                <BookOpen />
                {t("example")}
              </Button>
              <Button size="sm" isDisabled={pending} variant="tertiary" onPress={() => show("import")}>
                <Upload />
                {t("import")}
              </Button>
              <Button size="sm" isDisabled={pending} onPress={() => show("new")}>
                <Plus />
                {t("newProject")}
              </Button>
            </div>
          )}
        </div>
        {writing && !archive && <p className="project-hint">{t("accessPrivate")}</p>}
        {notice && (
          <div className="row spread project-notice" role="status">
            {t(notice)}
            <Icon label={t("close")} run={dismiss}>
              <X />
            </Icon>
          </div>
        )}
        <div className="row wrap project-tools">
          <div className="search row">
            <Search size={16} />
            <Input
              aria-label={t("accessSearch")}
              placeholder={t("accessSearch")}
              value={query}
              onChange={(e) => {
                search(e.target.value)
                go(0)
              }}
            />
            {query && (
              <Icon
                label={t("clear")}
                run={() => {
                  search("")
                  go(0)
                }}
              >
                <X />
              </Icon>
            )}
          </div>
          {canFilterByRole && !archive && (
            <Menu
              label={t("accessRole")}
              select={(key) => {
                select(key as Filter)
                go(0)
              }}
              items={filters.map((f) => ({
                id: f,
                label: label(f),
                icon: f === filter ? <Check /> : undefined,
              }))}
            >
              {label(filter)}
              <ChevronDown />
            </Menu>
          )}
          <span className="spacer" />
          {writing && (
            <Button
              size="sm"
              variant="ghost"
              isDisabled={pending}
              onPress={() => {
                list(undefined)
                archived(!archive)
                search("")
                select("all")
                go(0)
                fail(null)
              }}
            >
              {archive ? <FolderOpen /> : <Archive />}
              {t(archive ? "projects" : "archived")}
            </Button>
          )}
          <Icon
            label={t("accessRefresh")}
            disabled={pending}
            run={() => {
              fail(null)
              refresh()
            }}
          >
            <RefreshCw />
          </Icon>
        </div>
        {!!error && <p role="alert">{failure(t, error)}</p>}
        {!entries && !error && <Spinner aria-label={t("loading")} />}
        {entries && (
          <Table className="project-table" variant="secondary">
            <Table.ScrollContainer>
              <Table.Content
                aria-label={screen}
                sortDescriptor={sort}
                onSortChange={(s) => {
                  order({ column: s.column as Sort["column"], direction: s.direction })
                  go(0)
                }}
              >
                <Table.Header>
                  {columns.map(([key, name]) => (
                    <Table.Column
                      key={key}
                      id={key}
                      allowsSorting
                      isRowHeader={key === "title"}
                      className={"p-" + key}
                    >
                      {({ sortDirection }) => (
                        <Table.SortableColumnHeader sortDirection={sortDirection}>
                          {t(name)}
                        </Table.SortableColumnHeader>
                      )}
                    </Table.Column>
                  ))}
                  <Table.Column id="actions" aria-label={t("accessActions")} className="p-actions" />
                </Table.Header>
                <Table.Body
                  renderEmptyState={() => (
                    <div className="project-empty">
                      <FolderOpen size={29} />
                      <p>
                        {t(
                          query || filter !== "all"
                            ? "noResults"
                            : archive
                              ? "empty"
                              : writing
                                ? "noProjects"
                                : "readerNoProjects",
                        )}
                      </p>
                    </div>
                  )}
                >
                  {items.map((p) => (
                    <Table.Row key={p.id} id={p.id} textValue={p.title}>
                      <Table.Cell className="p-title">
                        <Button
                          variant="ghost"
                          className="project-link"
                          isDisabled={pending}
                          aria-label={archive ? t("unarchive") + " · " + p.title : p.title}
                          onPress={() => open(p)}
                        >
                          {archive ? <ArchiveRestore /> : p.paged ? <BookOpen /> : <Folder />}
                          <span className="ellipsis" title={p.title}>
                            {p.title}
                          </span>
                        </Button>
                      </Table.Cell>
                      <Table.Cell className="p-access">
                        <span data-access={p.access}>{label(p.access)}</span>
                      </Table.Cell>
                      <Table.Cell className="p-revision">{p.revision}</Table.Cell>
                      <Table.Cell className="p-updatedAt">{dates.format(p.updatedAt)}</Table.Cell>
                      <Table.Cell className="p-actions">
                        <div className="row">
                          {p.access === "owner" && (
                            <Icon
                              label={t("projectAccess") + " · " + p.title}
                              disabled={pending}
                              run={() => show({ kind: "share", entry: p })}
                            >
                              <Users />
                            </Icon>
                          )}
                          {!archive && !p.paged && p.access !== "reviewer" && (
                            <Icon
                              label={t("pgBrowse") + " · " + p.title}
                              disabled={pending}
                              run={() => read(p)}
                            >
                              <BookOpen />
                            </Icon>
                          )}
                          {!archive && p.access !== "reviewer" && (
                            <Icon
                              label={t("duplicate") + " · " + p.title}
                              disabled={pending}
                              run={() => show({ kind: "copy", entry: p })}
                            >
                              <Copy />
                            </Icon>
                          )}
                          {!archive && p.access === "owner" && (
                            <Icon
                              label={t("archive") + " · " + p.title}
                              disabled={pending}
                              run={() => show({ kind: "archive", entry: p })}
                            >
                              <Archive />
                            </Icon>
                          )}
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        )}
        {!!visible.length && (
          <Pagination aria-label={screen} className="project-pages" size="sm">
            <Pagination.Summary aria-live="polite">
              {start + 1}–{start + items.length} / {visible.length}
            </Pagination.Summary>
            {visible.length > pageSize && (
              <Pagination.Content>
                <Pagination.Item>
                  <Pagination.Previous
                    aria-label={grid("previous")}
                    isDisabled={!pageIndex}
                    onPress={() => go(pageIndex - 1)}
                  >
                    <Pagination.PreviousIcon />
                  </Pagination.Previous>
                </Pagination.Item>
                <Pagination.Item>
                  <Pagination.Next
                    aria-label={grid("next")}
                    isDisabled={start + items.length >= visible.length}
                    onPress={() => go(pageIndex + 1)}
                  >
                    <Pagination.NextIcon />
                  </Pagination.Next>
                </Pagination.Item>
              </Pagination.Content>
            )}
          </Pagination>
        )}
      </main>
      {interruption && !recoveringNotes && (discarding ? (
        <Popup
          key="discard"
          title={t("unsaved")}
          button={t("recDrop")}
          danger
          close={() => confirmDiscard(false)}
          submit={() => {
            confirmDiscard(false)
            hold(undefined)
          }}
        >
          <p>{t("drDiscardHint")}</p>
        </Popup>
      ) : (
        <Popup
          key="rejoin"
          title={t("accessChanged")}
          button={t("pgWrite")}
          close={() => confirmDiscard(true)}
          submit={rejoin}
        >
          <p>{t("accessRecover")}</p>
          <Button
            type="button"
            variant="secondary"
            onPress={() => void download(t("pgWrite"), "json", interruption.edits)}
          >
            {t("accessDownload")}
          </Button>
        </Popup>
      ))}
      {preview && (
        <ScriptPreview
          entry={preview}
          managed
          user={user}
          readOnly={preview.access === "reviewer"}
          unsent={unsent}
          unsentEdits={unsentEdits}
          onAccess={(access) => {
            if (!access || (access === "reviewer") !== (preview.access === "reviewer")) closePreview(true)
          }}
          close={() => closePreview()}
          resume={settings.prefs.resume}
          open={(project, sceneId, access, visit) => enter({ project, access, visit }, sceneId)}
        />
      )}
      {dialog === "inbox" && (
        <WritingInbox
          username={user.username}
          close={close}
          open={enter}
          openPaged={(entry) => {
            close()
            read(entry)
          }}
        />
      )}
      {dialog === "settings" && <Settings {...settings} close={close} />}
      {dialog === "new" && <NewProject openPaged={created} save={save} close={close} />}
      {dialog === "import" && <ImportProject save={save} close={close} created={writing ? created : undefined} />}
      {typeof dialog === "object" &&
        (dialog.kind === "copy" ? (
          <CopyProject entry={dialog.entry} created={created} close={() => { close(); refresh() }} />
        ) : dialog.kind === "share" ? (
          <ProjectAccessDialog
            id={dialog.entry.id}
            title={dialog.entry.title}
            user={user}
            close={close}
            changed={refresh}
          />
        ) : (
          <Popup
            title={t("archive")}
            close={close}
            button={t("archive")}
            submit={async () => {
              await call("archive", { id: dialog.entry.id, revision: dialog.entry.revision })
              close()
              refresh()
            }}
          >
            <b>{dialog.entry.title}</b>
            {t("archiveHint")}
          </Popup>
        ))}
    </div>
  )
}
