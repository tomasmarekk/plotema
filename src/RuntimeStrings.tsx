import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Kbd, Button, Label, Pagination, Spinner, Table, TextArea } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronDown,
  CircleDashed,
  Copy,
  FileText,
  GitFork,
  History,
  Languages,
  Plus,
  SearchX,
  X,
} from "lucide-react"
import { accelerator } from "./shortcuts"
import { failure, languages, useGridLabels, useT, type Translate } from "./i18n"
import { useLanguageChecks } from "./useLanguageChecks"
import { formatIssue, unitKey, type Findings, type Unit } from "./localization"
import { sceneLabel, type Project, type Status } from "./model"
import { Field, Icon, Menu, Popup, revealEntry, StatusIcon, tabPanel } from "./ui"
import { CopyText } from "./BuildReport"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import {
  editRuntimeText,
  filterRuntime,
  runtimeLocales,
  runtimeRows,
  runtimeTextIssue,
  setRuntimeStatus,
  validRuntimeLocale,
  type RuntimeFilter,
  type RuntimeRow,
} from "./runtimeText"
import "./runtimeStrings.css"

type Props = {
  panelId: string
  project: Project
  change: (next: Project, key?: string) => void
  locale: string
  setLocale: (locale: string) => void
  go: (sceneId: string, lineId?: string) => void
  focus: string
  history?: (lineId: string, locale?: string) => void
}

const statuses = ["draft", "review", "final"] as const
const clear: RuntimeFilter = { query: "", kind: "", status: "" }
const pageSize = 40

const known = new Map(Object.entries(languages).map(([id, name]) => [id.toLowerCase(), name]))
export function languageName(id: string) {
  const name = known.get(id.toLowerCase())
  return name ? name + " · " + id : id
}
function rowName(row: RuntimeRow, t: Translate) {
  return row.speaker?.name || t("label" in row.entry ? "choiceLabel" : row.entry.kind)
}

export function ChooseLanguage({
  available,
  close,
  choose,
}: {
  available: string[]
  close: () => void
  choose: (tag: string) => void
}) {
  const t = useT()
  const [value, set] = useState("")
  const next = value.trim()
  const valid = validRuntimeLocale(next)
  const exact = available.find((item) => item.toLowerCase() === next.toLowerCase())
  const matches = available.filter((item) => languageName(item).toLowerCase().includes(next.toLowerCase()))
  return (
    <Popup
      title={t("rsAdd")}
      close={close}
      button={t("add")}
      disabled={!valid}
      submit={() => choose(exact ?? next)}
    >
      <Field label={t("rsLocale")} value={value} focus hint="it, en-GB, zh-Hant" change={set} />
      <p>{t("rsTagHint")}</p>
      {!!next && !valid && !matches.length && <p role="alert">{t("rsInvalid")}</p>}
      {!!matches.length && (
        <div className="rs-tags">
          <Windowed key={next} items={matches} size={9} label={t("language")}>
            {(id) => (
              <Button variant="tertiary" key={id} size="sm" type="button" onPress={() => choose(id)}>
                {languageName(id)}
              </Button>
            )}
          </Windowed>
        </div>
      )}
    </Popup>
  )
}

// Keep an edited row in the inspector even if typing or changing its status
// removes it from the search. Navigation and bulk edits still use only matches.
function neighboring(rows: RuntimeRow[], current: RuntimeRow | undefined, index: number) {
  if (!current) return {}
  if (index >= 0) return { prev: rows[index - 1], next: rows[index + 1] }
  const position = (r: RuntimeRow) => ("label" in r.entry ? r.scene.blocks.length : 0) + r.index
  const i = rows.findIndex(
    (row) =>
      row.sceneIndex > current.sceneIndex ||
      (row.sceneIndex === current.sceneIndex && position(row) > position(current)),
  )
  return { prev: i < 0 ? rows.at(-1) : rows[i - 1], next: rows[i] }
}

export function RuntimeFilters({ locale, filter, narrow }: {
  locale: string
  filter: RuntimeFilter
  narrow: (patch: Partial<RuntimeFilter>) => void
}) {
  const t = useT()
  const l = useGridLabels()
  const filtered = !!(filter.query || filter.kind || filter.status)
  const kinds = { dialogue: t("dialogue"), choice: t("choices"), directions: t("rsDirections") }
  const states = {
    missing: l("missing"),
    pending: t("rsPending"),
    draft: t("draft"),
    review: t("review"),
    final: t("final"),
  }
  const any = { id: "*", label: t("all") }
  return (
    <>
      <WorldSearch label={t("rsSearch")} value={filter.query} update={(query) => narrow({ query })} />
      <Menu
        label={t("type")}
        style={filter.kind ? "rs-active" : ""}
        items={[any, ...Object.entries(kinds).map(([id, label]) => ({ id, label }))]}
        select={(id) => narrow({ kind: id === "*" ? "" : (id as RuntimeFilter["kind"]) })}
      >
        <span className="ellipsis">{filter.kind ? kinds[filter.kind] : t("type")}</span>
        <ChevronDown />
      </Menu>
      {!!locale && (
        <Menu
          label={t("status")}
          style={filter.status ? "rs-active" : ""}
          items={[any, ...Object.entries(states).map(([id, label]) => ({ id, label }))]}
          select={(id) => narrow({ status: id === "*" ? "" : (id as RuntimeFilter["status"]) })}
        >
          <span className="ellipsis">{filter.status ? states[filter.status] : t("status")}</span>
          <ChevronDown />
        </Menu>
      )}
      {filtered && (
        <Icon label={l("clear")} run={() => narrow(clear)}>
          <X />
        </Icon>
      )}
    </>
  )
}

export const reasons = {
  omitted: "spOmitted",
  missing: "rsNoTranslation",
  placeholders: "pdVariables",
  final: "final",
} as const
export type Reason = keyof typeof reasons

export function Exceptions({ data }: { data: Record<Reason, number> }) {
  const t = useT()
  return (
    <>
      {(Object.keys(reasons) as Reason[]).map((reason) =>
        data[reason] ? <span key={reason}>{t(reasons[reason])} · {data[reason]}</span> : null,
      )}
    </>
  )
}

function translationUnit(row: RuntimeRow): Unit {
  return { kind: "label" in row.entry ? "choice" : "block", id: row.id }
}

function exception(row: RuntimeRow, report: Findings): Reason | undefined {
  if (row.scene.omitted) return "omitted"
  if (!row.status || row.status === "missing") return "missing"
  if (report.issues.get(unitKey(translationUnit(row)))?.some(formatIssue)) return "placeholders"
  if (row.status === "final") return "final"
}

function reviewTranslations(rows: RuntimeRow[], report: Findings) {
  const skipped = { missing: 0, final: 0, omitted: 0, placeholders: 0 }
  const eligible = rows.filter((row) => {
    const reason = exception(row, report)
    if (reason) skipped[reason]++
    return !reason
  })
  return { eligible, skipped }
}

export function RuntimeStrings(props: Props) {
  return <TranslationDesk key={props.project.id} {...props} />
}
function TranslationDesk({ panelId, project, change, locale, setLocale, go, focus, history }: Props) {
  const t = useT(),
    l = useGridLabels()
  const viewport = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const [filter, setFilter] = useState(clear)
  const [selected, select] = useState(focus)
  const [add, show] = useState(false)
  const [batch, approve] = useState<{ locale: string; preview: ReturnType<typeof reviewTranslations> }>()
  const [warning, alert] = useState<ReturnType<typeof runtimeTextIssue>>()
  const tags = useMemo(() => {
    const choices = new Map<string, string>()
    for (const tag of [...runtimeLocales(project), locale, ...Object.keys(languages)]) {
      if (tag && !choices.has(tag.toLowerCase())) choices.set(tag.toLowerCase(), tag)
    }
    return [...choices.values()]
  }, [project.scenes, locale])
  const all = useMemo(() => runtimeRows(project, locale), [project.scenes, project.characters, locale])
  const rows = useMemo(() => filterRuntime(all, filter), [all, filter])
  const current = (selected && all.find((row) => row.id === selected)) || rows[0]
  const index = current ? rows.indexOf(current) : -1
  const outside = index < 0 ? current : undefined
  const units = useMemo(() => {
    if (rows === all) return
    const list = rows.map(translationUnit)
    if (outside) list.push(translationUnit(outside))
    return list
  }, [rows, all, outside])
  const qa = useLanguageChecks(project, locale, units)
  const preview = useMemo(
    () => (qa.complete ? reviewTranslations(rows, qa.report) : undefined),
    [rows, qa.report, qa.complete],
  )
  const blocked = current && qa.complete && exception(current, qa.report)
  const { prev, next } = neighboring(rows, current, index)
  const offset = index >= 0 ? index : next ? rows.indexOf(next) : Math.max(0, rows.length - 1)
  const start = Math.floor(offset / pageSize) * pageSize
  const visible = rows.slice(start, start + pageSize)
  const stale = batch && (batch.preview !== preview || batch.locale !== locale)

  useLayoutEffect(() => {
    if (focus) {
      select(focus)
      setFilter(clear)
    }
  }, [focus])
  useLayoutEffect(() => {
    const area = viewport.current
    if (area) area.scrollTop = 0
  }, [start, filter])
  useLayoutEffect(() => {
    alert(undefined)
  }, [current?.id, locale])

  function narrow(patch: Partial<RuntimeFilter>) {
    setFilter({ ...filter, ...patch })
    select("")
  }
  function choose(tag: string) {
    setLocale(tag)
    show(false)
    setFilter(clear)
    select(current?.id ?? "")
  }
  function activate(row?: RuntimeRow, edit = false) {
    if (!row) return
    select(row.id)
    if (edit)
      requestAnimationFrame(() => {
        input.current?.focus()
        input.current?.setSelectionRange(0, 0)
      })
  }
  function keys(event: KeyboardEvent) {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      !(event.ctrlKey || event.metaKey) ||
      event.key !== "Enter"
    )
      return
    event.preventDefault()
    event.stopPropagation()
    activate(event.shiftKey ? prev : next, true)
  }
  function edit(row: RuntimeRow, value: string) {
    const problem = runtimeTextIssue(row, value)
    alert(problem)
    if (problem) return
    const updated = editRuntimeText(project, row, value)
    if (updated !== project) {
      select(row.id)
      change(updated, "translation/" + row.id + "/" + row.locale.toLowerCase())
    }
  }
  function status(row: RuntimeRow, value: Status) {
    if (value === "final" && (!qa.complete || exception(row, qa.report))) return
    const updated = setRuntimeStatus(project, [row], value)
    if (updated !== project) {
      select(row.id)
      change(updated)
    }
  }
  function submitBatch() {
    if (!batch || stale) return
    const updated = setRuntimeStatus(project, batch.preview.eligible, "final")
    if (updated !== project) change(updated)
    approve(undefined)
    select("")
  }
  const lang = locale ? languageName(locale) : t("rtSource")
  return (
    <div className="rs-workspace" {...tabPanel(panelId, "runtimeText")}>
      <div className="rs-row rs-tools">
        <div className="rs-row rs-language">
          <Menu
            label={t("rsLanguage")}
            style="rs-select"
            items={[
              { id: "*", label: t("rtSource"), icon: <FileText /> },
              ...tags.slice(0, 32).map((id) => ({
                id,
                label: languageName(id),
                icon: id.toLowerCase() === locale.toLowerCase() ? <Check /> : undefined,
              })),
              { id: "+", label: t(tags.length > 32 ? "rsOther" : "rsAdd"), icon: <Plus /> },
            ]}
            select={(id) => (id === "+" ? show(true) : choose(id === "*" ? "" : id))}
          >
            <Languages />
            <span className="ellipsis" title={lang}>
              {lang}
            </span>
            <ChevronDown />
          </Menu>
          <Icon label={t("rsAdd")} run={() => show(true)}>
            <Plus />
          </Icon>
        </div>
        <RuntimeFilters {...{ locale, filter, narrow }} />
        {!!locale && (
          <Button
            className="rs-approve"
            size="sm"
            variant="tertiary"
            isDisabled={!preview?.eligible.length}
            aria-label={t("rsApprove")}
            onPress={() => preview && approve({ locale, preview })}
          >
            {qa.pending ? <Spinner size="sm" aria-label={t("loading")} /> : <CheckCheck />}
            <span className="ellipsis">{t("rsApprove")}</span> · {preview?.eligible.length ?? "…"}
          </Button>
        )}
      </div>
      {!!locale && !!qa.error && <p role="alert">{failure(t, qa.error)}</p>}
      {!!locale && !qa.pending && qa.data?.truncated && <p role="alert">{t("locWarning")}</p>}
      <div className="rs-body">
        <div className="rs-list">
          <Table variant="secondary" className="rs-grid">
            <Table.ScrollContainer ref={viewport}>
              <Table.Content
                key={start}
                aria-label={t("runtimeText")}
                onRowAction={(id) => select(String(id))}
              >
                <Table.Header>
                  <Table.Column className="rs-subject">{t("scene")}</Table.Column>
                  <Table.Column isRowHeader>
                    {l("source")}
                    {locale && " / " + t("translation")}
                  </Table.Column>
                  <Table.Column className="rs-state" aria-label={locale ? t("status") : t("selection")}>
                    {locale ? <CheckCheck size={14} /> : null}
                  </Table.Column>
                </Table.Header>
                <Table.Body
                  renderEmptyState={() => (
                    <div className="rs-empty">
                      <SearchX />
                      {all.length ? t("noResults") : t("rsEmpty")}
                    </div>
                  )}
                >
                  {visible.map((row) => (
                    <Table.Row
                      key={row.id}
                      id={row.id}
                      textValue={row.source}
                      data-active={current?.id === row.id}
                    >
                      <Table.Cell className="rs-subject">
                        <div className="rs-row" ref={current?.id === row.id ? revealEntry : undefined}>
                          {row.speaker && <i style={{ background: row.speaker.color }} />}
                          {"label" in row.entry && <GitFork size={13} />}
                          <strong className="ellipsis" title={rowName(row, t)}>
                            {rowName(row, t)}
                          </strong>
                        </div>
                        <small className="ellipsis" title={row.scene.title}>
                          {sceneLabel(row.scene, row.sceneIndex)} · {row.scene.title}
                        </small>
                      </Table.Cell>
                      <Table.Cell>
                        <div className="ellipsis" dir="auto" title={row.source}>
                          {row.source}
                        </div>
                        {!!row.status && (
                          <small className="ellipsis" dir="auto" lang={row.locale} title={row.text}>
                            {row.status === "missing" ? l("missing") : row.text}
                          </small>
                        )}
                      </Table.Cell>
                      <Table.Cell className="rs-state">
                        {row.status === "missing" ? (
                          <CircleDashed aria-label={l("missing")} />
                        ) : row.status ? (
                          <span title={t(row.status)}>
                            <StatusIcon status={row.status} />
                          </span>
                        ) : current?.id === row.id ? (
                          <Check aria-label={t("selection")} />
                        ) : null}
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
            <Table.Footer>
              <Pagination size="sm" aria-label={t("runtimeText")}>
                <Pagination.Summary aria-live="polite">
                  {rows.length ? start + 1 : 0}–{start + visible.length} / {rows.length}
                </Pagination.Summary>
                {rows.length > pageSize && (
                  <Pagination.Content>
                    <Pagination.Item>
                      <Pagination.Previous
                        aria-label={l("previous")}
                        isDisabled={!start}
                        onPress={() => activate(rows[start - pageSize])}
                      >
                        <Pagination.PreviousIcon />
                      </Pagination.Previous>
                    </Pagination.Item>
                    <Pagination.Item>
                      <Pagination.Next
                        aria-label={l("next")}
                        isDisabled={start + visible.length >= rows.length}
                        onPress={() => activate(rows[start + pageSize])}
                      >
                        <Pagination.NextIcon />
                      </Pagination.Next>
                    </Pagination.Item>
                  </Pagination.Content>
                )}
              </Pagination>
              {!!locale && (
                <small className="rs-meter" title={t("rtRange")}>
                  <StatusIcon status="final" /> {t("rtApproved")} ·{" "}
                  {all.reduce((n, r) => n + Number(r.status === "final"), 0)} / {all.length}
                </small>
              )}
            </Table.Footer>
          </Table>
        </div>
        {current ? (
          <section className="rs-inspector" onKeyDown={keys} aria-label={t("rsEntry")}>
            <header className="rs-row">
              <div className="rs-ref">
                <h2 className="ellipsis" title={current.scene.title}>
                  {sceneLabel(current.scene, current.sceneIndex)} · {current.scene.title}
                </h2>
                <div className="rs-row">
                  <code title={current.id} className="ellipsis">
                    {current.id}
                  </code>
                  <CopyText key={current.id} label={t("copyId")} text={current.id} />
                </div>
              </div>
              {history && (
                <Icon label={t("revLine")} run={() => history(current.id, current.locale || undefined)}>
                  <History />
                </Icon>
              )}
              <Icon label={l("open")} run={() => go(current.scene.id, current.id)}>
                <ArrowUpRight />
              </Icon>
            </header>
            <div className="rs-fields" key={current.id}>
              {index < 0 && <p role="status">{t("rsOutside")}</p>}
              <div className="rs-row rs-person">
                {current.speaker && <i style={{ background: current.speaker.color }} />}
                {"label" in current.entry && <GitFork />}
                <strong>{rowName(current, t)}</strong>
                {current.listener && <span>→ {current.listener.name}</span>}
              </div>
              <div className="rs-source" dir="auto">
                {current.source}
              </div>
              {!!current.destination && (
                <p className="rs-destination">
                  {t("target")} · {current.destination.title}
                </p>
              )}
              {"kind" in current.entry && current.entry.meta?.direction && (
                <p className="rs-direction">
                  {t("direction")} · {current.entry.meta.direction}
                </p>
              )}
              {current.locale ? (
                <>
                  <div className="rs-row rs-caption">
                    <Label htmlFor="rs-target">{t("translation")}</Label>
                    <span className="ellipsis" title={lang}>
                      {lang}
                    </span>
                    <Icon
                      label={t("rsUseSource")}
                      disabled={!!current.text || !!runtimeTextIssue(current, current.source)}
                      run={() => {
                        edit(current, current.source)
                        input.current?.focus()
                      }}
                    >
                      <Copy />
                    </Icon>
                  </div>
                  <TextArea
                    id="rs-target"
                    dir="auto"
                    lang={current.locale}
                    key={locale}
                    ref={input}
                    rows={4}
                    aria-label={t("translation")}
                    value={current.text}
                    placeholder={l("missing")}
                    onChange={(event) => edit(current, event.currentTarget.value)}
                    aria-invalid={!!warning}
                  />
                  {warning && <p role="alert">{t(warning)}</p>}
                  {(blocked === "placeholders" || blocked === "omitted") && (
                    <p role="status">{t(reasons[blocked])}</p>
                  )}
                  <div className="rs-row rs-status" role="group" aria-label={t("status")}>
                    {statuses.map((value) => (
                      <Button
                        key={value}
                        variant={current.status === value ? "secondary" : "ghost"}
                        aria-pressed={current.status === value}
                        aria-label={t(value)}
                        size="sm"
                        isDisabled={current.status === "missing" || (value === "final" && (!qa.complete || !!blocked))}
                        onPress={() => status(current, value)}
                      >
                        <StatusIcon status={value} />
                        {t(value)}
                      </Button>
                    ))}
                  </div>
                </>
              ) : (
                <div className="rs-start">
                  <Languages size={18} />
                  <span>{t("dvLanguage")}</span>
                  <Button size="sm" variant="tertiary" onPress={() => show(true)}>
                    {t("choose")}
                  </Button>
                </div>
              )}
              <StringContext row={current} />
            </div>
            <footer className="rs-row">
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("rsPrevious")}
                isDisabled={!prev}
                aria-keyshortcuts="Control+Shift+Enter Meta+Shift+Enter"
                onPress={() => activate(prev, true)}
              >
                <ArrowUp />
                <span className="ellipsis">{t("rsPrevious")}</span>
              </Button>
              <span>
                {index < 0 ? "—" : index + 1} / {rows.length}
              </span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("rsNext")}
                isDisabled={!next}
                aria-keyshortcuts="Control+Enter Meta+Enter"
                onPress={() => activate(next, true)}
              >
                <span className="ellipsis">{t("rsNext")}</span>
                <Kbd variant="light">{accelerator("↵")}</Kbd>
                <ArrowDown />
              </Button>
            </footer>
          </section>
        ) : (
          <div className="rs-empty">
            <Languages />
            {all.length ? t("noResults") : t("rsEmpty")}
          </div>
        )}
      </div>
      {add && <ChooseLanguage available={tags} choose={choose} close={() => show(false)} />}
      {batch && (
        <Popup
          title={t("rsApprove")}
          close={() => approve(undefined)}
          submit={submitBatch}
          button={t("confirm")}
          disabled={stale}
        >
          <strong>
            {languageName(batch.locale)} · {t("rsPending")} · {batch.preview.eligible.length}
          </strong>
          <p>{t("rsConfirm")}</p>
          <p className="row wrap"><Exceptions data={batch.preview.skipped} /></p>
          {stale && <p role="alert">{t("staleEdit")}</p>}
        </Popup>
      )}
    </div>
  )
}

function StringContext({ row }: { row: RuntimeRow }) {
  const t = useT()
  const { scene, index, entry } = row
  const previous = "label" in entry ? scene.blocks.at(-1) : scene.blocks[index - 1]
  const next = "label" in entry ? row.destination?.blocks[0] : scene.blocks[index + 1]
  if (!previous?.text && !next?.text && !scene.synopsis) return null
  return (
    <dl className="rs-context">
      {previous?.text && (
        <>
          <dt>{t("rsBefore")}</dt>
          <dd dir="auto">{previous.text}</dd>
        </>
      )}
      {next?.text && (
        <>
          <dt>{t("rsAfter")}</dt>
          <dd dir="auto">{next.text}</dd>
        </>
      )}
      {scene.synopsis && (
        <>
          <dt>{t("synopsis")}</dt>
          <dd dir="auto">{scene.synopsis}</dd>
        </>
      )}
    </dl>
  )
}
