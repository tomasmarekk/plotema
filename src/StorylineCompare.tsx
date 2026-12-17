import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { Button, Spinner, Tooltip } from "@heroui/react"
import {
  ArrowLeftRight,
  CornerDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Info,
  Link2,
  ListOrdered,
  ArrowRight,
  PencilLine,
  RefreshCw,
  Plus,
  X,
} from "lucide-react"
import { download } from "./api"
import { useT } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { number, sceneLabel, type Beat, type Project, type Scene } from "./model"
import { throughVisit, type ScriptPath } from "./scriptPathModel"
import { SourceMenu, SourceNotice, type StorylineSource } from "./StorylineSource"
import type { storylineBoard, Track } from "./storylineBoard"
import {
  applyLinks,
  compareStorylines,
  compareVisits,
  uniqueScenes,
  comparisonCsv,
  planLinks,
  type ComparisonRow,
  type LinkAction,
  type Pair,
  type Scope,
} from "./storylineComparison"
import { Icon, Menu, Picker, Popup, SelectionMark, StatusIcon } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import "./storylineCompare.css"

type Props = {
  project: Project
  source: StorylineSource
  write: (path: ScriptPath, at: number) => void
  board: ReturnType<typeof storylineBoard>
  active: Track
  choose: (id: string) => void
  change: (project: Project) => void
  open: (id: string, blockId?: string, choiceId?: string) => void
  assign: (scene: Scene) => void
  edit: (track: Track, beat?: Beat, sceneId?: string) => void
}
const pageSize = 40
const scopes: Scope[] = ["all", "both", "a", "b", "neither"]
const single: Scope[] = ["all", "a", "neither"]
const side = (i: number) => (i ? "B" : "A")
function Badge({ track, index }: { track: Track; index: number }) {
  return (
    <span className="scx-badge" style={{ "--track": track.story.color } as CSSProperties}>
      {side(index)}
    </span>
  )
}

function EditLinks({
  pair,
  rows,
  close,
  apply,
}: {
  pair: Pair
  rows: ComparisonRow[]
  close: () => void
  apply: (plan: ReturnType<typeof planLinks>) => void
}) {
  const t = useT()
  const [actions, set] = useState<LinkAction[]>(["keep", "keep"])
  const plan = useMemo(() => planLinks(rows, pair, actions), [rows, pair, actions])
  return (
    <Popup
      wide
      title={t("scxEdit")}
      close={close}
      disabled={!plan.length}
      button={t("locApply")}
      submit={() => apply(plan)}
    >
      <div className="scx-options">
        {pair.map((track, i) => (
          <div key={track.story.id}>
            <Badge track={track} index={i} />
            <Picker
              label={track.story.title}
              value={actions[i]}
              options={{ keep: t("cbKeep"), add: t("scxAdd"), remove: t("scxRemove") }}
              change={(value) => set(actions.map((action, j) => (i === j ? (value as LinkAction) : action)))}
            />
          </div>
        ))}
      </div>
      <small>{t("scxKeepBeat")}</small>
      {rows[0]?.visit && <small>{t("scxShared")}</small>}
      <div className="scx-summary" aria-live="polite">
        <span>
          {t(rows[0]?.visit ? "scenes" : "takeSelected")} <b>{rows.length}</b>
        </span>
        <span>
          {t("changes")} <b>{plan.length}</b>
        </span>
        <span>
          {t("csvUnchanged")} <b>{rows.length - plan.length}</b>
        </span>
      </div>
      {plan.length > 0 && (
        <div className="scx-preview" key={actions.join("-")}>
          <Windowed items={plan} label={t("changes")} size={25}>
            {({ scene, index, changes, total }) => (
              <div key={scene.id} className="scx-diff">
                <strong dir="auto">
                  {sceneLabel(scene, index)} · {scene.title}
                </strong>
                <div>
                  {changes.map(({ id, track, add, hasBeat, after }) => (
                    <span key={id}>
                      <Badge track={pair[track]!} index={track} />
                      <ArrowRight size={14} />
                      {add ? t("scxDirect") : hasBeat ? t("arcBeatLink") : t("worldUnlinked")}
                      {total !== undefined && (
                        <b>
                          {after} / {total}
                        </b>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </Windowed>
        </div>
      )}
    </Popup>
  )
}

function Evidence({
  row,
  track,
  index,
  edit,
}: {
  row: ComparisonRow
  track: Track
  index: number
  edit: Props["edit"]
}) {
  const t = useT()
  const cell = row.cells[index]
  const beats = cell?.beats ?? []
  const label = track.story.title + " · " + row.scene.title
  const first = beats[0]
  return (
    <div
      className="scx-evidence"
      data-present={!!cell}
      style={{ "--track": track.story.color } as CSSProperties}
    >
      <Badge index={index} track={track} />
      {!cell ? (
        <span className="scx-dash" aria-label={t("worldUnlinked")}>
          —
        </span>
      ) : (
        <>
          {cell.direct && (
            <span className="scx-direct" title={t("scxDirect")}>
              <Link2 size={14} aria-label={t("scxDirect")} />
              {!first && <span className="ellipsis">{t("scxDirect")}</span>}
            </span>
          )}
          {first &&
            (beats.length === 1 ? (
              <Button
                size="sm"
                variant="ghost"
                className="scx-beat"
                aria-label={t("arcEditBeat") + " · " + first.beat.title}
                onPress={() => edit(track, first.beat)}
              >
                <ListOrdered />
                <span className="ellipsis" dir="auto">
                  {first.beat.title}
                </span>
              </Button>
            ) : (
              <Menu
                style="scx-beat"
                label={t("arcBeats") + " · " + label}
                items={beats.map(({ beat, order }) => ({
                  id: beat.id,
                  label: number(order - 1) + " · " + beat.title,
                }))}
                select={(id) => edit(track, beats.find(({ beat }) => beat.id === id)?.beat)}
              >
                <ListOrdered />
                <span className="ellipsis" dir="auto">
                  {first.beat.title}
                </span>
                +{beats.length - 1}
                <ChevronDown />
              </Menu>
            ))}
        </>
      )}
      <Icon
        label={t("arcAddBeat") + " · " + label}
        className="scx-add"
        run={() => edit(track, undefined, row.scene.id)}
      >
        <Plus />
      </Icon>
    </div>
  )
}

export default function StorylineCompare({ active, board, choose, ...props }: Props) {
  const t = useT()
  const [second, select] = useState<string>()
  const b =
    second && second !== active.story.id && board.byId.has(second)
      ? board.byId.get(second)
      : board.tracks.find((track) => track !== active)
  const pair = useMemo<Pair>(() => (b ? [active, b] : [active]), [active, b])
  const options = useMemo(
    () =>
      board.tracks.map(({ story, index }) => ({
        id: story.id,
        label: story.title,
        detail: number(index) + " · " + t(story.status),
      })),
    [board, t],
  )
  const [query, search] = useState("")
  const [omitted, include] = useState(false)
  const [scope, filter] = useState<Scope>("all")
  const available = b ? scopes : single
  const current = available.includes(scope) ? scope : "all"
  const labels = {
    all: t("all"),
    both: t("scxBoth"),
    a: b ? t("scxA") : t("scxLinked"),
    b: t("scxB"),
    neither: b ? t("scxNeither") : t("worldUnlinked"),
  }
  const { path, report } = props.source
  const visits = useMemo(
    () => (path ? (report ? compareVisits(board.columns, pair, path, report.sequence) : []) : undefined),
    [board, pair, path, report],
  )
  const { rows, counts } = useMemo(
    () => compareStorylines(board.columns, pair, query, omitted, visits),
    [board, pair, query, omitted, visits],
  )
  const matches = useMemo(
    () => (current === "all" ? rows : rows.filter((row) => row.scope === current)),
    [rows, current],
  )
  function swap() {
    if (!b) return
    select(active.story.id)
    choose(b.story.id)
  }
  return (
    <section className="scx" data-single={!b} aria-label={t("compare")}>
      <div className="scx-pair">
        {pair.map((track, i) => (
          <div key={i} className="scx-picker">
            <Badge track={track} index={i} />
            <Lookup
              label={t(i ? "ptArcB" : "ptArcA")}
              selected={track.story.id}
              rows={options}
              choose={(id) => {
                if (id === pair[1 - i]?.story.id) swap()
                else if (i) select(id)
                else choose(id)
              }}
            />
          </div>
        ))}
        {b && (
          <Icon label={t("scxSwap")} run={swap}>
            <ArrowLeftRight />
          </Icon>
        )}
      </div>
      <div className="scx-controls">
        <div className="scx-filters">
          {available.map((id) => (
            <Button
              key={id}
              variant={id === current ? "tertiary" : "ghost"}
              aria-pressed={id === current}
              size="sm"
              onPress={() => filter(id)}
            >
              {labels[id]} <b>{counts[id]}</b>
            </Button>
          ))}
        </div>
        <div className="scx-tools">
          <WorldSearch label={t(path ? "scxRouteFind" : "scxFind")} value={query} update={search} />
          {!path && <SelectionMark label={t("cbOmitted")} checked={omitted} set={include} caption />}
          <Tooltip delay={250}>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label={t(path ? "rpTitle" : "scriptOrder")}
              className="tool"
            >
              <Info />
            </Button>
            <Tooltip.Content className="scx-hint">{t(path ? "scxRouteHint" : "scxHint")}</Tooltip.Content>
          </Tooltip>
        </div>
      </div>
      <Results {...props} pair={pair} rows={matches} />
    </section>
  )
}

function Results({
  project,
  source,
  write,
  pair,
  rows,
  change,
  open,
  edit,
  assign,
}: Omit<Props, "board" | "active" | "choose"> & { pair: Pair; rows: ComparisonRow[] }) {
  const t = useT()
  const pane = useRef<HTMLDivElement>(null)
  const shift = useRef(false)
  const [page, go] = useState(0)
  const [selected, set] = useState(new Set<string>())
  const [anchor, start] = useState<number>()
  const [preview, show] = useState(false)
  const [error, warn] = useState<unknown>()
  const [busy, wait] = useState(false)

  // Keep selections across pages, never across a different filter, pair, or draft.
  // A revision acknowledgement retains the same board and row references.
  const [previous, remember] = useState(rows)
  if (previous !== rows) {
    remember(rows)
    go(0)
    set(new Set())
    start(undefined)
    show(false)
  }
  useLayoutEffect(() => {
    if (pane.current) pane.current.scrollTop = 0
  }, [page, rows])
  const first = page * pageSize
  const end = Math.min(rows.length, first + pageSize)
  const { path, report } = source
  const loading = !!path && !report && !source.issue
  const scenes = useMemo(() => uniqueScenes(rows), [rows])
  const all = selected.size > 0 && selected.size === scenes.length
  const exportLabel = t(path ? "scxRouteCsv" : "scxExport")
  const pathToEdit = useMemo(
    () => (path && report?.stop ? throughVisit(path, report.sequence.length - 1) : path),
    [path, report],
  )
  function mark(index: number, on: boolean) {
    const next = new Set(selected)
    const from = shift.current && anchor !== undefined ? anchor : index
    for (let i = Math.min(index, from); i <= Math.max(index, from); i++) {
      const id = rows[i].scene.id
      if (on) next.add(id)
      else next.delete(id)
    }
    set(next)
    start(index)
    shift.current = false
  }
  function markAll(on: boolean) {
    set(new Set(on ? scenes.map(({ scene }) => scene.id) : []))
    start(undefined)
  }
  async function exportRows() {
    if (report?.stop || !rows.length) return
    wait(true)
    warn(undefined)
    try {
      await download(
        [project.title, t("arcTitle"), t("compare")].join(" - "),
        "csv",
        comparisonCsv(rows, pair, t, path),
      )
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <div className="scx-actions">
        {!!rows.length && !report?.stop && (
          <SelectionMark label={t("axAll")} checked={all} partial={!!selected.size && !all} set={markAll} />
        )}
        <SourceMenu source={source} />
        <Icon label={t("qaRefresh")} run={source.refresh}>
          <RefreshCw />
        </Icon>
        {selected.size ? (
          <>
            <span aria-live="polite">
              {t(path ? "cbSelection" : "takeSelected")} <b>{selected.size}</b>
            </span>
            <Icon label={t("lkReset")} run={() => markAll(false)}>
              <X />
            </Icon>
          </>
        ) : (
          <span className="scx-totals" aria-live="polite">
            {path && report && (
              <>
                {t("cpVisited")} <b>{rows.length}</b> ·{" "}
              </>
            )}
            {(!path || report) && (
              <>
                {t("scenes")} <b>{scenes.length}</b>
              </>
            )}
          </span>
        )}
        <Button
          size="sm"
          variant={selected.size ? "primary" : "tertiary"}
          isDisabled={!selected.size}
          onPress={() => show(true)}
        >
          <PencilLine />
          {t("scxEdit")}
        </Button>
        <span className="spacer" />
        {rows.length > pageSize && (
          <div className="scx-pages">
            <Icon label={t("readerPrevPage")} disabled={!page} run={() => go(page - 1)}>
              <ChevronLeft />
            </Icon>
            <span aria-live="polite">
              {first + 1}–{end} / {rows.length}
            </span>
            <Icon label={t("readerNextPage")} disabled={end === rows.length} run={() => go(page + 1)}>
              <ChevronRight />
            </Icon>
          </div>
        )}
        <Icon label={exportLabel} disabled={!rows.length || busy || !!report?.stop} run={exportRows}>
          <Download />
        </Icon>
      </div>
      <SourceNotice source={source} style="scx-warn" error={error} clear={() => warn(undefined)} />
      <div className="scx-list" data-path={!!path} ref={pane}>
        <div className="scx-grid scx-header">
          <span />
          <span>{path ? t("qaStep") + " · " + t("scene") : t("scene")}</span>
          {path && (
            <span>
              {t("objChoice")} <ArrowRight /> {t("target")}
            </span>
          )}
          {pair.map((track, i) => (
            <span key={track.story.id}>
              <Badge track={track} index={i} />
              <b className="ellipsis" dir="auto" title={track.story.title}>
                {track.story.title}
              </b>
            </span>
          ))}
        </div>
        {rows.slice(first, end).map((row, j) => {
          const { scene, index, location, visit } = row
          const step = visit ? t("qaStep") + " " + (visit.at + 1) + " · " : ""
          const label = step + sceneLabel(scene, index) + " · " + scene.title
          const checked = selected.has(scene.id)
          return (
            <div
              className="scx-grid scx-row"
              key={visit?.at ?? scene.id}
              data-selected={checked}
              onPointerDownCapture={(e) => {
                shift.current = e.shiftKey
              }}
              onKeyDownCapture={(e) => {
                shift.current = e.shiftKey
              }}
            >
              {report?.stop ? (
                <span />
              ) : (
                <SelectionMark
                  label={t("cbMarked") + " · " + label}
                  checked={checked}
                  set={(on) => mark(first + j, on)}
                />
              )}
              <Button
                size="sm"
                variant="ghost"
                className="scx-scene"
                aria-label={t(visit ? "rpEdit" : "open") + " · " + label}
                onPress={() => (visit && pathToEdit ? write(pathToEdit, visit.at) : open(scene.id))}
              >
                <span className="scx-number">{visit ? number(visit.at) : sceneLabel(scene, index)}</span>
                <StatusIcon status={scene.status} />
                <span
                  className="scx-title"
                  title={[scene.title, visit?.exit?.label, scene.synopsis, row.cast.join(", ")]
                    .filter(Boolean)
                    .join("\n")}
                >
                  <strong dir="auto" className="ellipsis">
                    {scene.title}
                  </strong>
                  <small dir="auto" className="ellipsis">
                    {[
                      scene.omitted ? t("spOmitted") : "",
                      ...(visit
                        ? [
                            t("scene") + " " + sceneLabel(scene, index),
                            visit.visits.total > 1
                              ? t("cpStep") + " " + visit.occurrence + " / " + visit.visits.total
                              : "",
                            visit.visits.total === 1 ? location : "",
                          ]
                        : [scene.section, location]),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
                <ArrowUpRight />
              </Button>
              {visit &&
                (visit.exit ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="scx-choice"
                    aria-label={t("editChoice") + " · " + step + (visit.exit.label || t("objChoice"))}
                    onPress={() => open(scene.id, undefined, visit.exit?.id)}
                  >
                    <span className="scx-title" title={[visit.exit.label, visit.destination].join(" → ")}>
                      <strong className="ellipsis" dir="auto">
                        {visit.exit.label || t("objChoice")}
                      </strong>
                      <small>
                        <CornerDownRight />
                        <span className="ellipsis" dir="auto">
                          {visit.destination}
                        </span>
                      </small>
                    </span>
                    <ArrowUpRight />
                  </Button>
                ) : (
                  <span className="scx-last">{t(report?.stop ? "qaStop" : "rpLast")}</span>
                ))}
              {pair.map((track, i) => (
                <Evidence key={track.story.id} track={track} index={i} row={row} edit={edit} />
              ))}
              <Icon label={t("arcAssign") + " · " + label} run={() => assign(scene)}>
                <PencilLine />
              </Icon>
            </div>
          )
        })}
        {loading ? (
          <Spinner aria-label={t("loading")} />
        ) : (
          !rows.length && !source.issue && <p>{t("noResults")}</p>
        )}
      </div>
      {preview && (
        <EditLinks
          pair={pair}
          rows={scenes.filter(({ scene }) => selected.has(scene.id))}
          close={() => show(false)}
          apply={(plan) => {
            change(applyLinks(project, plan))
            show(false)
          }}
        />
      )}
    </>
  )
}
