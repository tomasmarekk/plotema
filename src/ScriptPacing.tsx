import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { Activity, ArrowUpRight, ChevronLeft, ChevronRight, RefreshCw, TriangleAlert, X } from "lucide-react"
import type { Failure } from "./api"
import { failure, useT } from "./i18n"
import type { Beat } from "./model"
import { laneMarks, threadGaps, visitAxis, type Pacing, type Scale } from "./pacingModel"
import { PacingStrip } from "./PacingStrip"
import type { SceneRow } from "./SceneLookup"
import { stopLabel } from "./ScriptPath"
import type { Track } from "./ScriptStoryForm"
import { versionOf, type StoryTest } from "./storyTests"
import { formatClock } from "./timing"
import { Icon, Picker } from "./ui"
import { readingOptions, useStoryPage } from "./useStoryPage"
import "./script-pacing.css"

type Props = {
  id: string
  revision: number
  story: Track
  close: (stale?: boolean) => void
  visit: (scene: SceneRow, anchor?: Beat["anchor"]) => void
}
type Visit = Omit<Pacing["total"], "visits"> & { position: number; direct: boolean; beats: number }
type Report = Pick<Pacing, "total" | "stop"> & {
  track: Pacing["tracks"][number]
  visits: Visit[]
}
type Moments = {
  offset: number
  matches: number
  pageSize: number
  rows: { id: string; title: string; index: number; anchor: Beat["anchor"] | null }[]
}
const pageSize = 40
const time = (size: Visit | Pacing["total"]) =>
  (size.estimated ? "≈ " : "") + formatClock(size.durationMs).replace(/\.000$/, "")

function Pages({
  offset,
  size,
  count,
  turn,
}: {
  offset: number
  size: number
  count: number
  turn: (offset: number) => void
}) {
  const t = useT()
  if (count <= size) return null
  return (
    <div className="psl-foot">
      <small role="status">
        {offset + 1}–{Math.min(count, offset + size)} / {count}
      </small>
      <span className="spacer" />
      <Icon label={t("findPrevPage")} disabled={!offset} run={() => turn(offset - size)}>
        <ChevronLeft />
      </Icon>
      <Icon label={t("findNextPage")} disabled={offset + size >= count} run={() => turn(offset + size)}>
        <ChevronRight />
      </Icon>
    </div>
  )
}

function Chart({
  report,
  path,
  title,
  at,
  move,
}: {
  report: Report
  path: boolean
  title: string
  at: number
  move: (at: number) => void
}) {
  const t = useT()
  const [basis, setBasis] = useState<Scale>("visits")
  const { total, track, visits } = report
  const { axis, marks, gap } = useMemo(() => {
    const sequence = visits.map((v) => v.position)
    const axis = visitAxis(sequence, basis, total[basis], (i) => (basis === "visits" ? 1 : visits[i][basis]))
    const cells = (i: number) => (visits[i].beats ? 2 : visits[i].direct ? 1 : 0)
    return { axis, marks: laneMarks(axis, sequence, cells), gap: threadGaps(axis, sequence, cells)[0] }
  }, [visits, total, basis])
  const coverage = axis.extent ? Math.round((track[basis] / axis.extent) * 1000) / 10 + "%" : "—"
  const start = axis.ratio(at) * 100
  const end = axis.ratio(at + 1) * 100
  const labels = {
    visits: t(path ? "cpVisited" : "scenes"),
    words: t("pcWords"),
    durationMs: t("eventDuration"),
  }
  return (
    <div className="psl-chart">
      <div className="psl-scales">
        {(["visits", "words", "durationMs"] as const).map((s) => (
          <Button
            size="sm"
            key={s}
            variant={s === basis ? "secondary" : "ghost"}
            aria-pressed={basis === s}
            onPress={() => setBasis(s)}
          >
            {labels[s]}
          </Button>
        ))}
        <span className="spacer" />
        <span className="psl-total">
          {labels.visits} {total.visits} · {t("pcWords")} {total.words.toLocaleString()} · {time(total)}
        </span>
      </div>
      <div
        className="pc-lane"
        style={
          {
            "--pc-start": start + "%",
            "--pc-width": end - start + "%",
            "--pc-at": (start + end) / 2 + "%",
            "--pc-hover": "-100%",
          } as CSSProperties
        }
        onKeyDownCapture={(e) => {
          if (e.ctrlKey || e.altKey || e.metaKey) return
          const destination = (
            { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: visits.length - 1 } as Record<
              string,
              number
            >
          )[e.key]
          if (typeof destination !== "number") return
          e.preventDefault()
          e.stopPropagation()
          move(Math.min(visits.length - 1, Math.max(0, destination)))
        }}
      >
        <PacingStrip
          {...marks}
          axis={axis}
          label={title + " · " + t("qaCoverage") + " · " + coverage}
          move={move}
        />
        <strong>{coverage}</strong>
      </div>
      <div className="psl-scales">
        <strong className="psl-track-total">
          {path && (
            <>
              {labels.visits} {track.visits} ·{" "}
            </>
          )}
          {t("scenes")} {track.scenes} · {t("arcBeats")} {track.beats} · {t("pcWords")}{" "}
          {track.words.toLocaleString()} · {time(track)}
        </strong>
        <span className="spacer" />
        {gap ? (
          <Button variant="ghost" size="sm" onPress={() => move(gap.start)}>
            {t(gap.kind)} ·{" "}
            {basis === "durationMs"
              ? formatClock(gap.value).replace(/\.000$/, "")
              : labels[basis] + " " + gap.value.toLocaleString()}
          </Button>
        ) : (
          <small>{t("pcAll")}</small>
        )}
      </div>
    </div>
  )
}

export function ScriptPacing({ id, revision, story, visit, close }: Props) {
  const t = useT()
  const [path, pick] = useState<StoryTest>()
  const [at, select] = useState(0)
  const [offset, turn] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const focus = useRef(false)
  const start = Math.floor(at / pageSize) * pageSize
  const suite = useStoryPage<StoryTest[]>(
    useMemo(() => ({ id, revision }), [id, revision]),
    "storyTestList",
  )
  const base = useMemo(
    () => ({ id, revision, storylineId: story.id, test: path ? versionOf(path) : undefined }),
    [id, revision, story.id, path],
  )
  const summary = useStoryPage<Report>(base)
  const report = summary.data
  const rows = useMemo(() => report?.visits.slice(start, start + pageSize), [report, start])
  const page = useStoryPage<{ scenes: SceneRow[] }>(
    useMemo(
      () => (rows?.length ? { ...base, positions: [...new Set(rows.map((v) => v.position))] } : undefined),
      [base, rows],
    ),
  )
  const step = report?.visits[at]
  const detail = useStoryPage<Moments>(
    useMemo(() => (step?.beats ? { ...base, visit: at, offset } : undefined), [base, step, at, offset]),
  )
  const scenes = new Map(page.data?.scenes.map((scene) => [scene.position, scene]))
  const current = step && scenes.get(step.position)
  const moments = detail.data
  function move(i: number) {
    select(i)
    turn(0)
  }
  useEffect(() => {
    const el = list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
    if (!el) return
    if (focus.current) el.focus({ preventScroll: true })
    focus.current = false
    el.scrollIntoView({ block: "nearest" })
  }, [page.data, at])
  const issue = [summary, page, detail, suite].find((r) => r.error)
  const stale = (issue?.error as Failure)?.code === "conflict"
  const loading = <Spinner size="sm" aria-label={t("loading")} />
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(v) => {
        if (!v) close(stale)
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog
          className="psl-pacing"
          aria-label={t("pcTitle")}
          style={{ "--thread": story.color } as CSSProperties}
        >
          <div className="psl-head">
            <Activity size={17} />
            <Modal.Heading>{t("pcTitle")}</Modal.Heading>
            <span className="pc-dot" />
            <strong className="ellipsis" dir="auto" title={story.title}>
              {story.title}
            </strong>
            <span className="spacer" />
            <small className="psl-revision">
              {t("revision")} {revision}
            </small>
            <Icon label={t("close")} run={() => close(stale)}>
              <X />
            </Icon>
          </div>
          <div className="psl-source">
            {suite.data ? (
              <Picker
                label={t("pcScope")}
                {...readingOptions(suite.data, path, t("scriptOrder"), (test) => {
                  pick(test)
                  move(0)
                })}
              />
            ) : (
              !suite.error && loading
            )}
            <Icon
              label={t("qaRefresh")}
              run={() => {
                suite.reload()
                summary.reload()
              }}
            >
              <RefreshCw />
            </Icon>
            <details>
              <summary>{t("pcGuide")}</summary>
              <p>{t("pcHelp2")}</p>
              <p>{t("pcHelp3")}</p>
            </details>
          </div>
          {issue && (
            <div className="psl-warning" role="alert">
              <TriangleAlert size={16} />
              {stale ? t(path ? "bsStale" : "pgChanged") : failure(t, issue.error)}
              <Button size="sm" onPress={() => (stale ? close(true) : issue.reload())}>
                {t(stale ? "latest" : "retry")}
              </Button>
            </div>
          )}
          {report?.stop && (
            <div className="psl-warning" role="alert">
              <TriangleAlert size={16} />
              {t("pcPartial")} · {report.visits.length} / {path?.scenes.length} · {stopLabel(report.stop, t)}
            </div>
          )}
          {stale ? null : !report ? (
            !summary.error && loading
          ) : !report.visits.length ? (
            <p className="psl-empty">{t("pcNoScenes")}</p>
          ) : (
            <>
              <Chart report={report} title={story.title} path={!!path} at={at} move={move} />
              <div className="psl-reading">
                <div className="psl-steps">
                  <div ref={list} className="psl-visit-list">
                    {!page.data
                      ? !page.error && loading
                      : rows?.map((row, i) => {
                          const scene = scenes.get(row.position)
                          const n = start + i
                          return (
                            scene && (
                              <Button
                                key={n}
                                className="psl-visit"
                                size="sm"
                                variant={n === at ? "secondary" : "ghost"}
                                aria-pressed={n === at}
                                onPress={() => move(n)}
                              >
                                <small>{n + 1}</small>
                                <span className="ellipsis" title={scene.title} dir="auto">
                                  {scene.title}
                                </span>
                                {(row.beats > 0 || row.direct) && (
                                  <span
                                    className="pc-dot"
                                    title={row.beats ? t("arcBeats") + " · " + row.beats : t("pcLinked")}
                                  />
                                )}
                                <small>{time(row)}</small>
                              </Button>
                            )
                          )
                        })}
                  </div>
                  <Pages
                    offset={start}
                    size={pageSize}
                    count={report.visits.length}
                    turn={(i) => {
                      focus.current = true
                      move(i)
                    }}
                  />
                </div>
                <section className="psl-moments" key={at + ":" + offset} aria-label={t("arcBeats")}>
                  {current && step && (
                    <>
                      <small>
                        {t("qaStep")} {at + 1} / {report.visits.length} · {t("pcWords")}{" "}
                        {step.words.toLocaleString()} · {time(step)}
                      </small>
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={t("issueScene") + " · " + current.title}
                        onPress={() => visit(current)}
                      >
                        <span dir="auto">
                          {current.number || current.position + 1} · {current.title}
                        </span>
                        <ArrowUpRight size={15} />
                      </Button>
                      {current.omitted && <small>{t("spOmitted")}</small>}
                      {!step.beats ? (
                        <p>{t(step.direct ? "pcDirect" : "pcNone")}</p>
                      ) : !moments ? (
                        !detail.error && loading
                      ) : (
                        <>
                          <small>
                            {t("arcBeats")} · {moments.matches}
                          </small>
                          {moments.rows.map((beat) => (
                            <Button
                              key={beat.id}
                              variant="ghost"
                              size="sm"
                              aria-label={beat.title}
                              onPress={() => visit(current, beat.anchor ?? undefined)}
                            >
                              <span dir="auto">
                                {beat.index + 1} · {beat.title}
                              </span>
                              {beat.anchor && (
                                <small>{t(beat.anchor.kind === "line" ? "line" : "objChoice")}</small>
                              )}
                              <ArrowUpRight size={15} />
                            </Button>
                          ))}
                          <Pages
                            offset={moments.offset}
                            size={moments.pageSize}
                            count={moments.matches}
                            turn={turn}
                          />
                        </>
                      )}
                    </>
                  )}
                </section>
              </div>
            </>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
