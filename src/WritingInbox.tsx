import { useContext, useEffect, useRef, useState } from "react"
import { Button, Modal, Pagination, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  ArrowDownWideNarrow,
  CalendarDays,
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
import type { Opened } from "./projectAccess"
import { useToday } from "./TargetForm"
import { Icon, Menu, Popup, StatusIcon } from "./ui"
import { WorldSearch } from "./WorldLinks"
import "./knowledge-editor.css"
import "./writing-inbox.css"

const filters = [
  ["all", "ibOpen", Inbox],
  ["late", "axLate", CalendarClock],
  ["today", "axToday", CalendarCheck],
  ["week", "ibWeek", CalendarDays],
  ["undated", "adlUndated", CalendarOff],
  ["urgent", "notePriority", Flag],
] as const
const orders = { deadline: "wgtDeadline", priority: "rsPriority", project: "ibProject" } as const
type Filter = (typeof filters)[number][0]
type Order = keyof typeof orders
type View = { writer: string; projectId?: string; filter: Filter; order: Order; query: string; page: number }
type Scene = {
  id: string
  revision: number
  project: string
  sceneId: string
  position: number
  deadline: string
  urgent: boolean
  title: string
  status: "draft" | "review"
  words: number
  lines: number
  version: number
  writer: string
  brief: string
}
type Page = {
  items: Scene[]
  projects: { id: string; revision: number; title: string; count: number }[]
  writers: string[]
  counts: Record<Filter, number>
  page: number
  size: number
  total: number
}
type Props = {
  username?: string
  close: () => void
  open: (opened: Opened, sceneId: string) => void
  confirmLeave?: (item: Scene) => boolean
}
const defaults: View = { writer: "all", filter: "all", order: "deadline", query: "", page: 0 }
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

export default function WritingInbox({ username, close, open, confirmLeave }: Props) {
  const t = useT(),
    locale = useContext(Language),
    today = useToday()
  const [view, set] = useState<View>(() => ({ ...defaults, writer: username ? "mine" : "all" }))
  const [result, receive] = useState<{ view: View; today: string; data: Page }>()
  const [error, fail] = useState<unknown>()
  const [selection, select] = useState("")
  const [warning, warn] = useState<unknown>()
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
  const { writer, query, filter, order, projectId } = view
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
      call<Page>("writingInbox", { ...view, today })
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

  function change(patch: Partial<View>) {
    set({ ...view, page: 0, ...patch })
    fail(undefined)
    warn(undefined)
    select("")
    show(false)
  }
  async function enter(scene: Scene) {
    if (busy) return
    wait(true)
    ask(undefined)
    const { id, revision, sceneId, version } = scene
    try {
      const next = await call<Opened>("openAssignment", { id, revision, sceneId, version })
      if (alive.current) open(next, sceneId)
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
  const writers = [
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
  if (!writers.some((w) => w.id === writer)) writers.push({ id: writer, label: t("axUnavailable") })
  const filtered = writer !== "all" || projectId || filter !== "all" || query
  const short = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" })
  const full = new Intl.DateTimeFormat(locale, { dateStyle: "medium" })
  const date = (iso: string, format = full) => format.format(new Date(iso + "T12:00:00"))
  const due = (scene: Scene) =>
    !scene.deadline ? "none" : scene.deadline < today ? "late" : scene.deadline === today ? "today" : "later"
  const number = new Intl.NumberFormat(locale)
  const duplicates = new Set<string>(),
    seen = new Set<string>()
  for (const project of source?.projects ?? []) {
    if (seen.has(project.title)) duplicates.add(project.title)
    seen.add(project.title)
  }
  const projectLabel = (s: Scene) => (duplicates.has(s.project) ? s.project + " · " + s.id : s.project)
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
                {(warning as Failure).code === "conflict" ? t("ibStale") : failure(t, warning)}
              </div>
            )}
            <div className="ib-layout" data-detail={detail && !!current} inert={busy}>
              <aside className="ib-rail">
                <Lookup
                  label={t("axWriter")}
                  selected={writer}
                  rows={writers}
                  choose={(writer) => change({ writer })}
                />
                <Lookup
                  label={t("ibProject")}
                  selected={projectId ?? "*"}
                  rows={projects}
                  choose={(id) => change({ projectId: id === "*" ? undefined : id })}
                />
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
                    label={t("ibFilter")}
                    value={query}
                    update={(q) => change({ query: Array.from(q).slice(0, 160).join("") })}
                  />
                  <Menu
                    label={t("dvSort") + " · " + t(orders[order])}
                    items={Object.entries(orders).map(([id, key]) => ({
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
                        onPress={() => change({ ...defaults, projectId: undefined })}
                      >
                        {t("findReset")}
                      </Button>
                    ) : (
                      <p>{t("ibEmpty")}</p>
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
                            {scene.urgent && (
                              <Flag size={14} aria-label={t("notePriority")} className="ib-flag" />
                            )}
                          </span>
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
                          <small className="ib-source">
                            <span className="ellipsis" dir="auto">
                              {projectLabel(scene)}
                            </span>
                            #{scene.position}
                          </small>
                          <small className="ellipsis" dir="auto">
                            {scene.writer || t("noteUnassigned")}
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
                      {current.brief ? <p dir="auto">{current.brief}</p> : <small>{t("ibNoBrief")}</small>}
                    </div>
                    <div className="ib-action">
                      <Button
                        isDisabled={busy}
                        onPress={() => (confirmLeave?.(current) ? ask(current) : void enter(current))}
                      >
                        {busy ? <Spinner size="sm" /> : <ArrowUpRight />}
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
          title={t("objBack")}
          button={t("open")}
          danger
          close={() => ask(undefined)}
          submit={() => enter(confirmation)}
        >
          <p>{t("readerDiscard")}</p>
        </Popup>
      )}
    </>
  )
}
