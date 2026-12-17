import { useState, useMemo, type CSSProperties } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  Info,
  Layers3,
  Link2,
  MapPin,
  PencilLine,
  Plus,
  RefreshCw,
  Search,
  SkipBack,
  SkipForward,
} from "lucide-react"
import { call, download } from "./api"
import { useT, type Translate } from "./i18n"
import { sceneLabel, type Beat, type Project, type Scene } from "./model"
import type { ScriptPath } from "./scriptPathModel"
import { SourceMenu, SourceNotice, type StorylineSource } from "./StorylineSource"
import type { storylineBoard, Track } from "./storylineBoard"
import { throughVisit } from "./scriptPathModel"
import { formatClock } from "./timing"
import { Icon, Popup, StatusIcon } from "./ui"
import { Windowed } from "./Windowed"
import {
  coverage as trackCoverage,
  atVisit,
  cellAt,
  laneMarks,
  pacingAxis,
  resolution,
  threadGaps,
  type Axis,
  type Pacing,
  type Scale,
} from "./pacingModel"
import "./storyPacing.css"

type Props = {
  project: Project
  board: ReturnType<typeof storylineBoard>
  active: Track
  current: string
  source: StorylineSource
  choose: (id: string) => void
  assign: (scene: Scene) => void
  beat: (track: Track, value?: Beat, sceneId?: string) => void
  open: (id: string) => void
  write: (path: ScriptPath, at: number) => void
}
const tone = (track: Track) => ({ "--thread": track.story.color }) as CSSProperties
const measure = (basis: Scale, value: number) =>
  basis === "durationMs" ? formatClock(value).replace(/\.000$/, "") : value.toLocaleString()
const shortTime = (ms: number) => formatClock(ms).replace(/\.\d+$/, "")
const label = (scale: Scale, t: Translate, path: boolean) =>
  t(scale === "visits" ? (path ? "cpVisited" : "scenes") : scale === "words" ? "pcWords" : "eventDuration")

export default function StoryPacing(props: Props) {
  const t = useT()
  const { project, active, source } = props
  const { report, path, request } = source
  const [basis, setBasis] = useState<Scale>("visits")
  const [at, move] = useState<number>()
  const [busy, wait] = useState(false)
  const [error, warn] = useState<unknown>()
  const [help, explain] = useState(false)
  const [jump, find] = useState(false)
  const issue = error || source.issue
  async function save() {
    if (!request || !report || busy || report.stop || !report.sequence.length) return
    warn(undefined)
    wait(true)
    try {
      const data = await call<string>("pacingCsv", { ...request, storylineId: active.story.id })
      await download([project.title, active.story.title, t("pcTitle")].join(" - "), "csv", data)
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  const initial = report?.sequence.findIndex((i) => project.scenes[i].id === props.current) ?? -1
  const index = Math.max(0, Math.min((report?.sequence.length ?? 0) - 1, at ?? source.at ?? initial))
  return (
    <section className="pc" aria-label={t("pcTitle")}>
      <div className="pc-tools">
        <SourceMenu
          source={source}
          pacing
          reset={() => {
            move(undefined)
            find(false)
            warn(undefined)
          }}
        />
        <div className="pc-switch">
          {(["visits", "words", "durationMs"] as const).map((s) => (
            <Button size="sm" key={s} variant="ghost" aria-pressed={basis === s} onPress={() => setBasis(s)}>
              {label(s, t, !!path)}
            </Button>
          ))}
        </div>
        <span className="spacer" />
        {busy && <Spinner size="sm" aria-label={t("loading")} />}
        <Icon label={t("cpColumns")} run={() => find(true)} disabled={!report?.sequence.length}>
          <Search />
        </Icon>
        <Icon label={t("qaRefresh")} run={source.refresh}>
          <RefreshCw />
        </Icon>
        <Icon
          label={t("pcExport")}
          run={() => void save()}
          disabled={busy || !report?.sequence.length || !!report.stop}
        >
          <Download />
        </Icon>
        <Icon label={t("pcGuide")} run={() => explain(true)}>
          <Info />
        </Icon>
      </div>
      <SourceNotice source={source} style="pc-warn" error={error} clear={() => warn(undefined)} />
      {report ? (
        report.sequence.length ? (
          <PacingView {...props} report={report} basis={basis} path={path} at={index} move={move} />
        ) : (
          <p className="pc-none">{t("pcNoScenes")}</p>
        )
      ) : (
        !issue && <Spinner aria-label={t("loading")} />
      )}
      {jump && report && (
        <SceneFinder {...props} report={report} path={!!path} close={() => find(false)} move={move} />
      )}
      {help && (
        <Popup title={t("pcGuide")} close={() => explain(false)}>
          <p>{t("pcHelp0")}</p>
          <p>{t("pcHelp1")}</p>
          <p>{t("pcHelp2")}</p>
          <p>{t("pcHelp3")}</p>
          <p>{t("pcHelp4")}</p>
        </Popup>
      )}
    </section>
  )
}

type ViewProps = Props & {
  report: Pacing
  basis: Scale
  path?: ScriptPath
  at: number
  move: (i: number) => void
}
function PacingView(props: ViewProps) {
  const { report, board, active, path, basis, at, move, choose } = props
  const t = useT()
  const axis = useMemo(() => pacingAxis(report, basis), [report, basis])
  const { sequence, total } = report
  const summary = report.tracks[active.index]
  const cells = useMemo(
    () => trackCoverage(active, board.columns, sequence, path?.route.path),
    [active, board.columns, sequence, path],
  )
  const gaps = useMemo(() => threadGaps(axis, sequence, cells), [axis, sequence, cells])
  const hit = sequence[at]
  const column = board.columns[hit]
  const { scene } = column
  const exit = path ? (at + 1 < sequence.length ? path.route.path[at] : "") : undefined
  const found = atVisit(active, scene.id, exit)
  const stat = report.scenes[hit]
  const [hover, point] = useState(-1)
  const others = useMemo(
    () => board.tracks.filter((row) => row !== active && atVisit(row, scene.id, exit)),
    [board, active, scene, exit],
  )
  let previous = at - 1,
    next = at + 1
  while (previous >= 0 && !cellAt(sequence, cells, previous)) previous--
  while (next < sequence.length && !cellAt(sequence, cells, next)) next++
  if (next === sequence.length) next = -1
  const go = (i: number) => move(Math.min(sequence.length - 1, Math.max(0, i)))
  const clock = measure("durationMs", total.durationMs)
  const start = axis.ratio(at) * 100,
    end = axis.ratio(at + 1) * 100
  const rangeStyle = {
    "--pc-start": start + "%",
    "--pc-width": end - start + "%",
    "--pc-at": (start + end) / 2 + "%",
    "--pc-hover": hover < 0 ? "-100%" : (axis.ratio(hover) + axis.ratio(hover + 1)) * 50 + "%",
  } as CSSProperties
  return (
    <div className="pc-body" style={tone(active)}>
      <div className="pc-stats">
        <span>
          <Layers3 />
          {label("visits", t, !!path)} <b>{total.visits.toLocaleString()}</b>
        </span>
        <span>
          {t("pcWords")} <b>{total.words.toLocaleString()}</b>
        </span>
        <span title={total.estimated ? t("tmEstimate") : t("eventDuration")}>
          <Clock3 />
          <b>
            {total.estimated && "≈ "}
            {clock}
          </b>
        </span>
        <span className="spacer" />
        <span>
          <i className="pc-key" />
          {t("pcLinked")}
        </span>
        <span>
          <i className="pc-key pc-beat" />
          {t("arcBeats")}
        </span>
      </div>
      <div
        className="pc-chart"
        style={rangeStyle}
        onPointerMove={(event) => {
          const strip = (event.target as Element).closest(".pc-strip")
          if (!strip || event.pointerType === "touch") return point(-1)
          const box = strip.getBoundingClientRect()
          point(axis.locate((event.clientX - box.left) / box.width))
        }}
        onPointerLeave={() => point(-1)}
        onPointerDown={() => point(-1)}
        onKeyDownCapture={() => point(-1)}
      >
        <div className="pc-axis">
          <span>{t("arcOne")}</span>
          <div className="pc-ticks">
            {hover >= 0 ? (
              <strong className="pc-hover ellipsis">
                {hover + 1} · {board.columns[sequence[hover]].scene.title}
              </strong>
            ) : (
              [0, 0.25, 0.5, 0.75, 1].map((q) => (
                <span key={q} style={{ left: q * 100 + "%" }}>
                  {axis.extent < (basis === "durationMs" ? 4000 : 8)
                    ? q * 100 + "%"
                    : basis === "durationMs"
                      ? shortTime(q * axis.extent)
                      : Math.round(q * axis.extent).toLocaleString()}
                </span>
              ))
            )}
          </div>
          <span>{t("qaCoverage")}</span>
        </div>
        <Windowed
          items={board.tracks}
          size={6}
          label={t("arcTitle")}
          cursor={{ index: active.index, select: (first) => choose(first.story.id) }}
        >
          {(track) => <Lane key={track.story.id} view={props} axis={axis} track={track} />}
        </Windowed>
      </div>
      <div className="pc-focus">
        <i className="pc-dot" />
        <strong className="ellipsis">{active.story.title}</strong>
        <span>
          {t("scenes")} <b>{summary.scenes}</b>
        </span>
        <span>
          {t("arcBeats")}{" "}
          <b>
            {summary.beats} / {active.story.beats.length}
          </b>
        </span>
        <span>
          {t("pcWords")} <b>{summary.words.toLocaleString()}</b>
        </span>
        <span>
          {summary.estimated && "≈ "}
          {measure("durationMs", summary.durationMs)}
        </span>
      </div>
      <div className="pc-detail">
        <section className="pc-gaps" aria-label={t("pcGaps")}>
          <div className="pc-row">
            <strong>
              {t("pcGaps")} · {gaps.length}
            </strong>
            <span className="spacer" />
            <small>{label(basis, t, !!path)}</small>
          </div>
          <div className="pc-gap-list" key={basis + ":" + active.index}>
            {!gaps.length && <p className="pc-none">{t("pcAll")}</p>}
            <Windowed items={gaps} size={8} label={t("pcGaps")}>
              {(gap) => {
                const current = at >= gap.start && at < gap.end
                const names =
                  board.columns[sequence[gap.start]].scene.title +
                  (gap.end - gap.start > 1 ? " → " + board.columns[sequence[gap.end - 1]].scene.title : "")
                return (
                  <Button
                    key={gap.start}
                    variant="ghost"
                    className="pc-gap"
                    aria-pressed={current}
                    onPress={() => go(gap.start)}
                  >
                    <span className="pc-gap-name">
                      <strong className="ellipsis" title={names}>
                        {names}
                      </strong>
                      <small>{t(gap.kind)}</small>
                    </span>
                    <span>
                      {gap.start + 1}
                      {gap.start + 1 !== gap.end && "–" + gap.end}
                    </span>
                    <b>{measure(basis, gap.value)}</b>
                  </Button>
                )
              }}
            </Windowed>
          </div>
        </section>
        <section className="pc-inspect" aria-label={t("scene")}>
          <div className="pc-row">
            <small>
              {t(path ? "cpStep" : "position")} {at + 1} / {sequence.length}
            </small>
            <span className="spacer" />
            <Icon label={t("cpBefore")} disabled={previous < 0} run={() => go(previous)}>
              <SkipBack />
            </Icon>
            <Icon label={t("previous")} disabled={at === 0} run={() => go(at - 1)}>
              <ChevronLeft />
            </Icon>
            <Icon label={t("next")} disabled={at + 1 === sequence.length} run={() => go(at + 1)}>
              <ChevronRight />
            </Icon>
            <Icon label={t("cpAfter")} disabled={next < 0} run={() => go(next)}>
              <SkipForward />
            </Icon>
          </div>
          <div className="pc-scene" key={at}>
            <div className="pc-name">
              <small>{sceneLabel(scene, hit)}</small>
              <strong>{scene.title}</strong>
              {scene.omitted && <small>{t("spOmitted")}</small>}
            </div>
            <div className="pc-meta">
              {stat.visits > 1 && (
                <span>
                  {t("cpStep")} {axis.occurrence[at]} / {stat.visits}
                </span>
              )}
              {!!column.location && (
                <span>
                  <MapPin size={12} />
                  {column.location}
                </span>
              )}
              <span>
                {stat.words} {t("words")}
              </span>
              <span>
                {stat.estimated && "≈ "}
                {measure("durationMs", stat.durationMs)}
              </span>
            </div>
            {scene.synopsis && <p>{scene.synopsis}</p>}
            <div className="pc-beats">
              {!!found?.beats.length && (
                <Windowed items={found.beats} size={8} label={t("arcBeats")}>
                  {({ beat, order }) => (
                    <Button variant="ghost" key={beat.id} onPress={() => props.beat(active, beat)}>
                      <StatusIcon status={beat.status} />
                      <small>{order}</small> {beat.title}
                      <PencilLine />
                    </Button>
                  )}
                </Windowed>
              )}
              {!found?.beats.length && <small>{t(found ? "pcDirect" : "pcNone")}</small>}
            </div>
            {!!others.length && (
              <div className="pc-also">
                <small>{t("arcTitle")}</small>
                <Windowed items={others} size={6} label={t("arcTitle")}>
                  {(track) => (
                    <Button
                      variant="ghost"
                      size="sm"
                      key={track.story.id}
                      onPress={() => choose(track.story.id)}
                    >
                      <i className="pc-dot" style={tone(track)} />
                      <span className="ellipsis">{track.story.title}</span>
                    </Button>
                  )}
                </Windowed>
              </div>
            )}
          </div>
          <div className="pc-actions">
            <Icon label={t("arcAssign")} run={() => props.assign(scene)}>
              <Link2 />
            </Icon>
            <Button size="sm" variant="secondary" onPress={() => props.beat(active, undefined, scene.id)}>
              <Plus />
              {t("pcAdd")}
            </Button>
            <span className="spacer" />
            <Button
              size="sm"
              variant="ghost"
              onPress={() =>
                path
                  ? props.write(report.stop ? throughVisit(path, sequence.length - 1) : path, at)
                  : props.open(scene.id)
              }
            >
              {t(path ? "rpEdit" : "cbOpen")}
              <ArrowUpRight />
            </Button>
          </div>
        </section>
      </div>
    </div>
  )
}

function Lane({ view, axis, track }: { view: ViewProps; axis: Axis; track: Track }) {
  const { board, at, active, choose, move, report, basis } = view
  const t = useT()
  const { sequence } = report
  const { bars, ticks } = useMemo(
    () => laneMarks(axis, sequence, trackCoverage(track, board.columns, sequence, view.path?.route.path)),
    [track, axis, sequence, board.columns, view.path],
  )
  const isActive = track === active
  const size = report.tracks[track.index]
  const fraction = axis.extent ? size[basis] / axis.extent : 0
  const coverage = axis.extent ? Math.round(fraction * 1000) / 10 + "%" : "—"
  const select = () => choose(track.story.id)
  return (
    <div
      className="pc-lane"
      data-active={isActive}
      style={tone(track)}
      onKeyDownCapture={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return
        const destination = (
          { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: sequence.length - 1 } as Record<
            string,
            number
          >
        )[e.key]
        if (typeof destination !== "number") return
        e.preventDefault()
        e.stopPropagation()
        select()
        move(Math.min(sequence.length - 1, Math.max(0, destination)))
      }}
    >
      <Button size="sm" className="pc-track" aria-pressed={isActive} variant="ghost" onPress={select}>
        <i className="pc-dot" />
        <span className="ellipsis" title={track.story.title}>
          {track.story.title}
        </span>
      </Button>
      <Button
        variant="ghost"
        className="pc-strip"
        aria-label={track.story.title + " · " + t("qaCoverage") + " · " + coverage}
        onPress={(e) => {
          select()
          if (e.pointerType === "mouse" || e.pointerType === "touch" || e.pointerType === "pen")
            move(axis.locate(e.x / Math.max(1, e.target.getBoundingClientRect().width)))
        }}
      >
        <span className="pc-window" />
        <svg aria-hidden="true" viewBox={"0 0 " + resolution + " 20"} preserveAspectRatio="none">
          <path d={bars} strokeWidth="10" />
          <path d={ticks} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="pc-hair" />
        <span className="pc-probe" />
      </Button>
      <span className="pc-percent" title={size.visits + " / " + report.total.visits}>
        {coverage}
      </span>
    </div>
  )
}

function SceneFinder({
  board,
  report,
  path,
  close,
  move,
}: Props & { report: Pacing; path: boolean; close: () => void; move: (i: number) => void }) {
  const t = useT()
  const [query, filter] = useState("")
  const results = useMemo(() => {
    const q = query.trim().toLocaleLowerCase()
    const seq: number[] = []
    for (const [at, n] of report.sequence.entries()) {
      const { search, scene } = board.columns[n]
      if (
        !q ||
        String(at + 1) === q ||
        search.includes(q) ||
        scene.productionNumber?.toLocaleLowerCase() === q
      )
        seq.push(at)
    }
    return seq
  }, [report, board, query])
  return (
    <Popup title={t("cpColumns")} close={close}>
      <Input
        aria-label={t("arcFind")}
        placeholder={t("arcFind")}
        value={query}
        autoFocus
        onChange={(e) => filter(e.target.value)}
      />
      <div className="pc-results" key={query}>
        {!results.length && <p>{t("noResults")}</p>}
        <Windowed items={results} size={10} label={t("cpColumns")}>
          {(i) => {
            const { scene, index } = board.columns[report.sequence[i]]
            return (
              <Button
                key={i}
                size="sm"
                variant="ghost"
                onPress={() => {
                  move(i)
                  close()
                }}
              >
                <small>
                  {t(path ? "cpStep" : "position")} {i + 1}
                </small>
                <span className="ellipsis">
                  {sceneLabel(scene, index)} · {scene.title}
                </span>
              </Button>
            )
          }}
        </Windowed>
      </div>
    </Popup>
  )
}
