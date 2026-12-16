import { useContext, useMemo, useState, useEffect, useRef } from "react"
import { Button, Modal, Spinner, Input } from "@heroui/react"
import {
  BookMarked,
  ChartNoAxesColumn,
  ChevronDown,
  FileSpreadsheet,
  HelpCircle,
  History,
  X,
  Search,
} from "lucide-react"
import { call, download } from "./api"
import { Language, failure, languages, useT, type Key } from "./i18n"
import { Menu, Icon, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { type DialogueRow } from "./grid"
import type { Revision } from "./historyModel"
import type { Project } from "./model"
import { useDates } from "./RevisionParts"
import {
  grouping,
  pairRows,
  rowIndex,
  type Metric,
  type WorkRequest,
  type GroupRow,
  type Report,
  type Tab,
  type Column,
  columns,
  value,
  inspectMetric,
} from "./workloadModel"
import { WorkloadTable } from "./WorkloadTable"
import { WorkloadDetail } from "./WorkloadDetail"
import "./workload.css"

type Props = {
  project: Project
  selected: DialogueRow[]
  filtered?: DialogueRow[]
  since?: number
  language: string
  flush: () => Promise<Project>
  close: () => void
  open: (scene: string, id: string) => void
  show: (rows: DialogueRow[], locale: string) => void
}
type Answer = { request: WorkRequest; data?: Report; prior?: Project; error?: unknown }
type Overlay = "help" | "compare" | "export" | DialogueRow[]
const sets = { all: "dvBase", filtered: "wlVisible", selected: "wlSelected" } as const
const labels = [
  "wlRuleLines",
  "wlRuleProgress",
  "wlRuleChange",
  "wlRuleTransfer",
  "wlRuleScope",
  "wlScopeHint",
] as const

export function RevisionComparison({
  project,
  set,
  close,
}: {
  project: Project
  set: (v?: number) => void
  close: () => void
}) {
  const t = useT(),
    { full } = useDates()
  const [history, load] = useState<Revision[]>()
  const [error, warn] = useState<unknown>()
  const [query, search] = useState("")
  const [only, limit] = useState(false)
  useEffect(() => {
    let active = true
    void call<Revision[]>("history", { id: project.id })
      .then((r) => {
        if (active) load(r)
      })
      .catch((e) => {
        if (active) warn(e)
      })
    return () => {
      active = false
    }
  }, [project.id])
  const q = query.trim().toLowerCase().replace(/^#/, "")
  const rows = (history ?? []).filter(
    (r) =>
      r.revision <= project.revision &&
      (!only || r.checkpoint) &&
      (!q || String(r.revision).includes(q) || r.checkpoint?.name.toLowerCase().includes(q)),
  )
  return (
    <Popup title={t("wlHistory")} close={close} wide>
      <div className="wl-revisions">
        <div className="wl-find">
          <Search />
          <Input
            autoFocus
            value={query}
            aria-label={t("revision")}
            placeholder={t("revision")}
            maxLength={128}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <div className="wl-bar">
          <Button size="sm" variant="secondary" onPress={() => set()}>
            {t("wlBaseline")}
          </Button>
          <span className="spacer" />
          <SelectionMark caption checked={only} label={t("revCheckpoints")} set={limit} />
        </div>
        {!!error ? (
          <p role="alert">{failure(t, error)}</p>
        ) : !history ? (
          <Spinner size="sm" />
        ) : (
          <Windowed key={q + "/" + only} items={rows} size={12} label={t("wlHistory")}>
            {(r) => (
              <Button
                size="sm"
                variant="ghost"
                key={r.revision}
                className="wl-revision"
                onPress={() => set(r.revision)}
              >
                <b>#{r.revision}</b>
                {r.checkpoint && <BookMarked />}
                <span>{r.checkpoint?.name || r.title}</span>
                <time>{full(r.updatedAt)}</time>
              </Button>
            )}
          </Windowed>
        )}
        {history && !rows.length && <p>{t("noResults")}</p>}
      </div>
    </Popup>
  )
}

function useReport(project: Project, request: WorkRequest, flush: Props["flush"]) {
  const [answer, receive] = useState<Answer>()
  const previous = useRef<Project>(undefined)
  useEffect(() => {
    let active = true
    async function load() {
      const saved = await flush()
      if (!active || saved !== project) return
      const data = await call<Report>("dialogueWorkload", request)
      if (!active) return
      if (
        data.revision !== saved.revision ||
        data.baseline !== request.baseline ||
        data.groupBy !== request.groupBy
      )
        throw { code: "conflict" }
      const rev = data.baseline
      const prior = !rev
        ? undefined
        : rev === project.revision
          ? project
          : previous.current?.revision === rev && previous.current.id === project.id
            ? previous.current
            : await call<Project>("get", { id: saved.id, revision: rev })
      if (!active) return
      if (prior?.revision !== rev) throw { code: "conflict" }
      previous.current = prior
      receive({ request, data, prior })
    }
    void load().catch((error) => {
      if (active) receive({ request, error })
    })
    return () => {
      active = false
    }
  }, [project, request, flush])
  return answer?.request === request ? answer : undefined
}

function Totals({ data, tab, choose }: { data: Report; tab: Tab; choose: (k: Metric) => void }) {
  const t = useT(),
    lang = useContext(Language)
  const count = data.totals
  const keys: Column[] =
    tab === "changes" && data.baseline
      ? ["added", "removed", "edited", "recast", "moved"]
      : tab === "progress"
        ? [data.locale ? "missing" : "draft", "review", "final", "remaining", "pickup"]
        : ["lines", "words", data.locale ? "targetWords" : "notFinal", "remaining", "pickup"]
  return (
    <div className="wl-totals">
      {keys.map((k) => {
        const delta =
          k === "words"
            ? count.words - count.beforeWords
            : k === "lines"
              ? count.lines - count.beforeLines
              : undefined
        return (
          <Button key={k} variant="ghost" size="sm" onPress={() => choose(inspectMetric(k))} data-kind={k}>
            <span>{t(columns[k])}</span>
            <strong>
              {value(count, k).toLocaleString(lang)}
              {!!data.baseline && delta !== undefined && (
                <small>
                  {delta > 0 ? "+" : ""}
                  {delta.toLocaleString(lang)}
                </small>
              )}
            </strong>
          </Button>
        )
      })}
    </div>
  )
}

type Option = { id: string; label: string }
function Setting({
  label,
  options,
  selected,
  set,
}: {
  label: Key
  options: Option[]
  selected: string
  set: (v: string) => void
}) {
  const t = useT()
  const name = options.find((o) => o.id === selected)?.label
  return (
    <div className="wl-setting">
      <small>{t(label)}</small>
      <Menu label={t(label)} items={options} select={set}>
        <span title={name}>{name}</span>
        <ChevronDown />
      </Menu>
    </div>
  )
}

function localeOptions(project: Project) {
  const options = new Map(Object.keys(languages).map((k) => [k.toLowerCase(), k]))
  for (const scene of project.scenes) {
    for (const block of scene.blocks) {
      if (!block.meta?.translations) continue
      for (const key of Object.keys(block.meta.translations)) {
        const id = key.toLowerCase()
        if (!options.has(id)) options.set(id, key)
      }
    }
  }
  return [...options.values()].map((id) => ({ id, label: languages[id] ?? id }))
}
export default function WorkloadDesk({
  project,
  selected,
  filtered,
  since,
  language,
  flush,
  close,
  open,
  show,
}: Props) {
  const t = useT()
  const [groupBy, group] = useState("speaker")
  const [includeOmitted, include] = useState(false)
  const [locale, translate] = useState(language)
  const [scope, restrict] = useState<keyof typeof sets>(
    selected.length ? "selected" : filtered ? "filtered" : "all",
  )
  const [baseline, compare] = useState(since)
  const [tab, view] = useState<Tab>(since ? "changes" : "overview")
  const [overlay, present] = useState<Overlay>()
  const [refresh, reload] = useState(0)
  const [index, focus] = useState<number | null>(null)
  const [metric, filter] = useState<Metric>("lines")
  const current = useMemo(() => rowIndex(project), [project])
  const locales = useMemo(() => localeOptions(project), [project])
  const fields = project.lineFields ?? []
  const groupOptions = [
    ...Object.entries(grouping).map(([id, k]) => ({ id, label: t(k) })),
    ...fields.map((f) => ({ id: "field/" + f.id, label: f.name })),
  ]
  const heading = groupOptions.find((g) => g.id === groupBy)?.label ?? groupBy
  const scopes: Option[] = [{ id: "all", label: t(sets.all) }]
  if (filtered) scopes.push({ id: "filtered", label: t(sets.filtered) + " · " + filtered.length })
  if (selected.length) scopes.push({ id: "selected", label: t(sets.selected) + " · " + selected.length })
  const picked = scope === "all" ? undefined : scope === "selected" ? selected : filtered
  const request = useMemo<WorkRequest>(
    () => ({
      id: project.id,
      revision: project.revision,
      baseline,
      groupBy,
      includeOmitted,
      locale,
      lineIds: scope === "all" ? undefined : (picked ?? []).map((row) => row.id),
    }),
    [project, scope, baseline, groupBy, includeOmitted, locale, picked, refresh],
  )
  const answer = useReport(project, request, flush)
  const data = answer?.data
  const prior = useMemo(() => (answer?.prior ? rowIndex(answer.prior) : undefined), [answer?.prior])
  const rows = useMemo(() => (data ? pairRows(data, current, prior) : []), [data, current, prior])
  const none = t("noteUnassigned"),
    on = t("onValue"),
    off = t("offValue")
  const isSwitch = fields.some((f) => groupBy === "field/" + f.id && f.kind === "switch")
  const groups = useMemo<GroupRow[]>(() => {
    if (!data) return []
    const labels = new Map<string, number>()
    const names = data.groups.map((g) => {
      const name = !g.key ? none : isSwitch ? (g.key === "true" ? on : off) : g.label || g.key
      labels.set(name, (labels.get(name) ?? 0) + 1)
      return name
    })
    return data.groups.map((g, index) => {
      const name = names[index]
      return { ...g, index, name: labels.get(name)! > 1 && g.key ? name + " · " + g.key : name }
    })
  }, [data, none, isSwitch, on, off])
  function inspect(next: number | null, key: Metric) {
    focus(next)
    filter(key)
  }
  const panes = useRef<HTMLDivElement>(null)
  function showDetails(next: number | null, key: Metric) {
    inspect(next, key)
    if (window.matchMedia("(max-width: 820px)").matches)
      panes.current?.querySelector(".wl-detail")?.scrollIntoView({ block: "nearest" })
  }
  function reset() {
    inspect(null, "lines")
  }
  function clear() {
    present(undefined)
  }
  async function exportFile() {
    const content = await call<string>("workloadWorkbook", request)
    const name = [project.title, t("wlTitle"), heading, "r" + project.revision, locale]
      .filter(Boolean)
      .join(" - ")
    if (await download(name, "xlsx", content)) clear()
  }
  const scopeLabel = scopes.find((s) => s.id === scope)?.label
  const langOptions = [{ id: "*", label: t("wlOriginal") }, ...locales]
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!overlay}
      isKeyboardDismissDisabled={!!overlay}
      onOpenChange={(v) => {
        if (!v && !overlay) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="wl-shell">
        <Modal.Dialog className="wl-dialog" aria-label={t("wlTitle")}>
          <Modal.Header>
            <ChartNoAxesColumn size={18} />
            <Modal.Heading>{t("wlTitle")}</Modal.Heading>
            <span className="wl-project">{project.title}</span>
            <small>#{project.revision}</small>
            <span className="spacer" />
            <Icon label={t("wlRules")} run={() => present("help")}>
              <HelpCircle />
            </Icon>
            <Button
              size="sm"
              variant="secondary"
              className="wl-export"
              aria-label={t("wlExport")}
              isDisabled={!data?.lines.length}
              onPress={() => present("export")}
            >
              <FileSpreadsheet />
              <span>{t("wlExport")}</span>
            </Button>
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
          </Modal.Header>
          <Modal.Body>
            <section className="wl-settings" aria-label={t("wlActions")}>
              <Setting
                label="chronGroup"
                options={groupOptions}
                selected={groupBy}
                set={(v) => {
                  reset()
                  group(v)
                }}
              />
              <Setting
                label="wlScope"
                options={scopes}
                selected={scope}
                set={(v) => {
                  reset()
                  restrict(v as keyof typeof sets)
                }}
              />
              <Setting
                label="wlLanguage"
                options={langOptions}
                selected={locale || "*"}
                set={(v) => {
                  reset()
                  translate(v === "*" ? "" : v)
                }}
              />
              <div className="wl-setting">
                <small>{t("revCompareTo")}</small>
                <Button
                  size="sm"
                  aria-label={t("revCompareTo")}
                  variant="ghost"
                  onPress={() => present("compare")}
                >
                  <History />
                  <span>{baseline ? "#" + baseline : t("wlBaseline")}</span>
                  <ChevronDown />
                </Button>
              </div>
              <SelectionMark
                caption
                checked={includeOmitted}
                label={t("cbOmitted")}
                set={(v) => {
                  reset()
                  include(v)
                }}
              />
            </section>
            {scope !== "all" && <p className="wl-hint">{t("wlScopeHint")}</p>}
            {answer?.error ? (
              <div className="wl-empty">
                <p role="alert">{failure(t, answer.error)}</p>
                <Button variant="secondary" onPress={() => reload((v) => v + 1)}>
                  {t("retry")}
                </Button>
              </div>
            ) : data ? (
              <>
                <Totals data={data} tab={tab} choose={(k) => showDetails(null, k)} />
                <div ref={panes} className="wl-panes">
                  <WorkloadTable
                    {...{ data, project, groups, heading, index, metric, tab }}
                    inspect={showDetails}
                    changeTab={view}
                    compare={() => present("compare")}
                  />
                  <WorkloadDetail {...{ data, rows, groups, index, metric, inspect, open }} mark={present} />
                </div>
              </>
            ) : (
              <div role="status" className="wl-empty">
                <Spinner size="sm" />
                {t("wlAwait")}
              </div>
            )}
          </Modal.Body>
          {overlay === "compare" && (
            <RevisionComparison
              project={project}
              close={clear}
              set={(rev) => {
                reset()
                compare(rev)
                view(rev ? "changes" : "overview")
                clear()
              }}
            />
          )}
          {overlay === "help" && (
            <Popup title={t("wlRules")} close={clear} wide>
              <div className="wl-copy">
                {labels.map((k) => (
                  <p key={k}>{t(k)}</p>
                ))}
              </div>
            </Popup>
          )}
          {overlay === "export" && data && (
            <Popup title={t("wlExport")} close={clear} button={t("export")} submit={exportFile}>
              <div className="wl-copy">
                <b>
                  {heading} · {scopeLabel} · {data.totals.lines} {t("lines")}
                </b>
                <p>
                  {baseline ? "#" + baseline + " → " : ""}#{data.revision} · {locale || t("wlOriginal")} ·
                  XLSX
                </p>
                <p>{t("wlPrivacy")}</p>
              </div>
            </Popup>
          )}
          {Array.isArray(overlay) && (
            <Popup
              title={t("wlShow") + " · " + overlay.length}
              close={clear}
              button={t("confirm")}
              submit={() => show(overlay, locale)}
            >
              <p className="wl-copy">{t("wlShowHint")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
