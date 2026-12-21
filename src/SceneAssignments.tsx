import { useContext, useEffect, useId, useMemo, useState, type SetStateAction } from "react"
import { Button, Label, Modal, Spinner, TextArea, TextField, Input } from "@heroui/react"
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  History,
  ArrowUpRight,
  BookOpen,
  CalendarClock,
  CalendarRange,
  CalendarCheck,
  CalendarOff,
  Check,
  ChevronDown,
  ClipboardList,
  FileDown,
  Flag,
  ListFilter,
  Pencil,
  RefreshCw,
  RotateCcw,
  UserRound,
  X,
} from "lucide-react"
import { call, download, type Failure } from "./api"
import { failure, Language, useT } from "./i18n"
import { Icon, Menu, Picker, SelectionMark, StatusIcon } from "./ui"
import { DeadlineCalendar, DeadlineView } from "./DeadlineCalendar"
import { DeadlinePlan } from "./DeadlinePlan"
import { AssignmentHistory } from "./AssignmentHistory"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { Lookup } from "./KnowledgeEditor"
import { scopeChoices, useToday, WritingDeadline } from "./TargetForm"
import { catalog, type Book, type Snapshot } from "./writingTargets"
import {
  assignments,
  calendarAgenda,
  calendarStart,
  firstWritingDay,
  type CalendarView,
  changes,
  common,
  late,
  matches,
  scheduleCsv,
  summary,
  workload,
  type Fields,
  type Order,
  type Schedule,
  type Slice,
  type Task,
} from "./assignments"
import type { Project } from "./model"
import "./writing-targets.css"
import "./assignments.css"

type Props = {
  project: Project
  current: string
  account?: string
  seed?: string[]
  close: () => void
  write: (ids: string[], title: string) => void
}
type Data = { book: Book; schedule: Schedule }
export type Edit = { ids: string[]; patch: Partial<Fields>; changed?: Set<string> }
export const filters = {
  all: "recAll",
  open: "axOpen",
  mine: "axMine",
  late: "axLate",
  today: "axToday",
  urgent: "notePriority",
  unassigned: "noteUnassigned",
} as const
export const sorts = {
  script: "scriptOrder",
  deadline: "wgtDeadline",
  words: "wgtLargest",
  writer: "axWriter",
} as const
const conflict = (e: unknown) => (e as Failure)?.code === "conflict"

export default function SceneAssignments(props: Props) {
  const t = useT()
  const { id, revision } = props.project
  const [data, set] = useState<Data>()
  const [error, warn] = useState<unknown>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    warn(undefined)
    Promise.all([
      call<Snapshot>("writingStats", { id, revision }),
      call<Schedule>("sceneAssignments", { id, revision }),
    ])
      .then(([snapshot, schedule]) => {
        if (live) set({ book: catalog(snapshot), schedule })
      })
      .catch((e) => {
        if (live) warn(e)
      })
    return () => {
      live = false
    }
  }, [id, revision, attempt])
  if (data && data.book.snapshot.revision === revision) return <Board key={revision} {...props} {...data} />
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(v) => {
        if (!v) props.close()
      }}
    >
      <Modal.Container placement="center">
        <Modal.Dialog aria-label={t("axTitle")}>
          <Modal.Header>
            <Modal.Heading>{t("axTitle")}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            {error ? (
              <p role="alert">{conflict(error) ? t("axStale") : failure(t, error)}</p>
            ) : (
              <Spinner aria-label={t("loading")} />
            )}
          </Modal.Body>
          <Modal.Footer>
            {!!error && (
              <Button variant="secondary" onPress={() => retry(attempt + 1)}>
                {t("retry")}
              </Button>
            )}
            <Button onPress={props.close}>{t("close")}</Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function Board({ project, current, account, seed, close, write, book, schedule: initial }: Props & Data) {
  const t = useT(),
    language = useContext(Language),
    today = useToday()
  const [schedule, update] = useState(initial)
  const [query, search] = useState("")
  const [scope, choose] = useState("project")
  const [filter, narrow] = useState<Slice>("all")
  const [writer, byWriter] = useState<string>()
  const [view, calendar] = useState<CalendarView>()
  const [listOrder, sortList] = useState<Order>("script")
  const [calendarOrder, sortAgenda] = useState<Order>("deadline")
  const [plan, propose] = useState<{ ids: string[]; skipped: number; start: string }>()
  const order = view ? calendarOrder : listOrder
  const sort = view ? sortAgenda : sortList
  const [selected, select] = useState(new Set<string>())
  const [edit, change] = useState<Edit | undefined>(() =>
    seed?.length ? { ids: seed, patch: {} } : undefined,
  )
  const [error, warn] = useState<unknown>()
  const [busy, lock] = useState(false)
  const [saved, report] = useState(0)
  const [discard, confirm] = useState(false)
  const [rail, toggle] = useState(false)
  useEffect(() => {
    if (!rail) return
    const desktop = window.matchMedia("(min-width: 901px)")
    const hide = () => {
      if (desktop.matches) toggle(false)
    }
    desktop.addEventListener("change", hide)
    return () => desktop.removeEventListener("change", hide)
  }, [rail])
  const { id, revision } = project
  const options = useMemo(() => scopeChoices(book, t).filter((o) => !o.id.startsWith("scene:")), [book, t])
  const all = useMemo(() => assignments(book, schedule, "project"), [book, schedule])
  const rows = useMemo(
    () => (scope === "project" ? all : assignments(book, schedule, scope)),
    [all, book, schedule, scope],
  )
  const { counts } = useMemo(() => workload(rows, today, account), [rows, today, account])
  // A writer is a drill-down into the active filter. Keep the team totals
  // in manuscript order before focusing a particular writer or calendar day.
  const filtered = useMemo(
    () => matches(rows, today, filter, query, "script", account),
    [rows, today, filter, query, account],
  )
  const { team } = useMemo(() => workload(filtered, today, account), [filtered, today, account])
  const results = useMemo(
    () => matches(filtered, today, writer ? `writer:${writer}` : "all", "", order),
    [filtered, today, writer, order],
  )
  const byId = useMemo(() => new Map(all.map((r) => [r.id, r])), [all])
  const agenda = useMemo(
    () => view && calendarAgenda(results, view, today, order),
    [results, view, today, order],
  )
  const list = agenda?.visible ?? results
  const planned = useMemo(() => plan?.ids.map((id) => byId.get(id)!) ?? [], [plan, byId])
  const pending = useMemo(() => edit?.ids.map((id) => byId.get(id)!) ?? [], [edit?.ids, byId])
  const patch = edit ? changes(pending, edit.patch) : undefined
  const dirty = !!patch?.scenes.length
  const chosen = useMemo(() => all.filter((r) => selected.has(r.id)), [all, selected])
  const visible = list.reduce((n, r) => n + Number(selected.has(r.id)), 0)
  const active = selected.size ? chosen : list
  const scopeLabel = options.find((o) => o.id === scope)?.label ?? ""
  const title = writer
    ? [t(filters[filter]), team.find((p) => p.key === writer)?.writer ?? writer].join(" · ")
    : t(filters[filter])
  const count = (n: number) => n.toLocaleString(language)
  const totals = summary(active)
  const day = useMemo(
    () => new Intl.DateTimeFormat(language, { day: "numeric", month: "short", year: "numeric" }),
    [language],
  )
  const date = (s: string) => (s ? day.format(new Date(s + "T12:00:00")) : "—")
  const period = !view
    ? ""
    : view.mode === "undated"
      ? t("adlUndated")
      : view.mode === "day"
        ? date(view.focus)
        : new Date(view.focus + "T12:00:00").toLocaleDateString(language, { month: "long", year: "numeric" })
  const navigate = (next?: SetStateAction<CalendarView | undefined>) => {
    calendar(next)
    report(0)
  }
  const reveal = (from: Task[], slice: Slice, text: string, key?: string) => {
    if (!view) return
    const base = matches(from, today, slice, text, "script", account)
    navigate(calendarStart(key ? matches(base, today, `writer:${key}`, "", "script") : base, today))
  }
  const dismiss = () => {
    if (busy) return
    if (discard) {
      confirm(false)
      return
    }
    if (dirty) {
      confirm(true)
      return
    }
    if (edit) {
      change(undefined)
      warn(undefined)
      return
    }
    close()
  }
  const exact = view?.mode === "day" ? view.focus : view?.mode === "undated" ? "" : undefined
  const start = (ids: string[], patch: Partial<Fields> = {}) => {
    report(0)
    warn(undefined)
    change({ ids, patch })
  }
  const apply = async () => {
    if (!edit || !dirty || busy) return
    warn(undefined)
    lock(true)
    try {
      const next = await call<Schedule>("assignScenes", { id, revision, edit: patch })
      update(next)
      change(undefined)
      select(new Set())
      report(patch!.scenes.length)
    } catch (e) {
      if (conflict(e)) {
        try {
          const latest = await call<Schedule>("sceneAssignments", { id, revision })
          const changed = new Set(
            pending
              .filter(
                (r) => r.version !== (Object.hasOwn(latest.entries, r.id) ? latest.entries[r.id].version : 0),
              )
              .map((r) => r.id),
          )
          update(latest)
          change({
            ...edit,
            changed,
            ids: edit.ids.slice().sort((a, b) => Number(changed.has(b)) - Number(changed.has(a))),
          })
        } catch (err) {
          warn(err)
        }
      } else warn(e)
    } finally {
      lock(false)
    }
  }
  const refresh = async () => {
    lock(true)
    report(0)
    warn(undefined)
    try {
      update(await call<Schedule>("sceneAssignments", { id, revision }))
    } catch (e) {
      warn(e)
    } finally {
      lock(false)
    }
  }
  const csv = async () => {
    warn(undefined)
    try {
      await download(
        [project.title, t("axSchedule"), "r" + revision].join(" - "),
        "csv",
        scheduleCsv(active, revision),
      )
    } catch (e) {
      warn(e)
    }
  }
  const show = (f: Slice, key?: string) => {
    narrow(f)
    byWriter(key)
    reveal(rows, f, query, key)
    toggle(false)
    report(0)
  }
  const pick = (ids: string[], value: boolean) => {
    const next = new Set(selected)
    for (const id of ids) {
      if (value) next.add(id)
      else next.delete(id)
    }
    select(next)
    report(0)
  }
  const savedNotice = saved > 0 && (
    <span className="ax-saved" role="status">
      <Check size={14} />
      {t("axSaved")} · {count(saved)}
    </span>
  )
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy && !dirty}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v) dismiss()
      }}
    >
      <Modal.Container className="ax-shell" size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="ax-dialog" aria-label={t("axTitle")}>
          <Modal.Header className="ax-head">
            {edit ? (
              <Icon label={t("back")} run={dismiss} disabled={busy}>
                <ArrowLeft />
              </Icon>
            ) : (
              <ClipboardList size={18} />
            )}
            <Modal.Heading>{t(edit ? "axEdit" : "axTitle")}</Modal.Heading>
            <small className="ellipsis">
              {project.title} · #{revision}
            </small>
            <span className="spacer" />
            {!edit && (
              <>
                <Icon label={t("saRefresh")} disabled={busy} run={() => void refresh()}>
                  <RefreshCw />
                </Icon>
                <Icon label={t("axCSV")} disabled={busy || !active.length} run={() => void csv()}>
                  <FileDown />
                </Icon>
              </>
            )}
            {!edit && (
              <Icon label={t("close")} run={dismiss} disabled={busy}>
                <X />
              </Icon>
            )}
          </Modal.Header>
          {!!error && (
            <div className="ax-warning" role="alert">
              {conflict(error) ? t("axStale") : failure(t, error)}
            </div>
          )}
          {edit ? (
            <EditForm
              project={project}
              busy={busy}
              edit={edit}
              rows={pending}
              change={change}
              account={account}
              date={date}
            />
          ) : (
            <div className="ax-layout" data-rail={rail}>
              <aside className="ax-rail">
                <div className="ax-scope">
                  <Lookup
                    rows={options}
                    label={t("wgtScope")}
                    selected={scope}
                    choose={(v) => {
                      choose(v)
                      narrow("all")
                      byWriter(undefined)
                      reveal(assignments(book, schedule, v), "all", query)
                      report(0)
                    }}
                  />
                </div>
                <div className="ax-filters">
                  {(Object.keys(filters) as Slice[])
                    .filter((k) => k !== "mine" || account)
                    .map((k) => (
                      <Button
                        key={k}
                        size="sm"
                        variant="ghost"
                        aria-pressed={filter === k}
                        onPress={() => show(k)}
                        aria-label={t(filters[k])}
                      >
                        <span className="ellipsis">{t(filters[k])}</span>
                        <strong data-late={k === "late" && counts[k] > 0}>{count(counts[k])}</strong>
                      </Button>
                    ))}
                </div>
                {team.length > 0 && (
                  <div className="ax-team">
                    <h3>{t("axWriters")}</h3>
                    <Windowed items={team} label={t("axWriters")} size={30}>
                      {(member) => (
                        <Button
                          size="sm"
                          key={member.key}
                          variant="ghost"
                          aria-pressed={writer === member.key}
                          aria-label={member.writer}
                          onPress={() => show(filter, writer === member.key ? undefined : member.key)}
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
                  </div>
                )}
              </aside>
              <div className="ax-main">
                <div className="ax-controls">
                  <Button
                    size="sm"
                    className="ax-small"
                    variant="secondary"
                    aria-label={t("filter")}
                    onPress={() => toggle(true)}
                  >
                    <ListFilter />
                  </Button>
                  <h2 className="ellipsis">
                    {title} <small>{count(results.length)}</small>
                  </h2>
                  <WorldSearch
                    label={t("axFilter")}
                    value={query}
                    update={(s) => {
                      search(s)
                      reveal(rows, filter, s, writer)
                      report(0)
                    }}
                  />
                  <Menu
                    label={t("dvSort")}
                    style="ax-order"
                    items={(Object.keys(sorts) as Order[]).map((k) => ({
                      id: k,
                      icon: k === order ? <Check /> : undefined,
                      label: t(sorts[k]),
                    }))}
                    select={(o) => sort(o as Order)}
                  >
                    <ArrowDownWideNarrow />
                    <span className="ellipsis">{t(sorts[order])}</span>
                    <ChevronDown />
                  </Menu>
                  <DeadlineView
                    calendar={!!view}
                    change={(on) => navigate(on ? calendarStart(results, today) : undefined)}
                  />
                </div>
                <div className={view ? "adl-layout" : "adl-list"}>
                  {view && agenda && (
                    <DeadlineCalendar view={view} agenda={agenda} today={today} change={navigate} />
                  )}
                  <div className="ax-grid">
                    {view && (
                      <div className="adl-heading">
                        <h3>
                          {period} <small>{count(list.length)}</small>
                        </h3>
                        {exact !== undefined && chosen.some((r) => r.deadline !== exact) && (
                          <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={busy}
                            onPress={() =>
                              start(
                                chosen.map((r) => r.id),
                                { deadline: exact },
                              )
                            }
                          >
                            {exact ? <CalendarCheck /> : <CalendarOff />}
                            {t(exact ? "adlSet" : "adlClear")}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          isDisabled={busy || !totals.open}
                          onPress={() =>
                            propose({
                              ids: active.filter((r) => r.status !== "final").map((r) => r.id),
                              skipped: active.length - totals.open,
                              start: firstWritingDay(view, today),
                            })
                          }
                        >
                          <CalendarRange />
                          {t("adlPlan")}
                        </Button>
                      </div>
                    )}
                    <div className="ax-line ax-legend">
                      <SelectionMark
                        label={t("axAll")}
                        checked={!!list.length && visible === list.length}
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
                    <div
                      className="ax-rows"
                      key={JSON.stringify([scope, filter, writer, query, order, period])}
                    >
                      {!list.length && (
                        <div className="ax-empty">
                          <CalendarClock size={24} />
                          {t(view && results.length ? "adlEmpty" : "noResults")}
                          {view && results.length ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              onPress={() => navigate(calendarStart(results, today))}
                            >
                              {t("adlFind")}
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="secondary"
                              onPress={() => {
                                show("all")
                                search("")
                                choose("project")
                                reveal(all, "all", "")
                              }}
                            >
                              {t("recAll")}
                            </Button>
                          )}
                        </div>
                      )}
                      <AssignmentRows
                        list={list}
                        current={current}
                        locateCurrent={
                          scope === "project" &&
                          filter === "all" &&
                          !writer &&
                          !query &&
                          !view &&
                          order === "script"
                        }
                        selected={selected}
                        pick={pick}
                        start={start}
                        write={write}
                        today={today}
                        date={date}
                        busy={busy}
                      />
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
              rows={planned}
              skipped={plan.skipped}
              initial={plan.start}
              date={date}
              update={update}
              close={() => propose(undefined)}
              done={(changed, first) => {
                propose(undefined)
                calendar({ focus: first, mode: "month" })
                select(new Set())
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
                <Button
                  variant="danger"
                  size="sm"
                  onPress={() => {
                    change(undefined)
                    confirm(false)
                    warn(undefined)
                  }}
                >
                  {t("recDrop")}
                </Button>
              </>
            ) : edit ? (
              <>
                <span>
                  {t("changes")} · {count(patch!.scenes.length)} / {count(pending.length)}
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
            ) : rail ? (
              <Button size="sm" onPress={() => toggle(false)}>
                {t("back")}
              </Button>
            ) : (
              <>
                {selected.size > 0 && (
                  <Icon label={t("lkReset")} run={() => select(new Set())}>
                    <X />
                  </Icon>
                )}
                <div className="ax-pair ax-totals">
                  {savedNotice || (
                    <b>
                      {t(selected.size ? "takeSelected" : "scenes")} · {count(active.length)}
                      {selected.size > visible &&
                        " (" + t("axOff") + " · " + count(selected.size - visible) + ")"}
                    </b>
                  )}
                  <small>
                    {t("pcWords")} · {count(totals.words)}　{t("wgtLines")} · {count(totals.lines)}
                  </small>
                </div>
                <span className="spacer" />
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={busy || !active.length}
                  onPress={() =>
                    write(
                      active
                        .slice()
                        .sort((a, b) => a.index - b.index)
                        .map((r) => r.id),
                      [t("axTitle"), scopeLabel, title, !selected.size && period].filter(Boolean).join(" · "),
                    )
                  }
                >
                  <BookOpen />
                  {t("axWork")}
                </Button>
                <Button
                  size="sm"
                  isDisabled={busy || !selected.size}
                  onPress={() => start(chosen.map((r) => r.id))}
                >
                  <Pencil />
                  {t("axEdit")}
                </Button>
              </>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
export function EditForm({
  project,
  edit,
  rows,
  change,
  account,
  date,
  busy,
}: {
  project: Pick<Project, "id" | "revision">
  edit: Edit
  rows: Task[]
  change: (next: Edit) => void
  account?: string
  date: (s: string) => string
  busy: boolean
}) {
  const t = useT()
  const { patch, changed } = edit
  const [history, showHistory] = useState(false)
  const writer = patch.writer ?? common(rows, "writer")
  const brief = patch.brief ?? common(rows, "brief")
  const urgent = patch.urgent ?? common(rows, "urgent")
  const deadline = patch.deadline ?? common(rows, "deadline")
  const set = (v: Partial<Fields>) => change({ ...edit, patch: { ...patch, ...v } })
  const undo = (key: keyof Fields) => {
    const copy = { ...patch }
    delete copy[key]
    change({ ...edit, patch: copy })
  }
  const reset = (key: keyof Fields) =>
    patch[key] !== undefined && (
      <Icon
        label={
          t("back") +
          " · " +
          t(
            (
              { writer: "axWriter", brief: "axBrief", deadline: "wgtDeadline", urgent: "rsPriority" } as const
            )[key],
          )
        }
        run={() => undo(key)}
      >
        <RotateCcw />
      </Icon>
    )
  return (
    <div className="ax-edit" inert={busy}>
      <div className="ax-form">
        <div className="ax-input">
          <TextField fullWidth value={writer ?? ""} onChange={(writer) => set({ writer })}>
            <Label>{t("axWriter")}</Label>
            <Input
              maxLength={80}
              autoComplete="off"
              placeholder={t(writer === undefined ? "axKeep" : "axSet")}
            />
          </TextField>
          {reset("writer")}
        </div>
        <div className="ax-actions">
          {account && (
            <Button variant="ghost" size="sm" onPress={() => set({ writer: "@" + account })}>
              <UserRound />
              {t("axAssigned")}
            </Button>
          )}
          <Button variant="ghost" size="sm" onPress={() => set({ writer: "" })} isDisabled={writer === ""}>
            {t("noteUnassigned")}
          </Button>
        </div>
        <p>{t("axHint")}</p>
        <div className="ax-input">
          <WritingDeadline value={deadline ?? ""} change={(deadline) => set({ deadline })} />
          {reset("deadline")}
        </div>
        {deadline === undefined && (
          <div className="ax-actions">
            <small>{t("axKeep")}</small>
            <Button variant="ghost" size="sm" onPress={() => set({ deadline: "" })}>
              {t("clear")}
            </Button>
          </div>
        )}
        <div className="ax-input">
          <Picker
            label={t("rsPriority")}
            value={urgent === undefined ? "keep" : urgent ? "high" : "normal"}
            options={{
              ...(urgent === undefined ? ({ keep: t("axKeep") } as Record<string, string>) : {}),
              normal: t("axNormal"),
              high: t("notePriority"),
            }}
            change={(value) => set({ urgent: value === "high" })}
          />
          {reset("urgent")}
        </div>
        <div className="ax-input">
          <TextField fullWidth value={brief ?? ""} onChange={(brief) => set({ brief })}>
            <Label>{t("axBrief")}</Label>
            <TextArea rows={5} maxLength={1000} placeholder={brief === undefined ? t("axKeep") : undefined} />
          </TextField>
          {reset("brief")}
        </div>
        {brief === undefined && (
          <Button variant="ghost" size="sm" onPress={() => set({ brief: "" })}>
            {t("clear")} · {t("axBrief")}
          </Button>
        )}
        {rows.length > 1 && (
          <Button
            variant="secondary"
            size="sm"
            onPress={() => change({ ...edit, patch: {} })}
            isDisabled={!Object.keys(patch).length}
          >
            <RotateCcw />
            {t("axKeep")}
          </Button>
        )}
      </div>
      <div className="ax-preview">
        {changed && (
          <div role="alert" className="ax-warning">
            {t("axRetry")}
          </div>
        )}
        <div className="ah-title">
          <h3>
            {t("scenes")} · {rows.length}
          </h3>
          {rows.length === 1 && rows[0].version > 1 && (
            <Button size="sm" variant="tertiary" onPress={() => showHistory(true)}>
              <History />
              {t("axHistory")}
            </Button>
          )}
        </div>
        {history && (
          <AssignmentHistory
            id={project.id}
            revision={project.revision}
            row={rows[0]}
            patch={patch}
            date={date}
            close={() => showHistory(false)}
            take={(updates) => {
              set(updates)
              showHistory(false)
            }}
          />
        )}
        <Windowed key={changed ? "updated" : "initial"} items={rows} label={t("scenes")} size={24}>
          {(row) => {
            const values: Fields = {
              writer: patch.writer?.trim() ?? row.writer,
              deadline: patch.deadline ?? row.deadline,
              urgent: patch.urgent ?? row.urgent,
              brief: patch.brief?.trim() ?? row.brief,
            }
            const pair = (name: string, a: string, b: string) => (
              <div>
                <dt>{name}</dt>
                <dd dir="auto">
                  {a !== b && (
                    <>
                      <del>{a || "—"}</del> <span aria-hidden>→ </span>
                    </>
                  )}
                  {b || "—"}
                </dd>
              </div>
            )
            return (
              <article key={row.id} data-changed={!!changed?.has(row.id)}>
                <h4>
                  <StatusIcon status={row.status} />
                  <small>{row.index + 1}</small>
                  <b dir="auto">{row.title}</b>
                </h4>
                <dl>
                  {pair(
                    t("axWriter"),
                    row.writer || t("noteUnassigned"),
                    values.writer || t("noteUnassigned"),
                  )}
                  {pair(t("wgtDeadline"), date(row.deadline), date(values.deadline))}
                  {pair(
                    t("rsPriority"),
                    t(row.urgent ? "notePriority" : "axNormal"),
                    t(values.urgent ? "notePriority" : "axNormal"),
                  )}
                  {(row.brief || values.brief) && pair(t("axBrief"), row.brief, values.brief)}
                </dl>
                {!!row.author && (
                  <small>
                    {t("axChanged")} · {row.author}
                  </small>
                )}
              </article>
            )
          }}
        </Windowed>
      </div>
    </div>
  )
}

export function AssignmentRows({
  list,
  current,
  locateCurrent,
  selected,
  pick,
  start,
  write,
  today,
  date,
  busy,
}: {
  list: Task[]
  current?: string
  locateCurrent?: boolean
  selected: Pick<Set<string>, "has">
  pick: (ids: string[], checked: boolean) => void
  start: (ids: string[]) => void
  write: Props["write"]
  today: string
  date: (value: string) => string
  busy: boolean
}) {
  const t = useT()
  const language = useContext(Language)
  const count = (n: number) => n.toLocaleString(language)
  const details = useId()
  return (
    <Windowed
      items={list}
      label={t("scenes")}
      size={40}
      initialIndex={locateCurrent ? list.findIndex((r) => r.id === current) : 0}
    >
      {(row) => (
        <div
          key={row.id}
          className="ax-line"
          data-selected={selected.has(row.id)}
          data-current={row.id === current}
        >
          <SelectionMark
            label={t("selection") + " · " + row.title}
            checked={selected.has(row.id)}
            set={(v) => pick([row.id], v)}
          />
          <Button
            variant="ghost"
            className="ax-columns ax-task"
            aria-describedby={details + row.id}
            onPress={() => start([row.id])}
            isDisabled={busy}
          >
            <span className="ax-scene">
              <StatusIcon status={row.status} />
              <small>{row.index + 1}</small>
              <span className="ax-pair">
                <b className="ellipsis" dir="auto">
                  {row.title}
                </b>
                {row.brief && (
                  <small className="ellipsis" dir="auto">
                    {row.brief}
                  </small>
                )}
              </span>
              {row.urgent && <Flag size={13} aria-hidden="true" />}
            </span>
            <span dir="auto" className="ellipsis" data-dim={!row.writer}>
              {row.writer || t("noteUnassigned")}
            </span>
            <span className="ellipsis" data-late={late(row, today)} data-dim={!row.deadline}>
              {row.deadline === today && row.status !== "final" ? t("axToday") : date(row.deadline)}
            </span>
            <span>{count(row.words)}</span>
            <span>{count(row.lines)}</span>
          </Button>
          <span hidden id={details + row.id}>
            {row.urgent && t("notePriority") + " · "}
            {t("pcWords")} {count(row.words)} · {t("wgtLines")} {count(row.lines)}
          </span>
          <Icon
            label={t("objBack") + " · " + row.title}
            run={() => write([row.id], row.title)}
            disabled={busy}
          >
            <ArrowUpRight />
          </Icon>
        </div>
      )}
    </Windowed>
  )
}
