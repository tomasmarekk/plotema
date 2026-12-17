import { useEffect, useEffectEvent, useState } from "react"
import { Button, Modal, SearchField, Spinner } from "@heroui/react"
import {
  ArrowRight,
  CheckCircle2,
  CircleDashed,
  Download,
  FlaskConical,
  ListChecks,
  ListFilter,
  Pencil,
  Play,
  Plus,
  Trash2,
  XCircle,
} from "lucide-react"
import { call, download, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { number, type Variable } from "./model"
import { variableIndex } from "./stateModel"
import { TestForm, type TestAction } from "./StoryTestForm"
import {
  canAccept,
  differenceText,
  outcomes,
  playableSteps,
  reasons,
  routeTo,
  versionOf,
  type Run,
  type RunResult,
  type StoryTest,
  type TestRoute,
  type TurnIndex,
} from "./storyTests"
import { Icon, Popup } from "./ui"
import { Windowed } from "./Windowed"
import "./script-tests.css"

type Labels = {
  scenes: number
  choices: number
  titles: Record<string, string>
  prompts: Record<string, string>
  objectives: Record<string, string>
  stages: Record<string, { objectiveId: string; title: string }>
}
type Report = Run & { script: Labels }
type Props = {
  id: string
  revision: number
  route: TestRoute
  definitions: Variable[]
  close: () => void
  denied: () => void
  latest: () => void
  restore: (route: TestRoute) => void
}

// The paged editor records the path, menus, state and journal. Character
// turn selection is available in the full editor.
const turns: TurnIndex = { cast: new Map(), arcs: new Map() }

export default function ScriptTests({
  id,
  revision,
  route,
  definitions,
  close,
  denied,
  latest,
  restore,
}: Props) {
  const t = useT()
  const [generation, refresh] = useState(0)
  const [suite, present] = useState<{ tests: StoryTest[]; report?: Report }>()
  const [issue, fail] = useState<unknown>()
  const [selected, select] = useState("")
  const [query, search] = useState("")
  const [failed, filter] = useState(false)
  const [action, ask] = useState<TestAction | "export">()
  const reject = useEffectEvent(denied)
  const leave = useEffectEvent(close)

  useEffect(() => {
    // Deleting the selected row also removes the element that opened the
    // confirmation. Escape must still return to the player after that.
    if (action) return
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return
      if (event.target instanceof HTMLInputElement && event.target.value) return
      event.preventDefault()
      event.stopPropagation()
      leave()
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [action])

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
    present(undefined)
    fail(undefined)
    refresh((n) => n + 1)
  }
  const { tests = [], report } = suite ?? {}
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
      isKeyboardDismissDisabled={!!action}
      onOpenChange={(open) => {
        if (!open && !action) close()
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
                onPress={() => ask({ task: "qaCapture", route })}
              >
                <Plus size={15} />
                {t("qaCapture")}
              </Button>
              <Button size="sm" variant="secondary" isDisabled={busy} onPress={reload}>
                <ListChecks size={16} />
                {t("qaAll")}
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
                        <Button
                          key={test.testId}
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
                    labels={report?.script}
                    definitions={definitions}
                    restore={restore}
                    ask={ask}
                  />
                )}
              </div>
            )}
            {!!report && <small>{t("qaCoverageHint")}</small>}
          </Modal.Body>
          {action === "export" ? (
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
                index={turns}
                reference={{ id, revision }}
                denied={denied}
                result={action.task !== "qaCapture" ? results.get(action.test.testId) : undefined}
                close={() => ask(undefined)}
                changed={(next) => {
                  ask(undefined)
                  search("")
                  filter(false)
                  select(next?.testId ?? "")
                  reload()
                }}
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
  labels,
  definitions,
  restore,
  ask,
}: {
  test: StoryTest
  row?: RunResult
  labels?: Labels
  definitions: Variable[]
  restore: Props["restore"]
  ask: (action: TestAction) => void
}) {
  const t = useT()
  const first = row?.first
  const diff =
    first &&
    labels &&
    differenceText(
      first,
      {
        ...turns,
        variables: variableIndex(definitions),
        objectives: new Map(Object.entries(labels.objectives)),
        stages: new Map(Object.entries(labels.stages)),
        scenes: new Map(Object.entries(labels.titles).map(([key, title]) => [key, { scene: { title } }])),
        choices: new Map(Object.entries(labels.prompts).map(([key, label]) => [key, { choice: { label } }])),
      },
      t,
    )
  const overrides = test.route.initial.length + Object.keys(test.route.initialValues).length
  const last = playableSteps(test, row)
  const at = first ? Math.min(last, first.at) : last
  const title = (id: string) => (labels && Object.hasOwn(labels.titles, id) ? labels.titles[id] || id : id)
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
