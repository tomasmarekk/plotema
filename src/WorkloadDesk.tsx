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
import type { WorkSelection } from "./useWorkloadPage"
import { WorkloadDetail } from "./WorkloadDetail"
import "./workload.css"

type Props = {
  project: Project
  selected: DialogueRow[] | Set<string> | { length: number; view: object }
  filtered?: DialogueRow[] | { length: number; view: object }
  since?: number
  language: string
  flush?: () => Promise<Project>
  close: () => void
  open: (scene: string, id: string) => void
  show: (ids: string[], locale: string) => void | Promise<void>
  refreshScript?: () => void
}
type SummaryReport = Report & {
  lineCount: number
  locales: string[]
  characters: Project["characters"]
  assets: Project["assets"]
  lineFields: Project["lineFields"]
}
type Answer = { request: WorkRequest; data?: Report; summary?: SummaryReport; error?: unknown }
type Overlay = "help" | "compare" | "export" | WorkSelection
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
  useEffect(() => {
    const task = new AbortController()
    const { signal } = task
    async function load() {
      const saved = flush ? await flush() : project
      if (signal.aborted || saved !== project) return
      // An old checkpoint can be paged even after compaction. Never fetch
      // the original project for comparison.
      const windowed = !!(saved.paged || request.baseline)
      const data = await call<Report>(
        "dialogueWorkload",
        windowed ? { ...request, summary: true } : request,
        signal,
      )
      if (signal.aborted) return
      if (
        data.revision !== saved.revision ||
        data.baseline !== request.baseline ||
        data.groupBy !== request.groupBy ||
        data.locale !== request.locale
      )
        throw { code: "conflict" }
      const summary = windowed ? (data as SummaryReport) : undefined
      if (
        summary &&
        (!Number.isSafeInteger(summary.lineCount) ||
          !Array.isArray(summary.locales) ||
          !Array.isArray(summary.lineFields) ||
          !Array.isArray(summary.characters))
      )
        throw { code: "invalid" }
      receive({ request, data, summary })
    }
    void load().catch((error) => {
      if (!signal.aborted) receive({ request, error })
    })
    return () => task.abort()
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

function localeOptions(project: Project, extra: string[] = []) {
  const options = new Map(Object.keys(languages).map((k) => [k.toLowerCase(), k]))
  for (const key of extra) if (!options.has(key.toLowerCase())) options.set(key.toLowerCase(), key)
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
  refreshScript,
}: Props) {
  const t = useT()
  const [groupBy, group] = useState("speaker")
  const [includeOmitted, include] = useState(false)
  const [locale, translate] = useState(language)
  const selectedCount = selected instanceof Set ? selected.size : selected.length
  const [scope, restrict] = useState<keyof typeof sets>(
    selectedCount ? "selected" : filtered ? "filtered" : "all",
  )
  const [baseline, compare] = useState(since)
  const [tab, view] = useState<Tab>(since ? "changes" : "overview")
  const [overlay, present] = useState<Overlay>()
  const [refresh, reload] = useState(0)
  const [index, focus] = useState<number | null>(null)
  const [metric, filter] = useState<Metric>("lines")
  const picked = scope === "all" ? undefined : scope === "selected" ? selected : filtered
  const request = useMemo<WorkRequest>(
    () => ({
      id: project.id,
      revision: project.revision,
      baseline,
      groupBy,
      includeOmitted,
      locale,
      ...(picked instanceof Set
        ? { lineIds: [...picked] }
        : Array.isArray(picked)
          ? { lineIds: picked.map((row) => row.id) }
          : picked
            ? { view: picked.view }
            : {}),
    }),
    [project, scope, baseline, groupBy, includeOmitted, locale, picked, refresh],
  )
  const answer = useReport(project, request, flush)
  const data = answer?.data
  const summary = answer?.summary
  const tableProject = useMemo(
    () =>
      summary && project.paged
        ? {
            ...project,
            characters: summary.characters,
            assets: summary.assets,
            lineFields: summary.lineFields,
          }
        : project,
    [project, summary],
  )
  const rows = useMemo(
    () => (data && !summary ? pairRows(data, rowIndex(project)) : []),
    [data, project, summary],
  )
  const locales = useMemo(() => localeOptions(project, summary?.locales), [project, summary])
  const fields = tableProject.lineFields ?? []
  const groupOptions = [
    ...Object.entries(grouping).map(([id, k]) => ({ id, label: t(k) })),
    ...fields.map((f) => ({ id: "field/" + f.id, label: f.name })),
  ]
  const heading = groupOptions.find((g) => g.id === groupBy)?.label ?? groupBy
  const scopes: Option[] = [{ id: "all", label: t(sets.all) }]
  if (filtered) scopes.push({ id: "filtered", label: t(sets.filtered) + " · " + filtered.length })
  if (selectedCount) scopes.push({ id: "selected", label: t(sets.selected) + " · " + selectedCount })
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
              isDisabled={!(summary?.lineCount ?? data?.lines.length)}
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
                <Button
                  variant="secondary"
                  onPress={() =>
                    refreshScript && (answer.error as { code?: string })?.code === "conflict"
                      ? refreshScript()
                      : reload((v) => v + 1)
                  }
                >
                  {t("retry")}
                </Button>
              </div>
            ) : data ? (
              <>
                <Totals data={data} tab={tab} choose={(k) => showDetails(null, k)} />
                <div ref={panes} className="wl-panes">
                  <WorkloadTable
                    project={tableProject}
                    {...{ data, groups, heading, index, metric, tab }}
                    inspect={showDetails}
                    changeTab={view}
                    compare={() => present("compare")}
                  />
                  <WorkloadDetail
                    request={summary ? request : undefined}
                    {...{ data, rows, groups, index, metric, inspect, open }}
                    mark={present}
                  />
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
          {typeof overlay === "object" && (
            <Popup
              title={t("wlShow") + " · " + overlay.count}
              close={clear}
              button={t("confirm")}
              submit={async () => show(await overlay.read(), locale)}
            >
              <p className="wl-copy">{t("wlShowHint")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
