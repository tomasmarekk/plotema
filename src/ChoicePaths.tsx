import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, ListBox, Modal, Select, Spinner, Table, Tabs } from "@heroui/react"
import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleCheck,
  CircleX,
  GitBranch,
  LockKeyhole,
  Play,
  Route,
  TriangleAlert,
  UnlockKeyhole,
  X,
} from "lucide-react"
import { call } from "./api"
import {
  chooseExamples,
  evidence,
  replaceExample,
  verdict,
  type ChoiceReport,
  type RequirementEdit,
} from "./choicePathModel"
import { ChoiceDiagnosis, type Investigation } from "./ChoiceDiagnosis"
import { failure, useT, type Translate } from "./i18n"
import { routeLengths } from "./issueRoutes"
import type { Choice, Project } from "./model"
import { sceneStart } from "./outline"
import { historyIndex, type HistoryIndex } from "./priorChoices"
import { Playback } from "./Review"
import { testLabel, valueLabel, variableIndex } from "./stateModel"
import { SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import "./choicePaths.css"

type Version = { project: Project; choice: Choice }
type Evidence = ReturnType<typeof evidence>
type Cell = { pass: boolean; actual?: string; at?: number; initial?: boolean }
type Row = { id: string; title: string; detail?: string; group?: boolean; never?: boolean; cells: Cell[] }
type Preview = { name: string; path: string[]; trigger: Element; project?: Project }

function checkRows(
  { project, choice }: Version,
  history: HistoryIndex,
  report: ChoiceReport,
  paths: Evidence[],
  t: Translate,
) {
  const rows: Row[] = []
  const possible = report.complete ? report.possible : null
  const { condition, once, prior, logic } = choice
  if (once)
    rows.push({
      id: "once",
      title: t("hcOnce"),
      never: possible?.unused === false,
      cells: paths.map(({ row, decisions }) => ({
        pass: row.checks.unused,
        actual: t(row.checks.unused ? "hcUntaken" : "hpConsumed"),
        at: decisions.get(choice.id),
      })),
    })
  const flag = condition.trim()
  if (flag) {
    const key = flag.replace(/^!/, "")
    rows.push({
      id: "flag",
      title: key + " = " + t(flag.startsWith("!") ? "offValue" : "onValue"),
      detail: t("flags"),
      never: possible?.flag === false,
      cells: paths.map(({ row, flags }) => ({
        pass: row.checks.flag,
        actual: t(row.checks.flag !== flag.startsWith("!") ? "onValue" : "offValue"),
        at: flags.get(key),
        initial: true,
      })),
    })
  }
  if (prior) {
    if (prior.tests.length > 1)
      rows.push({
        id: "prior",
        title: t("hcPrior"),
        detail: t(prior.mode === "all" ? "hcAll" : "hcAny"),
        group: true,
        cells: paths.map(({ row }) => ({ pass: row.priorPass })),
      })
    prior.tests.forEach(({ choice: id, taken }, i) => {
      const item = history.byId.get(id)!
      rows.push({
        id: "p" + i,
        title: t(taken ? "hcTaken" : "hcUntaken") + " · " + (item.choice.label || t("continue")),
        detail: history.names.get(item.scene.id),
        never: possible?.prior[i] === false,
        cells: paths.map(({ row, decisions }) => ({
          pass: row.checks.prior[i],
          actual: t(decisions.has(id) ? "hcTaken" : "hcUntaken"),
          at: decisions.get(id),
        })),
      })
    })
  }
  if (logic?.tests.length) {
    const variables = variableIndex(project.variables)
    if (logic.tests.length > 1)
      rows.push({
        id: "variables",
        title: t("variables"),
        detail: t(logic.mode === "all" ? "allTests" : "anyTests"),
        group: true,
        cells: paths.map(({ row }) => ({ pass: row.variablesPass })),
      })
    logic.tests.forEach((test, i) => {
      const v = variables.get(test.variable)!
      rows.push({
        id: "t" + i,
        title: testLabel(v, test, t),
        never: possible?.tests[i] === false,
        cells: paths.map(({ row, assignments }) => ({
          pass: row.checks.tests[i],
          actual: valueLabel(v, row.values[i], t),
          at: assignments.get(v.id),
          initial: true,
        })),
      })
    })
  }
  return rows
}

function ReadingCell({ value, path, history }: { value: Cell; path: Evidence; history: HistoryIndex }) {
  const t = useT()
  const origin = value.at === undefined ? undefined : history.byId.get(path.path[value.at])
  const source = origin && history.names.get(origin.scene.id) + " · " + (origin.choice.label || t("continue"))
  return (
    <div className="cx-value" data-pass={value.pass}>
      <span>
        {value.pass ? <Check aria-label={t("qaPassed")} /> : <X aria-label={t("qaFailed")} />}
        <bdi>{value.actual ?? t(value.pass ? "qaPassed" : "qaFailed")}</bdi>
      </span>
      {source ? (
        <small title={source}>
          {value.at! + 1} · {origin!.choice.label || t("continue")}
        </small>
      ) : (
        value.initial && <small>{t("initialValue")}</small>
      )}
    </div>
  )
}

function Comparison({ rows, paths, history }: { rows: Row[]; paths: Evidence[]; history: HistoryIndex }) {
  const t = useT()
  const [only, filter] = useState(false)
  const pair = paths.length === 2
  const shown =
    only && pair ? rows.filter(({ cells: [a, b] }) => a.pass !== b.pass || a.actual !== b.actual) : rows
  if (!rows.length) return <p className="cx-note">{t("cxNoConditions")}</p>
  return (
    <>
      <div className="cx-head">
        <h3>{t("tests")}</h3>
        {pair && <SelectionMark caption checked={only} label={t("cxDifferences")} set={filter} />}
      </div>
      {!shown.length ? (
        <p className="cx-note">{t("cxSame")}</p>
      ) : (
        <Table variant="secondary" className="cx-matrix">
          <Table.ScrollContainer>
            <Table.Content aria-label={t("tests")}>
              <Table.Header>
                <Table.Column isRowHeader>{t("wtCondition")}</Table.Column>
                <Table.Column>{t("trace")} A</Table.Column>
                {pair && <Table.Column>{t("trace")} B</Table.Column>}
              </Table.Header>
              <Table.Body>
                {shown.map((row) => (
                  <Table.Row
                    id={row.id}
                    key={row.id}
                    textValue={row.title}
                    className={row.group ? "cx-group" : ""}
                  >
                    <Table.Cell>
                      <div className="cx-condition">
                        <bdi>{row.title}</bdi>
                        {row.detail && <small>{row.detail}</small>}
                        {row.never && <small className="cx-impossible">{t("cxUnmet")}</small>}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <ReadingCell value={row.cells[0]} path={paths[0]} history={history} />
                    </Table.Cell>
                    {pair && (
                      <Table.Cell>
                        <ReadingCell value={row.cells[1]} path={paths[1]} history={history} />
                      </Table.Cell>
                    )}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      )}
    </>
  )
}

function Trail({
  path,
  letter,
  project,
  history,
}: {
  path: string[]
  letter: string
  project: Project
  history: HistoryIndex
}) {
  const t = useT()
  return (
    <section className="cx-trail">
      <h4>
        {t("trace")} {letter}
        <small>
          {t("qaSteps")} · {path.length}
        </small>
      </h4>
      <div className="cx-entry">
        {t("start")} · {history.names.get(sceneStart(project))}
      </div>
      <Windowed items={path} size={6} label={t("trace") + " " + letter} last>
        {(id, i) => {
          const { choice } = history.byId.get(id)!
          return (
            <div className="cx-step" key={i}>
              <small>{i + 1}</small>
              <div>
                <bdi>{choice.label || t("continue")}</bdi>
                <small>
                  <ArrowRight />
                  {history.names.get(choice.target)}
                </small>
              </div>
            </div>
          )
        }}
      </Windowed>
    </section>
  )
}

function Results({
  version,
  history,
  data,
  play,
  explore,
}: {
  version: Version
  history: HistoryIndex
  data: ChoiceReport
  play: (preview: Preview) => void
  explore: (item: Investigation) => void
}) {
  const t = useT()
  const [selection, pick] = useState(() => chooseExamples(data.examples))
  const paths = useMemo(
    () => (data.examples.length ? selection.map((i) => evidence(data, data.examples[i], history)) : []),
    [data, history, selection],
  )
  const rows = useMemo(() => checkRows(version, history, data, paths, t), [version, history, data, paths, t])
  const lengths = useMemo(() => routeLengths(data.routes), [data])
  const label = (index: number) =>
    t(data.examples[index].allowed ? "qaAllowed" : "qaDenied") + " · " + String(index + 1).padStart(2, "0")
  const VerdictIcon = !data.complete
    ? TriangleAlert
    : !data.available
      ? CircleX
      : data.locked
        ? GitBranch
        : CircleCheck
  return (
    <>
      <div className="cx-overview">
        <strong data-verdict={verdict(data)}>
          <VerdictIcon />
          {t(verdict(data))}
        </strong>
        <div className="cx-counts">
          <span>
            <UnlockKeyhole />
            {t("qaAllowed")} <b>{data.available}</b>
          </span>
          <span>
            <LockKeyhole />
            {t("qaDenied")} <b>{data.locked}</b>
          </span>
          <span>
            {t("wctStates")} <b>{data.states}</b>
          </span>
        </div>
      </div>
      {!data.complete && (
        <p role="status" className="cx-warning">
          {t("cxLimit")}
        </p>
      )}
      {data.diagnosis && (
        <div className="cx-solve">
          <p className="cx-warning">{t(rows.some((row) => row.never) ? "lkUnmet" : "cxConflict")}</p>
          <Button
            size="sm"
            variant="secondary"
            onPress={({ target }) => explore({ data, rows, history, trigger: target })}
          >
            <UnlockKeyhole />
            {t("lkExplore")}
          </Button>
        </div>
      )}
      {data.examples.length < data.locked + data.available && <p className="cx-warning">{t("cxSample")}</p>}
      {!!paths.length && (
        <>
          <p className="cx-info">{t("cxHelp")}</p>
          <div className="cx-pickers">
            {paths.map(({ row, path }, col) => {
              const letter = col ? "B" : "A",
                title = t("trace") + " " + letter
              return (
                <div className="cx-column" key={letter} data-allowed={row.allowed}>
                  <span className="cx-letter">{letter}</span>
                  <Select
                    fullWidth
                    aria-label={title}
                    value={String(selection[col])}
                    isDisabled={data.examples.length === 1}
                    onChange={(v) => {
                      if (v !== null) pick(replaceExample(selection, col, Number(v)))
                    }}
                  >
                    <Select.Trigger>
                      <Select.Value>
                        {() => <span className="cx-pick-label">{label(selection[col])}</span>}
                      </Select.Value>
                      <Select.Indicator>
                        <ChevronDown />
                      </Select.Indicator>
                    </Select.Trigger>
                    <Select.Popover className="cx-list">
                      <ListBox>
                        {data.examples.map((e, i) => (
                          <ListBox.Item
                            key={i}
                            id={String(i)}
                            textValue={label(i)}
                            aria-label={label(i) + " · " + t("qaSteps") + " " + lengths[e.witness]}
                          >
                            <span>{label(i)}</span>
                            <small>
                              {t("qaSteps")} · {lengths[e.witness]}
                            </small>
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={t("play") + " · " + letter}
                    onPress={({ target }) =>
                      play({ name: title + " · " + label(selection[col]), path, trigger: target })
                    }
                  >
                    <Play />
                    <span>{t("play")}</span>
                  </Button>
                </div>
              )
            })}
          </div>
          <Comparison rows={rows} paths={paths} history={history} />
          <div className="cx-trails">
            {paths.map(({ path, row }, i) => (
              <Trail
                key={row.witness}
                letter={i ? "B" : "A"}
                project={version.project}
                path={path}
                history={history}
              />
            ))}
          </div>
        </>
      )}
    </>
  )
}
function Report({
  version,
  source,
  play,
  explore,
}: {
  version: Version
  source: string
  play: (preview: Preview) => void
  explore: (item: Investigation) => void
}) {
  const t = useT()
  const { project, choice } = version
  const history = useMemo(() => historyIndex(project.scenes, source), [project, source])
  const [result, respond] = useState<{ data?: ChoiceReport; error?: unknown }>()
  const [retry, attempt] = useState(0)
  useEffect(() => {
    let live = true
    call<ChoiceReport>("choicePaths", { project, choiceId: choice.id }).then(
      (data) => {
        if (live) respond({ data })
      },
      (error) => {
        if (live) respond({ error })
      },
    )
    return () => {
      live = false
    }
  }, [project, choice.id, retry])
  return (
    <>
      <div className="cx-summary">
        <h2 dir="auto">{choice.label || t("continue")}</h2>
        <div>
          <span>{history.names.get(source)}</span>
          <ArrowRight />
          <span>{history.names.get(choice.target)}</span>
        </div>
      </div>
      {result?.error ? (
        <div className="cx-warning" role="alert">
          {failure(t, result.error)}{" "}
          <Button
            variant="secondary"
            size="sm"
            onPress={() => {
              respond(undefined)
              attempt(retry + 1)
            }}
          >
            {t("retry")}
          </Button>
        </div>
      ) : result?.data ? (
        <Results data={result.data} version={version} history={history} play={play} explore={explore} />
      ) : (
        <Spinner aria-label={t("loading")} />
      )}
    </>
  )
}

function useReturnFocus(view?: { trigger: Element }) {
  const restore = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (view) restore.current = view.trigger
    else if (restore.current instanceof HTMLElement) {
      restore.current.focus({ preventScroll: true })
      restore.current = null
    }
  }, [view])
}

export default function ChoicePaths({
  draft,
  original,
  source,
  close,
  applyRequirements,
}: {
  draft: Version
  original?: Version
  source: string
  close: () => void
  applyRequirements: (changes: RequirementEdit) => void
}) {
  const t = useT()
  const [before, toggle] = useState(false)
  const version = before && original ? original : draft
  const [preview, play] = useState<Preview>()
  const [investigation, explore] = useState<Investigation>()
  useReturnFocus(investigation)
  useReturnFocus(preview)
  const back = () => play(undefined)
  const compare = () => explore(undefined)
  return (
    <Modal.Backdrop
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) (preview ? back : investigation ? compare : close)()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="cx-shell">
        <Modal.Dialog className="cx-dialog" aria-label={t("cxTest")}>
          <Modal.CloseTrigger aria-label={t("close")} />
          <Modal.Header>
            <Route />
            <Modal.Heading>{t(investigation ? "lkExplore" : "cxTest")}</Modal.Heading>
            {original && !preview && !investigation && (
              <Tabs selectedKey={before ? "old" : "new"} onSelectionChange={(key) => toggle(key === "old")}>
                <Tabs.ListContainer>
                  <Tabs.List aria-label={t("compare")}>
                    <Tabs.Tab id="old">
                      {t("cxOriginal")}
                      <Tabs.Indicator />
                    </Tabs.Tab>
                    <Tabs.Tab id="new">
                      {t("draft")}
                      <Tabs.Indicator />
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>
            )}
          </Modal.Header>
          <Modal.Body
            key={before ? "old" : "new"}
            hidden={!!preview || !!investigation}
            inert={!!preview || !!investigation || undefined}
          >
            <Report version={version} source={source} play={play} explore={explore} />
          </Modal.Body>
          {investigation && (
            <Modal.Body hidden={!!preview} inert={!!preview || undefined}>
              <ChoiceDiagnosis
                item={investigation}
                version={version}
                source={source}
                play={play}
                trail={(path) => (
                  <Trail letter="" project={version.project} path={path} history={investigation.history} />
                )}
                apply={before ? undefined : applyRequirements}
              />
            </Modal.Body>
          )}
          {preview && (
            <div className="cx-player">
              <Playback
                project={preview.project ?? version.project}
                previewReturn={investigation ? "lkReturn" : undefined}
                start=""
                previewChoice={version.choice.id}
                close={back}
                test={{
                  name: preview.name,
                  route: { start: "", initial: [], initialValues: {}, path: preview.path },
                }}
              />
            </div>
          )}
          {!preview && (
            <Modal.Footer>
              <span>{t(investigation ? (before ? "lkOriginal" : "lkDraft") : "cxTip")}</span>
              <Button size="sm" variant="secondary" onPress={investigation ? compare : close}>
                {t(investigation ? "cxReturn" : "cxEdit")}
              </Button>
            </Modal.Footer>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
