import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  ArrowDownRight,
  Check,
  ChevronLeft,
  ChevronRight,
  GitCompareArrows,
  GitFork,
  Flag,
  LockKeyhole,
  Pencil,
  Play,
  TriangleAlert,
  ListFilter,
  MapPin,
  ArrowUpLeft,
} from "lucide-react"
import type { Failure } from "./api"
import { useStoryPage } from "./useStoryPage"
import { usePathCatalog } from "./usePathCatalog"
import { failure, useT, type Translate } from "./i18n"
import { number, sceneLabel, type Project } from "./model"
import type { PathReport, ScriptPath } from "./scriptPathModel"
import {
  compareArrivals,
  compareVisits,
  type Arrival,
  type Paths,
  type Positions,
  type Row,
  type Group,
} from "./pathComparison"
import { customStart, testIndex, versionOf, type StoryTest, type TestIndex } from "./storyTests"
import { stopLabel } from "./ScriptPath"
import { Icon } from "./ui"
import { WorldSearch } from "./WorldLinks"
import { PathContinuity } from "./PathContinuity"
import type { VisitState, VisitScope } from "./pathContinuityModel"
import { Windowed } from "./Windowed"
import "./pathComparison.css"

type Side = 0 | 1
type Props = {
  project: Project
  paths: Paths
  paged?: { tests: [StoryTest, StoryTest]; denied: () => void; refresh: () => void }
  names?: [string, string]
  startAt?: Positions
  rule?: string
  close: () => void
  play: (side: Side, at: number) => void
  write: (side: Side, at: number, block?: string) => void
}
type Report = Omit<PathReport, "menu"> & { menu: Arrival | null; continuity?: VisitState }
type SavedProps = Pick<Props, "close" | "play" | "write"> & NonNullable<Props["paged"]> & {
  id: string
  revision: number
}

export function ScriptComparePaths({ id, revision, tests, close, denied, refresh, ...actions }: SavedProps) {
  const { project, status } = usePathCatalog(id, revision, "comparison", denied, close, refresh)
  return project ? (
    <ComparePaths project={project} paths={tests} paged={{ tests, denied, refresh }} close={close} {...actions} />
  ) : status
}

const sides = [0, 1] as const
const letters = ["A", "B"]
const replace = (at: Positions, side: Side, n: number): Positions => (side === 0 ? [n, at[1]] : [at[0], n])
function hasContinuity(p: Project) {
  return !!(p.characterArcs?.length || p.facts?.length || p.relationships?.length || p.worldTracks?.length)
}

function useArrival(project: Project, path: ScriptPath, at: number, side: Side, tests?: [StoryTest, StoryTest]) {
  const request = useMemo(
    () =>
      tests
        ? { id: project.id, revision: project.revision, tests: tests.map(versionOf), side, visit: at }
        : {
            project,
            route: path.route,
            scenes: path.scenes,
            visit: at,
            details: true,
            continuity: hasContinuity(project),
          },
    [project, path, at, side, tests],
  )
  const { data, error, reload } = useStoryPage<Report>(request, tests ? "scriptComparePaths" : "scriptPath")
  return { report: data, error, retry: reload }
}
type MapProps = {
  index: TestIndex
  paths: Paths
  map: ReturnType<typeof compareVisits>
  at: Positions
  select: (next: Positions) => void
}

function choiceName(path: ScriptPath, at: number, index: TestIndex, t: Translate) {
  const id = path.route.path[at]
  if (!id) return t("rpLast")
  const item = index.choices.get(id)
  return item ? item.choice.label || t("continue") : t("qaMissing")
}

function Rail({ index, paths, map, at, select }: MapProps) {
  const t = useT()
  const [side, pick] = useState<Side | undefined>(map.shared.length ? undefined : 0)
  const [query, filter] = useState("")
  const q = query.trim().toLocaleLowerCase()
  const items = useMemo(() => {
    const list =
      side === undefined
        ? map.shared
        : paths[side].scenes.map((id, i) => ({ id, at: replace(at, side, i), visits: undefined }))
    if (!q) return list
    const matches = (value?: string) => value?.toLocaleLowerCase().includes(q)
    return list.filter((item) => {
      const lookup = index.scenes.get(item.id)
      if (
        lookup &&
        (matches(lookup.scene.title) ||
          matches(lookup.scene.heading) ||
          matches(sceneLabel(lookup.scene, lookup.index)))
      )
        return true
      if (side !== undefined)
        return matches(number(item.at[side])) || matches(choiceName(paths[side], item.at[side], index, t))
      return false
    })
  }, [index, map, paths, q, side, at, t])
  const active = items.findIndex((v) =>
    side === undefined ? paths.every((p, i) => p.scenes[at[i]] === v.id) : v.at[side] === at[side],
  )
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const parent = scroll.current
    const match = parent?.querySelector<HTMLElement>("[aria-pressed=true]")
    if (!parent || !match) return
    const bounds = parent.getBoundingClientRect(),
      box = match.getBoundingClientRect()
    if (box.top < bounds.top || box.bottom > bounds.bottom)
      parent.scrollTop += box.top - bounds.top - (bounds.height - box.height) / 2
  }, [side, active, q])
  return (
    <aside className="pd-rail">
      <div className="pd-tabs">
        {([undefined, 0, 1] as const).map((s) => {
          const title = s === undefined ? t("relMapShared") : letters[s] + " · " + t("vpRoute")
          return (
            <Button
              key={s ?? "shared"}
              aria-label={title}
              aria-pressed={side === s}
              size="sm"
              variant="ghost"
              onPress={() => {
                pick(s)
                filter("")
              }}
            >
              {s === undefined ? t("relMapShared") : letters[s]}
            </Button>
          )
        })}
      </div>
      <WorldSearch label={side === undefined ? t("pdSearch") : t("rpFind")} value={query} update={filter} />
      <div className="pd-shortcuts">
        <Button
          size="sm"
          variant="ghost"
          isDisabled={map.fork < 0}
          onPress={() => select([map.fork, map.fork])}
        >
          <GitFork />
          {t("pdFork")}
        </Button>
        <Button size="sm" variant="ghost" onPress={() => select(map.last)}>
          <Flag />
          {t("pdLast")}
        </Button>
      </div>
      <div className="pd-visits" ref={scroll}>
        {!items.length && <p className="rp-empty">{t("noResults")}</p>}
        <Windowed
          items={items}
          size={16}
          label={t("vpRoute")}
          key={String(side) + "/" + q + "/" + Math.floor(active / 16)}
          initialIndex={active}
        >
          {(item, n) => {
            const scene = index.scenes.get(item.id)?.scene
            const title = scene?.title ?? t("qaMoved")
            const pos = item.at
            const caption =
              side === undefined
                ? sides
                    .map(
                      (i) =>
                        letters[i] +
                        " · " +
                        number(pos[i]) +
                        (item.visits![i].length > 1 ? " (×" + item.visits![i].length + ")" : ""),
                    )
                    .join("　")
                : choiceName(paths[side], pos[side], index, t)
            return (
              <Button
                key={n}
                className="pd-visit"
                size="sm"
                variant="ghost"
                aria-pressed={n === active}
                aria-label={
                  side === undefined ? title : letters[side] + " · " + number(pos[side]) + " · " + title
                }
                onPress={() => select(pos)}
              >
                <strong className="ellipsis" dir="auto">
                  {side !== undefined && <span>{number(pos[side])}　</span>}
                  {title}
                </strong>
                <small className="ellipsis" dir="auto">
                  {caption}
                </small>
              </Button>
            )
          }}
        </Windowed>
      </div>
    </aside>
  )
}

const sections: Group[] = ["choices", "variables", "flags", "objJournal", "hcPrior"]
function Differences({
  only,
  toggle,
  query,
  filter,
  rows,
  paths,
  at,
  select,
  index,
}: {
  only: boolean
  toggle: (value: boolean) => void
  query: string
  filter: (value: string) => void
  rows: Row[]
  paths: Paths
  at: Positions
  select: (next: Positions) => void
  index: TestIndex
}) {
  const t = useT()
  const q = query.trim().toLocaleLowerCase()
  const shown = useMemo(() => {
    const groups = new Map<Group, Row[]>()
    for (const row of rows) {
      if (only && !row.different) continue
      if (
        q &&
        ![row.name, row.extra, ...row.cells.flatMap((c) => [c?.text, c?.hint])].some((s) =>
          s?.toLocaleLowerCase().includes(q),
        )
      )
        continue
      if (!groups.has(row.group)) groups.set(row.group, [])
      groups.get(row.group)!.push(row)
    }
    return groups
  }, [rows, q, only])
  return (
    <>
      <div className="pd-filters">
        <WorldSearch label={t("pdFilter")} value={query} update={filter} />
        <Button
          size="sm"
          variant={only ? "secondary" : "ghost"}
          aria-pressed={only}
          aria-label={t("cxDifferences")}
          onPress={() => toggle(!only)}
        >
          {only ? <Check /> : <ListFilter />}
          {t("cxDifferences")}
          <b>{rows.filter((v) => v.different).length}</b>
        </Button>
      </div>
      <div className="pd-results" key={at.join("/") + "/" + q + "/" + only}>
        {!shown.size && (
          <div className="pd-empty">
            <p>{t(q || !only ? "noResults" : "qaNoTest")}</p>
            {only && rows.length > 0 && (
              <Button size="sm" variant="secondary" onPress={() => toggle(false)}>
                {t("pdAll")}
              </Button>
            )}
          </div>
        )}
        {sections.map((group) => {
          const items = shown.get(group)
          if (!items) return null
          return (
            <section key={group} aria-label={t(group)} className="pd-section">
              <h3>
                {t(group)}
                <span>{items.length}</span>
              </h3>
              <Windowed items={items} label={t(group)} size={12}>
                {(row) => (
                  <div key={row.id} className="pd-row" data-different={row.different}>
                    <div className="pd-term">
                      <strong dir="auto">{row.name}</strong>
                      {row.extra && (
                        <small dir="auto">
                          {group === "choices" && <ArrowRight />}
                          {row.extra}
                        </small>
                      )}
                    </div>
                    {sides.map((i) => {
                      const item = row.cells[i]
                      const from = item?.from
                      const title =
                        from !== undefined
                          ? group === "objJournal"
                            ? index.scenes.get(paths[i].scenes[from])?.scene.title
                            : choiceName(paths[i], from, index, t)
                          : undefined
                      const origin =
                        group === "objJournal"
                          ? t("objStepReached")
                          : group === "hcPrior"
                            ? t("hcTaken")
                            : t("caVia")
                      return (
                        <div key={i} className="pd-cell" data-side={letters[i]} data-mark={item?.mark}>
                          <div className="pd-value">
                            <span className="pd-letter">{letters[i]}</span>
                            {item?.mark === "locked" ? (
                              <LockKeyhole />
                            ) : item?.mark === "picked" ? (
                              <Check />
                            ) : null}
                            <span dir="auto">{item?.text ?? "—"}</span>
                          </div>
                          {item?.hint && <small dir="auto">{item.hint}</small>}
                          {from !== undefined ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="pd-source"
                              aria-label={[letters[i], row.name, origin, number(from), title].join(" · ")}
                              isDisabled={at[i] === from}
                              onPress={() => select(replace(at, i, from))}
                            >
                              <ArrowUpLeft />
                              {number(from)}
                              <span dir="auto">{title}</span>
                            </Button>
                          ) : (
                            (group === "flags" || group === "variables") && <small>{t("wctInitial")}</small>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </Windowed>
            </section>
          )
        })}
      </div>
    </>
  )
}

export default function ComparePaths({ project, paths, paged, names, startAt, rule, play, write, close }: Props) {
  const t = useT()
  const [only, toggle] = useState(true)
  const [review, showReview] = useState(!!startAt)
  const [scope, choose] = useState<VisitScope>("cxDifferences")
  const [search, update] = useState(rule ?? "")
  const [query, filter] = useState("")
  const [a, b] = paths
  const pair = useMemo<Paths>(() => [a, b], [a, b])
  const map = useMemo(() => compareVisits(pair), [pair])
  const [moves, move] = useState<Positions[]>([startAt ?? map.start])
  const at = moves[moves.length - 1]
  const select = (next: Positions) => {
    if (!at.every((n, i) => next[i] === n)) move((prev) => [...prev.slice(-99), next])
  }
  const index = useMemo(() => testIndex(project, t("continue")), [project, t])
  const left = useArrival(project, a, at[0], 0, paged?.tests),
    right = useArrival(project, b, at[1], 1, paged?.tests)
  const checks = [left, right]
  const failed = (code: string) => !!paged && checks.some((s) => (s.error as Failure)?.code === code)
  const denied = failed("forbidden")
  const reject = useEffectEvent(() => paged?.denied())
  useEffect(() => {
    if (denied) reject()
  }, [denied])
  const stale = failed("conflict")
  const x = left.report,
    y = right.report
  const rows = useMemo(
    () =>
      x?.menu && y?.menu && x.menu.visit === at[0] && y.menu.visit === at[1]
        ? compareArrivals(pair, [x.menu, y.menu], index, t, [x.through, y.through])
        : undefined,
    [pair, at, x, y, index, t],
  )
  return (
    <Modal.Backdrop
      isOpen
      isDismissable
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="rp-shell">
        <Modal.Dialog className="rp-dialog pd-dialog" aria-label={t("relCompare")}>
          <Modal.CloseTrigger aria-label={t("close")} />
          <Modal.Header>
            <Icon
              label={t("navBack")}
              disabled={moves.length === 1}
              run={() => move((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev))}
            >
              <ArrowLeft />
            </Icon>
            <GitCompareArrows />
            <Modal.Heading>{t("relCompare")}</Modal.Heading>
            <span className="rp-name ellipsis">
              {t("wrCurrent")} · {t("revision")} {project.revision}
            </span>
          </Modal.Header>
          <Modal.Body>
            <Rail paths={pair} at={at} index={index} map={map} select={select} />
            <div className="pd-main">
              <div className="pd-heads">
                {sides.map((i) => {
                  const pos = at[i],
                    path = pair[i]
                  const scene = index.scenes.get(path.scenes[pos])
                  const state = checks[i],
                    report = state.report
                  const reachable = !!report && pos <= report.through
                  const name = names?.[i] ?? path.name
                  const who = letters[i] + " · "
                  return (
                    <section className="pd-side" key={i} aria-label={who + name}>
                      <div className="pd-heading">
                        <b>{letters[i]}</b>
                        <strong className="ellipsis" dir="auto" title={name}>
                          {name}
                        </strong>
                        {customStart(path) && <MapPin aria-label={t("qaManual")} />}
                        <Icon label={who + t("rpPlay")} disabled={!reachable || stale} run={() => play(i, pos)}>
                          <Play />
                        </Icon>
                        <Icon label={who + t("rpEdit")} disabled={!scene || stale || (!!paged && !report)} run={() => write(i, pos)}>
                          <Pencil />
                        </Icon>
                      </div>
                      <div className="pd-controls">
                        <Icon
                          label={who + t("pdPrev")}
                          disabled={!pos}
                          run={() => select(replace(at, i, pos - 1))}
                        >
                          <ChevronLeft />
                        </Icon>
                        <span>
                          {t("cpStep")} {pos + 1} / {path.scenes.length}
                        </span>
                        <Icon
                          label={who + t("pdNext")}
                          disabled={pos === map.last[i]}
                          run={() => select(replace(at, i, pos + 1))}
                        >
                          <ChevronRight />
                        </Icon>
                      </div>
                      <h2 dir="auto">{scene?.scene.title ?? t("qaMoved")}</h2>
                      <p dir="auto">
                        <ArrowDownRight />
                        {choiceName(path, pos, index, t)}
                      </p>
                      {state.error && !stale ? (
                        <div className="pd-alert" role="alert">
                          {failure(t, state.error)}
                          <Button variant="secondary" size="sm" onPress={state.retry}>
                            {t("retry")}
                          </Button>
                        </div>
                      ) : report?.stop ? (
                        <div className="pd-alert" role="alert">
                          <TriangleAlert />
                          {stopLabel(report.stop, t)}{" "}
                          {report.through >= 0 && " · " + t("cpStep") + " " + number(report.through)}
                          {report.through >= 0 && pos !== report.through && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onPress={() => select(replace(at, i, report.through))}
                            >
                              {t("qaStop")}
                            </Button>
                          )}
                        </div>
                      ) : null}
                    </section>
                  )
                })}
              </div>
              {hasContinuity(project) && (
                <div className="pd-switch">
                  <Button
                    size="sm"
                    aria-pressed={!review}
                    variant={!review ? "secondary" : "ghost"}
                    onPress={() => showReview(false)}
                  >
                    {t("pvValues")}
                  </Button>
                  <Button
                    size="sm"
                    aria-pressed={review}
                    variant={review ? "secondary" : "ghost"}
                    onPress={() => showReview(true)}
                  >
                    {t("continuity")}
                  </Button>
                </div>
              )}
              {stale && paged ? (
                <div className="pd-alert" role="alert">
                  {t("qsStale")}
                  <Button variant="secondary" size="sm" onPress={paged.refresh}>
                    {t("qaAll")}
                  </Button>
                </div>
              ) : rows ? (
                review && x?.continuity && y?.continuity ? (
                  <PathContinuity
                    {...{ project, index, scope, choose, search, update, write, at }}
                    snapshots={[x.continuity, y.continuity]}
                    paths={pair}
                    jump={(side, step) => select(replace(at, side, step))}
                  />
                ) : (
                  <Differences {...{ index, rows, paths: pair, select, at, only, toggle, query, filter }} />
                )
              ) : checks.some((s) => s.error) ||
                checks.some((s, i) => s.report && s.report.through < at[i]) ? (
                <p className="pd-empty">{t("rpBeyond")}</p>
              ) : (
                <Spinner aria-label={t("loading")} />
              )}
            </div>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
