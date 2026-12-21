import { Button, Modal, SearchField, Spinner } from "@heroui/react"
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  BookOpen,
  CalendarCheck,
  CalendarOff,
  CalendarRange,
  Check,
  ChevronDown,
  ClipboardList,
  FileDown,
  ListFilter,
  Pencil,
  RefreshCw,
  UsersRound,
  X,
} from "lucide-react"
import {
  type ReactNode,
  type SetStateAction,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { call, download, type Failure } from "./api"
import {
  changes,
  summary,
  calendarFocus,
  calendarTotals,
  firstWritingDay,
  scheduleCsv,
  type CalendarView,
  type Order,
  type PlanRow,
  type Slice,
  type Task,
} from "./assignments"
import { DeadlineCalendar, DeadlineView } from "./DeadlineCalendar"
import { DeadlinePlan } from "./DeadlinePlan"
import {
  assignmentSelection,
  collectSchedule,
  writingSet,
  type ScheduleCatalog,
  type SchedulePage as Page,
  type ScheduleView as View,
  type ScheduleSummary,
} from "./schedulePages"
import { Windowed } from "./Windowed"
import { Language, failure, useT } from "./i18n"
import { AssignmentRows, EditForm, filters, sorts, type Edit } from "./SceneAssignments"
import { Pager } from "./ScriptRoster"
import { scopeOptions, useToday } from "./TargetForm"
import { Lookup } from "./KnowledgeEditor"
import { Icon, Menu, SelectionMark } from "./ui"
import type { UnsentEdits } from "./sceneDraft"
import { ScheduleWriting } from "./ScheduleWriting"
import type { WritingSet, WritingVisit } from "./scheduleWritingModel"
import "./script-assignments.css"

type Props = {
  id: string
  revision: number
  title: string
  current?: string
  selection?: string[]
  account?: string
  unsentEdits?: UnsentEdits
  close: (revision: number) => void
  visit?: (scene: string) => void
  writer?: (visit: WritingVisit) => ReactNode
  denied?: () => void
}
type Plan = { rows: PlanRow[]; skipped: number; start: string }
type Draft = { rows: Task[]; edit: Edit }
const conflict = (e: unknown) => (e as Failure)?.code === "conflict"
const draft = (rows: Task[]): Draft => ({ rows, edit: { ids: rows.map((row) => row.id), patch: {} } })

export default function ScriptAssignments({
  id,
  revision: initialRevision,
  title,
  current,
  selection,
  account,
  unsentEdits,
  close,
  visit,
  writer: renderWriter,
  denied,
}: Props) {
  const t = useT()
  const [work, begin] = useState<WritingSet>()
  const [workingRevision, advance] = useState<number>()
  const revision = workingRevision ?? initialRevision
  const loadWork = useRef<AbortController | undefined>(undefined)
  const listRef = useRef<HTMLDivElement>(null)
  const launch = useRef<HTMLButtonElement>(null)
  const returnScroll = useRef<number | undefined>(undefined)
  const refreshIds = useRef<string[]>([])
  const language = useContext(Language)
  const today = useToday()
  const formatter = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: "medium" }), [language])
  const date = (s: string) => (s ? formatter.format(new Date(s + "T12:00:00")) : "—")
  const count = (n: number) => n.toLocaleString(language)
  // Inspectors and card selections open the editor directly.
  const single = !visit && (current || selection)
  const [view, show] = useState<View>({
    query: "",
    filter: "all",
    offset: 0,
    locate: current,
    board: { order: "script", workload: false },
  })
  const [page, receive] = useState<Page>()
  const [plan, propose] = useState<Plan>()
  // Keep the calendar mounted during a page request to retain keyboard focus.
  const [overview, summarize] = useState<ScheduleSummary>()
  const { calendar, order, workload, writer, scope } = view.board
  const [catalog, setCatalog] = useState<ScheduleCatalog>()
  const [requestScopes, loadScopes] = useState(false)
  const [scopeError, scopeWarning] = useState<unknown>()
  const revealCalendar = useRef(false)
  const currentCatalog = catalog?.revision === revision ? catalog : undefined
  const options = useMemo(
    () =>
      scopeOptions(
        [{ id: "project", kind: "project", name: "", depth: 0, count: 0 }, ...(currentCatalog?.scopes ?? [])],
        t,
      ),
    [currentCatalog, t],
  )
  const scopeLabel = scope && options.find((s) => s.id === scope)?.label
  useEffect(() => {
    if (currentCatalog || (!requestScopes && (!scope || scopeError)) || single || work) return
    const task = new AbortController()
    void call<ScheduleCatalog>(
      "sceneAssignments",
      {
        id,
        revision,
        view: { today, board: { scopes: true } },
      },
      task.signal,
    )
      .then((result) => {
        if (task.signal.aborted) return
        if (result.revision !== revision) throw { code: "conflict" }
        setCatalog(result)
        scopeWarning(undefined)
        loadScopes(false)
      })
      .catch((e) => {
        if (!task.signal.aborted) {
          scopeWarning(e)
          loadScopes(false)
        }
      })
    return () => task.abort()
  }, [id, revision, today, single, work, currentCatalog, requestScopes, scope, scopeError])
  const days = useMemo(() => new Map(Object.entries(overview?.days ?? {})), [overview])
  const agenda = useMemo(
    () => calendar && calendarTotals(days, overview?.undated ?? 0, calendar.focus),
    [calendar, days, overview],
  )
  const [orders, remember] = useState<{ list: Order; calendar: Order }>({
    list: "script",
    calendar: "deadline",
  })
  const [pending, change] = useState<Draft>()
  const [selected, select] = useState(new Map<string, Task>())
  const [busy, wait] = useState(false)
  const [saved, report] = useState(0)
  const [error, warn] = useState<unknown>()
  const [discard, confirm] = useState(false)
  const editing = !!pending
  const patch = useMemo(() => pending && changes(pending.rows, pending.edit.patch), [pending])
  const dirty = !!patch?.scenes.length

  useEffect(() => () => loadWork.current?.abort(), [])
  useLayoutEffect(() => {
    if (work || !page || returnScroll.current === undefined) return
    const top = returnScroll.current
    returnScroll.current = undefined
    if (listRef.current) listRef.current.scrollTop = top
    launch.current?.focus({ preventScroll: true })
  }, [work, page])
  useEffect(() => {
    if (editing || work) return
    const task = new AbortController()
    receive(undefined)
    warn(undefined)
    const timer = window.setTimeout(
      () => {
        const byId = (ids: string[]) => assignmentSelection(id, revision, today, ids, task.signal)
        async function read() {
          if (single) return { rows: await byId(typeof single === "string" ? [single] : single) }
          if (refreshIds.current.length) {
            const rows = await byId(refreshIds.current)
            if (task.signal.aborted) return
            refreshIds.current = []
            select(new Map(rows.map((r) => [r.id, r])))
          }
          return call<Page>("sceneAssignments", { id, revision, view: { ...view, today } }, task.signal)
        }
        void read()
          .then((result) => {
            if (task.signal.aborted || !result) return
            if (!("board" in result)) change(draft(result.rows))
            else {
              if (revealCalendar.current && view.board.calendar) {
                revealCalendar.current = false
                const next = calendarFocus(Object.keys(result.board.days), today)
                const current = view.board.calendar
                if (next.mode !== current.mode || next.focus !== current.focus) {
                  show({ ...view, board: { ...view.board, calendar: next } })
                  return
                }
              }
              receive(result)
              summarize(result.board)
            }
          })
          .catch((e) => {
            if (!task.signal.aborted) warn(e)
          })
      },
      view.query && !view.offset ? 160 : 0,
    )
    return () => {
      task.abort()
      window.clearTimeout(timer)
    }
  }, [id, revision, view, today, single, editing, work])

  useLayoutEffect(() => {
    if (!dirty) return
    function guard(e: Event) {
      e.preventDefault()
      if (e.type === "plotema:before-close" && !busy) confirm(true)
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    const previous = unsentEdits?.current
    if (unsentEdits) {
      unsentEdits.current = () =>
        JSON.stringify(
          {
            assignment: { id, revision, edit: patch },
            ...(previous ? { scene: JSON.parse(previous()) } : {}),
          },
          null,
          2,
        )
    }
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
      if (unsentEdits) unsentEdits.current = previous
    }
  }, [busy, dirty, id, revision, patch, unsentEdits])

  function finish() {
    if (!editing || single) return close(revision)
    confirm(false)
    change(undefined)
    warn(undefined)
  }

  function dismiss() {
    if (busy || plan) return
    if (dirty) confirm(true)
    else finish()
  }

  function pick(ids: string[], checked: boolean) {
    const next = new Map(selected)
    const keys = new Set(ids)
    for (const row of page?.rows ?? []) {
      if (!keys.has(row.id)) continue
      if (checked) next.set(row.id, row)
      else next.delete(row.id)
    }
    select(next)
    report(0)
  }

  async function apply() {
    if (!pending || !dirty || busy) return
    wait(true)
    warn(undefined)
    try {
      await call("assignScenes", { id, revision, edit: patch })
      report(patch.scenes.length)
      select(new Map())
      finish()
    } catch (e) {
      if (!conflict(e)) return warn(e)
      // A changed script also rejects the read. Keep the author's draft in either case.
      try {
        const latest = await assignmentSelection(id, revision, today, pending.edit.ids)
        const refreshed = new Map(latest.map((row) => [row.id, row]))
        const rows = pending.rows.map((row) => refreshed.get(row.id)!)
        const changed = new Set(rows.filter((r, i) => r.version !== pending.rows[i].version).map((r) => r.id))
        rows.sort((a, b) => Number(changed.has(b.id)) - Number(changed.has(a.id)))
        change({ rows, edit: { ...pending.edit, changed, ids: rows.map((r) => r.id) } })
        select((prior) => new Map(Array.from(prior, ([key, row]) => [key, refreshed.get(key) ?? row])))
      } catch (readError) {
        warn(readError)
      }
    } finally {
      wait(false)
    }
  }

  const list = page?.rows ?? []
  const visible = list.filter((row) => selected.has(row.id)).length
  const chosen = Array.from(selected.values()).sort((a, b) => a.index - b.index)
  const totals = summary(chosen)
  const navigate = (next: Partial<View>) => {
    if (
      calendar &&
      (next.query !== undefined ||
        next.filter ||
        (next.board && (next.board.scope !== scope || next.board.writer !== writer)))
    ) {
      revealCalendar.current = true
    }
    show({ ...view, locate: undefined, offset: 0, ...next })
    receive(undefined)
    report(0)
  }
  function switchCalendar(next: SetStateAction<CalendarView | undefined>) {
    revealCalendar.current = false
    show((old) => {
      const current = old.board.calendar
      const value = typeof next === "function" ? next(current) : next
      if (current === value) return old
      return {
        ...old,
        offset: 0,
        locate: undefined,
        board: { ...old.board, calendar: value, order: value ? orders.calendar : orders.list },
      }
    })
    report(0)
  }

  function adjust(next: Partial<View["board"]>) {
    navigate({ board: { ...view.board, ...next } })
  }

  async function refresh() {
    if (busy) return
    if (single) return show({ ...view })
    wait(true)
    try {
      const latest = await call<{ revision: number }>("scriptPage", { id })
      advance(latest.revision)
      scopeWarning(undefined)
      refreshIds.current = [...selected.keys()]
      receive(undefined)
      show({ ...view, offset: page?.offset ?? view.offset, locate: undefined })
    } catch (e) {
      if ((e as Failure)?.code === "forbidden") denied?.()
      warn(e)
    } finally {
      wait(false)
    }
  }

  async function handoff(action: "plan" | "csv" | "write" | "selection") {
    if (busy || !page) return
    wait(true)
    warn(undefined)
    try {
      if (action === "selection" || action === "write") {
        const task = new AbortController()
        loadWork.current = task
        if (action === "selection") {
          const matches = await collectSchedule("selection", id, revision, today, view, {
            snapshot: page.board.snapshot,
            signal: task.signal,
          })
          if (task.signal.aborted) return
          if (matches.length !== page.matches || !page.board.snapshot) throw { code: "conflict" }
          // Preserve checks outside the filter. Never replace a reviewed
          // version silently if someone edited an already checked scene.
          const next = new Map(selected)
          for (const row of matches) {
            const previous = selected.get(row.id)
            if (previous && previous.version !== row.version) throw { code: "conflict" }
            next.set(row.id, row)
          }
          select(next)
          report(0)
          return
        }
        const rows = await writingSet(id, revision, today, view, page, chosen, task.signal)
        if (task.signal.aborted) return
        returnScroll.current = listRef.current?.scrollTop ?? 0
        show({ ...view, offset: page.offset, locate: undefined })
        receive(undefined)
        const label = chosen.length
          ? t("cbSelection")
          : [scopeLabel, writer || t(filters[view.filter]), view.query, period].filter(Boolean).join(" · ")
        begin({ label, rows })
      } else if (action === "csv") {
        const rows = chosen.length ? chosen : await collectSchedule("csv", id, revision, today, view)
        await download(
          [title, t("axSchedule"), "r" + revision].join(" - "),
          "csv",
          scheduleCsv(rows, revision),
        )
      } else if (calendar) {
        const rows = chosen.length ? chosen : await collectSchedule("plan", id, revision, today, view)
        const active = rows.filter((row) => row.status !== "final")
        if (!active.length) throw { code: "conflict" }
        propose({
          rows: active,
          skipped: rows.length - active.length,
          start: firstWritingDay(calendar, today),
        })
      }
    } catch (e) {
      if ((e as Failure)?.code === "forbidden") denied?.()
      warn((action === "write" || action === "selection") && conflict(e) ? { code: "saChanged" } : e)
    } finally {
      loadWork.current = undefined
      wait(false)
    }
  }

  async function reloadPlan() {
    if (!plan) return
    // Refresh the exact proposal, including rows that have moved outside
    // the filter. A capacity change on a different row also needs a preview.
    const all = await collectSchedule("plan", id, revision, today, {
      offset: 0,
      query: "",
      filter: "all",
      board: { order: "script", workload: false },
    })
    const fresh = new Map(all.map((row) => [row.id, row]))
    const rows = plan.rows.map((row) => {
      const latest = fresh.get(row.id)
      if (!latest || latest.status === "final") throw { code: "conflict" }
      return latest
    })
    propose({ ...plan, rows })
  }
  const exact = calendar?.mode === "day" ? calendar.focus : calendar?.mode === "undated" ? "" : undefined
  const period = !calendar
    ? ""
    : calendar.mode === "undated"
      ? t("adlUndated")
      : calendar.mode === "day"
        ? date(calendar.focus)
        : new Date(calendar.focus + "T12:00:00").toLocaleDateString(language, {
            month: "long",
            year: "numeric",
          })
  const canPlan = !!page && !!(chosen.length ? totals.open : page.board.open)
  const showWriter = (name?: string) => {
    adjust({ writer: name, workload: window.matchMedia("(min-width: 901px)").matches && workload })
  }
  if (work && renderWriter)
    return (
      <ScheduleWriting
        id={id}
        set={work}
        revision={revision}
        render={renderWriter}
        denied={denied}
        finish={(version, stale) => {
          advance(version)
          // A narrow window can show either the workload rail or the schedule.
          // Preserve the writer filter, but return to the actual scene rows.
          if (workload && !window.matchMedia("(min-width: 901px)").matches)
            show({ ...view, board: { ...view.board, workload: false } })
          refreshIds.current = [...selected.keys()]
          begin(undefined)
          if (stale) report(0)
        }}
      />
    )
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy && !dirty && !plan}
      isKeyboardDismissDisabled={busy || !!plan}
      onOpenChange={(open) => {
        if (!open) dismiss()
      }}
    >
      <Modal.Container className="ax-shell" size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="ax-dialog sa-paged" aria-label={t("axTitle")}>
          <Modal.Header className="ax-head">
            {editing && !single ? (
              <Icon label={t("back")} run={dismiss} disabled={busy}>
                <ArrowLeft />
              </Icon>
            ) : (
              <ClipboardList size={18} />
            )}
            <Modal.Heading>{t(editing ? "axEdit" : "axTitle")}</Modal.Heading>
            <small className="ellipsis">
              {title} · #{revision}
            </small>
            <span className="spacer" />
            {!editing && !single && (
              <Icon
                label={t("axCSV")}
                disabled={busy || !page || !(chosen.length || page.matches)}
                run={() => void handoff("csv")}
              >
                <FileDown />
              </Icon>
            )}
            {!editing && (
              <Icon label={t("saRefresh")} disabled={busy} run={() => void refresh()}>
                <RefreshCw />
              </Icon>
            )}
            {(!editing || single) && (
              <Icon label={t("close")} run={dismiss} disabled={busy}>
                <X />
              </Icon>
            )}
          </Modal.Header>
          {!!error && (
            <div className="ax-warning" role="alert">
              {(error as Failure)?.code === "saChanged"
                ? t("saChanged")
                : conflict(error)
                  ? t("axStale")
                  : failure(t, error)}
            </div>
          )}
          {pending ? (
            <EditForm
              project={{ id, revision }}
              busy={busy || discard}
              edit={pending.edit}
              rows={pending.rows}
              change={(edit) => change({ ...pending, edit })}
              account={account}
              date={date}
            />
          ) : (
            <div className={workload ? "ax-layout" : "sa-main"} data-rail={workload} inert={busy}>
              {workload && (
                <aside className="ax-rail">
                  <div className="ax-team">
                    <div className="row">
                      <h3>{t("axWriters")}</h3>
                      <span className="spacer" />
                      <Icon label={t("back")} run={() => adjust({ workload: false })}>
                        <ArrowLeft />
                      </Icon>
                    </div>
                    <Button size="sm" variant="ghost" aria-pressed={!writer} onPress={() => showWriter()}>
                      {t(filters[view.filter])}
                    </Button>
                    {!page && !error && <Spinner aria-label={t("loading")} />}
                    {page && !page.board.team.length && <small>{t("noResults")}</small>}
                    {page && (
                      <Windowed items={page.board.team} label={t("axWriters")} size={30}>
                        {(member) => (
                          <Button
                            size="sm"
                            key={member.key}
                            variant="ghost"
                            aria-pressed={writer === member.writer}
                            aria-label={member.writer}
                            onPress={() => showWriter(member.writer)}
                          >
                            <span className="ax-pair">
                              <b dir="auto" className="ellipsis">
                                {member.writer}
                              </b>
                              <small>
                                {count(member.words)} {t("words")}
                              </small>
                            </span>
                            <strong>{count(member.scenes)}</strong>
                          </Button>
                        )}
                      </Windowed>
                    )}
                  </div>
                </aside>
              )}
              <div className="ax-main">
                {!single && (
                  <div className="sa-page-tools">
                    <div className="sa-scope">
                      <Lookup
                        key={scope && !currentCatalog ? "refresh" : "ready"}
                        rows={options}
                        label={t("wgtScope")}
                        selected={scope ?? "project"}
                        placeholder={scope ? t("locMissing") : undefined}
                        onOpen={() => {
                          if (!currentCatalog) {
                            scopeWarning(undefined)
                            loadScopes(true)
                          }
                        }}
                        choose={(key) =>
                          navigate({
                            filter: "all",
                            board: {
                              ...view.board,
                              scope: key === "project" ? undefined : key,
                              writer: undefined,
                            },
                          })
                        }
                      />
                      {requestScopes && <Spinner size="sm" aria-label={t("loading")} />}
                    </div>
                    {!!scopeError && <small role="alert">{failure(t, scopeError)}</small>}
                    <SearchField
                      aria-label={t("axFilter")}
                      value={view.query}
                      onChange={(query) => navigate({ query })}
                    >
                      <SearchField.Group>
                        <SearchField.SearchIcon />
                        <SearchField.Input maxLength={160} placeholder={t("axFilter")} />
                        <SearchField.ClearButton aria-label={t("clear")} />
                      </SearchField.Group>
                    </SearchField>
                    <Menu
                      label={t("filter")}
                      valueLabel={t(filters[view.filter])}
                      select={(filter) =>
                        navigate({ filter: filter as Slice, board: { ...view.board, writer: undefined } })
                      }
                      items={(Object.keys(filters) as Slice[])
                        .filter((key) => key !== "mine" || account)
                        .map((key) => ({
                          id: key,
                          label: t(filters[key]),
                          icon: key === view.filter ? <Check /> : undefined,
                        }))}
                    >
                      <ListFilter />
                      <span className="ellipsis">{t(filters[view.filter])}</span>
                      <ChevronDown />
                    </Menu>
                    <Menu
                      label={t("dvSort")}
                      style="ax-order"
                      items={(Object.keys(sorts) as Order[]).map((k) => ({
                        id: k,
                        label: t(sorts[k]),
                        icon: k === order ? <Check /> : undefined,
                      }))}
                      select={(value) => {
                        const order = value as Order
                        remember({ ...orders, [calendar ? "calendar" : "list"]: order })
                        adjust({ order })
                      }}
                    >
                      <ArrowDownWideNarrow />
                      <span className="ellipsis">{t(sorts[order])}</span>
                      <ChevronDown />
                    </Menu>
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={t("axWriters")}
                      aria-pressed={workload}
                      className="sa-load"
                      onPress={() => adjust({ workload: !workload })}
                    >
                      <UsersRound />
                      <span className="ellipsis">{t("axWriters")}</span>
                    </Button>
                    {writer && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="sa-writer"
                        aria-label={t("clear") + " · " + writer}
                        onPress={() => adjust({ writer: undefined })}
                      >
                        <span className="ellipsis">{writer}</span>
                        <X />
                      </Button>
                    )}
                    <DeadlineView
                      calendar={!!calendar}
                      change={(on) => switchCalendar(on ? calendarFocus(days.keys(), today) : undefined)}
                    />
                  </div>
                )}
                <div className={calendar ? "adl-layout" : "adl-list"}>
                  {calendar && agenda && (
                    <DeadlineCalendar view={calendar} agenda={agenda} today={today} change={switchCalendar} />
                  )}
                  <div className="ax-grid">
                    {calendar && (
                      <div className="adl-heading">
                        <h3>
                          {period} <small>{page && count(page.matches)}</small>
                        </h3>
                        {exact !== undefined && chosen.some((r) => r.deadline !== exact) && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onPress={() =>
                              change({
                                rows: chosen,
                                edit: { ids: chosen.map((r) => r.id), patch: { deadline: exact } },
                              })
                            }
                          >
                            {exact ? <CalendarCheck /> : <CalendarOff />}
                            {t(exact ? "adlSet" : "adlClear")}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          isDisabled={!canPlan}
                          onPress={() => void handoff("plan")}
                        >
                          <CalendarRange />
                          {t("adlPlan")}
                        </Button>
                      </div>
                    )}
                    {page && page.matches > page.pageSize && (
                      <div className="sa-pager">
                        <Button
                          size="sm"
                          variant="ghost"
                          isDisabled={busy || !!error}
                          onPress={() => void handoff("selection")}
                        >
                          <span className="ellipsis">{t("axAll")}</span>
                        </Button>
                        <Pager
                          roster
                          count={page.matches}
                          step={page.pageSize}
                          offset={page.offset}
                          move={(offset) => navigate({ offset })}
                        />
                      </div>
                    )}
                    {!!list.length && (
                      <div className="ax-line ax-legend">
                        <SelectionMark
                          label={t("axPage")}
                          checked={visible === list.length}
                          partial={visible > 0 && visible < list.length}
                          set={(v) =>
                            pick(
                              list.map((r) => r.id),
                              v,
                            )
                          }
                        />
                        <div className="ax-columns">
                          <span>{t("scene")}</span>
                          <span>{t("axWriter")}</span>
                          <span>{t("wgtDeadline")}</span>
                          <span>{t("pcWords")}</span>
                          <span>{t("wgtLines")}</span>
                        </div>
                      </div>
                    )}
                    <div className="ax-rows" ref={listRef} key={JSON.stringify(view)}>
                      {!page && !error && (
                        <div className="ax-empty">
                          <Spinner aria-label={t("loading")} />
                        </div>
                      )}
                      {page && !list.length && (
                        <div className="ax-empty">
                          {calendar && (days.size || page.board.undated) ? (
                            <>
                              {t("adlEmpty")}
                              <Button
                                size="sm"
                                variant="secondary"
                                onPress={() => switchCalendar(calendarFocus(days.keys(), today))}
                              >
                                {t("adlFind")}
                              </Button>
                            </>
                          ) : (
                            t("noResults")
                          )}
                        </div>
                      )}
                      {page && (
                        <AssignmentRows
                          list={list}
                          selected={selected}
                          current={current}
                          pick={pick}
                          start={([key]) => change(draft(list.filter((r) => r.id === key)))}
                          write={([key]) => visit?.(key)}
                          today={today}
                          date={date}
                          busy={busy}
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
          {plan && (
            <DeadlinePlan
              id={id}
              revision={revision}
              rows={plan.rows}
              skipped={plan.skipped}
              initial={plan.start}
              date={date}
              reload={reloadPlan}
              close={() => {
                propose(undefined)
                show({ ...view })
              }}
              done={(changed, first) => {
                propose(undefined)
                switchCalendar({ focus: first, mode: "month" })
                select(new Map())
                report(changed)
              }}
            />
          )}
          <Modal.Footer className="ax-footer">
            {discard ? (
              <>
                <b role="alert">{t("axDiscard")}</b>
                <span className="spacer" />
                <Button variant="secondary" size="sm" onPress={() => confirm(false)}>
                  {t("wcKeep")}
                </Button>
                <Button variant="danger" size="sm" onPress={finish}>
                  {t("recDrop")}
                </Button>
              </>
            ) : pending ? (
              <>
                <span>
                  {t("changes")} · {count(patch!.scenes.length)} / {count(pending.rows.length)}
                </span>
                <span className="spacer" />
                <Button size="sm" variant="secondary" isDisabled={busy} onPress={dismiss}>
                  {t("cancel")}
                </Button>
                <Button size="sm" isDisabled={busy || !dirty || conflict(error)} onPress={() => void apply()}>
                  <Check />
                  {t("accessSave")}
                </Button>
              </>
            ) : (
              !single && (
                <>
                  {chosen.length ? (
                    <>
                      <Icon
                        label={t("lkReset")}
                        disabled={busy}
                        run={() => {
                          refreshIds.current = []
                          select(new Map())
                          if (error) show({ ...view })
                        }}
                      >
                        <X />
                      </Icon>
                      <div className="ax-pair sa-selection">
                        <b>
                          {t("takeSelected")} · {count(chosen.length)}{" "}
                          {visible < chosen.length &&
                            " · " + t("axOffPage") + " " + count(chosen.length - visible)}
                        </b>
                        <small>
                          {t("pcWords")} · {count(totals.words)} &nbsp; {t("wgtLines")} ·{" "}
                          {count(totals.lines)}
                        </small>
                      </div>
                    </>
                  ) : (
                    saved > 0 && (
                      <span role="status" className="ax-saved">
                        <Check />
                        {t("axSaved")} · {count(saved)}
                      </span>
                    )
                  )}
                  <span className="spacer" />
                  {busy ? (
                    <Spinner aria-label={t("loading")} />
                  ) : (
                    !chosen.length &&
                    !saved &&
                    page && (
                      <small>
                        {t("scenes")} · {count(page.matches)}
                      </small>
                    )
                  )}
                  {renderWriter && (
                    <Button
                      ref={launch}
                      size="sm"
                      variant="secondary"
                      isDisabled={busy || !page || !(chosen.length || page.matches) || !!error}
                      onPress={() => void handoff("write")}
                    >
                      <BookOpen />
                      {t("axWork")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    isDisabled={busy || !chosen.length || !!error}
                    onPress={() => change(draft(chosen))}
                  >
                    <Pencil />
                    {t("axEdit")}
                  </Button>
                </>
              )
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
