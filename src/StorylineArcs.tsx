import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { Button, Checkbox, Label, Pagination, SearchField, Spinner, Table } from "@heroui/react"
import {
  ArrowUpRight,
  ChartSpline,
  ChevronDown,
  Columns3,
  Download,
  Filter,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  TriangleAlert,
  Undo2,
} from "lucide-react"
import { download } from "./api"
import { ArcEditor, type ArcDraft } from "./ArcEditor"
import { Portrait } from "./CastPortrait"
import { deleteArc, level, sceneName, updateArc } from "./characterArc"
import { useT } from "./i18n"
import { sceneLabel, type ArcPoint, type Beat, type CharacterArc, type Project, type Scene } from "./model"
import { throughVisit, type ScriptPath } from "./scriptPathModel"
import { SourceMenu, SourceNotice, type StorylineSource } from "./StorylineSource"
import {
  arcGrid,
  arcGridCsv,
  arcScopes,
  filterArcGrid,
  maxArcColumns,
  storyArcs,
  type ArcGrid,
  type ArcRow,
  type ArcScope,
} from "./storylineArcGrid"
import type { storylineBoard, Track } from "./storylineBoard"
import { Icon, Menu, Popup, StatusIcon } from "./ui"
import { Windowed } from "./Windowed"
import "./character-arcs.css"
import "./storylineArcs.css"

type Props = {
  project: Project
  board: ReturnType<typeof storylineBoard>
  source: StorylineSource
  active: Track
  current: string
  choose: (id: string) => void
  change: (project: Project) => void
  assign: (scene: Scene) => void
  beat: (track: Track, value?: Beat, sceneId?: string) => void
  write: (path: ScriptPath, at: number, person?: string) => void
  go: (id: string, blockId?: string, choiceId?: string) => void
}
type Lane = ArcGrid["lanes"][number]
type Cursor = { step: number; arcId?: string }
const pageSize = 40
const tint = (value: string) => ({ "--sag-color": value }) as CSSProperties

function Search({ label, value, set }: { label: string; value: string; set: (v: string) => void }) {
  const t = useT()
  return (
    <SearchField aria-label={label} value={value} onChange={set}>
      <SearchField.Group>
        <SearchField.SearchIcon />
        <SearchField.Input
          placeholder={label}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault()
          }}
        />
        <SearchField.ClearButton aria-label={t("clear")} />
      </SearchField.Group>
    </SearchField>
  )
}

function Columns({
  project,
  active,
  shown,
  close,
  apply,
}: Pick<Props, "project" | "active"> & {
  shown: CharacterArc[]
  close: () => void
  apply: (ids?: string[]) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [ids, set] = useState(() => shown.map((a) => a.id))
  const options = useMemo(() => {
    const cast = new Map(project.characters.map((c) => [c.id, c.name]))
    const stories = new Map(project.storylines?.map((s) => [s.id, s.title]))
    return (project.characterArcs ?? [])
      .map((arc) => ({ arc, name: cast.get(arc.characterId), story: stories.get(arc.storylineId ?? "") }))
      .sort(
        (a, b) =>
          Number(b.arc.storylineId === active.story.id) - Number(a.arc.storylineId === active.story.id),
      )
  }, [project, active])
  const term = query.trim().toLocaleLowerCase()
  const matches = term
    ? options.filter(({ arc, name, story }) =>
        [name, arc.title, story, arc.id].join("\n").toLocaleLowerCase().includes(term),
      )
    : options
  return (
    <Popup
      title={t("caOther")}
      close={close}
      submit={() => apply(ids)}
      button={t("sagShow")}
      disabled={!ids.length}
      leading={
        <Button type="button" size="sm" variant="ghost" onPress={() => apply()}>
          {t("sagLinked")}
        </Button>
      }
    >
      <div className="sag-options">
        <p>{t("sagHint")}</p>
        <Search label={t("caSearch")} value={query} set={search} />
        <div className="row spread">
          <strong>
            {t("caTitle")} · {ids.length} / {maxArcColumns}
          </strong>
          <Button type="button" variant="ghost" size="sm" isDisabled={!ids.length} onPress={() => set([])}>
            {t("clear")}
          </Button>
        </div>
        <Windowed items={matches} size={7} key={term} label={t("caTitle")}>
          {({ arc, name, story }) => {
            const checked = ids.includes(arc.id)
            return (
              <Checkbox
                key={arc.id}
                isSelected={checked}
                isDisabled={!checked && ids.length === maxArcColumns}
                onChange={(on) => set(on ? [...ids, arc.id] : ids.filter((id) => id !== arc.id))}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label>
                    <strong>
                      {name} · {arc.title}
                    </strong>
                    <small>{story || t("worldUnlinked")}</small>
                  </Label>
                </Checkbox.Content>
              </Checkbox>
            )
          }}
        </Windowed>
        {!matches.length && <span>{t("noResults")}</span>}
      </div>
    </Popup>
  )
}

function Details({
  row,
  lane,
  previous,
  inspect,
  edit,
  open,
  active,
  beat,
  assign,
}: Pick<Props, "active" | "beat" | "assign"> & {
  row: ArcRow
  lane?: Lane
  previous?: ArcRow
  inspect: (position: Cursor) => void
  edit: (d: ArcDraft) => void
  open: () => void
}) {
  const t = useT()
  const turn = lane?.trace.rows[row.step]
  const { scene, link, visit } = row
  const change = () => {
    if (lane && turn)
      edit({ kind: "point", arc: lane.arc, point: turn.point, sceneId: scene.id, before: turn.before })
  }
  const point = turn?.point
  return (
    <aside className="sag-inspector" key={row.step + ":" + (lane?.arc.id ?? "")}>
      <div className="sag-section">
        <div className="sag-head">
          <StatusIcon status={scene.status} />
          <strong>{sceneName(scene, row.index)}</strong>
          <Icon label={t(visit ? "rpEdit" : "cbOpen")} run={open}>
            <ArrowUpRight />
          </Icon>
        </div>
        {visit && (
          <small>
            {t("qaStep")} {row.step} · {t("cpStep")} {visit.occurrence} / {visit.visits.total}
          </small>
        )}
        {scene.synopsis && <p dir="auto">{scene.synopsis}</p>}
        {visit?.exit && (
          <small>
            {visit.exit.label || t("continue")} → {visit.destination}
          </small>
        )}
      </div>
      {lane && turn && (
        <div className="sag-section" style={tint(lane.person.color)}>
          <div className="sag-head">
            <ChartSpline />
            <strong>
              {lane.person.name} · {lane.arc.title}
            </strong>
            <Icon
              label={t("caEdit")}
              run={() => edit({ kind: "arc", arc: lane.arc, character: lane.person.id })}
            >
              <Pencil />
            </Icon>
          </div>
          {lane.arc.description && <p dir="auto">{lane.arc.description}</p>}
          <div className="sag-levels">
            <div>
              <small>{t("caArrival")}</small>
              <b>{level(turn.before)}</b>
            </div>
            {point?.expected !== undefined && (
              <div data-warning={turn.mismatch}>
                <small>{t("caExpected")}</small>
                <b>{level(point.expected)}</b>
              </div>
            )}
            <div>
              <small>{t("caAfter")}</small>
              <b>{level(turn.after)}</b>
            </div>
          </div>
          {previous ? (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => inspect({ step: previous.step, arcId: lane.arc.id })}
            >
              <Undo2 />
              <span>
                {t("caVia")} · {previous.visit ? t("qaStep") + " " + previous.step + " · " : ""}
                {previous.scene.title}
              </span>
            </Button>
          ) : (
            <small>
              {t("caStart")} · {level(lane.arc.initial)}
            </small>
          )}
          {point && (
            <>
              <strong dir="auto">{point.title}</strong>
              {(
                [
                  ["caWhy", point.motivation],
                  ["caDoes", point.action],
                  ["caResult", point.outcome],
                ] as const
              ).map(
                ([key, text]) =>
                  text && (
                    <div key={key}>
                      <small>{t(key)}</small>
                      <p dir="auto">{text}</p>
                    </div>
                  ),
              )}
            </>
          )}
          <Button variant="secondary" size="sm" onPress={change}>
            {point ? <Pencil /> : <Plus />}
            {t(point ? "relEditTurn" : "relAddTurn")}
          </Button>
          {visit && visit.visits.total > 1 && <small>{t("caRevisit")}</small>}
        </div>
      )}
      <div className="sag-section">
        <div className="sag-head">
          <strong>
            {active.story.title} · {t("arcBeats")} {link?.beats.length ?? 0}
          </strong>
          <Icon label={t("arcAssign")} run={() => assign(scene)}>
            <Link2 />
          </Icon>
        </div>
        <small>{t(link?.direct ? "scxDirect" : link ? "arcBeatLink" : "worldUnlinked")}</small>
        {link && (
          <Windowed items={link.beats} size={4} label={t("arcBeats")}>
            {({ beat: b }) => (
              <Button key={b.id} variant="ghost" size="sm" onPress={() => beat(active, b)}>
                <StatusIcon status={b.status} />
                <span dir="auto">{b.title}</span>
                <Pencil />
              </Button>
            )}
          </Windowed>
        )}
        <Button size="sm" variant="secondary" onPress={() => beat(active, undefined, scene.id)}>
          <Plus />
          {t("pcAdd")}
        </Button>
      </div>
    </aside>
  )
}
function Sheet({
  active,
  grid,
  selected,
  rows,
  cursor,
  select,
  assets,
  path,
}: {
  active: Track
  grid: ArcGrid
  selected: ArcRow
  rows: ArcRow[]
  cursor?: Lane
  select: (position: Cursor) => void
  assets: Map<string, import("./model").Asset>
  path: boolean
}) {
  const t = useT()
  const scroll = useRef<HTMLDivElement>(null)
  const start = Math.floor(rows.indexOf(selected) / pageSize) * pageSize
  const visible = rows.slice(start, start + pageSize)
  const { lanes } = grid
  useLayoutEffect(() => {
    const box = scroll.current
    if (!box) return
    const reveal = () => {
      const cell = box.querySelector<HTMLElement>('[data-picked="true"]')
      if (!cell) return
      const slot = cell.getBoundingClientRect()
      const bounds = box.getBoundingClientRect()
      const header = box.querySelector("thead")?.getBoundingClientRect().height ?? 0
      let top = box.scrollTop,
        left = box.scrollLeft
      if (slot.top < bounds.top + header) top += slot.top - bounds.top - header
      else if (slot.bottom > bounds.top + box.clientHeight) top += slot.bottom - bounds.top - box.clientHeight
      const pinned = box.querySelector("thead th")?.getBoundingClientRect().width ?? 0
      if (slot.left < bounds.left + pinned) left += slot.left - bounds.left - pinned
      else if (slot.right > bounds.left + box.clientWidth) left += slot.right - bounds.left - box.clientWidth
      box.scrollTo({ left, top, behavior: "instant" })
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(box)
    return () => observer.disconnect()
  }, [selected, start, cursor])
  return (
    <Table variant="secondary" className="sag-table">
      <Table.ScrollContainer ref={scroll}>
        <Table.Content
          aria-label={t("caTitle")}
          style={{ minWidth: "calc(var(--sag-first) + " + (lanes.length + 1) + " * var(--sag-column))" }}
        >
          <Table.Header>
            <Table.Column isRowHeader id="scene">
              {t("scene")}
            </Table.Column>
            <Table.Column id="story">
              <div className="sag-head">
                <i className="arc-dot" />
                <span className="ellipsis">{active.story.title}</span>
              </div>
            </Table.Column>
            {lanes.map(({ arc, person }) => (
              <Table.Column key={arc.id} id={"arc:" + arc.id} textValue={person.name + " · " + arc.title}>
                <div className="sag-head" title={person.name + " · " + arc.title}>
                  <Portrait character={person} assets={assets} />
                  <span className="sag-label">
                    <strong className="ellipsis">{person.name}</strong>
                    <small className="ellipsis">{arc.title}</small>
                  </span>
                  {arc.storylineId === active.story.id && <Link2 aria-label={t("scxLinked")} />}
                </div>
              </Table.Column>
            ))}
          </Table.Header>
          <Table.Body>
            {visible.map((row) => {
              const { scene, step, link, visit } = row
              const beats = link?.beats ?? []
              const here = selected === row
              const name = sceneName(scene, row.index) + (visit ? " · " + t("qaStep") + " " + step : "")
              return (
                <Table.Row key={step} id={step} data-here={here} textValue={scene.title}>
                  <Table.Cell>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={name}
                      onPress={() => select({ step, arcId: cursor?.arc.id })}
                    >
                      <span className="sag-num">{sceneLabel(scene, row.index)}</span>
                      <span className="sag-label" title={name}>
                        <strong className="ellipsis" dir="auto">
                          {scene.title}
                        </strong>
                        <small className="ellipsis">
                          {visit
                            ? t("qaStep") +
                              " " +
                              step +
                              (visit.exit ? " · " + (visit.exit.label || t("continue")) : "")
                            : scene.section || scene.heading || t(scene.status)}
                        </small>
                      </span>
                    </Button>
                  </Table.Cell>
                  <Table.Cell data-picked={here && !cursor}>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t("arcBeats") + " · " + name}
                      onPress={() => select({ step, arcId: "" })}
                    >
                      {link?.direct && <Link2 />}
                      {beats.length > 0 ? (
                        <span className="sag-label" title={beats[0].beat.title}>
                          <strong className="ellipsis">{beats[0].beat.title}</strong>
                          <small className="ellipsis">
                            {t("arcBeats")} · {beats.length}
                          </small>
                        </span>
                      ) : (
                        <small>{link ? t("scxDirect") : "—"}</small>
                      )}
                    </Button>
                  </Table.Cell>
                  {lanes.map(({ arc, person }, i) => {
                    const v = row.turns[i],
                      picked = here && cursor?.arc === arc
                    const label = [
                      person.name,
                      arc.title,
                      name,
                      v.point?.title || t("caCarry"),
                      level(v.before) + " → " + level(v.after),
                      v.mismatch ? t("caMismatch") : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")
                    return (
                      <Table.Cell key={arc.id} data-picked={picked} data-warning={v.mismatch}>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={label}
                          aria-pressed={picked}
                          onPress={() => select({ step, arcId: arc.id })}
                          style={tint(person.color)}
                        >
                          <span className="sag-label" title={label}>
                            <span className="sag-score">
                              {v.mismatch && <TriangleAlert />}
                              <strong>
                                {level(v.before)}
                                {v.point && " → " + level(v.after)}
                              </strong>
                              {v.mismatch ? (
                                <small className="ellipsis">
                                  {t("qaExpected")} {level(v.point!.expected!)}
                                </small>
                              ) : (
                                <i
                                  aria-hidden
                                  style={{ "--sag-value": (v.after + 5) * 10 + "%" } as CSSProperties}
                                />
                              )}
                            </span>
                            <small className="ellipsis">{v.point?.title || t("caCarry")}</small>
                          </span>
                        </Button>
                      </Table.Cell>
                    )
                  })}
                </Table.Row>
              )
            })}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
      <Table.Footer>
        <small className="ellipsis">{path ? t("cpVisited") : t("caCaution")}</small>
        <Pagination size="sm" aria-label={t(path ? "cpVisited" : "scenes")}>
          <Pagination.Summary>
            {start + 1}–{start + visible.length} / {rows.length}
          </Pagination.Summary>
          <Pagination.Content>
            <Pagination.Item>
              <Pagination.Previous
                isDisabled={!start}
                aria-label={t("back")}
                onPress={() => select({ step: rows[start - pageSize].step, arcId: cursor?.arc.id })}
              >
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            <Pagination.Item>
              <Pagination.Next
                isDisabled={start + pageSize >= rows.length}
                aria-label={t("continue")}
                onPress={() => select({ step: rows[start + pageSize].step, arcId: cursor?.arc.id })}
              >
                <Pagination.NextIcon />
              </Pagination.Next>
            </Pagination.Item>
          </Pagination.Content>
        </Pagination>
      </Table.Footer>
    </Table>
  )
}
export default function StorylineArcs(props: Props) {
  const { source, project, board, current, change, active, choose, go, write } = props
  const t = useT()
  const [query, search] = useState("")
  const [scope, filter] = useState<ArcScope>("all")
  const [ids, pick] = useState<string[]>()
  const [selecting, columns] = useState(false)
  const [position, select] = useState<Cursor>()
  const [editing, edit] = useState<ArcDraft>()
  const [error, warn] = useState<unknown>()
  const [busy, wait] = useState(false)
  const { path, report } = source
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const arcs = useMemo(() => storyArcs(project, active.story.id, ids), [project.characterArcs, active, ids])
  const grid = useMemo(
    () =>
      path && !report
        ? undefined
        : arcGrid(
            project,
            board.columns,
            active,
            arcs,
            path && report ? { source: path, sequence: report.sequence } : undefined,
          ),
    [board, active, arcs, path, report],
  )
  const data = useMemo(() => grid && filterArcGrid(grid, query, scope), [grid, query, scope])
  const step = position?.step ?? source.at ?? grid?.entries.findIndex((r) => r.scene.id === current)
  const row = data?.rows.find((r) => r.step === step) ?? data?.rows[0]
  const lane =
    row &&
    grid &&
    (position?.arcId === ""
      ? undefined
      : (grid.lanes.find((l) => l.arc.id === position?.arcId) ??
        grid.lanes[row.turns.findIndex((v) => v.mismatch)] ??
        grid.lanes[0]))
  const previous = row && lane ? grid?.entries[lane.previous[row.step]] : undefined
  const close = () => edit(undefined)
  function inspect(cursor?: Cursor) {
    search("")
    filter("all")
    select(cursor)
  }
  function save(arc: CharacterArc, point?: ArcPoint) {
    const target = point?.sceneId
    const at = target && target !== row?.scene.id ? grid?.entries.find((r) => r.scene.id === target) : row
    if (!arcs.some((a) => a.id === arc.id))
      pick([...arcs.slice(0, maxArcColumns - 1).map((a) => a.id), arc.id])
    if (at) select({ step: at.step, arcId: arc.id })
    change(updateArc(project, arc, point))
    close()
  }
  function open() {
    if (!row) return
    if (path && report)
      write(report.stop ? throughVisit(path, report.sequence.length - 1) : path, row.step, lane?.person.id)
    else go(row.scene.id)
  }
  async function exportRows() {
    if (busy || report?.stop || !grid || !data?.rows.length) return
    wait(true)
    warn(undefined)
    try {
      await download(
        [project.title, active.story.title, t("caTitle")].join(" - "),
        "csv",
        arcGridCsv(active, grid, data.rows, path?.name ?? t("scriptOrder"), t),
      )
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  const linked = project.characterArcs?.filter((a) => a.storylineId === active.story.id).length ?? 0
  return (
    <section className="sag" aria-label={t("caTitle")}>
      <div className="sag-tools">
        <Menu
          label={t("arcOne")}
          style="sag-story"
          items={board.tracks.map(({ story }) => ({
            id: story.id,
            label: story.title,
            icon: <i className="arc-dot" style={{ "--arc": story.color } as CSSProperties} />,
          }))}
          select={choose}
        >
          <i className="arc-dot" />
          <strong className="ellipsis">{active.story.title}</strong>
          <ChevronDown />
        </Menu>
        <SourceMenu source={source} reset={() => inspect()} />
        <Icon label={t("qaRefresh")} run={source.refresh}>
          <RefreshCw />
        </Icon>
        <span className="spacer" />
        <Button
          size="sm"
          variant="secondary"
          className="sag-columns"
          isDisabled={!project.characterArcs?.length}
          onPress={() => columns(true)}
        >
          <Columns3 />
          {t("caOther")} · {arcs.length}
          {!ids && linked > maxArcColumns && " / " + linked}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="sag-new"
          aria-label={t("caNew")}
          isDisabled={!project.characters.length}
          onPress={() =>
            edit({
              kind: "arc",
              character: lane?.person.id ?? project.characters[0].id,
              storylineId: active.story.id,
            })
          }
        >
          <Plus />
          <span>{t("caNew")}</span>
        </Button>
        <Icon
          label={t("arCsv")}
          disabled={!data?.rows.length || busy || !!report?.stop}
          run={() => void exportRows()}
        >
          <Download />
        </Icon>
      </div>
      <div className="sag-filter">
        <Search label={t("sagFind")} value={query} set={search} />
        <Menu
          style="sag-scope"
          label={t("filter")}
          items={arcScopes.map((id) => ({ id, label: t(id) + " · " + (data?.counts[id] ?? 0) }))}
          select={(value) => filter(value as ArcScope)}
        >
          <Filter />
          <span className="ellipsis">
            {t(scope)} · {data?.counts[scope] ?? 0}
          </span>
          <ChevronDown />
        </Menu>
        {(query || scope !== "all") && (
          <Button size="sm" variant="ghost" onPress={() => inspect(position)}>
            {t("clear")}
          </Button>
        )}
        <span className="spacer" />
        {!!data?.counts.caMismatch && (
          <Button
            className="sag-warning"
            size="sm"
            variant="ghost"
            aria-pressed={scope === "caMismatch"}
            onPress={() => {
              filter(scope === "caMismatch" ? "all" : "caMismatch")
              select(undefined)
            }}
          >
            <TriangleAlert />
            {t("caMismatch")} · {data.counts.caMismatch}
          </Button>
        )}
      </div>
      <SourceNotice source={source} error={error} clear={() => warn(undefined)} style="sag-alert" />
      {!arcs.length && (
        <div className="sag-alert">{t(!project.characters.length ? "sagCast" : "sagEmpty")}</div>
      )}
      {grid && data ? (
        row ? (
          <div className="sag-main">
            <Sheet
              active={active}
              grid={grid}
              selected={row}
              rows={data.rows}
              cursor={lane}
              select={select}
              assets={assets}
              path={!!path}
            />
            <Details
              {...props}
              edit={edit}
              row={row}
              lane={lane}
              previous={previous}
              inspect={inspect}
              open={open}
            />
          </div>
        ) : (
          <p className="sag-empty">{t("noResults")}</p>
        )
      ) : (
        !source.issue && <Spinner size="sm" aria-label={t("loading")} />
      )}
      {selecting && (
        <Columns
          project={project}
          active={active}
          shown={arcs}
          close={() => columns(false)}
          apply={(value) => {
            pick(value)
            columns(false)
            inspect()
          }}
        />
      )}
      {editing && (
        <ArcEditor
          project={project}
          edit={editing}
          rows={lane?.trace.rows ?? []}
          save={save}
          remove={(arc, point) => {
            change(deleteArc(project, arc, point))
            close()
          }}
          close={close}
        />
      )}
    </section>
  )
}
