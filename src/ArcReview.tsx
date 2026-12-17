import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, SearchField, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  ArrowRight,
  Check,
  ChevronDown,
  Download,
  FilePenLine,
  GitBranch,
  ListFilter,
  ListChecks,
  Pencil,
  Play,
  RefreshCw,
  TriangleAlert,
} from "lucide-react"
import { call, download } from "./api"
import { failure, useT } from "./i18n"
import { type CharacterArc, type Project } from "./model"
import { type ScriptPath } from "./scriptPathModel"
import type { Frame } from "./PlayState"
import { CaptureTest, type Capture } from "./CaptureTest"
import { arcSequence, deleteArc, level, sceneName, updateArc } from "./characterArc"
import {
  type ReviewReport,
  type ReviewRow,
  reviewRows,
  reviewMatches,
  reviewOrder,
  reviewPath,
  reviewCsv,
} from "./arcReviewModel"
import { type ArcDraft, ArcEditor } from "./ArcEditor"
import { Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import "./arc-review.css"

interface Props {
  project: Project
  flush: () => Promise<Project>
  viewTest: (id: string) => void
  savedTest: () => void
  change: (p: Project) => void
  close: () => void
  write: (path: ScriptPath, person: string, visit: number) => void
  launch: (path: string[], name: string) => void
  follow: (arc: CharacterArc, path: ScriptPath) => void
}
type Selection = { key: string; score?: number }
type Filter = "all" | ReviewRow["status"]
export function ArcReview({
  project,
  flush,
  viewTest,
  savedTest,
  change,
  close,
  write,
  launch,
  follow,
}: Props) {
  const t = useT()
  const [scope, focus] = useState<string>()
  const arcId = project.characterArcs?.find((a) => a.id === scope)?.id
  const [attempt, retry] = useState(0)
  const [answer, set] = useState<{ request: object; report?: ReviewReport; error?: unknown }>()
  const request = useMemo(() => ({ project, arcId }), [project, arcId, attempt])
  useEffect(() => {
    let live = true
    call<ReviewReport>("arcReview", request).then(
      (report) => {
        if (live) set({ request, report })
      },
      (error) => {
        if (live) set({ request, error })
      },
    )
    return () => {
      live = false
    }
  }, [request])
  const { report, error } = answer?.request === request ? answer : {}
  const rows = useMemo(() => (report ? reviewRows(project, report) : []), [report, project])
  const [query, search] = useState("")
  const [filter, show] = useState<Filter>("all")
  const [selected, pick] = useState<Selection>()
  const [draft, edit] = useState<ArcDraft>()
  const [capture, record] = useState<Capture>()
  const [preparing, prepare] = useState(false)
  const [problem, warn] = useState<unknown>()
  async function saveTest() {
    if (!path || !row || preparing) return
    prepare(true)
    warn(undefined)
    // The review always starts at the project's entry. Do not pin today's
    // first scene as a custom start, or a later entry change would go unseen.
    const route = { ...path.route, start: "" }
    try {
      const frame = await call<Frame>("play", {
        project,
        path: route.path,
        start: path.route.start,
        initial: [],
      })
      const via = project.scenes.find((scene) => scene.id === frame.trail.at(-2))
      const title = [row.arc.title, via?.title, row.scene?.title].filter(Boolean).join(" · ")
      record({
        project,
        route,
        frame,
        turn: {
          arcId: row.arc.id,
          pointId: row.point.id,
          step: route.path.length,
        },
        name: [...title].slice(0, 120).join(""),
      })
    } catch (e) {
      warn(e)
    } finally {
      prepare(false)
    }
  }
  const matches = useMemo(() => reviewMatches(rows, query), [rows, query])
  const list = useMemo(
    () => (filter === "all" ? matches : matches.filter((r) => r.status === filter)),
    [matches, filter],
  )
  const index = Math.max(
    0,
    list.findIndex((r) => r.key === selected?.key),
  )
  const row = list[index]
  const arrival =
    row?.arrivals.find((a) => row.key === selected?.key && a.score === selected.score) ?? row?.arrivals[0]
  const path = useMemo(
    () => (row && arrival && report ? reviewPath(project, row, report.routes, arrival) : undefined),
    [project, row, report, arrival],
  )
  const details = useRef<HTMLElement>(null)
  const ledger = useRef<HTMLDivElement>(null)
  const restore = useRef(false)
  const [exportError, failed] = useState<unknown>()
  const choose = (next: ReviewRow) => pick({ key: next.key })
  function check(id?: string) {
    search("")
    show("all")
    if (row) pick({ key: row.key, score: arrival?.score })
    focus(id)
  }
  useLayoutEffect(() => {
    const item = ledger.current?.querySelector<HTMLElement>('[aria-current="true"]')
    if (!item) return
    if (restore.current) item.focus({ preventScroll: true })
    restore.current = false
    const box = ledger.current!
    const { top, bottom } = box.getBoundingClientRect()
    const rect = item.getBoundingClientRect()
    const inset = box.querySelector(".play-pages")?.clientHeight ?? 0
    if (rect.top < top + inset) box.scrollTop += rect.top - top - inset
    else if (rect.bottom > bottom) box.scrollTop += rect.bottom - bottom
    if (details.current) details.current.scrollTop = 0
  }, [row?.key, report])
  async function save() {
    try {
      failed(undefined)
      await download(project.title + " – " + t("arReview"), "csv", reviewCsv(list, t))
    } catch (e) {
      failed(e)
    }
  }
  const counts = useMemo(() => {
    const totals = new Map<Filter, number>([["all", matches.length]])
    for (const r of matches) totals.set(r.status, (totals.get(r.status) ?? 0) + 1)
    return totals
  }, [matches])
  const actions = { write, launch, follow }
  return (
    <section className="ca-desk arc-review" aria-label={t("arReview")}>
      <header className="arc-check-top row">
        <Icon label={t("back")} run={close}>
          <ArrowLeft />
        </Icon>
        <h2>{t("arReview")}</h2>
        {arcId && (
          <Button variant="secondary" size="sm" onPress={() => check()}>
            {t("caAll")}
          </Button>
        )}
        <span className="spacer" />
        {report && (
          <div className="arc-check-totals row">
            {(["caMismatch", "arVaries", "tcvMissing", "relUnplaced"] as const).map((status) => {
              const total = counts.get(status)
              if (!total) return null
              return (
                <Button
                  key={status}
                  size="sm"
                  variant="ghost"
                  aria-pressed={filter === status}
                  onPress={() => {
                    show(filter === status ? "all" : status)
                    pick(undefined)
                  }}
                >
                  {status === "caMismatch" && <TriangleAlert className="ca-warn" />}
                  <span className="ellipsis">{t(status)}</span>
                  <b>{total}</b>
                </Button>
              )
            })}
          </div>
        )}
        <Icon label={t("cpRecheck")} run={() => retry((n) => n + 1)} disabled={!error && !report}>
          <RefreshCw />
        </Icon>
        <Icon label={t("arCsv")} run={save} disabled={!list.length}>
          <Download />
        </Icon>
      </header>
      {exportError != null && <p role="alert">{failure(t, exportError)}</p>}
      {problem != null && <p role="alert">{failure(t, problem)}</p>}
      {error ? (
        <p role="alert">
          {failure(t, error)}{" "}
          <Button size="sm" variant="secondary" onPress={() => retry((n) => n + 1)}>
            {t("retry")}
          </Button>
        </p>
      ) : !report ? (
        <Spinner aria-label={t("loading")} />
      ) : !rows.length ? (
        <p>{t("arEmpty")}</p>
      ) : (
        <>
          {!report.complete && (
            <p className="ca-warn" role="status">
              {t(arcId ? "caPartial" : "arIncomplete")}
            </p>
          )}
          <div className="arc-check-grid">
            <div className="arc-check-left">
              <SearchField
                aria-label={t("arFindPoint")}
                value={query}
                onChange={(v) => {
                  search(v)
                  pick(undefined)
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && row) {
                    e.preventDefault()
                    ledger.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus()
                  }
                }}
              >
                <SearchField.Group>
                  <SearchField.SearchIcon />
                  <SearchField.Input placeholder={t("arFindPoint")} />
                  <SearchField.ClearButton aria-label={t("clear")} />
                </SearchField.Group>
              </SearchField>
              <div className="row arc-check-status">
                <Menu
                  label={t("status")}
                  items={["all" as const, ...reviewOrder].map((id) => ({
                    id,
                    label: t(id) + " · " + (counts.get(id) ?? 0),
                    icon: id === filter ? <Check /> : undefined,
                  }))}
                  select={(id) => {
                    show(id as Filter)
                    pick(undefined)
                  }}
                >
                  <ListFilter />
                  <span className="ellipsis">{t(filter)}</span>
                  <ChevronDown />
                </Menu>
                <small aria-live="polite">
                  {list.length} / {rows.length}
                </small>
              </div>
              <div className="arc-check-list" ref={ledger}>
                <Windowed label={t("relTurns")} size={24} items={list} cursor={{ index, select: choose }}>
                  {(item, i) => (
                    <Button
                      key={item.key}
                      className="arc-check-row"
                      variant="ghost"
                      aria-current={row === item || undefined}
                      excludeFromTabOrder={row !== item}
                      onPress={() => {
                        choose(item)
                        if (
                          details.current &&
                          getComputedStyle(details.current).getPropertyValue("--arc-check-stack").trim() ===
                            "1"
                        )
                          requestAnimationFrame(() => details.current?.scrollIntoView({ block: "start" }))
                      }}
                      onKeyDown={(e) => {
                        const target = (
                          {
                            ArrowUp: i - 1,
                            ArrowDown: i + 1,
                            Home: 0,
                            End: list.length - 1,
                            PageUp: i - 24,
                            PageDown: i + 24,
                          } as Record<string, number>
                        )[e.key]
                        if (typeof target !== "number") return
                        e.preventDefault()
                        const next = list[Math.max(0, Math.min(list.length - 1, target))]
                        if (next !== item) {
                          restore.current = true
                          choose(next)
                        }
                      }}
                    >
                      <span className="arc-check-name ellipsis">
                        <i style={{ background: item.person.color }} />
                        {item.person.name} · {item.arc.title}
                      </span>
                      <strong className="ellipsis">
                        {item.scene ? sceneName(item.scene, item.index) : item.point.title}
                      </strong>
                      <span className="arc-check-result ellipsis" data-status={item.status}>
                        {t(item.status)}
                      </span>
                      <span className="arc-check-scores ellipsis">
                        {item.arrivals.map((a) => level(a.score)).join(" / ") || "—"}
                      </span>
                    </Button>
                  )}
                </Windowed>
                {!row && <p>{t("noResults")}</p>}
              </div>
            </div>
            <section className="arc-check-right" ref={details} aria-label={t("relTurn")}>
              {row && (
                <Evidence
                  {...actions}
                  saveTest={saveTest}
                  preparing={preparing}
                  project={project}
                  row={row}
                  path={path}
                  score={arrival?.score}
                  choose={(score) => pick({ key: row.key, score })}
                  narrow={!arcId ? () => check(row.arc.id) : undefined}
                  edit={() => {
                    pick({ key: row.key, score: arrival?.score })
                    edit({
                      kind: "point",
                      arc: row.arc,
                      point: row.point,
                      sceneId: row.point.sceneId,
                      before: arrival?.score ?? row.arc.initial,
                    })
                  }}
                />
              )}
            </section>
          </div>
        </>
      )}
      {capture && (
        <CaptureTest
          capture={capture}
          current={project}
          flush={flush}
          view={viewTest}
          savedTest={savedTest}
          close={() => record(undefined)}
        />
      )}
      {draft?.kind === "point" && (
        <ArcEditor
          project={project}
          edit={draft}
          rows={arcSequence(project, draft.arc, path?.scenes).rows}
          close={() => edit(undefined)}
          save={(arc, point) => {
            change(updateArc(project, arc, point))
            edit(undefined)
          }}
          remove={(arc, point) => {
            change(deleteArc(project, arc, point))
            edit(undefined)
          }}
        />
      )}
    </section>
  )
}

function Evidence({
  project,
  saveTest,
  preparing,
  row,
  path,
  score,
  choose,
  edit,
  narrow,
  write,
  launch,
  follow,
}: Pick<Props, "project" | "write" | "launch" | "follow"> & {
  row: ReviewRow
  saveTest: () => void
  preparing: boolean
  path?: ScriptPath
  score?: number
  choose: (score: number) => void
  edit: () => void
  narrow?: () => void
}) {
  const t = useT()
  const { arc, person, point, scene, index } = row
  const trace = useMemo(() => (path ? arcSequence(project, arc, path.scenes).rows : []), [project, arc, path])
  const choices = useMemo(
    () => new Map(project.scenes.flatMap((s) => s.choices.map((c) => [c.id, c.label] as const))),
    [project.scenes],
  )
  const at = trace.at(-1)
  const lastChange = trace.findLastIndex((step, i) => i < trace.length - 1 && !!step.point)
  return (
    <>
      <div className="row spread arc-check-caption">
        <span>
          {person.name} · {arc.title}
        </span>
        <Icon label={t("relEditTurn")} run={edit}>
          <Pencil />
        </Icon>
      </div>
      <h2>{point.title}</h2>
      <div className="arc-check-scene">{scene ? sceneName(scene, index) : t("relUnplaced")}</div>
      <div className="arc-check-levels">
        <div>
          <small>{t("caArrival")}</small>
          <strong className={at?.mismatch ? "ca-warn" : ""}>
            {score === undefined ? "—" : level(score)}
          </strong>
        </div>
        <div>
          <small>{t("caExpected")}</small>
          <strong>{point.expected === undefined ? "—" : level(point.expected)}</strong>
        </div>
        <div>
          <small>{t("caAfter")}</small>
          <strong>{level(point.value)}</strong>
        </div>
      </div>
      {!row.complete && <p className="ca-warn">{t("caPartial")}</p>}
      {row.arrivals.length > 0 && (
        <div>
          <h3>{t("caPaths")}</h3>
          <div className="arc-check-options" role="group" aria-label={t("caPaths")}>
            {row.arrivals.map(({ score: value }) => {
              const mismatch = point.expected !== undefined && value !== point.expected
              return (
                <Button
                  key={value}
                  size="sm"
                  variant="secondary"
                  className={mismatch ? "ca-warn" : ""}
                  aria-label={t("caArrival") + " · " + level(value)}
                  aria-pressed={value === score}
                  onPress={() => choose(value)}
                >
                  {mismatch ? (
                    <TriangleAlert aria-label={t("caMismatch")} />
                  ) : point.expected !== undefined ? (
                    <Check />
                  ) : null}
                  {level(value)}
                </Button>
              )
            })}
          </div>
          <small>{t("caPathTip")}</small>
        </div>
      )}
      {path && at && (
        <>
          <div className="arc-check-actions">
            <Button variant="primary" size="sm" onPress={() => write(path, person.id, trace.length - 1)}>
              <FilePenLine />
              {t("rpEdit")}
            </Button>
            <Button variant="secondary" size="sm" onPress={() => launch(path.route.path, path.name)}>
              <Play />
              {t("ctLaunch")}
            </Button>
            <Button variant="secondary" size="sm" isDisabled={preparing} onPress={saveTest}>
              {preparing ? <Spinner size="sm" /> : <ListChecks />}
              {t("qaCapture")}
            </Button>
            <Button variant="ghost" size="sm" onPress={() => follow(arc, path)}>
              <GitBranch />
              {t("caSource")}
            </Button>
          </div>
          <div className="arc-check-trace" key={JSON.stringify([row.key, score])}>
            <h3>
              {t("trace")} · {trace.length}
            </h3>
            <Windowed items={trace} size={6} last label={t("trace")}>
              {(step, i) => (
                <div className="arc-check-step" key={i}>
                  <span>{i + 1}</span>
                  <div>
                    {i > 0 && <small>{choices.get(path.route.path[i - 1]) || t("continue")}</small>}
                    <strong>{sceneName(step.scene, step.index)}</strong>
                    {step.point && (
                      <small>
                        {i === lastChange ? t("caVia") + " · " : ""}
                        {step.point.title}
                      </small>
                    )}
                  </div>
                  <b className={step.mismatch ? "ca-warn" : ""}>
                    {level(step.before)}
                    {step.point && (
                      <>
                        {" "}
                        <ArrowRight /> {level(step.after)}
                      </>
                    )}
                  </b>
                  <Icon
                    label={t("rpEdit") + " · " + t("cpStep") + " " + (i + 1) + " · " + step.scene.title}
                    run={() => write(path, person.id, i)}
                  >
                    <ArrowUpRight />
                  </Icon>
                </div>
              )}
            </Windowed>
          </div>
        </>
      )}
      {row.status === "tcvMissing" && <p>{t("caNone")}</p>}
      <div className="arc-check-notes">
        {(
          [
            ["caWhy", point.motivation],
            ["caDoes", point.action],
            ["caResult", point.outcome],
          ] as const
        ).map(
          ([label, text]) =>
            text && (
              <div key={label}>
                <h3>{t(label)}</h3>
                <p dir="auto">{text}</p>
              </div>
            ),
        )}
      </div>
      {narrow && (
        <Button variant="secondary" size="sm" onPress={narrow}>
          <ListFilter />
          {t("arSingle")}
        </Button>
      )}
    </>
  )
}
