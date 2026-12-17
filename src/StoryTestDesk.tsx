import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  ClipboardList,
  CopyCheck,
  Download,
  FlaskConical,
  GitBranch,
  GitCompareArrows,
  ListChecks,
  Milestone,
  Play,
  RefreshCw,
  ShieldCheck,
  Upload,
  XCircle,
} from "lucide-react"
import { call, download } from "./api"
import { failure, useT, type Key } from "./i18n"
import type { Choice, Project } from "./model"
import { Bar } from "./Panels"
import { Icon, Menu, SelectionMark, Popup, Field } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import ComparePaths from "./ComparePaths"
import { TestPath } from "./TestPath"
import { level } from "./characterArc"
import { TestPlanner } from "./TestPlanner"
import { TestContinuity } from "./TestContinuity"
import { TestCoverage } from "./TestCoverage"
import { SuiteImport } from "./SuiteImport"
import { ReconnectPaths } from "./ReconnectPaths"
import {
  customStart,
  testFilter,
  testIndex,
  turnResults,
  turnName,
  type TestIndex,
  versionOf,
  routeTo,
  type TestPlay,
  type StoryTest,
  type Run,
  type RunResult,
} from "./storyTests"
import "./storyTests.css"

type Props = {
  playing: boolean
  project: Project
  selected: string
  select: (id: string) => void
  launch: (test?: TestPlay) => void
  write: (test: StoryTest, at: number, character?: string, block?: string) => void
  go: (id: string) => void
  edit: (scene: string, choice: Choice) => void
}
type Command = "qaEdit" | "qaUpdate" | "qaDelete"
type Selection = { task: Command; test: StoryTest }
const filters = ["all", "qaFailed", "qaPassed", "qaIdle"] as const

function TestForm({
  action,
  index,
  result,
  reference,
  close,
  changed,
}: {
  action: Selection
  index: TestIndex
  result?: RunResult
  reference: { id: string; revision: number }
  close: () => void
  changed: (value: StoryTest | null) => void
}) {
  const { test, task } = action
  const t = useT(),
    [name, title] = useState(test.name),
    [notes, describe] = useState(test.notes)
  const remove = task === "qaDelete"
  const badName = !name.trim() || [...name.trim()].length > 120 || /\p{Cc}/u.test(name)
  const badNotes = [...notes].length > 2000 || /\p{Cc}/u.test(notes.replace(/[\n\r\t]/g, ""))
  const invalid = badName || badNotes
  const changes =
    task === "qaUpdate"
      ? turnResults(test, result).filter((v) => v.reading && (test.turn || v.status === "qaFailed"))
      : []
  return (
    <Popup
      title={t(task)}
      close={close}
      button={t(task === "qaEdit" ? "save" : task)}
      danger={remove}
      disabled={invalid}
      submit={async () => {
        const payload = { ...reference, ...versionOf(test) }
        const value = remove
          ? await call<null>("storyTestDelete", payload)
          : await call<StoryTest>("storyTestUpdate", {
              ...payload,
              name: name.trim(),
              notes,
              recapture: task === "qaUpdate",
            })
        changed(value)
      }}
    >
      {task === "qaEdit" ? (
        <>
          <Field label={t("qaName")} required focus value={name} change={title} />
          <small>{[...name.trim()].length} / 120</small>
          {badName && <p role="alert">{t("qaNameHint")}</p>}
          <Field label={t("qaNotes")} multi value={notes} change={describe} />
          <small>{[...notes].length} / 2000</small>
          {badNotes && <p role="alert">{t("qaNotesHint")}</p>}
          <p>{t("qaShared")}</p>
        </>
      ) : (
        <>
          <b dir="auto">{test.name}</b>
          {task === "qaUpdate" && (
            <div>
              {test.sourceRevision ? t("qsOrigin") : t("revision")} {test.sourceRevision ?? test.revision}
              {" → "}
              {t("revision")} {reference.revision}
            </div>
          )}
          {!!changes.length && (
            <div className="qt-replacements">
              <Windowed items={changes} size={4} label={t("relTurns")}>
                {({ turn, reading }) => (
                  <div className="qt-replace" key={turn.step + ":" + turn.arcId}>
                    <strong>
                      {t("qaStep")} {turn.step} · {turnName(turn, index)}
                    </strong>
                    <div>
                      {t("caArrival")}　{level(turn.arrival)} → {level(reading!.arrival)}
                    </div>
                    <div>
                      {t("caAfter")}　{level(turn.after)} → {level(reading!.after)}
                    </div>
                  </div>
                )}
              </Windowed>
            </div>
          )}
          <p>{t(remove ? "qaRemove" : "qaReplace")}</p>
        </>
      )}
    </Popup>
  )
}
function TestBadge({ result }: { result?: RunResult }) {
  const t = useT(),
    Mark = !result ? CircleDashed : result.passed ? CheckCircle2 : XCircle
  return (
    <Mark
      className={!result ? "qt-idle" : result.passed ? "qt-good" : "qt-bad"}
      size={15}
      aria-label={t(!result ? "qaIdle" : result.passed ? "qaPassed" : "qaFailed")}
    />
  )
}

export function StoryTests({ project, selected, select, launch, go, edit, write, playing }: Props) {
  const t = useT(),
    [view, switchView] = useState("qaCases"),
    [filter, pick] = useState<Key>("all"),
    [query, search] = useState("")
  const [tests, setTests] = useState<StoryTest[]>(),
    [mark, choose] = useState(new Set<string>())
  const [run, report] = useState<Run>(),
    [error, fail] = useState<unknown>(),
    [retry, refresh] = useState(0)
  const [busy, wait] = useState(false),
    [action, ask] = useState<Selection>(),
    [exporting, request] = useState<StoryTest[]>()
  const [comparing, compare] = useState<{
    paths: [StoryTest, StoryTest]
    startAt?: [number, number]
    rule?: string
  }>()
  const [importing, receive] = useState(false)
  const [planning, plan] = useState<{ continuity?: boolean; rule?: string }>()
  const [repair, reconnect] = useState<StoryTest[]>()
  const [detail, show] = useState(!!selected)
  const fallback = t("continue")
  const index = useMemo(() => testIndex(project, fallback), [project, fallback])
  const reference = useMemo(
    () => ({ id: project.id, revision: project.revision }),
    [project.id, project.revision],
  )
  const alive = useRef(false)
  useEffect(() => {
    let current = true
    alive.current = true
    setTests(undefined)
    compare(undefined)
    reconnect(undefined)
    fail(undefined)
    report(undefined)
    choose(new Set())
    call<StoryTest[]>("storyTestList", reference)
      .then((data) => {
        if (current) setTests(data)
      })
      .catch((e) => {
        if (current) fail(e)
      })
    return () => {
      current = false
      alive.current = false
    }
  }, [reference, retry])
  const results = useMemo(() => new Map(run?.results.map((item) => [item.testId, item])), [run])
  const rows = useMemo(
    () => testFilter(tests ?? [], results, filter, query, index),
    [tests, results, filter, query, index],
  )
  const marked = rows.filter((row) => mark.has(row.testId)).length
  const current = rows.find((v) => v.testId === selected) ?? rows[0]
  const batch = mark.size ? (tests?.filter((item) => mark.has(item.testId)) ?? []) : (tests ?? [])
  const audit = view === "continuity" ? run?.continuity : undefined
  const bad = run?.results.filter((r) => !r.passed).length ?? 0
  const special = tests?.filter((test) => results.has(test.testId) && customStart(test)).length ?? 0
  function reveal(item: StoryTest) {
    select(item.testId)
    show(true)
    switchView("qaCases")
  }
  function reset() {
    search("")
    pick("all")
  }
  async function runTests(items: StoryTest[], replay?: number, stay = false) {
    if (!items.length || busy) return
    fail(undefined)
    wait(true)
    try {
      const next = await call<Run>("storyTestRun", {
        ...reference,
        tests: items.map(versionOf),
        continuity: true,
      })
      if (!alive.current) return
      report(next)
      const first = next.results.find((r) => !r.passed)
      const focus = items.find((item) => item.testId === first?.testId)
      if (items.length === 1 && replay !== undefined && next.results[0].status !== "invalid") {
        launch(routeTo(items[0], Math.min(replay, next.results[0].steps)))
      } else if (!stay && view === "qaCases" && (focus || items.length === 1)) {
        reset()
        reveal(focus ?? items[0])
      }
    } catch (e) {
      if (alive.current) {
        fail(e)
        report(undefined)
      }
    } finally {
      if (alive.current) wait(false)
    }
  }
  async function exportSuite(items: StoryTest[]) {
    const suite = await call<string>("storyTestExport", { ...reference, tests: items.map(versionOf) })
    await download(project.title + "-r" + project.revision + ".tests", "json", suite)
    request(undefined)
  }
  function update(value: StoryTest | null) {
    if (!tests || !action) return
    const id = action.test.testId
    setTests(
      value
        ? tests.map((test) => (test.testId === id ? value : test))
        : tests.filter((test) => test.testId !== id),
    )
    if (!value) choose((prev) => new Set([...prev].filter((item) => item !== id)))
    if (action.task !== "qaEdit") report(undefined)
    ask(undefined)
    reset()
    if (value) reveal(value)
    else {
      show(false)
      select("")
    }
  }
  const reload = () => {
    reset()
    refresh(retry + 1)
  }
  return (
    <div className="qt-desk">
      <Bar
        label={t("storyTests")}
        tabs={[
          ["qaCases", <ClipboardList />],
          ["qaCoverage", <ListChecks />],
          ["continuity", <ShieldCheck />],
        ]}
        value={view}
        set={switchView}
      >
        <small>
          {t("revision")} {project.revision}
        </small>
        <Icon label={t("qaRefresh")} run={reload} disabled={busy}>
          <RefreshCw />
        </Icon>
        <Icon label={t("qsOpen")} run={() => receive(true)} disabled={!tests || busy}>
          <Upload />
        </Icon>
        <Icon label={t("qaSuite")} run={() => request(batch)} disabled={!batch.length || busy}>
          <Download />
        </Icon>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t("qaNew")}
          isDisabled={busy}
          onPress={() => launch()}
        >
          <GitBranch />
          <span>{t("qaNew")}</span>
        </Button>
        <Button
          size="sm"
          isDisabled={!batch.length || busy}
          onPress={() => void runTests(batch)}
          aria-label={t(mark.size ? "qaSelected" : "qaAll")}
        >
          {busy ? <Spinner size="sm" /> : <Play />}
          <span>{t(mark.size ? "qaSelected" : "qaAll")}</span>
          {!!batch.length && <b>{batch.length}</b>}
        </Button>
      </Bar>
      {!!error && (
        <div className="qt-alert qt-line" role="alert">
          {(error as { code?: string })?.code === "conflict" ? t("qaConflict") : failure(t, error)}
          <Button size="sm" variant="tertiary" onPress={reload}>
            {t("qaRefresh")}
          </Button>
        </div>
      )}
      {!tests ? (
        !error && (
          <div className="qt-blank">
            <Spinner aria-label={t("loading")} />
          </div>
        )
      ) : !tests.length ? (
        <div className="qt-blank">
          <FlaskConical />
          <h2>{t("qaEmpty")}</h2>
          <p>{t("qaHow")}</p>
          <Button size="sm" onPress={() => plan({ continuity: view === "continuity" })}>
            <ListChecks />
            {t("tcvPlan")}
          </Button>
          <Button size="sm" variant="secondary" onPress={() => launch()}>
            <Play />
            {t("first")}
          </Button>
          <Button size="sm" variant="tertiary" onPress={() => receive(true)}>
            <Upload />
            {t("qsFromFile")}
          </Button>
          <small>{t("qaShared")}</small>
        </div>
      ) : (
        <>
          <div className="qt-line qt-summary" aria-live="polite">
            <Button
              size="sm"
              variant="secondary"
              isDisabled={busy}
              onPress={() => plan({ continuity: view === "continuity" })}
            >
              <ListChecks />
              {t("tcvPlan")}
            </Button>
            <span>
              <CopyCheck />
              {t("qaScope")}{" "}
              <b>
                {results.size} / {tests.length}
              </b>
            </span>
            {audit ? (
              "limited" in audit ? null : (
                <>
                  <i />
                  <span>
                    <CheckCircle2 className="qt-good" />
                    {t("acChecksPassed")} <b>{audit.passed}</b>
                  </span>
                  <span>
                    <XCircle className={audit.failed ? "qt-bad" : ""} />
                    {t("acChecksFailed")} <b>{audit.failed}</b>
                  </span>
                  <span>
                    <CircleDashed />
                    {t("acNotRun")} <b>{audit.untested}</b>
                  </span>
                </>
              )
            ) : (
              <>
                <span>
                  <CheckCircle2 className="qt-good" />
                  {t("qaPassed")} <b>{results.size - bad}</b>
                </span>
                <span>
                  <XCircle className={bad ? "qt-bad" : ""} />
                  {t("qaFailed")} <b>{bad}</b>
                </span>
              </>
            )}
            {run && !audit && (
              <>
                <i />
                <span>
                  <ShieldCheck />
                  {t("qaVisited")}{" "}
                  <b>
                    {run.coverage.scenes.length} / {project.scenes.length}
                  </b>
                </span>
                <span>
                  <GitBranch />
                  {t("qaTaken")}{" "}
                  <b>
                    {run.coverage.taken.length} / {index.choices.size}
                  </b>
                </span>
                {run.continuity && (!run.continuity.complete || run.continuity.failed > 0) && (
                  <Button size="sm" variant="secondary" onPress={() => switchView("continuity")}>
                    <ShieldCheck className="qt-bad" />
                    {t("continuity")} · {run.continuity.complete ? run.continuity.failed : t("qrReview")}
                  </Button>
                )}
                {!!bad && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="qr-open"
                    isDisabled={busy}
                    onPress={() =>
                      reconnect(tests.filter((test) => results.get(test.testId)?.passed === false))
                    }
                  >
                    <Milestone />
                    {t("qrOpen")}
                  </Button>
                )}
              </>
            )}
          </div>
          {view === "qaCases" ? (
            <div className="qt-panels" data-detail={detail && !!current}>
              <aside className="qt-list">
                <div className="qt-line qt-list-search">
                  <WorldSearch label={t("qaSearch")} value={query} update={search} />
                  <Menu
                    label={t("filter")}
                    items={filters.map((id) => ({ id, label: t(id) }))}
                    select={(v) => pick(v as Key)}
                  >
                    {t(filter)}
                    <ChevronDown />
                  </Menu>
                </div>
                <div className="qt-line qt-list-total">
                  <SelectionMark
                    label={t("qaPick")}
                    checked={!!rows.length && marked === rows.length}
                    partial={!!marked && marked !== rows.length}
                    set={(v) =>
                      choose((prev) => {
                        const next = new Set(prev)
                        for (const row of rows) {
                          if (v) next.add(row.testId)
                          else next.delete(row.testId)
                        }
                        return next
                      })
                    }
                  />
                  <b>
                    {t("qaCases")} · {rows.length}
                  </b>
                  <span className="spacer" />
                  {mark.size === 2 && batch.length === 2 ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="pd-compare"
                      isDisabled={busy}
                      onPress={() => {
                        const [first, second] = batch
                        compare({
                          paths:
                            mark.values().next().value === first.testId ? [first, second] : [second, first],
                        })
                      }}
                    >
                      <GitCompareArrows />
                      {t("relCompare")}
                    </Button>
                  ) : (
                    <small>{t(mark.size === 1 && tests.length > 1 ? "pdPick" : "qaShared")}</small>
                  )}
                </div>
                <div className="qt-scroll" key={query + "/" + filter}>
                  {!rows.length && <p>{t("noResults")}</p>}
                  <Windowed
                    items={rows}
                    label={t("qaCases")}
                    size={36}
                    initialIndex={rows.findIndex((o) => o.testId === selected)}
                  >
                    {(item) => (
                      <div
                        key={item.testId}
                        className="qt-line qt-item"
                        data-active={current?.testId === item.testId}
                      >
                        <SelectionMark
                          label={t("qaPick") + " · " + item.name}
                          checked={mark.has(item.testId)}
                          set={(v) =>
                            choose((prev) => {
                              const n = new Set(prev)
                              if (v) n.add(item.testId)
                              else n.delete(item.testId)
                              return n
                            })
                          }
                        />
                        <Button
                          variant="ghost"
                          aria-label={item.name}
                          aria-pressed={current?.testId === item.testId}
                          onPress={() => reveal(item)}
                        >
                          <TestBadge result={results.get(item.testId)} />
                          <span>
                            <b className="ellipsis" dir="auto">
                              {item.name}
                            </b>
                            <small className="ellipsis">
                              {t("qaSteps")} · {item.route.path.length} ·{" "}
                              {item.sourceRevision ? t("qsOrigin") : t("revision")}{" "}
                              {item.sourceRevision ?? item.revision}
                              {customStart(item) ? " · " + t("qaManual") : ""}
                              {item.turns && " · " + t("relTurns") + " " + item.turns.length}
                              {item.turn &&
                                " · " + (index.cast.get(item.turn.characterId) || item.turn.characterId)}
                            </small>
                          </span>
                        </Button>
                      </div>
                    )}
                  </Windowed>
                </div>
              </aside>
              {current ? (
                <article className="qt-body" key={current.testId}>
                  <div className="qt-back">
                    <Button size="sm" variant="ghost" onPress={() => show(false)}>
                      <ArrowLeft />
                      {t("qaCases")}
                    </Button>
                  </div>
                  <TestPath
                    write={(step = 0, person) => write(current, step, person)}
                    test={current}
                    result={results.get(current.testId)}
                    index={index}
                    busy={busy}
                    go={go}
                    edit={edit}
                    ask={(task) => ask({ task, test: current })}
                    check={() => void runTests([current])}
                    replay={(step) => {
                      const result = results.get(current.testId)
                      if (!result) void runTests([current], step)
                      else if (result.status !== "invalid")
                        launch(routeTo(current, Math.min(result.steps, step)))
                    }}
                  />
                </article>
              ) : (
                <div className="qt-blank">{t("noResults")}</div>
              )}
            </div>
          ) : view === "continuity" && run?.continuity ? (
            <TestContinuity
              suggest={(rule) => plan({ continuity: true, rule })}
              {...{ project, tests, index, write, launch }}
              results={run.results}
              data={run.continuity}
              inspect={(test) => {
                reset()
                reveal(test)
              }}
              compare={(left, right, startAt, rule) => compare({ paths: [left, right], startAt, rule })}
            />
          ) : view === "qaCoverage" && run ? (
            <TestCoverage {...{ index, go, edit, launch, reference, special }} data={run.coverage} />
          ) : (
            <div className="qt-blank">
              <ListChecks />
              <p>{t(view === "continuity" ? "acRun" : "qaNoRun")}</p>
              <Button size="sm" onPress={() => void runTests(batch)} isDisabled={busy}>
                <Play />
                {t(mark.size ? "qaSelected" : "qaAll")}
              </Button>
            </div>
          )}
        </>
      )}
      {action && (
        <TestForm
          {...{ action, reference, index }}
          result={results.get(action.test.testId)}
          close={() => ask(undefined)}
          changed={update}
        />
      )}
      {repair && (
        <ReconnectPaths
          {...{ index, reference, exportSuite, playing }}
          items={repair}
          close={() => reconnect(undefined)}
          inspect={(test) => {
            reconnect(undefined)
            reset()
            reveal(test)
          }}
          play={launch}
          complete={(items, result) => {
            const changed = new Map(items.map((item) => [item.testId, item]))
            const updated = tests?.map((test) => changed.get(test.testId) ?? test) ?? items
            setTests(updated)
            reconnect(undefined)
            choose(new Set())
            reset()
            report(result)
            reveal(items[0])
            // Recompute coverage for the same scope so a selective repair
            // does not hide unresolved failures or unrelated passing tests.
            if (results.size > changed.size) void runTests(updated.filter((test) => results.has(test.testId)))
          }}
        />
      )}
      {comparing && (
        <ComparePaths
          project={project}
          {...comparing}
          close={() => compare(undefined)}
          write={(side, at, block) => {
            compare(undefined)
            write(comparing.paths[side], at, undefined, block)
          }}
          play={(side, at) => {
            compare(undefined)
            launch(routeTo(comparing.paths[side], at))
          }}
        />
      )}
      {planning && tests && (
        <TestPlanner
          {...{ project, index, tests, playing, launch, reference }}
          initial={planning}
          close={() => plan(undefined)}
          complete={(items, result) => {
            plan(undefined)
            fail(undefined)
            reset()
            setTests(items)
            report(result)
            choose(new Set())
            const first = items.find((item) => item.testId === result.results[0]?.testId)
            if (result.continuity) switchView("continuity")
            else if (first) reveal(first)
            // Refresh coverage across the complete suite, including earlier failures.
            if (items.length > result.results.length) void runTests(items, undefined, !!result.continuity)
          }}
        />
      )}
      {importing && (
        <SuiteImport
          key={project.id + "/" + project.revision}
          project={project}
          index={index}
          close={() => receive(false)}
          complete={(items, result) => {
            receive(false)
            fail(undefined)
            reset()
            setTests(items)
            report(result)
            choose(new Set())
            const first = result.results.find((item) => !item.passed) ?? result.results[0]
            const target = items.find((item) => item.testId === first.testId)
            if (target) reveal(target)
          }}
        />
      )}
      {exporting && (
        <Popup
          title={t("qaSuite")}
          close={() => request(undefined)}
          button={t("export")}
          submit={() => exportSuite(exporting)}
        >
          <b>
            {t("qaCases")} · {exporting.length}
          </b>
          <div className="qt-export-list">
            <Windowed items={exporting} label={t("qaCases")} size={8}>
              {(item) => (
                <div key={item.testId}>
                  <bdi>{item.name}</bdi>
                  <small>
                    {t("revision")} {item.revision}
                  </small>
                </div>
              )}
            </Windowed>
          </div>
          <p>{t("qaSuiteHint")}</p>
          <p>{t("qaCli")}</p>
          <code>plotema-test story.plotema --suite story.tests.json</code>
        </Popup>
      )}
    </div>
  )
}
