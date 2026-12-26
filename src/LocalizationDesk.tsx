import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Button, Label, Spinner, TextArea, TextField } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  BookText,
  Check as Tick,
  CheckCheck,
  ChevronDown,
  Copy,
  Download,
  FileUp,
  GitCompareArrows,
  History,
  Languages,
  ListFilter,
  NotebookPen,
  Pencil,
  Plus,
  RotateCcw,
  ScanText,
  Settings2,
  Ellipsis,
  TriangleAlert,
  X,
} from "lucide-react"
import { call, download } from "./api"
import { languages, failure, useT, type Key } from "./i18n"
import { type GlossaryTerm, type Project, type Status } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import { Icon, Menu, Popup, useReturnFocus } from "./ui"
import { TranslationVoice } from "./TranslationVoice"
import { TranslationComparison } from "./TranslationComparison"
import { useLanguageChecks } from "./useLanguageChecks"
import { useVisibleRecord } from "./useNavigation"
import { Windowed } from "./Windowed"
import { Lookup } from "./KnowledgeEditor"
import { WorldSearch } from "./WorldLinks"
import { ChooseLanguage } from "./RuntimeStrings"
import { editRuntimeText, validRuntimeLocale } from "./runtimeText"
import { translateObjective, type ObjectiveFocus } from "./objectiveModel"
import { memoryIndex } from "./translationMemory"
import { LanguageContext } from "./LanguageContext"
import { Glossary, insertPreferredTerm } from "./Glossary"
import { Xliff } from "./Xliff"
import { LanguageList } from "./LanguageList"
import { Batch, Preferences, contextTitle, issuesCsv, problem, type BatchMode } from "./LocalizationDialogs"
import {
  type Segment,
  type Unit,
  type Limits,
  type Criteria,
  type Edit,
  noFilters,
  neighboring,
  batchEntries,
  filterSegments,
  segments,
  translate,
  languageTags,
  translationProblem,
  translationVoice,
  unitKey,
  formatIssue,
  setTerm,
} from "./localization"
import "./localization.css"

type Props = {
  project: Project
  persisted: Project
  unsentEdits?: UnsentEdits
  change: (p: Project, key?: string) => void
  initial: { key?: string; locale?: string }
  remember: (locale: string, key?: string) => void
  history: (lineId: string, locale?: string) => void
  go: (sceneId: string, block?: string) => void
  objective: (focus: ObjectiveFocus) => void
}
type Dialog =
  "language" | "preferences" | "import" | "export" | BatchMode | { term?: GlossaryTerm; source?: string }
const tagNames = new Map(Object.entries(languages).map(([id, name]) => [id.toLowerCase(), name]))
function language(tag: string) {
  const name = tagNames.get(tag.toLowerCase())
  return name ? name + " · " + tag : tag
}
const unit = ({ id, kind }: Unit): Unit => ({ id, kind })

export default function LocalizationDesk({
  project,
  persisted,
  unsentEdits,
  initial,
  change,
  go,
  objective,
  remember,
  history,
}: Props) {
  const t = useT()
  const tags = useMemo(() => languageTags(project), [project.scenes, project.objectives, project.glossary])
  const [locale, setLocale] = useState(() =>
    initial.locale && validRuntimeLocale(initial.locale) ? initial.locale : (tags[0] ?? "fr"),
  )
  const [selected, select] = useState(initial.key ?? "")
  const [marked, mark] = useState(new Set<string>())
  const [dialog, open] = useState<Dialog>()
  const [comparison, inspect] = useState<{ trigger: Element | null; key: string; other: string }>()
  useReturnFocus(comparison)
  const [error, fail] = useState<unknown>()
  const [criteria, filter] = useState(noFilters)
  const [limits, configure] = useState<Limits>({})
  const [prior, compare] = useState<Project>()
  const [inputError, hint] = useState<Key>()
  const current = useRef(project)
  current.current = project
  const input = useRef<HTMLTextAreaElement>(null)
  const pane = useRef<HTMLElement>(null)
  const choices = new Map<string, string>()
  for (const tag of [locale, ...tags, ...Object.keys(languages)])
    if (!choices.has(tag.toLowerCase())) choices.set(tag.toLowerCase(), tag)
  const all = useMemo(
    () => segments(project, locale),
    [project.scenes, project.characters, project.objectives, locale],
  )
  const lookup = useMemo(() => new Map(all.map((s) => [s.key, s])), [all])
  const past = useMemo(() => (prior ? segments(prior, locale) : []), [prior, locale])
  const before = useMemo(() => new Map(past.map((s) => [s.key, s])), [past])
  const memory = useMemo(() => memoryIndex(all, past, prior?.revision), [all, past, prior])
  const units = useMemo(
    () => (criteria.only ? all.filter((s) => criteria.only!.has(s.key)).map(unit) : undefined),
    [criteria.only, all],
  )
  const qa = useLanguageChecks(project, locale, units, limits)
  const { report } = qa
  const rows = useMemo(() => filterSegments(all, criteria, report), [all, criteria, report])
  const items = useMemo(() => batchEntries(rows, marked), [rows, marked])
  const active =
    lookup.get(selected) ||
    (!selected.includes(":") && selected ? all.find((s) => s.id === selected) : undefined) ||
    rows[0]
  const voiceId = useId()
  const voice = active?.row && translationVoice(active.row, undefined, persisted)
  const previous = active && before.get(active.key)
  const { prev, next } = useMemo(() => neighboring(all, rows, active), [all, rows, active])
  const issues = active ? (report.issues.get(active.key) ?? []) : []
  const terms = active ? (report.matches.get(active.key) ?? []) : []
  const counts = useMemo(() => {
    const count = { missing: 0, draft: 0, review: 0, final: 0 }
    for (const s of all) count[s.status]++
    return count
  }, [all])
  const restricted = !!criteria.only
  const inScope = !!active && (!criteria.only || criteria.only.has(active.key))
  // Filters may use the last report while a new check is pending. A
  // comparison that can supply wording must belong to the current report.
  const reference = issues.find((issue) => issue.code === "inconsistent")?.other
  const partner = reference && !qa.pending && inScope ? lookup.get(unitKey(reference)) : undefined
  const comparing = comparison && active?.key === comparison.key && partner?.key === comparison.other
  useLayoutEffect(() => {
    if (comparison && !comparing) inspect(undefined)
  }, [comparison, comparing])
  const canApprove = inScope && qa.complete && !issues.some(formatIssue) && active?.status !== "missing"
  useVisibleRecord("localization", active?.kind ?? "block", active?.id)
  useLayoutEffect(() => {
    if (pane.current) pane.current.scrollTop = 0
    hint(undefined)
    remember(locale, active?.key)
  }, [locale, active?.key])
  const close = () => open(undefined)
  function activate(segment?: Segment, focus = false) {
    if (!segment) return
    select(segment.key)
    if (focus)
      requestAnimationFrame(() => {
        input.current?.focus({ preventScroll: true })
        input.current?.setSelectionRange(0, 0)
      })
  }
  function narrow(patch: Partial<Criteria>) {
    filter({ ...criteria, ...patch })
    mark(new Set())
    select("")
  }
  function choose(tag: string) {
    setLocale(tag)
    mark(new Set())
    select(active?.key ?? "")
    filter(noFilters)
    close()
  }
  function comparisonLabel(s: Segment) {
    const ordinal = s.row ? (s.kind === "block" ? "¶" : "") + (s.row.index + 1)
      : s.stage ? s.objective!.stages.indexOf(s.stage) + 1
      : (project.objectives?.indexOf(s.objective!) ?? -1) + 1
    return <><bdi>{contextTitle(s, t)}</bdi> · {ordinal}</>
  }
  function jump(key: string) {
    if (!lookup.has(key)) return
    filter(noFilters)
    mark(new Set())
    select(key)
  }
  function modify(s: Segment, text: string, separate = false) {
    const issue = translationProblem(s, text)
    hint(issue)
    if (issue || s.text === text) return
    const next = s.row
      ? editRuntimeText(project, s.row, text)
      : translateObjective(project, s.objective!.id, s.stage?.id, s.locale, text, "draft")
    if (next !== project) {
      select(s.key)
      change(next, separate ? undefined : "translation/" + s.id + "/" + s.locale.toLowerCase())
    }
  }
  function updateStatus(s: Segment, status: Status) {
    if (status === "final" && !canApprove) return
    const next = translate(project, [{ segment: s, text: s.text, status }])
    if (next !== project) {
      select(s.key)
      change(next)
    }
  }
  function keys(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.altKey || !(e.ctrlKey || e.metaKey) || e.key !== "Enter") return
    e.preventDefault()
    e.stopPropagation()
    activate(e.shiftKey ? prev : next, true)
  }
  async function apply(next: Project) {
    if (next === project) throw { code: "locStale" }
    await call("validate", { project: next })
    const head = current.current
    if (
      head.scenes !== project.scenes ||
      head.objectives !== project.objectives ||
      head.glossary !== project.glossary
    )
      throw { code: "locStale" }
    change(next)
    close()
    mark(new Set())
    filter(noFilters)
  }
  async function applyEdits(edits: Edit[]) {
    if (
      edits.some(
        (e) => e.status === "final" && (!qa.complete || report.issues.get(e.segment.key)?.some(formatIssue)),
      )
    )
      throw { code: "locBad" }
    await apply(translate(project, edits))
  }
  function openSource(s: Segment) {
    if (s.row) go(s.row.scene.id, s.id)
    else objective({ id: s.objective!.id, stageId: s.stage?.id, locale })
  }
  function insert(term: GlossaryTerm) {
    if (!active) return
    insertPreferredTerm(input.current, active.text, term.target, (text) => modify(active, text, true))
  }
  const typeOptions = {
    all: "locAll",
    dialogue: "dialogue",
    choice: "locChoice",
    directions: "locDirections",
    journal: "locJournal",
  } as const
  const states = {
    all: "all",
    missing: "locMissing",
    draft: "draft",
    review: "review",
    final: "final",
    pending: "locPending",
    issues: "locIssuesOnly",
    inconsistent: "locInconsistentFinals",
    placeholders: "pdVariables",
  } as const
  const clear = !!(
    criteria.query ||
    criteria.speaker ||
    criteria.state !== "all" ||
    criteria.kind !== "all" ||
    criteria.term ||
    restricted
  )
  const speaker = project.characters.find((c) => c.id === criteria.speaker)
  const filteredTerm = report.byTerm.get(criteria.term)
  const done = all.length ? Math.floor((100 * counts.final) / all.length) : 0
  return (
    <div className="lz">
      <div className="lz-row lz-header">
        <h2>
          <Languages />
          {t("localization")}
        </h2>
        <Menu
          label={t("locLanguage")}
          style="lz-language"
          valueLabel={language(locale)}
          items={[
            ...Array.from(choices.values())
              .slice(0, 40)
              .map((tag) => ({
                id: tag,
                label: language(tag),
                icon: tag === locale ? <Tick /> : undefined,
              })),
            { id: "+", label: t("rsAdd"), icon: <Plus /> },
          ]}
          select={(v) => (v === "+" ? open("language") : choose(v))}
        >
          <span className="ellipsis">{language(locale)}</span>
          <ChevronDown />
        </Menu>
        <Icon label={t("rsAdd")} run={() => open("language")}>
          <Plus />
        </Icon>
        <div className="lz-progress" title={t("locProgress")}>
          <span>
            <strong>{done}%</strong> · {counts.final} / {all.length} {t("final")}
          </span>
          <div
            role="meter"
            aria-label={t("locProgress")}
            aria-valuenow={counts.final}
            aria-valuemax={all.length || 1}
          >
            {(["final", "review", "draft"] as const).map((state) => (
              <i
                key={state}
                className={state}
                style={{ width: (100 * counts[state]) / (all.length || 1) + "%" }}
              />
            ))}
          </div>
        </div>
        <span className="spacer" />
        <Button size="sm" variant="tertiary" onPress={() => open({})}>
          <BookText />
          {t("locGlossary")}
        </Button>
        <Button size="sm" variant="tertiary" onPress={() => open("preferences")}>
          <Settings2 />
          {t("locQuality")}
        </Button>
        <Button size="sm" variant="tertiary" onPress={() => open("import")}>
          <FileUp />
          {t("locImport")}
        </Button>
        <Button size="sm" isDisabled={!items.length} onPress={() => open("export")}>
          <Download />
          {t("locExport")}
        </Button>
      </div>
      <div className="lz-row lz-filters">
        <WorldSearch label={t("locSearch")} value={criteria.query} update={(query) => narrow({ query })} />
        <Menu
          label={t("locFilter")}
          valueLabel={t(typeOptions[criteria.kind])}
          items={Object.entries(typeOptions).map(([id, k]) => ({ id, label: t(k) }))}
          select={(kind) => narrow({ kind: kind as Criteria["kind"] })}
        >
          <ListFilter />
          {t(typeOptions[criteria.kind])}
          <ChevronDown />
        </Menu>
        <Menu
          label={t("status")}
          valueLabel={criteria.state !== "all" ? t(states[criteria.state]) : undefined}
          items={Object.entries(states).map(([id, k]) => ({ id, label: t(k) }))}
          select={(state) => narrow({ state: state as Criteria["state"] })}
        >
          {criteria.state === "all" ? t("status") : t(states[criteria.state])}
          <ChevronDown />
        </Menu>
        {project.characters.length > 0 && (
          <div className="lz-cast">
            <Lookup
              label={t("locScope")}
              selected={speaker?.id ?? "+"}
              rows={[
                { id: "+", label: t("locScope") },
                ...project.characters.map((c) => ({ id: c.id, label: c.name })),
              ]}
              choose={(id) => narrow({ speaker: id === "+" ? "" : id })}
            />
          </div>
        )}
        {clear && (
          <Icon label={t("clear")} run={() => narrow(noFilters)}>
            <X />
          </Icon>
        )}
        <span className="spacer" />
        {qa.pending && <Spinner size="sm" />}
        {qa.data && (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={criteria.state === "issues"}
            className={report.issues.size ? "lz-warn" : ""}
            onPress={() => narrow({ state: criteria.state === "issues" ? "all" : "issues" })}
          >
            {report.issues.size ? <TriangleAlert /> : <Tick />}
            {t("locIssues")} · {report.issues.size}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={criteria.state === "missing"}
          onPress={() => narrow({ state: criteria.state === "missing" ? "all" : "missing" })}
        >
          {t("locMissing")} · {counts.missing}
        </Button>
      </div>
      {!!(qa.error || error) && <p role="alert">{failure(t, qa.error || error)}</p>}
      {qa.data?.truncated && (
        <p className="lz-warn lz-row">
          <TriangleAlert />
          {t("locWarning")}
        </p>
      )}
      <div className="lz-split">
        <div className="lz-master">
          <div className="lz-row lz-actions">
            {marked.size ? (
              <>
                <small>
                  {t("locSelected")} · {items.length}
                </small>
                <Icon label={t("locClear")} run={() => mark(new Set())}>
                  <X />
                </Icon>
              </>
            ) : (
              <small>
                {t("locStrings")} · {rows.length}
              </small>
            )}
            {prior && (
              <Button size="sm" variant="ghost" onPress={() => compare(undefined)}>
                #{prior.revision} <X />
              </Button>
            )}
            {filteredTerm && (
              <Button size="sm" variant="ghost" onPress={() => narrow({ term: "" })}>
                <span className="ellipsis">{filteredTerm.source}</span>
                <X />
              </Button>
            )}
            <span className="spacer" />
            <Button size="sm" variant="ghost" isDisabled={!items.length} onPress={() => open("reuse")}>
              <BookOpen />
              {t("locReuse")}
            </Button>
            <Button size="sm" variant="ghost" isDisabled={!items.length} onPress={() => open("status")}>
              <CheckCheck />
              {t("locChange")}
            </Button>
            <Menu
              label={t("locActions")}
              items={[
                { id: "scan", label: t("locFocus"), disabled: !items.length, icon: <ScanText /> },
                { id: "all", label: t("locCheckAll"), disabled: !restricted, icon: <RotateCcw /> },
                {
                  id: "issues",
                  label: t("locReport"),
                  disabled: !items.length || !qa.complete,
                  icon: <Download />,
                },
                { id: "memory", label: t("locPreviousVersion"), icon: <History /> },
              ]}
              select={(id) => {
                if (id === "issues") {
                  fail(undefined)
                  download(
                    project.title + "-" + locale + "-issues",
                    "csv",
                    issuesCsv(items, report, t),
                  ).catch(fail)
                } else if (id === "memory") open("preferences")
                else narrow({ ...noFilters, only: id === "scan" ? new Set(items.map((v) => v.key)) : null })
              }}
            >
              <Ellipsis />
            </Menu>
          </div>
          {restricted && (
            <div className="lz-row lz-scope">
              <span>
                {t("locSelectedOnly")} · {criteria.only?.size}
              </span>
              <Button size="sm" variant="ghost" onPress={() => narrow(noFilters)}>
                {t("locCheckAll")}
                <X />
              </Button>
            </div>
          )}
          <LanguageList
            {...{
              rows,
              current: active,
              neighbor: next ?? prev,
              report,
              select: activate,
              checked: marked,
              mark,
            }}
          />
        </div>
        <aside className="lz-detail" ref={pane}>
          {active ? (
            <>
              <div className="lz-row lz-nav">
                <strong dir="auto">{contextTitle(active, t)}</strong>
                <span className="spacer" />
                {active.row && (
                  <Icon label={t("revLine")} run={() => history(active.id, locale)}>
                    <History />
                  </Icon>
                )}
                <Icon label={t("locRead")} run={() => openSource(active)}>
                  <ArrowUpRight />
                </Icon>
                <Icon disabled={!prev} label={t("locPrevious")} run={() => activate(prev)}>
                  <ArrowUp />
                </Icon>
                <Icon disabled={!next} label={t("locNext")} run={() => activate(next)}>
                  <ArrowDown />
                </Icon>
              </div>
              {!rows.includes(active) && <small>{t("locOutside")}</small>}
              <div className="lz-source">
                <div className="lz-row">
                  <small>{t("locOriginal")}</small>
                  {active.objective && !active.objective.published && <small>{t("locPrivate")}</small>}
                  <span className="spacer" />
                  <Icon
                    label={t("locNew")}
                    run={() => {
                      const s = window.getSelection()?.toString().trim()
                      open({ source: s && active.source.includes(s) ? s : active.source.slice(0, 120) })
                    }}
                  >
                    <NotebookPen />
                  </Icon>
                  <Icon label={t("locSource")} run={() => modify(active, active.source, true)}>
                    <Copy />
                  </Icon>
                </div>
                <p dir="auto">{active.source}</p>
              </div>
              <TextField
                fullWidth
                className="lz-text"
                aria-describedby={voice ? voiceId : undefined}
                value={active.text}
                onChange={(v) => modify(active, v)}
              >
                <Label>
                  {t("locTranslate")} · {locale}
                </Label>
                <TextArea
                  key={active.key + ":" + locale}
                  lang={locale}
                  dir="auto"
                  rows={4}
                  ref={input}
                  onKeyDown={keys}
                  placeholder={t("locDraft")}
                />
              </TextField>
              <TranslationVoice id={voiceId} state={voice} />
              {inputError && <p role="alert">{t(inputError)}</p>}
              <div className="lz-row lz-edit">
                <span className={"lz-badge " + active.status}>
                  {t(active.status === "missing" ? "locMissing" : active.status)}
                </span>
                <span className="spacer" />
                <Icon
                  label={t("locReview")}
                  disabled={active.status === "review" || active.status === "missing"}
                  run={() => updateStatus(active, "review")}
                >
                  <Pencil />
                </Icon>
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={!canApprove || active.status === "final"}
                  onPress={() => updateStatus(active, "final")}
                >
                  <Tick />
                  {t("locApprove")}
                </Button>
                <Icon
                  label={t("locApproveNext")}
                  disabled={!canApprove || !next}
                  run={() => {
                    updateStatus(active, "final")
                    activate(next, true)
                  }}
                >
                  <CheckCheck />
                </Icon>
              </div>
              {issues.length > 0 && (
                <div className="lz-alerts">
                  {issues.map((issue, i) => (
                    <div key={i} className="lz-row lz-warn">
                      <TriangleAlert />
                      <span>{problem(issue, report, t)}</span>
                      {issue.other && (
                        <Icon
                          label={t("locInspect")}
                          disabled={!partner}
                          run={() => partner && inspect({ trigger: document.activeElement, key: active.key, other: partner.key })}
                        >
                          <GitCompareArrows />
                        </Icon>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {terms.length > 0 && (
                <section className="lz-terms">
                  <h3>{t("locTermsHere")}</h3>
                  <Windowed key={active.key} label={t("locTermsHere")} size={8} items={terms}>
                    {(term) => (
                      <div key={term.id} className="lz-row">
                        <div className="lz-pair">
                          <strong>{term.source}</strong> → <b>{term.target}</b>
                          {term.alternatives.length > 0 && <small>{term.alternatives.join(" · ")}</small>}
                          {term.notes && <small>{term.notes}</small>}
                        </div>
                        <Icon
                          label={t("locAffected")}
                          run={() => narrow({ ...noFilters, term: term.id, only: criteria.only })}
                        >
                          <ListFilter />
                        </Icon>
                        <Icon label={t("locEditTerm")} run={() => open({ term })}>
                          <Pencil />
                        </Icon>
                        <Icon label={t("locApplyTerm")} run={() => insert(term)}>
                          <Plus />
                        </Icon>
                      </div>
                    )}
                  </Windowed>
                </section>
              )}
              {previous && (previous.source !== active.source || previous.text !== active.text) && (
                <section className="lz-prior">
                  <h3>
                    {t("locCompare")} · #{prior?.revision}
                  </h3>
                  <p dir="auto">{previous.source}</p>
                  <small dir="auto">{previous.text || t("locMissing")}</small>
                </section>
              )}
              <LanguageContext
                key={active.key}
                project={project}
                segment={active}
                memory={memory}
                insert={(text) => modify(active, text, true)}
                select={jump}
                go={go}
              />
            </>
          ) : (
            <p className="lz-empty">{t(all.length ? "locNoSelection" : "locEmpty")}</p>
          )}
        </aside>
      </div>
      {comparing && active && partner && (
        <Popup wide title={t("locCompareTranslations")} close={() => inspect(undefined)}>
          <TranslationComparison
            locale={locale}
            source={active.source}
            current={{ label: comparisonLabel(active), text: active.text }}
            other={{ label: comparisonLabel(partner), text: partner.text }}
            follow={() => {
              inspect(undefined)
              activate(partner)
            }}
            apply={() => {
              inspect(undefined)
              modify(active, partner.text, true)
            }}
          />
        </Popup>
      )}
      {dialog === "language" && (
        <ChooseLanguage available={Array.from(choices.values())} close={close} choose={choose} />
      )}
      {dialog === "preferences" && (
        <Preferences
          project={project}
          current={prior}
          limits={limits}
          close={close}
          apply={(values, snapshot) => {
            configure(values)
            compare(snapshot)
            close()
          }}
        />
      )}
      {typeof dialog === "object" && (
        <Glossary
          project={project}
          id={persisted.id}
          revision={persisted.revision}
          unsentEdits={unsentEdits}
          locale={locale}
          close={close}
          apply={(term, remove) => apply(setTerm(project, term, remove))}
          initial={dialog.term}
          source={dialog.source}
        />
      )}
      {(dialog === "reuse" || dialog === "status") && (
        <Batch
          mode={dialog}
          items={items}
          memory={memory}
          report={report}
          selected={!!marked.size}
          canApprove={qa.complete}
          close={close}
          apply={applyEdits}
        />
      )}
      {(dialog === "import" || dialog === "export") && (
        <Xliff
          mode={dialog}
          project={project}
          locale={locale}
          units={items.map(unit)}
          close={close}
          apply={(edits) =>
            applyEdits(
              edits.map((e) => {
                const segment = lookup.get(unitKey(e))
                if (!segment) throw { code: "locStale" }
                return { segment, text: e.text }
              }),
            )
          }
        />
      )}
    </div>
  )
}
