import { lazy, Suspense, useContext, useEffect, useRef, useState } from "react"
import { Button, Modal, Pagination, Spinner, ToggleButton, ToggleButtonGroup } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  ArrowDownWideNarrow,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Clock3,
  RotateCcw,
  FilePenLine,
  MessageSquare,
  CalendarClock,
  CalendarOff,
  CalendarCheck,
  ChevronDown,
  Check,
  Flag,
  Inbox,
  RefreshCw,
  UserRound,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, Language, useT } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { phases } from "./sceneReview"
import type { Entry as PagedEntry, Opened } from "./projectAccess"
import { useToday } from "./TargetForm"
import { Icon, Menu, Popup, StatusIcon } from "./ui"
import { WorldSearch } from "./WorldLinks"
import "./knowledge-editor.css"
import "./writing-inbox.css"

const ScriptReviews = lazy(() => import("./ScriptReviews"))

const tasks = [
  ["all", "ibOpen", Inbox],
  ["late", "axLate", CalendarClock],
  ["today", "axToday", CalendarCheck],
  ["week", "ibWeek", CalendarDays],
  ["undated", "adlUndated", CalendarOff],
  ["urgent", "notePriority", Flag],
] as const
const reviews = [
  ["active", "objIssue", Inbox],
  ["pending", "sroPending", Clock3],
  ["returned", "sroReturned", RotateCcw],
  ["changed", "sroChanged", FilePenLine],
  ["approved", "rtApproved", CheckCircle2],
] as const
const taskOrders = { deadline: "wgtDeadline", priority: "rsPriority", project: "ibProject" } as const
const reviewOrders = { newest: "revNewest", oldest: "revOldest", project: "ibProject" } as const
const orders = { ...taskOrders, ...reviewOrders }

type Filter = (typeof tasks | typeof reviews)[number][0]
type Order = keyof typeof orders
type View = {
  editorial: boolean
  person: string
  projectId?: string
  filter: Filter
  order: Order
  query: string
  page: number
}
type Entry = {
  id: string
  revision: number
  project: string
  sceneId: string
  position: number
  title: string
  version: number
  writer: string
}
type Assignment = Entry & {
  status: "draft" | "review"
  deadline: string
  urgent: boolean
  words: number
  lines: number
  brief: string
}
type Review = Entry & {
  status: "draft" | "review" | "final"
  phase: Exclude<keyof typeof phases, "new">
  note: string
  createdAt: number
  eventRevision: number
  reviewer: string
  author: string
  username: string | null
  submitter: string
  submittedBy: string | null
  assignmentVersion: number
}
type Scene = Assignment | Review
export type ReviewOrigin = {
  view: View
  selection: string
}
type Page = {
  items: Scene[]
  projects: { id: string; revision: number; title: string; count: number; duplicate?: boolean }[]
  writers?: string[]
  reviewers?: string[]
  counts: Record<Filter, number>
  page: number
  size: number
  total: number
}
type Props = {
  username?: string
  close: () => void
  openPaged: (entry: PagedEntry) => void
  open: (opened: Opened, sceneId: string, origin?: ReviewOrigin) => void
  resume?: ReviewOrigin
  confirmLeave?: (item: Scene) => boolean
}
function defaults(editorial: boolean, username?: string): View {
  return {
    editorial,
    person: username ? "mine" : "all",
    filter: editorial ? "active" : "all",
    order: editorial ? "newest" : "deadline",
    query: "",
    page: 0,
  }
}
function personName(name: string, username: string | null) {
  return username ? name + " · @" + username : name
}
function ReviewDetails({ entry }: { entry: Review }) {
  const t = useT(),
    locale = useContext(Language)
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    entry.createdAt,
  )
  return (
    <>
      <div className="ib-status">
        <span data-review={entry.phase}>{t(phases[entry.phase])}</span>
        <span>
          {t("revision")} {entry.eventRevision} · v{entry.version}
        </span>
      </div>
      <dl>
        <dt>{t("rqSubmittedBy")}</dt>
        <dd dir="auto">{personName(entry.submitter, entry.submittedBy)}</dd>
        <dt>{t("teamRole")}</dt>
        <dd dir="auto">{entry.reviewer || t("noteUnassigned")}</dd>
        {entry.writer && (
          <>
            <dt>{t("axWriter")}</dt>
            <dd dir="auto">{entry.writer}</dd>
          </>
        )}
        <dt>{t("status")}</dt>
        <dd>{t(entry.status)}</dd>
      </dl>
      <div className="ib-comment">
        <h4>
          <MessageSquare size={14} />
          {t("sroNote")}
        </h4>
        <strong dir="auto">{personName(entry.author, entry.username)}</strong>
        <small>{when}</small>
        {entry.note ? <p dir="auto">{entry.note}</p> : <span>—</span>}
      </div>
      {entry.phase === "changed" && <p className="ib-changed">{t("sroAgain")}</p>}
    </>
  )
}
const identity = (s: Scene) => JSON.stringify([s.id, s.sceneId])
function Pages({ data, go }: { data: Page; go: (page: number) => void }) {
  const t = useT()
  const { size, total, page } = data
  const last = Math.ceil(total / size) - 1
  const range = (p: number) => p * size + 1 + "–" + Math.min(total, (p + 1) * size)
  return (
    <Pagination aria-label={t("ibTitle")} size="sm" className="ib-pages">
      <Pagination.Summary aria-live="polite">
        {range(page)} / {total}
      </Pagination.Summary>
      <Pagination.Content>
        <Pagination.Item>
          <Pagination.Previous
            aria-label={range(Math.max(0, page - 1))}
            isDisabled={!page}
            onPress={() => go(page - 1)}
          >
            <Pagination.PreviousIcon />
          </Pagination.Previous>
        </Pagination.Item>
        <Pagination.Item>
          <Pagination.Next
            aria-label={range(Math.min(last, page + 1))}
            isDisabled={page >= last}
            onPress={() => go(page + 1)}
          >
            <Pagination.NextIcon />
          </Pagination.Next>
        </Pagination.Item>
      </Pagination.Content>
    </Pagination>
  )
}

export default function WritingInbox({ username, close, open, openPaged, confirmLeave, resume }: Props) {
  const t = useT(),
    locale = useContext(Language),
    today = useToday()
  const [view, set] = useState<View>(() => resume?.view ?? defaults(false, username))
  const otherView = useRef<ReviewOrigin | undefined>(undefined)
  const [result, receive] = useState<{ view: View; today: string; data: Page }>()
  const [error, fail] = useState<unknown>()
  const [selection, select] = useState(resume?.selection ?? "")
  const [warning, warn] = useState<unknown>()
  const [review, inspect] = useState<PagedEntry>()
  const [confirmation, ask] = useState<Scene>()
  const [busy, wait] = useState(false)
  const [version, refresh] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const [detail, show] = useState(false)
  const { editorial, person, query, filter, order, projectId } = view
  const filters = editorial ? reviews : tasks
  const [target, setTarget] = useState<"script" | "review">("script")
  const data = result?.view === view && result.today === today ? result.data : undefined
  const current = selection ? data?.items.find((s) => identity(s) === selection) : data?.items[0]
  const reload = () => refresh((n) => n + 1)
  useEffect(() => {
    if (busy || confirmation) return
    let active = true,
      loading = false
    const fetchPage = () => {
      if (loading || document.hidden) return
      loading = true
      const { editorial, person, ...common } = view
      const fetch = editorial
        ? call<Page>("reviewInbox", { ...common, audience: person })
        : call<Page>("writingInbox", { ...common, writer: person, today })
      fetch
        .then((data) => {
          if (!active) return
          // Keep the preview on the same scene when a colleague changes the order.
          const first = data.items[0]
          if (first) select((previous) => previous || identity(first))
          receive({ view, today, data })
          fail(undefined)
        })
        .catch((e) => {
          if (!active) return
          receive(undefined)
          fail(e)
        })
        .finally(() => {
          loading = false
        })
    }
    const timer = setTimeout(fetchPage, view.query ? 140 : 0)
    const clock = setInterval(fetchPage, 30000)
    window.addEventListener("focus", fetchPage)
    document.addEventListener("visibilitychange", fetchPage)
    return () => {
      active = false
      clearTimeout(timer)
      clearInterval(clock)
      window.removeEventListener("focus", fetchPage)
      document.removeEventListener("visibilitychange", fetchPage)
    }
  }, [view, today, version, busy, confirmation])

  useEffect(() => {
    if (!current || detail) return
    list.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" })
  }, [selection, view, data?.page, detail])
  function change(patch: Partial<View>) {
    set({ ...view, page: 0, ...patch })
    fail(undefined)
    warn(undefined)
    select("")
    show(false)
  }
  function switchView(next: boolean) {
    if (next === editorial || busy) return
    const saved = otherView.current
    otherView.current = { view, selection }
    set(saved?.view ?? defaults(next, username))
    select(saved?.selection ?? "")
    show(false)
    receive(undefined)
    fail(undefined)
    warn(undefined)
  }
  function leave(scene: Scene, to: "script" | "review") {
    setTarget(to)
    if (confirmLeave?.(scene)) ask(scene)
    else void enter(scene, to)
  }
  async function enter(scene: Scene, to: "script" | "review") {
    if (busy) return
    wait(true)
    ask(undefined)
    const { id, revision, sceneId, version } = scene
    try {
      const ref = { id, revision, sceneId, version }
      const next =
        "phase" in scene
          ? await call<Opened | { paged: PagedEntry }>("openSceneReview", {
              ...ref,
              assignmentVersion: scene.assignmentVersion,
            })
          : await call<Opened | { paged: PagedEntry }>("openAssignment", ref)
      if (!alive.current) return
      if ("paged" in next) {
        if (to === "review") return inspect(next.paged)
        return openPaged(next.paged)
      }
      open(next, sceneId, to === "review" ? { view, selection: identity(scene) } : undefined)
    } catch (e) {
      if (!alive.current) return
      warn(e)
      receive(undefined)
      select(identity(scene))
      show(false)
      wait(false)
    }
  }
  const source = result?.data
  const people = editorial
    ? [
        ...(username
          ? [
              { id: "mine", label: t("rqMine"), detail: "@" + username },
              { id: "reviewing", label: t("rqRecipient"), detail: "@" + username },
              { id: "submitted", label: t("rqSubmissions"), detail: "@" + username },
              { id: "writing", label: t("axMine"), detail: "@" + username },
            ]
          : []),
        { id: "all", label: t("rqAnyone") },
        { id: "unassigned", label: t("rqNoReviewer") },
        ...(source?.reviewers ?? []).map((name) => ({
          id: "reviewer:" + name,
          label: name,
          detail: t("teamRole"),
        })),
      ]
    : [
        ...(username ? [{ id: "mine", label: t("axMine"), detail: "@" + username }] : []),
        { id: "all", label: t("ibWriters") },
        { id: "unassigned", label: t("noteUnassigned") },
        ...(source?.writers ?? []).map((name) => ({ id: "writer:" + name, label: name })),
      ]
  const projects = [
    { id: "*", label: t("ibProjects") },
    ...(source?.projects ?? []).map((p) => ({ id: p.id, label: p.title, detail: p.id + " · " + p.count })),
  ]
  const projectMissing = projectId && !projects.some((p) => p.id === projectId)
  if (projectMissing) projects.push({ id: projectId, label: t("axUnavailable") })
  if (!people.some((w) => w.id === person)) people.push({ id: person, label: t("axUnavailable") })
  const filtered = person !== "all" || projectId || filter !== (editorial ? "active" : "all") || query
  const short = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" })
  const full = new Intl.DateTimeFormat(locale, { dateStyle: "medium" })
  const date = (iso: string, format = full) => format.format(new Date(iso + "T12:00:00"))
  const due = (scene: Assignment) =>
    !scene.deadline ? "none" : scene.deadline < today ? "late" : scene.deadline === today ? "today" : "later"
  const number = new Intl.NumberFormat(locale)
  const duplicates = new Set(source?.projects.filter((p) => p.duplicate).map((p) => p.id))
  const projectLabel = (s: Scene) => (duplicates.has(s.id) ? s.project + " · " + s.id : s.project)
  if (review) {
    const backToList = () => {
      inspect(undefined)
      wait(false)
      receive(undefined)
      show(false)
    }
    return (
      <Suspense fallback={<Spinner aria-label={t("loading")} />}>
        <ScriptReviews
          entry={review}
          username={username}
          inbox={backToList}
          close={backToList}
          write={(sceneId, book) => openPaged({ ...review, ...book, initialScene: sceneId })}
        />
      </Suspense>
    )
  }
  const [, filterKey, FilterIcon] = filters.find(([id]) => id === filter) ?? filters[0]
  return (
    <>
      <Modal.Backdrop
        isOpen
        isDismissable={!busy && !confirmation}
        isKeyboardDismissDisabled={busy || !!confirmation}
        onOpenChange={(v) => {
          if (!v && !busy && !confirmation) close()
        }}
      >
        <Modal.Container className="ib-shell" size="lg" placement="center" scroll="inside">
          <Modal.Dialog className="ib-dialog" aria-label={t("ibTitle")}>
            <Modal.Header className="ib-head">
              <Inbox size={18} />
              <Modal.Heading>{t("ibTitle")}</Modal.Heading>
              <ToggleButtonGroup
                size="sm"
                selectionMode="single"
                disallowEmptySelection
                className="ib-switch"
                aria-label={t("ibTitle")}
                isDisabled={busy}
                selectedKeys={[editorial ? "reviews" : "tasks"]}
                onSelectionChange={(keys) => switchView(keys.has("reviews"))}
              >
                <ToggleButton id="tasks" aria-label={t("rqTasks")}>
                  <ClipboardList size={15} />
                  <span>{t("rqTasks")}</span>
                </ToggleButton>
                <ToggleButton id="reviews" aria-label={t("rqReviews")}>
                  <ClipboardCheck size={15} />
                  <span>{t("rqReviews")}</span>
                </ToggleButton>
              </ToggleButtonGroup>
              <small>{date(today)}</small>
              <span className="spacer" />
              <Icon
                label={t("saRefresh")}
                disabled={busy}
                run={() => {
                  warn(undefined)
                  fail(undefined)
                  reload()
                }}
              >
                <RefreshCw />
              </Icon>
              <Icon label={t("close")} disabled={busy} run={close}>
                <X />
              </Icon>
            </Modal.Header>
            {warning != null && (
              <div className="ib-warning" role="alert">
                {(warning as Failure).code === "conflict"
                  ? t(editorial ? "rqStale" : "ibStale")
                  : failure(t, warning)}
              </div>
            )}
            <div className="ib-layout" data-detail={detail && !!current} inert={busy}>
              <aside className="ib-rail">
                <Lookup
                  label={t(editorial ? "rqPeople" : "axWriter")}
                  selected={person}
                  rows={people}
                  choose={(person) => change({ person })}
                />
                <Lookup
                  label={t("ibProject")}
                  selected={projectId ?? "*"}
                  rows={projects}
                  choose={(id) => change({ projectId: id === "*" ? undefined : id })}
                />
                <Menu
                  style="ib-compact-filter"
                  label={t("filter") + " · " + t(filterKey)}
                  items={filters.map(([id, key]) => ({
                    id,
                    label: t(key) + " · " + (data?.counts[id] ?? "–"),
                    icon: filter === id ? <Check /> : undefined,
                  }))}
                  select={(id) => change({ filter: id as Filter })}
                >
                  <FilterIcon size={15} />
                  <span className="ellipsis">{t(filterKey)}</span>
                  <b>{data?.counts[filter] ?? "–"}</b>
                  <ChevronDown />
                </Menu>
                <div className="ib-filters">
                  {filters.map(([id, key, Mark]) => (
                    <Button
                      key={id}
                      size="sm"
                      variant="ghost"
                      aria-pressed={filter === id}
                      onPress={() => change({ filter: id })}
                    >
                      <Mark size={15} />
                      <span>{t(key)}</span>
                      <b>{data?.counts[id] ?? "–"}</b>
                    </Button>
                  ))}
                </div>
              </aside>
              <section className="ib-queue">
                <div className="ib-bar">
                  <WorldSearch
                    label={t(editorial ? "rqSearch" : "ibFilter")}
                    value={query}
                    update={(q) => change({ query: Array.from(q).slice(0, 160).join("") })}
                  />
                  <Menu
                    label={t("dvSort") + " · " + t(orders[order])}
                    items={Object.entries(editorial ? reviewOrders : taskOrders).map(([id, key]) => ({
                      id,
                      label: t(key),
                      icon: order === id ? <Check /> : undefined,
                    }))}
                    select={(id) => change({ order: id as Order })}
                  >
                    <ArrowDownWideNarrow />
                    <span>{t(orders[order])}</span>
                    <ChevronDown />
                  </Menu>
                </div>
                {error != null ? (
                  <div role="alert" className="ib-empty">
                    {failure(t, error)}
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => {
                        fail(undefined)
                        reload()
                      }}
                    >
                      {t("retry")}
                    </Button>
                  </div>
                ) : !data ? (
                  <div className="ib-empty">
                    <Spinner aria-label={t("loading")} />
                  </div>
                ) : !data.items.length ? (
                  <div className="ib-empty" role="status">
                    <Inbox size={28} />
                    <strong>{t("adlEmpty")}</strong>
                    {filtered ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() => change({ ...defaults(editorial), projectId: undefined })}
                      >
                        {t("findReset")}
                      </Button>
                    ) : (
                      <p>{t(editorial ? "rqEmpty" : "ibEmpty")}</p>
                    )}
                  </div>
                ) : (
                  <>
                    <div
                      className="ib-list"
                      ref={list}
                      key={JSON.stringify([view, data.page])}
                      onKeyDown={(event) => {
                        if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
                        const buttons = Array.from(
                          event.currentTarget.querySelectorAll<HTMLButtonElement>(".ib-entry"),
                        )
                        const index = buttons.indexOf(event.target as HTMLButtonElement)
                        if (index === -1) return
                        let next: number
                        switch (event.key) {
                          case "ArrowDown":
                            next = Math.min(index + 1, buttons.length - 1)
                            break
                          case "ArrowUp":
                            next = Math.max(index - 1, 0)
                            break
                          case "Home":
                            next = 0
                            break
                          case "End":
                            next = buttons.length - 1
                            break
                          default:
                            return
                        }
                        event.preventDefault()
                        warn(undefined)
                        select(identity(data.items[next]))
                        show(false)
                        buttons[next].focus({ preventScroll: true })
                        buttons[next].scrollIntoView({ block: "nearest" })
                      }}
                    >
                      {data.items.map((scene) => (
                        <Button
                          className="ib-entry"
                          variant="ghost"
                          key={identity(scene)}
                          excludeFromTabOrder={scene !== (current ?? data.items[0])}
                          aria-pressed={scene === current}
                          onPress={() => {
                            warn(undefined)
                            select(identity(scene))
                            show(true)
                            requestAnimationFrame(() => back.current?.focus({ preventScroll: true }))
                          }}
                        >
                          <span className="ib-name">
                            <StatusIcon status={scene.status} />
                            <span className="ellipsis" dir="auto">
                              {scene.title || t("scene")}
                            </span>
                            {!("phase" in scene) && scene.urgent && (
                              <Flag size={14} aria-label={t("notePriority")} className="ib-flag" />
                            )}
                          </span>
                          {"phase" in scene ? (
                            <span className="ib-date" data-review={scene.phase}>
                              {t(phases[scene.phase])}
                            </span>
                          ) : (
                            <span className="ib-date" data-due={due(scene)}>
                              {scene.deadline === today
                                ? t("adlToday")
                                : scene.deadline
                                  ? date(
                                      scene.deadline,
                                      scene.deadline.slice(0, 4) === today.slice(0, 4) ? short : full,
                                    )
                                  : t("adlUndated")}
                            </span>
                          )}
                          <small className="ib-source">
                            <span className="ellipsis" dir="auto">
                              {projectLabel(scene)}
                            </span>
                            #{scene.position}
                          </small>
                          <small className="ellipsis" dir="auto">
                            {"phase" in scene
                              ? scene.reviewer || t("rqNoReviewer")
                              : scene.writer || t("noteUnassigned")}
                          </small>
                        </Button>
                      ))}
                    </div>
                    {data.total > data.size && <Pages data={data} go={(page) => change({ page })} />}
                  </>
                )}
              </section>
              <section className="ib-detail" key={current && identity(current)}>
                {data && data.total > 0 && !current && <div className="ib-empty">{t("relChooseScene")}</div>}
                {current && (
                  <>
                    <div className="ib-scroll">
                      <Button
                        ref={back}
                        className="ib-back"
                        variant="ghost"
                        size="sm"
                        onPress={() => {
                          show(false)
                          requestAnimationFrame(() =>
                            list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus(),
                          )
                        }}
                      >
                        <ArrowLeft />
                        {t("back")}
                      </Button>
                      <small dir="auto">
                        {projectLabel(current)} · #{current.position}
                      </small>
                      <h3 dir="auto">{current.title || t("scene")}</h3>
                      {"phase" in current ? (
                        <ReviewDetails entry={current} />
                      ) : (
                        <>
                          <div className="ib-status">
                            <StatusIcon status={current.status} />
                            {t(current.status)}
                            {current.urgent && (
                              <span className="ib-flag">
                                <Flag size={13} />
                                {t("notePriority")}
                              </span>
                            )}
                          </div>
                          <dl>
                            <dt>
                              <UserRound size={14} />
                              {t("axWriter")}
                            </dt>
                            <dd dir="auto">{current.writer || t("noteUnassigned")}</dd>
                            <dt>
                              <CalendarDays size={14} />
                              {t("wgtDeadline")}
                            </dt>
                            <dd data-due={due(current)}>
                              {current.deadline ? date(current.deadline) : t("adlUndated")}
                            </dd>
                            <dt>{t("pcWords")}</dt>
                            <dd>{number.format(current.words)}</dd>
                            <dt>{t("wgtLines")}</dt>
                            <dd>{number.format(current.lines)}</dd>
                          </dl>
                          <h4>{t("axBrief")}</h4>
                          {current.brief ? (
                            <p dir="auto">{current.brief}</p>
                          ) : (
                            <small>{t("ibNoBrief")}</small>
                          )}
                        </>
                      )}
                    </div>
                    <div className="ib-action" data-reviewing={editorial}>
                      {"phase" in current && (
                        <Button isDisabled={busy} onPress={() => leave(current, "review")}>
                          {busy && target === "review" ? <Spinner size="sm" /> : <ClipboardCheck />}
                          {t("rqOpen")}
                        </Button>
                      )}
                      <Button
                        isDisabled={busy}
                        variant={editorial ? "secondary" : "primary"}
                        onPress={() => leave(current, "script")}
                      >
                        {busy && target === "script" ? <Spinner size="sm" /> : <ArrowUpRight />}
                        {t("objBack")}
                      </Button>
                    </div>
                  </>
                )}
              </section>
            </div>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {confirmation && (
        <Popup
          title={t(target === "review" ? "rqOpen" : "objBack")}
          button={t("open")}
          danger
          close={() => ask(undefined)}
          submit={() => enter(confirmation, target)}
        >
          <p>{t("readerDiscard")}</p>
        </Popup>
      )}
    </>
  )
}
