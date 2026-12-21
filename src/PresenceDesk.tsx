import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Spinner, Tooltip } from "@heroui/react"
import {
  ArrowLeft,
  ArrowDownWideNarrow,
  ChevronDown,
  CircleHelp,
  Columns3,
  Download,
  FileText,
  Files,
  Filter,
  FlaskConical,
  ListFilter,
  LocateFixed,
  RefreshCw,
  Search,
  TriangleAlert,
  X,
} from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { groupIndex, outlineTree } from "./outline"
import type { Asset, Project } from "./model"
import { reasons, versionOf, type StoryTest, type TestPlay } from "./storyTests"
import { Icon, Menu } from "./ui"
import {
  initialRange,
  presenceScope,
  presenceRows,
  roleFilters,
  sorts,
  type Exchanges,
  type Metric,
  type Presence,
  type Range,
  type RoleFilter,
  type Sort,
} from "./presenceModel"
import { PresenceGrid } from "./PresenceGrid"
import { PresenceDetail } from "./PresenceDetail"
import {
  ActorDialog,
  CompareDialog,
  CsvDialog,
  JumpDialog,
  ListingDialog,
  ScopeDialog,
  MissingSpeakers,
} from "./PresenceForms"
import "./presence.css"

type Props = {
  project: Project
  assets: Map<string, Asset>
  flush: () => Promise<Project>
  change: (p: Project) => void | Promise<void>
  exchanges?: Exchanges
  actions?: React.ReactNode
  close: () => void
  open: (id: string) => void
  go: (id: string, block?: string) => void
  sides?: (character: string) => void
  selected: string
  sceneId: string
  launch: (test: TestPlay) => void
}
type Answer = { request: object; data?: Presence; error?: unknown }
type Dialog = "filters" | "jump" | "compare" | "cast" | "actor" | "csv" | "missing"

// Compact character indices are valid only for the exact saved revision.
// Reject late answers on edits, undo, route changes and closing the panel.
export function usePresence(project: Project, flush: Props["flush"], testsOnly = false) {
  const [suite, list] = useState<StoryTest[]>([]),
    [testId, pick] = useState("")
  const [refresh, reload] = useState(0),
    [answer, receive] = useState<Answer>()
  const snapshot = useMemo(() => ({ project, refresh }), [project, refresh])
  const cases = useRef<{ snapshot: object; tests: StoryTest[] } | null>(null)
  const request = useMemo(() => ({ snapshot, testId }), [snapshot, testId])
  useEffect(() => {
    let current = true
    async function read() {
      const saved = await flush()
      if (!current || saved !== request.snapshot.project) return
      const ref = { id: saved.id, revision: saved.revision }
      // Pin the version the writer saw in the menu until the next refresh.
      const tests =
        cases.current?.snapshot === request.snapshot
          ? cases.current.tests
          : await call<StoryTest[]>("storyTestList", ref)
      if (!current) return
      cases.current = { snapshot: request.snapshot, tests }
      list(tests)
      if (testsOnly && !request.testId) return
      const active = tests.find((t) => t.testId === request.testId)
      if (request.testId && !active) throw { code: "conflict" }
      const data = await call<Presence>("castPresence", {
        ...ref,
        test: active ? versionOf(active) : undefined,
      })
      if (data.revision !== saved.revision) throw { code: "conflict" }
      if (current) receive({ request, data })
    }
    void read().catch((error) => {
      if (current) receive({ request, error })
    })
    return () => {
      current = false
    }
  }, [request, flush, testsOnly])
  const ready = request === answer?.request ? answer : undefined
  return {
    suite,
    test: suite.find((t) => t.testId === testId),
    pick,
    testId,
    refresh: () => reload((v) => v + 1),
    data: ready?.data,
    error: ready?.error,
  }
}

export function PresenceDesk({
  sides,
  actions,
  exchanges,
  project,
  assets,
  flush,
  change,
  selected,
  sceneId,
  open,
  go,
  launch,
  close,
}: Props) {
  const t = useT(),
    { data, error, refresh, test, suite, pick, testId } = usePresence(project, flush)
  const [query, search] = useState(""),
    [filter, show] = useState<RoleFilter>("knAll")
  const [order, sort] = useState<Sort>("lines"),
    [metric, setMetric] = useState<Metric>("lines")
  const [range, limit] = useState<Range>(initialRange),
    [person, select] = useState(selected)
  const [step, move] = useState(() => project.scenes.findIndex((s) => s.id === sceneId))
  const [dialog, edit] = useState<Dialog>()
  const groups = useMemo(() => groupIndex(outlineTree(project)), [project])
  const scope = useMemo(
    () => (data ? presenceScope(project, data, range, groups, exchanges) : undefined),
    [project, data, range, groups, exchanges],
  )
  const rows = useMemo(
    () => (scope ? presenceRows(scope, query, filter, order) : []),
    [scope, query, filter, order],
  )
  const row = Math.max(
      0,
      rows.findIndex((r) => r.character.id === person),
    ),
    role = rows[row]
  const column = Math.max(0, scope?.visits.findIndex((v) => v.step === step) ?? 0)
  const current = scope?.visits[column]
  const hide = () => edit(undefined)
  const apply = async (value: Project) => {
    await change(value)
    hide()
  }
  const activeFilters = !!(range.group || range.story || range.together || range.omitted !== !!test)
  const visit = (index: number) => {
    if (scope?.visits[index]) move(scope.visits[index].step)
  }
  function reset() {
    search("")
    show("knAll")
    limit({ ...initialRange, omitted: !!test })
  }
  function changeOrder(id: string) {
    const value = id === "+" ? "" : id
    move(0)
    pick(value)
    limit({ ...range, omitted: !!value })
  }
  const options = (keys: readonly Key[]) => keys.map((id) => ({ id, label: t(id) }))
  const pair = range.together
  const labels = [
    range.group && groups.find((g) => g.group.id === range.group)?.group.title,
    range.story && project.storylines?.find((s) => s.id === range.story)?.title,
    pair && pair.map((id) => project.characters.find((c) => c.id === id)?.name ?? t("removed")).join(" + "),
    range.omitted !== !!test && t("cbOmitted") + " · " + t(range.omitted ? "onValue" : "offValue"),
  ].filter(Boolean)
  const actorOptions = role && { project, role, change: apply, close: hide }
  return (
    <section className="cp-desk" aria-label={t("cpTitle")}>
      <header className="cp-head row">
        <Icon label={t("back")} run={close}>
          <ArrowLeft />
        </Icon>
        <h2 className="ellipsis">{t("cpTitle")}</h2>
        <Tooltip delay={150}>
          <Button variant="ghost" size="sm" isIconOnly className="tool" aria-label={t("cpHint")}>
            <CircleHelp />
          </Button>
          <Tooltip.Content>{t("cpHint")}</Tooltip.Content>
        </Tooltip>
        <span className="spacer" />
        {actions}
        {sides && (
          <Button
            size="sm"
            variant="secondary"
            aria-label={t("sdTitle")}
            isDisabled={!role}
            onPress={() => role && sides(role.character.id)}
          >
            <Files />
            <span>{t("sdTitle")}</span>
          </Button>
        )}
        <Icon label={t("cpRecheck")} run={refresh}>
          <RefreshCw />
        </Icon>
        <Button
          variant="secondary"
          size="sm"
          aria-label={t("export")}
          isDisabled={!rows.length || !current}
          onPress={() => edit("csv")}
        >
          <Download />
          <span>{t("export")}</span>
        </Button>
      </header>
      <div className="cp-tools row">
        <Menu
          style="cp-order"
          label={t("cpOrder")}
          items={[
            { id: "+", label: t("scriptOrder"), icon: <FileText /> },
            ...suite.map((s) => ({ id: s.testId, label: s.name, icon: <FlaskConical /> })),
          ]}
          select={changeOrder}
        >
          {testId ? <FlaskConical /> : <FileText />}
          <b className="ellipsis">{test?.name || (testId ? t("removed") : t("scriptOrder"))}</b>
          <ChevronDown />
        </Menu>
        <Button
          variant="ghost"
          size="sm"
          className={activeFilters ? "chosen" : ""}
          aria-label={t("filterScenes")}
          onPress={() => edit("filters")}
        >
          <Filter />
          {t("filterScenes")}
        </Button>
        <Icon label={t("cpColumns")} run={() => edit("jump")} disabled={!current}>
          <LocateFixed />
        </Icon>
        <span className="cp-divider" />
        <div className="cast-search search row">
          <Search size={14} />
          <Input
            aria-label={t("castSearch")}
            placeholder={t("castSearch")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {!!query && (
            <Icon label={t("clear")} run={() => search("")}>
              <X />
            </Icon>
          )}
        </div>
        <Menu label={t("cpRows")} items={options(roleFilters)} select={(key) => show(key as RoleFilter)}>
          <ListFilter />
          {t(filter)}
          <ChevronDown />
        </Menu>
        <Menu label={t("cpSort")} items={options(sorts)} select={(key) => sort(key as Sort)}>
          <ArrowDownWideNarrow />
          {t(order)}
          <ChevronDown />
        </Menu>
        <span className="spacer" />
        <Menu
          label={t("cpView")}
          items={options(["lines", "words", "cpTime", "cpHeard"])}
          select={(key) => setMetric(key as Metric)}
        >
          <Columns3 />
          {t(metric)}
          <ChevronDown />
        </Menu>
      </div>
      {dialog === "filters" && (
        <ScopeDialog
          project={project}
          groups={groups}
          range={range}
          select={(r) => {
            limit(r)
            hide()
          }}
          close={hide}
        />
      )}
      {(activeFilters || filter !== "knAll" || !!query) && (
        <div className="cp-rest row">
          <span className="ellipsis">{labels.join(" · ")}</span>
          <Button variant="ghost" size="sm" onPress={reset}>
            <X />
            {t("findReset")}
          </Button>
        </div>
      )}
      {!!error ? (
        <div className="cp-wait" role="alert">
          {failure(t, error)}
          <Button onPress={refresh} size="sm">
            {t("retry")}
          </Button>
        </div>
      ) : !data || !scope ? (
        <div className="cp-wait">
          <Spinner aria-label={t("loading")} size="sm" />
        </div>
      ) : (
        <>
          {data.result && !data.result.passed && (
            <div className="cp-divergence cp-warn" role="status">
              <TriangleAlert />
              {t("cpDiverged")}
              {data.result.first && (
                <strong>
                  {t("qaStep")} {data.result.first.at} · {t(reasons[data.result.first.code])}
                </strong>
              )}
            </div>
          )}
          <div className="cp-counts row">
            <span>
              <b>{rows.length}</b> {t("characters")}
            </span>
            <span>
              <b>{scope.distinct.length}</b> {t(test ? "cpScenes" : "scenes")}
            </span>
            {test && (
              <span title={t("cpRepeated")}>
                <b>{scope.visits.length}</b> {t("cpVisited")}
              </span>
            )}
            <span>
              <b>{scope.lines}</b> {t("lines")}
            </span>
            {!!scope.unassigned && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("cpUnknown")}
                className="cp-warn"
                onPress={() => edit("missing")}
              >
                <b>{scope.unassigned}</b> {t("cpUnknown")}
              </Button>
            )}
            <span className="spacer" />
            <span>
              {t("revision")} {data.revision}
            </span>
          </div>
          {dialog === "missing" && <MissingSpeakers project={project} scope={scope} close={hide} go={go} />}
          {!current || !role ? (
            <p className="cp-wait">{t(!current ? "cpNoVisits" : "noResults")}</p>
          ) : (
            <>
              <PresenceGrid
                scope={scope}
                rows={rows}
                row={row}
                column={column}
                assets={assets}
                test={!!test}
                metric={metric}
                choose={(y, x) => {
                  select(rows[y].character.id)
                  visit(x)
                }}
              />
              <PresenceDetail
                scope={scope}
                project={project}
                test={test}
                role={role}
                column={column}
                choose={visit}
                edit={edit}
                open={() => open(role.character.id)}
                launch={launch}
                go={go}
              />
              {dialog === "jump" && (
                <JumpDialog
                  scope={scope}
                  current={column}
                  test={test}
                  close={hide}
                  select={(i) => {
                    visit(i)
                    hide()
                  }}
                />
              )}
              {dialog === "actor" && actorOptions && <ActorDialog {...actorOptions} />}
              {dialog === "cast" && actorOptions && (
                <ListingDialog {...actorOptions} scope={scope} current={column} test={test} />
              )}
              {dialog === "compare" && scope.roles.length > 1 && (
                <CompareDialog
                  scope={scope}
                  role={role}
                  initial={pair?.find((i) => i !== role.character.id)}
                  apply={(id) => {
                    limit({ ...range, together: [role.character.id, id] })
                    hide()
                  }}
                  close={hide}
                />
              )}
              {dialog === "csv" && (
                <CsvDialog scope={scope} rows={rows} report={data} test={test} close={hide} />
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}
