import { useState, useEffect, useMemo, useContext, lazy, Suspense } from "react"
import { Button, Meter, Modal, Spinner } from "@heroui/react"
import {
  ArrowDownWideNarrow,
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  Check,
  ChevronDown,
  Copy,
  Ellipsis,
  FileDown,
  Flag,
  HelpCircle,
  History,
  ListFilter,
  Pencil,
  Plus,
  Target as TargetIcon,
  Trash2,
  Users,
  X,
} from "lucide-react"
import { call, download } from "./api"
import { failure, Language, useT } from "./i18n"
import { Icon, Menu, Popup, SelectionMark, StatusIcon } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { Lookup } from "./KnowledgeEditor"
import type { Project } from "./model"
import {
  catalog,
  compare,
  delta,
  localDate,
  measures,
  progress,
  ranked,
  sizesCsv,
  type Book,
  type Measure,
  type Order,
  type Plan,
  type Snapshot,
  type Target,
} from "./writingTargets"
import { planRange, scopeChoices, TargetForm, units } from "./TargetForm"
import "./writing-targets.css"

const Compare = lazy(() => import("./WorkloadDesk").then((m) => ({ default: m.RevisionComparison })))
type Props = {
  project: Project
  scene: string
  initial: string
  select: (key: string) => void
  close: () => void
  open: (id: string) => void
}
type Dialog = "new" | "edit" | "delete" | "compare" | "help" | "copy"
type Bundle = { book: Book; targets: Target[] }
const orders = { script: "scriptOrder", largest: "wgtLargest", growth: "wgtGrowth", cuts: "wgtCuts" } as const
const stats = (id: string, revision: number) => call<Snapshot>("writingStats", { id, revision }).then(catalog)

export default function WritingTargets(props: Props) {
  const t = useT()
  const { id, revision } = props.project
  const [data, receive] = useState<Bundle>()
  const [error, warn] = useState<unknown>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true
    warn(undefined)
    Promise.all([stats(id, revision), call<Target[]>("targetList", { id })])
      .then(([book, targets]) => {
        if (active) receive({ book, targets })
      })
      .catch((e) => {
        if (active) warn(e)
      })
    return () => {
      active = false
    }
  }, [id, revision, attempt])
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(v) => {
        if (!v) props.close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="wt-shell">
        <Modal.Dialog className="wt-dialog" aria-label={t("wgtTitle")}>
          {data && data.book.snapshot.revision === revision ? (
            <Report key={revision} {...props} {...data} />
          ) : (
            <div className="wt-loading">
              {error ? (
                <>
                  <p role="alert">{failure(t, error)}</p>
                  <Button onPress={() => retry(attempt + 1)}>{t("retry")}</Button>
                </>
              ) : (
                <Spinner aria-label={t("loading")} />
              )}
              <Button variant="ghost" onPress={props.close}>
                {t("close")}
              </Button>
            </div>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
function useToday() {
  const [today, set] = useState(() => localDate(new Date()))
  useEffect(() => {
    const refresh = () => set(localDate(new Date()))
    const clock = setInterval(refresh, 30000)
    window.addEventListener("focus", refresh)
    return () => {
      clearInterval(clock)
      window.removeEventListener("focus", refresh)
    }
  }, [])
  return today
}

function Report({ project, book, targets, scene, initial, select, open, close }: Props & Bundle) {
  const t = useT(),
    lang = useContext(Language),
    today = useToday()
  const { id, revision } = project
  const format = useMemo(() => new Intl.NumberFormat(lang).format, [lang])
  const signed = (n: number) => (n > 0 ? "+" + format(n) : format(n))
  const [list, update] = useState(targets)
  const [key, pick] = useState(initial)
  const target = list.find((x) => x.viewId === key)
  const [scope, setScope] = useState(target?.settings.scope ?? "project")
  const [metric, measure] = useState<Measure>(target?.settings.metric ?? "words")
  const [baseline, setBaseline] = useState<number | undefined>(
    target && target.settings.baseline < revision ? target.settings.baseline : undefined,
  )
  const [previous, read] = useState<Book>()
  const [error, fail] = useState<unknown>()
  const [dialog, show] = useState<Dialog>()
  const [order, sort] = useState<Order>("script")
  const [changes, filter] = useState(false)
  const [query, search] = useState("")
  const options = useMemo(() => scopeChoices(book, t), [book, t])
  const [library, toggle] = useState(false)
  const dismiss = () => show(undefined)
  const compareTo = (rev?: number) => {
    setBaseline(rev === revision ? undefined : rev)
    filter(false)
    if (order === "growth" || order === "cuts") sort("script")
    dismiss()
  }
  useEffect(() => {
    let active = true
    fail(undefined)
    if (baseline && baseline < revision && previous?.snapshot.revision !== baseline) {
      stats(id, baseline)
        .then((value) => {
          if (active) read(value)
        })
        .catch((e) => {
          if (active) fail(e)
        })
    }
    return () => {
      active = false
    }
  }, [id, baseline, revision, previous])
  const prior = baseline === revision ? book : previous?.snapshot.revision === baseline ? previous : undefined
  const pending = !!baseline && !prior
  const { current, before, rows } = useMemo(() => compare(scope, book, prior), [scope, book, prior])
  const shown = useMemo(
    () => ranked(rows, order, metric, changes, query),
    [rows, metric, order, changes, query],
  )
  const highest = useMemo(
    () => rows.reduce((n, r) => Math.max(n, r.now?.[metric] ?? 0, r.prior?.[metric] ?? 0), 1),
    [rows, metric],
  )
  function choose(scope: string, saved?: Target) {
    setScope(scope)
    pick(saved?.viewId ?? "")
    select(saved?.viewId ?? "")
    if (saved) {
      measure(saved.settings.metric)
      compareTo(saved.settings.baseline < revision ? saved.settings.baseline : undefined)
    }
    filter(false)
    search("")
    sort("script")
    toggle(false)
    dismiss()
  }
  const saved = (next: Target) => {
    update(
      [...list.filter((t) => t.viewId !== next.viewId), next].sort((a, b) =>
        a.name.localeCompare(b.name, lang),
      ),
    )
    choose(next.settings.scope, next)
  }
  const remove = async () => {
    if (!target?.canEdit) return
    await call("targetDelete", { id, viewId: target.viewId, version: target.version })
    update(list.filter((t) => t !== target))
    choose(current ? scope : "project")
  }
  const initialPlan: Plan =
    dialog === "edit" || dialog === "copy"
      ? { ...target!.settings, baseline: baseline ?? target!.settings.baseline }
      : {
          scope,
          metric,
          baseline: baseline ?? revision,
          days: 31,
          deadline: "",
          min: 0,
          max: 0,
        }
  const plan = target?.settings
  const value = plan && current ? current.total[plan.metric] : 0
  const pace = plan && current ? progress(plan, value, today) : undefined
  const message = (gap: number) => (gap > 0 ? t("wgtShort") : gap < 0 ? t("wgtOver") : t("wgtMet"))
  const date = (day: string) =>
    new Date(day + "T12:00:00Z").toLocaleDateString(lang, {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
      year: "numeric",
    })
  const csv = async () => {
    try {
      await download(
        [project.title, t("wgtTitle"), "r" + revision].join(" - "),
        "csv",
        sizesCsv(shown, revision, baseline),
      )
    } catch (e) {
      fail(e)
    }
  }
  const rail = (
    <>
      <div className="wt-rail-head">
        <strong>{t("wgtSaved")}</strong>
        <small>{list.length}</small>
      </div>
      <Button size="sm" className="wt-create" variant="secondary" onPress={() => show("new")}>
        <Plus />
        {t("wgtNew")}
      </Button>
      {!list.length && <p>{t("wgtEmpty")}</p>}
      <div className="wt-targets">
        <Windowed
          key={key}
          items={list}
          label={t("wgtSaved")}
          size={12}
          initialIndex={list.findIndex((x) => x.viewId === key)}
        >
          {(item) => {
            const p = item.settings,
              part = book.scopes.get(p.scope)
            const n = part?.total[p.metric] ?? 0
            const { gap } = progress(p, n, today)
            return (
              <Button
                key={item.viewId}
                size="sm"
                variant="ghost"
                className="wt-item"
                aria-pressed={target === item}
                aria-label={item.name}
                onPress={() => choose(p.scope, item)}
              >
                <span className="wt-row">
                  <span className="ellipsis" dir="auto">
                    {item.name}
                  </span>
                  {item.shared && <Users />}
                  {!item.canEdit && <small className="ellipsis">{item.author}</small>}
                </span>
                <small
                  className="wt-row"
                  title={format(n) + " / " + planRange(p, format) + " · " + t(units[p.metric])}
                >
                  {part ? (
                    <>
                      <span className="ellipsis">
                        {format(n)} / {planRange(p, format)} · {t(units[p.metric])}
                      </span>
                      {gap === 0 ? (
                        <Check className="wt-good" />
                      ) : (
                        <span className={gap < 0 ? "wt-hot" : "wt-cool"}>{signed(gap)}</span>
                      )}
                    </>
                  ) : (
                    t("locMissing")
                  )}
                </small>
              </Button>
            )
          }}
        </Windowed>
      </div>
      <div className="wt-rail-foot">
        <Button variant="ghost" size="sm" onPress={() => choose("project")}>
          <BookOpen />
          {t("readAll")}
        </Button>
        {book.scopes.has("scene:" + scene) && (
          <Button variant="ghost" size="sm" onPress={() => choose("scene:" + scene)}>
            <Flag />
            {t("findHere")}
          </Button>
        )}
      </div>
    </>
  )
  return (
    <>
      <Modal.Header className="wt-head">
        <TargetIcon />
        <Modal.Heading>{t("wgtTitle")}</Modal.Heading>
        <span className="ellipsis">{project.title}</span>
        <small>#{revision}</small>
        <span className="spacer" />
        <Icon label={t("wlRules")} run={() => show("help")}>
          <HelpCircle />
        </Icon>
        <Icon label={t("wgtExport")} disabled={!current || !shown.length || pending} run={() => void csv()}>
          <FileDown />
        </Icon>
        <Icon label={t("close")} run={close}>
          <X />
        </Icon>
      </Modal.Header>
      <div className="wt-layout">
        <aside className="wt-rail">{rail}</aside>
        <div className="wt-inner">
          <div className="wt-controls">
            <Button size="sm" className="wt-mobile" variant="secondary" onPress={() => toggle(true)}>
              <ListFilter />
              {t("wgtSaved")} · {list.length}
            </Button>
            <div className="wt-scope">
              <Lookup
                rows={options}
                selected={current ? scope : ""}
                label={t("wgtScope")}
                choose={(s) => choose(s)}
              />
            </div>
            <Button variant="secondary" size="sm" onPress={() => show("compare")} aria-label={t("wlHistory")}>
              <History />
              {baseline ? t("vpAgainst") + " #" + baseline : t("compare")}
              <ChevronDown />
            </Button>
          </div>
          {!!error && <p role="alert">{failure(t, error)}</p>}
          {target && (
            <div className="wt-summary">
              <div className="wt-row wt-title">
                <h2 className="ellipsis" dir="auto">
                  {target.name}
                </h2>
                <small className="ellipsis">
                  {target.shared ? t("dvTeam") + " · " + target.author : t("dvPersonal")}
                </small>
                <span className="spacer" />
                {target.canEdit && (
                  <Icon label={t("wgtEdit")} run={() => show("edit")}>
                    <Pencil />
                  </Icon>
                )}
                <Menu
                  label={t("more") + " · " + target.name}
                  style="tool"
                  items={[
                    { id: "copy", label: t("copy"), icon: <Copy /> },
                    ...(target.canEdit
                      ? [{ id: "delete", label: t("wgtDelete"), icon: <Trash2 />, danger: true }]
                      : []),
                  ]}
                  select={(id) => show(id as Dialog)}
                >
                  <Ellipsis />
                </Menu>
              </div>
              {plan && pace ? (
                <div className="wt-plan">
                  <div className="wt-goal">
                    <div className="wt-row">
                      <strong>{format(value)}</strong>
                      <span>
                        {planRange(plan, format)} · {t(units[plan.metric])}
                      </span>
                    </div>
                    <Meter
                      size="sm"
                      value={Math.min(value, plan.max || plan.min)}
                      maxValue={plan.max || plan.min}
                      aria-label={t("objProgress")}
                      className={pace.gap < 0 ? "wt-hot" : pace.gap ? "wt-cool" : "wt-good"}
                    >
                      <Meter.Track>
                        <Meter.Fill />
                      </Meter.Track>
                    </Meter>
                  </div>
                  <div className="wt-balance">
                    <b className={pace.gap < 0 ? "wt-hot" : pace.gap ? "wt-cool" : "wt-good"}>
                      {message(pace.gap)}
                      {pace.gap !== 0 ? " · " + format(Math.abs(pace.gap)) : ""}
                    </b>
                    {plan.deadline && (
                      <small className="wt-row">
                        <CalendarDays />
                        {date(plan.deadline)}
                        {pace.gap !== 0 &&
                          pace.days !== undefined &&
                          " · " +
                            (pace.days < 0
                              ? t("wgtLate")
                              : pace.days === 0
                                ? t("wgtNoDays")
                                : t("wgtDays") + " · " + format(pace.days))}
                      </small>
                    )}
                    {!!pace.perDay && (
                      <small>
                        {t("wgtDaily")} · {signed(pace.perDay)}
                      </small>
                    )}
                  </div>
                </div>
              ) : (
                <p role="alert">{t("wgtMissing")}</p>
              )}
            </div>
          )}
          {current && (
            <>
              <div className="wt-measures" role="group" aria-label={t("wgtUnit")}>
                {measures.map((m) => (
                  <Button
                    variant="ghost"
                    key={m}
                    aria-label={t(units[m])}
                    aria-pressed={metric === m}
                    onPress={() => measure(m)}
                  >
                    <span>{t(units[m])}</span>
                    <strong>{format(current.total[m])}</strong>
                    {prior && current.total[m] !== (before?.total[m] ?? 0) && (
                      <small>{signed(current.total[m] - (before?.total[m] ?? 0))}</small>
                    )}
                  </Button>
                ))}
              </div>
              <div className="wt-table-head">
                <div className="wt-row">
                  <strong>
                    {t("scenes")} · {format(current.ids.length)}
                  </strong>
                  <small>
                    {t("final")} · {format(current.final)}
                  </small>
                </div>
                <span className="spacer" />
                <WorldSearch label={t("filterScenes")} value={query} update={search} />
                <Menu
                  style="wt-sort"
                  label={t("dvSort")}
                  items={(Object.keys(orders) as Order[])
                    .filter((k) => prior || k === "script" || k === "largest")
                    .map((k) => ({ id: k, label: t(orders[k]), icon: k === order ? <Check /> : undefined }))}
                  select={(k) => sort(k as Order)}
                >
                  <ArrowDownWideNarrow />
                  <span>{t(orders[order])}</span>
                  <ChevronDown />
                </Menu>
                {prior && <SelectionMark label={t("edChangesOnly")} caption checked={changes} set={filter} />}
              </div>
              {pending ? (
                !error && <Spinner aria-label={t("loading")} />
              ) : !shown.length ? (
                <p className="wt-empty">{t("noResults")}</p>
              ) : (
                <div className="wt-data" data-compare={!!prior}>
                  <div className="wt-record wt-columns">
                    <span>{t("scene")}</span>
                    <span>{t(units[metric])}</span>
                    {prior && <span>#{baseline}</span>}
                    <span>#{revision}</span>
                    {prior && <span>{t("wgtDelta")}</span>}
                  </div>
                  <Windowed
                    key={JSON.stringify([scope, baseline, metric, query, changes, order])}
                    items={shown}
                    size={30}
                    label={t("scenes")}
                  >
                    {(row) => {
                      const { id, now, index, prior: old } = row
                      const d = delta(row, metric)
                      const label = now?.title ?? old?.title ?? id
                      return (
                        <div key={id} className="wt-record">
                          {index === undefined ? (
                            <span className="wt-gone">
                              <span className="ellipsis" dir="auto">
                                {label}
                              </span>
                            </span>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={t("noteGo") + " · " + (index + 1) + " · " + label}
                              onPress={() => open(id)}
                            >
                              <small>{index + 1}</small>
                              {now && <StatusIcon status={now.status} />}
                              <span className="ellipsis" dir="auto" title={label}>
                                {label}
                              </span>
                              <ArrowUpRight />
                            </Button>
                          )}
                          <div className="wt-plot" aria-hidden>
                            <i style={{ width: ((now?.[metric] ?? 0) / highest) * 100 + "%" }} />
                            {old && <b style={{ left: (old[metric] / highest) * 100 + "%" }} />}
                          </div>
                          {prior && <small>{old ? format(old[metric]) : t("wgtAdded")}</small>}
                          <span>{now ? format(now[metric]) : t("wgtLeft")}</span>
                          {prior && (
                            <span className={d > 0 ? "wt-cool" : d < 0 ? "wt-hot" : "wt-zero"}>
                              {signed(d)}
                            </span>
                          )}
                        </div>
                      )
                    }}
                  </Windowed>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {library && (
        <Popup title={t("wgtTitle")} close={() => toggle(false)}>
          <div className="wt-mini">{rail}</div>
        </Popup>
      )}
      {dialog === "help" && (
        <Popup title={t("wlRules")} close={dismiss}>
          <p>{t("wgtBody")}</p>
          <p>{t("wgtRule")}</p>
          <p>{t("wgtRuleDelta")}</p>
        </Popup>
      )}
      {dialog === "compare" && (
        <Suspense fallback={<Spinner />}>
          <Compare project={project} set={compareTo} close={dismiss} />
        </Suspense>
      )}
      {(dialog === "new" || dialog === "edit" || dialog === "copy") && (
        <TargetForm
          id={id}
          book={book}
          targets={list}
          current={dialog === "edit" ? target : undefined}
          initial={initialPlan}
          close={dismiss}
          saved={(next) => {
            toggle(false)
            saved(next)
          }}
        />
      )}
      {dialog === "delete" && target?.canEdit && (
        <Popup title={t("wgtDelete")} danger button={t("delete")} submit={remove} close={dismiss}>
          <strong>{target.name}</strong>
        </Popup>
      )}
    </>
  )
}
