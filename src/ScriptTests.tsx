import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useState } from "react"
import { Button, Modal, SearchField, Spinner } from "@heroui/react"
import {
  ArrowRight,
  CheckCircle2,
  CircleDashed,
  Download,
  FlaskConical,
  GitCompareArrows,
  ListChecks,
  ListFilter,
  Pencil,
  Play,
  Plus,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react"
import { call, download, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { number, type Variable } from "./model"
import { level } from "./characterArc"
import { SuiteImport } from "./SuiteImport"
import { ScriptCapture } from "./ScriptCapture"
import { TestForm, type Selection } from "./StoryTestForm"
import {
  canAccept,
  differenceText,
  outcomes,
  playableSteps,
  reasons,
  routeTo,
  scriptTestIndex,
  turnName,
  turnResults,
  versionOf,
  type Run,
  type RunResult,
  type StoryTest,
  type TestRoute,
  type ScriptTestLabels,
} from "./storyTests"
import { Icon, Popup, SelectionMark, useReturnFocus } from "./ui"
import { Windowed } from "./Windowed"
import { CheckpointList } from "./CheckpointList"
import "./script-tests.css"

const ScriptComparePaths = lazy(() => import("./ComparePaths").then((m) => ({ default: m.ScriptComparePaths })))

type Report = Run & { script: ScriptTestLabels }
type Props = {
  id: string
  projectTitle: string
  revision: number
  route: TestRoute
  definitions: Variable[]
  close: () => void
  denied: () => void
  latest: () => void
  restore: (route: TestRoute) => void
  locate: (scene: string, block?: string) => void
}

export default function ScriptTests({
  id,
  projectTitle,
  revision,
  route,
  definitions,
  close,
  denied,
  latest,
  restore,
  locate,
}: Props) {
  const t = useT()
  const [generation, refresh] = useState(0)
  const [suite, present] = useState<{ tests: StoryTest[]; report?: Report }>()
  const [issue, fail] = useState<unknown>()
  const [selected, select] = useState("")
  const [query, search] = useState("")
  const [failed, filter] = useState(false)
  const [action, ask] = useState<Selection | "export" | "import" | "capture">()
  const [picked, pick] = useState<StoryTest[]>([])
  const [comparison, compare] = useState<{ tests: [StoryTest, StoryTest]; trigger: Element }>()
  useReturnFocus(comparison)
  const reject = useEffectEvent(denied)
  const leave = useEffectEvent(close)

  useEffect(() => {
    // Deleting the selected row also removes the element that opened the
    // confirmation. Escape must still return to the player after that.
    if (action || comparison) return
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return
      if (event.target instanceof HTMLInputElement && event.target.value) return
      event.preventDefault()
      event.stopPropagation()
      leave()
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [action, comparison])

  useEffect(() => {
    let active = true
    async function check() {
      const reference = { id, revision }
      let tests: StoryTest[] | undefined
      try {
        tests = await call<StoryTest[]>("storyTestList", reference)
        if (!active) return
        const report = tests.length
          ? await call<Report>("storyTestRun", { ...reference, tests: tests.map(versionOf) })
          : undefined
        if (active) {
          if (!report?.results.some((row) => !row.passed)) filter(false)
          present({ tests, report })
        }
      } catch (error) {
        if (!active) return
        if ((error as Failure)?.code === "forbidden") reject()
        else {
          // A replay limit should not prevent an editor from managing the tests.
          if (tests && (error as Failure)?.code !== "conflict") present({ tests })
          fail(error)
        }
      }
    }
    void check()
    return () => {
      active = false
    }
  }, [id, revision, generation])

  const reload = () => {
    compare(undefined)
    pick([])
    present(undefined)
    fail(undefined)
    refresh((n) => n + 1)
  }
  const changed = (id: string) => {
    ask(undefined)
    search("")
    filter(false)
    select(id)
    reload()
  }
  const { tests = [], report } = suite ?? {}
  const index = useMemo(() => scriptTestIndex(definitions, report?.script), [definitions, report?.script])
  const results = new Map(report?.results.map((row) => [row.testId, row]))
  const failures = report?.results.filter((row) => !row.passed).length ?? 0
  const needle = query.trim().toLocaleLowerCase()
  const matching = tests.filter(
    (test) =>
      (!failed || !report || results.get(test.testId)?.passed === false) &&
      [test.name, test.notes, test.author].some((text) => text.toLocaleLowerCase().includes(needle)),
  )
  const current = matching.find((test) => test.testId === selected) ?? matching[0]
  const limited = route.path.length > 10_000 || route.initial.length > 512
  const stale = (issue as Failure)?.code === "conflict"
  const busy = !suite && !issue
  const count = (n: number, total: number) => n + " / " + total
  return (
    <Modal.Backdrop
      isOpen
      isKeyboardDismissDisabled={!!action || !!comparison}
      onOpenChange={(open) => {
        if (!open && !action && !comparison) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="script-tests-container">
        <Modal.Dialog aria-label={t("storyTests")} className="script-tests">
          <Modal.CloseTrigger aria-label={t("close")} />
          <Modal.Header>
            <Modal.Heading>
              <FlaskConical size={18} />
              {t("storyTests")}
            </Modal.Heading>
            <small>
              {t("revision")} {revision}
            </small>
          </Modal.Header>
          <Modal.Body>
            <div className="st-tools row wrap">
              <Button
                size="sm"
                isDisabled={!suite || limited || tests.length >= 128}
                onPress={() => ask("capture")}
              >
                <Plus size={15} />
                {t("qaCapture")}
              </Button>
              <Button size="sm" variant="secondary" isDisabled={busy} onPress={reload}>
                <ListChecks size={16} />
                {t("qaAll")}
              </Button>
              <Button
                size="sm"
                variant="tertiary"
                aria-label={t("qsOpen")}
                isDisabled={!suite}
                onPress={() => ask("import")}
              >
                <Upload size={15} />
                {t("qsOpen")}
              </Button>
              <Icon label={t("qaSuite")} disabled={!tests.length} run={() => ask("export")}>
                <Download />
              </Icon>
              <span className="spacer" />
              <small>
                {t("qaStep")} {number(route.path.length)}
              </small>
            </div>
            {limited && <p role="alert">{t("qaLimit")}</p>}
            {tests.length >= 128 && <p role="alert">{t("qsSpace")} 0</p>}
            {!!issue && (
              <div role="alert" className="st-warning">
                <p>{stale ? t("qsStale") : failure(t, issue)}</p>
                <div className="row wrap">
                  <Button size="sm" variant="secondary" onPress={reload}>
                    {t("retry")}
                  </Button>
                  {stale && (
                    <Button size="sm" variant="secondary" onPress={latest}>
                      {t("latest")}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {busy && (
              <div className="st-blank" role="status">
                <Spinner aria-label={t("loading")} />
              </div>
            )}
            {suite && !tests.length && (
              <div className="st-blank">
                <FlaskConical size={26} strokeWidth={1.5} />
                <h2>{t("qaEmpty")}</h2>
                <p>{t("qaHow")}</p>
              </div>
            )}
            {report && (
              <div className="st-counts" role="status">
                <div>
                  <small>{t("qaPassed")}</small>
                  <strong>{count(tests.length - failures, tests.length)}</strong>
                </div>
                <Button
                  size="sm"
                  variant={failed ? "secondary" : "ghost"}
                  aria-pressed={failed}
                  isDisabled={!failed && failures === 0}
                  onPress={() => filter(!failed)}
                >
                  <small className="row">
                    {t("qaFailed")} <ListFilter size={13} />
                  </small>
                  <strong>{failures}</strong>
                </Button>
                <div>
                  <small>{t("rtTrace")}</small>
                  <strong>{count(report.coverage.scenes.length, report.script.scenes)}</strong>
                </div>
                <div>
                  <small>{t("hpTaken")}</small>
                  <strong>{count(report.coverage.taken.length, report.script.choices)}</strong>
                </div>
              </div>
            )}
            {!!tests.length && (
              <div className="st-workspace">
                <nav aria-label={t("qaPick")}>
                  <SearchField aria-label={t("qaSearch")} value={query} onChange={search}>
                    <SearchField.Group>
                      <SearchField.SearchIcon />
                      <SearchField.Input placeholder={t("qaSearch")} />
                      <SearchField.ClearButton aria-label={t("clear")} />
                    </SearchField.Group>
                  </SearchField>
                  {picked.length === 2 ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="pd-compare"
                      onPress={({ target }) => compare({ tests: [picked[0], picked[1]], trigger: target })}
                    >
                      <GitCompareArrows size={15} />
                      {t("relCompare")}
                    </Button>
                  ) : picked.length === 1 ? (
                    <small role="status">{t("pdPick")}</small>
                  ) : null}
                  <Windowed
                    items={matching}
                    label={t("storyTests")}
                    size={6}
                    cursor={{ index: matching.indexOf(current), select: (item) => select(item.testId) }}
                  >
                    {(test) => {
                      const result = results.get(test.testId)
                      const Mark = !result ? CircleDashed : result.passed ? CheckCircle2 : XCircle
                      return (
                        <div key={test.testId} className="st-case">
                          {tests.length > 1 && (
                            <span className="st-check">
                              {(picked.length < 2 || picked.includes(test)) && (
                                <SelectionMark
                                  label={t("qaPick") + " · " + test.name}
                                  checked={picked.includes(test)}
                                  set={(on) => pick(on ? [...picked, test] : picked.filter((item) => item !== test))}
                                />
                              )}
                            </span>
                          )}
                          <Button
                            size="sm"
                            variant={test === current ? "secondary" : "ghost"}
                            aria-pressed={test === current}
                            onPress={() => select(test.testId)}
                          >
                            <Mark
                              size={15}
                              className={!result ? "" : result.passed ? "st-good" : "st-bad"}
                              aria-label={t(!result ? "qaIdle" : result.passed ? "qaPassed" : "qaFailed")}
                            />
                            <span className="ellipsis" dir="auto">
                              {test.name}
                            </span>
                          </Button>
                        </div>
                      )
                    }}
                  </Windowed>
                  {!matching.length && <small>{t("noResults")}</small>}
                </nav>
                {current && (
                  <Result
                    key={current.testId}
                    test={current}
                    row={results.get(current.testId)}
                    index={index}
                    restore={restore}
                    ask={ask}
                  />
                )}
              </div>
            )}
            {!!report && <small>{t("qaCoverageHint")}</small>}
          </Modal.Body>
          {comparison && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ScriptComparePaths
                {...{ id, revision, denied }}
                tests={comparison.tests}
                close={() => compare(undefined)}
                refresh={reload}
                play={(side, at) => restore(routeTo(comparison.tests[side], at).route)}
                write={(side, at, block) => locate(comparison.tests[side].scenes[at], block)}
              />
            </Suspense>
          )}
          {action === "capture" ? (
            <ScriptCapture
              {...{ id, revision, definitions, route, denied, latest }}
              close={() => ask(undefined)}
              saved={changed}
            />
          ) : action === "import" ? (
            <SuiteImport
              project={{ id, revision, title: projectTitle }}
              definitions={definitions}
              denied={denied}
              close={() => ask(undefined)}
              complete={(_, imported) => {
                const first = imported.results.find((r) => !r.passed) ?? imported.results[0]
                // Import only replays the selected items. Refresh the whole
                // suite so its coverage includes tests saved before import.
                changed(first.testId)
              }}
            />
          ) : action === "export" ? (
            <Popup
              title={t("qaSuite")}
              button={t("qaSuite")}
              close={() => ask(undefined)}
              submit={async () => {
                try {
                  const data = await call<string>("storyTestExport", {
                    id,
                    revision,
                    tests: tests.map(versionOf),
                  })
                  await download(id + "-r" + revision + ".tests", "json", data)
                  ask(undefined)
                } catch (error) {
                  if ((error as Failure)?.code === "forbidden") denied()
                  else throw error
                }
              }}
            >
              <p>{t("qaSuiteHint")}</p>
            </Popup>
          ) : (
            action && (
              <TestForm
                action={action}
                index={index}
                paged
                reference={{ id, revision }}
                denied={denied}
                result={results.get(action.test.testId)}
                close={() => ask(undefined)}
                changed={(next) => changed(next?.testId ?? "")}
              />
            )
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function Result({
  test,
  row,
  index,
  restore,
  ask,
}: {
  test: StoryTest
  row?: RunResult
  index: ReturnType<typeof scriptTestIndex>
  restore: Props["restore"]
  ask: (action: Selection) => void
}) {
  const t = useT()
  const first = row?.first
  const diff = first && differenceText(first, index, t)
  const checks = turnResults(test, row)
  const overrides = test.route.initial.length + Object.keys(test.route.initialValues).length
  const last = playableSteps(test, row)
  const at = first ? Math.min(last, first.at) : last
  const title = (id: string) => index.scenes.get(id)?.scene.title || id
  return (
    <article className="st-detail" aria-label={test.name}>
      <div className="row">
        <h2 dir="auto">{test.name}</h2>
        <Icon label={t("qaEdit")} run={() => ask({ task: "qaEdit", test })}>
          <Pencil />
        </Icon>
        <Icon label={t("qaDelete")} run={() => ask({ task: "qaDelete", test })}>
          <Trash2 />
        </Icon>
      </div>
      <small>
        {row && (
          <>
            <strong className={row.passed ? "st-good" : "st-bad"}>
              {t(row.passed ? "qaPassed" : "qaFailed")}
            </strong>
            {" · "}
          </>
        )}
        {[
          test.author,
          t("revision") + " " + test.revision,
          test.sourceRevision ? t("qsOrigin") + " " + test.sourceRevision : "",
          t("qaSteps") + " " + test.route.path.length,
          overrides ? t("qaOverrides") + " " + overrides : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </small>
      {test.notes && (
        <p className="st-notes" dir="auto">
          {test.notes}
        </p>
      )}
      <div className="st-trace">
        <small>{t("qaTrace")}</small>
        <div className="row wrap">
          <span dir="auto">{test.route.start ? title(test.route.start) : t("qaAuto")}</span>
          <ArrowRight size={15} />
          <span dir="auto">{title(test.scenes.at(-1)!)}</span>
        </div>
      </div>
      {row && (
        <div className="st-trace">
          <small>{t("objOutcome")}</small>
          <div>
            {t(outcomes[row.status])}
            {row.sceneId && row.sceneId !== test.scenes.at(-1) && (
              <>
                {" · "}
                {t("qaFinish")} <bdi>{title(row.sceneId)}</bdi>
              </>
            )}
          </div>
        </div>
      )}
      {!!checks.length && (
        <section className="st-turns" aria-label={t("relTurns")}>
          <small>
            {t("relTurns")} · {checks.length}
          </small>
          <CheckpointList
            items={checks}
            label={({ turn }) =>
              [
                turnName(turn, index),
                title(test.scenes[turn.step]),
                t("qaStep") + " " + number(turn.step),
              ].join(" · ")
            }
            different={({ status }) => status !== "qaPassed" && status !== "qaIdle"}
          >
            {({ turn, reading, status }) => (
              <div className="st-turn" key={turn.step + ":" + turn.arcId}>
                <span className="ordinal">{number(turn.step)}</span>
                <div>
                  <strong dir="auto">{turnName(turn, index)}</strong>
                  <small dir="auto">{title(test.scenes[turn.step])}</small>
                  <small className={status === "qaFailed" ? "st-bad" : undefined}>
                    {t(status)}
                    {" · "}
                    {t("qaExpected")} {level(turn.arrival)} → {level(turn.after)}
                    {reading && status === "qaFailed" && (
                      <>
                        {" · "}
                        {t("qaActual")} {level(reading.arrival)} → {level(reading.after)}
                      </>
                    )}
                  </small>
                </div>
                {reading && (
                  <Icon
                    label={t("qaJump") + " " + number(turn.step)}
                    run={() => restore(routeTo(test, turn.step).route)}
                  >
                    <Play />
                  </Icon>
                )}
              </div>
            )}
          </CheckpointList>
        </section>
      )}
      {first && diff && (
        <div className="st-diff">
          <small>
            {t("qaChanged")} · {t("qaStep")} {number(first.at)}
          </small>
          <strong>
            {t(reasons[first.code])}
            {diff.subject && " · " + diff.subject}
          </strong>
          <dl>
            <dt>{t("qaExpected")}</dt>
            <dd dir="auto">{diff.expected}</dd>
            <dt>{t("qaActual")}</dt>
            <dd dir="auto">{diff.actual}</dd>
          </dl>
          {last >= 0 && last < test.route.path.length && <small>{t("qaPartial")}</small>}
        </div>
      )}
      <div className="row wrap">
        {row && at >= 0 && (
          <Button size="sm" onPress={() => restore(routeTo(test, at).route)}>
            <Play size={14} />
            {t(first ? "qaJump" : "qaRoute")}
          </Button>
        )}
        {row && last > at && (
          <Button size="sm" variant="secondary" onPress={() => restore(routeTo(test, last).route)}>
            {t("qaStop")}
          </Button>
        )}
        {canAccept(test, row) && (
          <Button size="sm" variant="tertiary" onPress={() => ask({ task: "qaUpdate", test })}>
            {t("qaUpdate")}
          </Button>
        )}
      </div>
    </article>
  )
}
