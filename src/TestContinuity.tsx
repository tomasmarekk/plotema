import { useMemo, useState } from "react"
import { Button } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpLeft,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  Download,
  GitCompareArrows,
  Route,
  Pencil,
  Play,
  ShieldCheck,
  TriangleAlert,
  XCircle,
} from "lucide-react"
import { download } from "./api"
import { failure, useT, type Key } from "./i18n"
import { number, type Project } from "./model"
import { Icon, Menu } from "./ui"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"
import { routeTo, type RunResult, type StoryTest, type TestIndex, type TestPlay } from "./storyTests"
import {
  filterRules,
  ruleFilters,
  ruleKinds,
  rulesCsv,
  suiteRules,
  type Rule,
  type RuleFilter,
  type SuiteContinuity,
} from "./suiteContinuity"
import "./testContinuity.css"

type Props = {
  project: Project
  tests: StoryTest[]
  index: TestIndex
  results: RunResult[]
  data: SuiteContinuity
  write: (test: StoryTest, at: number, character?: string, block?: string) => void
  launch: (test: TestPlay) => void
  suggest: (rule: string) => void
  inspect: (test: StoryTest) => void
  compare: (left: StoryTest, right: StoryTest, steps: [number, number], name: string) => void
}
type Actions = Pick<Props, "write" | "launch" | "inspect" | "compare" | "suggest">

function RuleDetail({ rule, write, launch, inspect, compare, suggest }: Actions & { rule: Rule }) {
  const t = useT()
  const { check, at, subject, name, success, failure: issue } = rule
  const open = (test: StoryTest, step: number, place: typeof at) =>
    write(test, step, check.kind === "arc" ? place.person : undefined, place.block)
  return (
    <article className="qt-scroll qt-detail ac-detail">
      <div className="ac-heading">
        <div>
          <small>
            {t(ruleKinds[check.kind])} · <bdi>{subject}</bdi>
          </small>
          <h2 dir="auto">{name}</h2>
          <p>{at.position}</p>
        </div>
        {at.scene && !(issue && success) && (
          <Button size="sm" variant="secondary" onPress={() => suggest(rule.key)}>
            <Route />
            {t("rplFind")}
          </Button>
        )}
        {issue && success && (
          <Button
            size="sm"
            variant="secondary"
            onPress={() => compare(issue.test, success.test, [issue.step, success.step], name)}
          >
            <GitCompareArrows />
            {t("relCompare")}
          </Button>
        )}
      </div>
      <div className="ac-overview">
        <div>
          <small>{t("qaExpected")}</small>
          <strong dir="auto">{rule.expected}</strong>
        </div>
        <div>
          <small>{t("qaFailed")}</small>
          <strong className={issue ? "qt-bad" : ""}>{check.failed}</strong>
        </div>
        <div>
          <small>{t("qaPassed")}</small>
          <strong className={success ? "qt-good" : ""}>{check.passed}</strong>
        </div>
      </div>
      {rule.flags.acUntested ? (
        <p className="ac-note">
          <CircleDashed />
          {t(at.scene ? "acNotVisited" : "relUnplaced")}
        </p>
      ) : (
        <>
          <h3>{t("acExamples")}</h3>
          <div className="ac-pair">
            {(["failure", "success"] as const).map((key) => {
              const sample = rule[key]
              if (!sample) return null
              const { test, step, origin } = sample
              const failed = key === "failure"
              return (
                <section className="ac-example" key={key} aria-label={t(failed ? "qaFailed" : "qaPassed")}>
                  <div className={"qt-line " + (failed ? "qt-bad" : "qt-good")}>
                    {failed ? <XCircle /> : <CheckCircle2 />}
                    {t(failed ? "qaFailed" : "qaPassed")}
                    <span className="spacer" />
                    <small>
                      {t("cpStep")} {number(step)}
                    </small>
                  </div>
                  <div className="ac-reading">
                    <small>{t("qaActual")}</small>
                    <strong dir="auto">{sample.actual}</strong>
                  </div>
                  <div className="ac-reading">
                    <small>{t("qaName")}</small>
                    <bdi>{test.name}</bdi>
                  </div>
                  <div className="ac-reading">
                    <small>{t("caVia")}</small>
                    {origin ? (
                      <Button size="sm" variant="ghost" onPress={() => open(test, origin.step, origin)}>
                        <ArrowUpLeft />
                        {t("cpStep")} {number(origin.step)} · {origin.position}
                      </Button>
                    ) : (
                      <span>{t("wctInitial")}</span>
                    )}
                  </div>
                  <div className="qt-line ac-actions">
                    <Button size="sm" variant="secondary" onPress={() => open(test, step, at)}>
                      <Pencil />
                      {t(at.block ? "rsLaunch" : "qaGo")}
                    </Button>
                    <Icon label={t("qaJump") + " · " + test.name} run={() => launch(routeTo(test, step))}>
                      <Play />
                    </Icon>
                    <Button size="sm" variant="ghost" onPress={() => inspect(test)}>
                      {t("qaView")}
                    </Button>
                  </div>
                </section>
              )
            })}
          </div>
        </>
      )}
    </article>
  )
}

export function TestContinuity({ project, tests, results, index, data, ...actions }: Props) {
  const t = useT()
  const [query, search] = useState("")
  const [scope, pick] = useState<RuleFilter>("all")
  const [category, choose] = useState<Key>("all")
  const [selected, select] = useState("")
  const [busy, wait] = useState(false)
  const [error, warn] = useState<unknown>()
  const rules = useMemo(
    () => ("limited" in data ? [] : suiteRules(project, index, tests, results, data.checks, t)),
    [project, index, tests, results, data, t],
  )
  const { rows, counts } = useMemo(
    () => filterRules(rules, query, category, scope),
    [rules, query, category, scope],
  )
  const current = rows.find((r) => r.key === selected) ?? rows[0]
  async function save() {
    if (!data.complete || !rows.length || busy) return
    wait(true)
    warn(undefined)
    try {
      await download(
        project.title + "-r" + project.revision + "-continuity",
        "csv",
        rulesCsv(project, rows, t),
      )
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  if ("limited" in data || !rules.length)
    return (
      <div className="qt-blank">
        {"limited" in data ? <TriangleAlert /> : <ShieldCheck />}
        <p>{t("limited" in data ? "acLimit" : "acEmpty")}</p>
      </div>
    )
  const testsById = new Map(tests.map((test) => [test.testId, test]))
  const interrupted = data.through.findIndex(
    (at, i) => at + 1 < testsById.get(results[i].testId)!.scenes.length,
  )
  return (
    <>
      {interrupted >= 0 && (
        <div className="qt-line qt-alert ac-warning">
          <TriangleAlert />
          <span>{t("acPartial")}</span>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => actions.inspect(testsById.get(results[interrupted].testId)!)}
          >
            {t("qaView")}
          </Button>
        </div>
      )}
      {!!error && (
        <div className="qt-alert" role="alert">
          {failure(t, error)}
        </div>
      )}
      <div className="qt-panels" data-detail={!!selected && !!current}>
        <aside className="qt-list">
          <div className="qt-line qt-list-search">
            <WorldSearch label={t("pvFind")} value={query} update={search} />
            <Icon
              label={t("arCsv")}
              disabled={!rows.length || busy || !data.complete}
              run={() => void save()}
            >
              <Download />
            </Icon>
          </div>
          <div className="qt-line ac-filter">
            <Menu
              label={t("filter")}
              items={ruleFilters.map((id) => ({ id, label: t(id) + " · " + counts[id] }))}
              select={(v) => pick(v as RuleFilter)}
            >
              {t(scope)} · {rows.length}
              <ChevronDown />
            </Menu>
            <Menu
              label={t("type")}
              items={["all" as const, ...Object.values(ruleKinds)].map((id) => ({ id, label: t(id) }))}
              select={(v) => choose(v as Key)}
            >
              {t(category === "all" ? "type" : category)}
              <ChevronDown />
            </Menu>
          </div>
          <div className="qt-scroll" key={JSON.stringify([query, scope, category])}>
            {!rows.length && <p>{t("noResults")}</p>}
            <Windowed items={rows} label={t("continuity")} size={32}>
              {(row) => (
                <div className="qt-line qt-item" key={row.key} data-active={current.key === row.key}>
                  <Button
                    variant="ghost"
                    aria-pressed={current.key === row.key}
                    onPress={() => select(row.key)}
                  >
                    {row.failure ? (
                      <XCircle className="qt-bad" aria-label={t("qaFailed")} />
                    ) : row.success ? (
                      <CheckCircle2 className="qt-good" aria-label={t("qaPassed")} />
                    ) : (
                      <CircleDashed className="qt-idle" aria-label={t("acUntested")} />
                    )}
                    <span>
                      <b className="ellipsis" dir="auto">
                        {row.name}
                      </b>
                      <small className="ellipsis">
                        {row.subject} · {t("qaExpected")} {row.expected}
                      </small>
                      <small className="ellipsis">{row.at.position}</small>
                    </span>
                  </Button>
                </div>
              )}
            </Windowed>
          </div>
        </aside>
        <div className="qt-body">
          <div className="qt-back">
            <Button variant="ghost" size="sm" onPress={() => select("")}>
              <ArrowLeft />
              {t("continuity")}
            </Button>
          </div>
          {current ? (
            <RuleDetail rule={current} key={current.key} {...actions} />
          ) : (
            <div className="qt-blank">{t("noResults")}</div>
          )}
        </div>
      </div>
    </>
  )
}
