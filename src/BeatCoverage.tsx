import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Pagination, SearchField, Spinner, Table } from "@heroui/react"
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  CircleHelp,
  CircleMinus,
  Download,
  GitBranch,
  GitFork,
  Pencil,
  Play,
  RouteOff,
  Split,
  TriangleAlert,
} from "lucide-react"
import { call, download } from "./api"
import { failure, useT } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import type { Project } from "./model"
import type { ScriptPath } from "./scriptPathModel"
import { firstSplit, indexBeats, type Entry, type Index } from "./continuityModel"
import {
  coverageCsv,
  coverageRows,
  coverageView,
  endingColumns,
  labels,
  scriptRoute,
  type Examples,
  type Report,
  type Row,
  type Scope,
  type Status,
} from "./beatCoverageModel"
import "./beatCoverage.css"

type Props = {
  project: Project
  edit: (entry: Entry) => void
  go: (sceneId: string, blockId?: string, choiceId?: string) => void
  write: (path: ScriptPath, at: number) => void
  replay: (path: string[], name: string) => void
}
const symbols = {
  always: CheckCircle2,
  sometimes: GitFork,
  never: CircleMinus,
  noEnding: RouteOff,
  unknown: CircleHelp,
  unplaced: CircleDashed,
}
const statuses = Object.keys(labels) as Status[]
const pageSize = 40

type Request = { project: Project; endingIds: string[]; beatId?: string }
function useReport<T>(request: Request | undefined) {
  const [last, receive] = useState<{
    request: Request
    data?: T
    error?: unknown
  }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!request) return
    let live = true
    call<T>("beatCoverage", request)
      .then((data) => {
        if (live) receive({ request, data })
      })
      .catch((error) => {
        if (live) receive({ request, error })
      })
    return () => {
      live = false
    }
  }, [request, attempt])
  // Never show a previous cell's replay against a changed draft or new ending.
  return {
    ...(last?.request === request ? last : undefined),
    reload: () => {
      receive(undefined)
      retry((n) => n + 1)
    },
  }
}

function Progress({ error, reload }: { error?: unknown; reload: () => void }) {
  const t = useT()
  return error ? (
    <div className="btc-note" role="alert">
      {failure(t, error)}
      <Button size="sm" variant="secondary" onPress={reload}>
        {t("retry")}
      </Button>
    </div>
  ) : (
    <Spinner size="sm" aria-label={t("loading")} />
  )
}

function Badge({ status }: { status: Status }) {
  const t = useT()
  const Symbol = symbols[status]
  return (
    <span className="btc-status" data-status={status}>
      <Symbol aria-hidden />
      <span className="ellipsis">{t(labels[status])}</span>
    </span>
  )
}

type Detail = Props & { row: Row; scope: Scope; index: Index; status: Status }

function Routes({ data, row, scope, index, project, replay, write, go }: Detail & { data: Examples }) {
  const t = useT()
  const [omit, set] = useState(false)
  const { withBeat, withoutBeat } = data
  const both = !!withBeat && !!withoutBeat
  const without = !withBeat || (omit && !!withoutBeat)
  const path = without ? withoutBeat : withBeat
  const mode = t(without ? "btcMiss" : "btcHit")
  const name = [row.beat.title, scope.title, mode].join(" · ")
  const route = useMemo(
    () => path && scriptRoute(project, index, path, name, row.beat),
    [project, index, path, name, row.beat],
  )
  if (!route) return null
  const { steps, script } = route
  const split = withBeat && withoutBeat ? firstSplit(withBeat, withoutBeat) : undefined
  const fork = split === undefined ? -1 : split - 1
  const hit = steps.findIndex((s) => s.hit)
  const at = hit >= 0 ? hit : Math.max(0, fork)
  return (
    <div className="btc-routes">
      {both ? (
        <div className="btc-toggle" role="group" aria-label={t("relCompare")}>
          {[false, true].map((v) => (
            <Button
              key={String(v)}
              size="sm"
              variant={v === without ? "tertiary" : "ghost"}
              aria-pressed={v === without}
              onPress={() => set(v)}
            >
              {t(v ? "btcMiss" : "btcHit")}
            </Button>
          ))}
        </div>
      ) : (
        <strong>{mode}</strong>
      )}
      <div className="btc-actions">
        <Button size="sm" onPress={() => replay(script.route.path, name)}>
          <Play />
          {t("play")}
        </Button>
        <Button size="sm" variant="secondary" onPress={() => write(script, at)}>
          {t("rpEdit")}
          <ArrowUpRight />
        </Button>
      </div>
      <Windowed key={mode} label={mode} items={steps} initialIndex={Math.max(0, fork)} size={12}>
        {({ scene, choice, hit, label }, i) => (
          <div className="btc-step" key={i} data-hit={hit}>
            <span>{i + 1}</span>
            <div>
              <Button size="sm" variant="ghost" onPress={() => write(script, i)}>
                <span dir="auto">
                  {label} · {scene.title}
                </span>
                {hit && <CheckCircle2 aria-label={t("btcHit")} />}
              </Button>
              {i === fork && (
                <small>
                  <Split />
                  {t("qaChanged")}
                </small>
              )}
              {choice && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="btc-choice"
                  onPress={() => go(scene.id, undefined, choice.id)}
                >
                  <span dir="auto">{choice.label || t("continue")}</span>
                  <ArrowUpRight />
                </Button>
              )}
            </div>
          </div>
        )}
      </Windowed>
    </div>
  )
}

function DetailPanel(props: Detail) {
  const t = useT()
  const { project, row, scope, edit, go, status } = props
  const { beat, scene, story, label, caption } = row
  const request = useMemo(
    () => (scene ? { project, beatId: beat.id, endingIds: scope.id ? [scope.id] : [] } : undefined),
    [project, beat.id, scene, scope.id],
  )
  const { data, error, reload } = useReport<Examples>(request)
  const value = data?.status ?? status
  const anchor = beat.anchor
  return (
    <aside className="btc-detail" aria-label={t("relCompare")}>
      <div className="btc-heading">
        <span className="ellipsis" dir="auto">
          {story.title}
        </span>
        <Icon label={t("arcEditBeat")} run={() => edit(row)}>
          <Pencil />
        </Icon>
      </div>
      <h3 dir="auto">{beat.title}</h3>
      {scene && (
        <Button
          size="sm"
          variant="ghost"
          className="btc-open"
          aria-label={t("noteGo") + " · " + scene.title}
          onPress={() =>
            go(
              scene.id,
              anchor?.kind === "line" ? anchor.id : undefined,
              anchor?.kind === "choice" ? anchor.id : undefined,
            )
          }
        >
          <span dir="auto">
            {label} · {scene.title}
          </span>
          <ArrowUpRight />
        </Button>
      )}
      {caption && <small dir="auto">{caption}</small>}
      {beat.description && <p dir="auto">{beat.description}</p>}
      <div className="btc-result">
        <Badge status={value} />
        <span dir="auto">{scope.title}</span>
      </div>
      {!scene ? (
        <p>{t("btcPlace")}</p>
      ) : !data ? (
        <Progress error={error} reload={reload} />
      ) : (
        <>
          {value === "noEnding" && <p>{t(scope.id ? "btcNoRoute" : "btcNoFinish")}</p>}
          {!data.complete && <p>{t("btcPartial")}</p>}
          <Routes {...props} data={data} />
        </>
      )}
    </aside>
  )
}

type Cursor = { beatId: string; ending: string }

function Matrix({
  rows,
  columns,
  selected,
  pick,
}: {
  rows: Row[]
  columns: Scope[]
  selected: Cursor
  pick: (cursor: Cursor) => void
}) {
  const t = useT()
  const scroll = useRef<HTMLDivElement>(null)
  const selectedIndex = Math.max(
    0,
    rows.findIndex((r) => r.beat.id === selected.beatId),
  )
  const start = Math.floor(selectedIndex / pageSize) * pageSize
  const visible = rows.slice(start, start + pageSize)
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) return
    const reveal = () => {
      const picked = el.querySelector<HTMLElement>('.btc-cell[aria-pressed="true"]')
      if (!picked) return
      const rect = picked.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      const head = el.querySelector("thead")?.offsetHeight ?? 0
      const first = el.querySelector("th")
      const frozen =
        first && getComputedStyle(first).position === "sticky" && getComputedStyle(first).left === "0px"
          ? first.offsetWidth
          : 0
      if (rect.bottom > box.top + el.clientHeight || rect.top < box.top + head)
        el.scrollTop += rect.top - box.top - head - 1
      if (rect.right > box.left + el.clientWidth) el.scrollLeft += rect.right - box.left - el.clientWidth + 1
      if (rect.left < box.left + frozen) el.scrollLeft += rect.left - box.left - frozen - 1
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(el)
    return () => observer.disconnect()
  }, [selected.beatId, selected.ending, rows, start])
  const page = (at: number) => pick({ ...selected, beatId: rows[at].beat.id })
  return (
    <Table variant="secondary" className="btc-table">
      <Table.ScrollContainer ref={scroll}>
        <Table.Content aria-label={t("btcTitle")} style={{ minWidth: 245 + columns.length * 122 }}>
          <Table.Header>
            <Table.Column id="beat" isRowHeader>
              {t("arcBeats")}
            </Table.Column>
            {columns.map(({ title, id }) => (
              <Table.Column key={"scope-" + id} id={"scope-" + id} textValue={title}>
                <span dir="auto" title={title}>
                  {title}
                </span>
              </Table.Column>
            ))}
          </Table.Header>
          <Table.Body>
            {visible.map(({ beat, story, cells, label, scene }) => {
              const current = selected.beatId === beat.id
              return (
                <Table.Row key={beat.id} id={beat.id} textValue={beat.title} data-current={current}>
                  <Table.Cell>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="btc-name"
                      onPress={() => pick({ ...selected, beatId: beat.id })}
                    >
                      <i style={{ background: story.color }} />
                      <span>
                        <strong className="ellipsis" dir="auto">
                          {beat.title}
                        </strong>
                        <small className="ellipsis" dir="auto">
                          {story.title}
                          {scene && " · " + label + " " + scene.title}
                        </small>
                      </span>
                    </Button>
                  </Table.Cell>
                  {columns.map(({ title, id }, col) => (
                    <Table.Cell key={"scope-" + id}>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="btc-cell"
                        aria-label={[beat.title, title, t(labels[cells[col]])].join(" · ")}
                        aria-pressed={current && selected.ending === id}
                        onPress={() => pick({ ending: id, beatId: beat.id })}
                      >
                        <Badge status={cells[col]} />
                      </Button>
                    </Table.Cell>
                  ))}
                </Table.Row>
              )
            })}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
      <Table.Footer>
        <small>{t("btcHint")}</small>
        <Pagination size="sm" aria-label={t("arcBeats")}>
          <Pagination.Summary>
            {start + 1}–{start + visible.length} / {rows.length}
          </Pagination.Summary>
          {rows.length > pageSize && (
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  aria-label={t("back")}
                  isDisabled={!start}
                  onPress={() => page(start - pageSize)}
                >
                  <Pagination.PreviousIcon />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  aria-label={t("continue")}
                  isDisabled={start + pageSize >= rows.length}
                  onPress={() => page(start + pageSize)}
                >
                  <Pagination.NextIcon />
                </Pagination.Next>
              </Pagination.Item>
            </Pagination.Content>
          )}
        </Pagination>
      </Table.Footer>
    </Table>
  )
}

export default function BeatCoverage(props: Props) {
  const { project } = props
  const t = useT()
  const index = useMemo(() => indexBeats(project, t), [project, t])
  const [picks, setPicks] = useState<string[]>([])
  const endings = useMemo(() => project.scenes.filter((s) => !s.choices.length), [project])
  const choices = useMemo(() => endingColumns(endings, picks), [endings, picks])
  const columns = [
    { id: "", title: t("btcAll") },
    ...choices.map((s) => ({
      id: s.id,
      title: index.scenes.get(s.id)!.label + " · " + s.title,
    })),
  ]
  const request = useMemo(
    () => (index.entries.length ? { project, endingIds: choices.map((s) => s.id) } : undefined),
    [project, choices, index],
  )
  const { data, error, reload } = useReport<Report>(request)
  const [cursor, select] = useState<Cursor>()
  const [story, filterStory] = useState("")
  const [query, search] = useState("")
  const [status, filter] = useState<Status>()
  const [busy, wait] = useState(false)
  const [warning, warn] = useState<unknown>()
  const activeStory = (project.storylines ?? []).some((s) => s.id === story) ? story : ""
  const col = Math.max(
    0,
    columns.findIndex((s) => s.id === cursor?.ending),
  )
  const scope = columns[col]
  const rows = useMemo(
    () => (data ? coverageRows(index, data, query, activeStory) : []),
    [index, data, query, activeStory],
  )
  const { counts, matches } = useMemo(() => coverageView(rows, col, status), [rows, col, status])
  const row =
    matches.find((r) => r.beat.id === cursor?.beatId) ??
    matches.find((r) => r.cells[col] === "sometimes") ??
    matches[0]
  const panel = useRef<HTMLDivElement>(null)
  function pick(next: Cursor) {
    if (next.ending !== scope.id) filter(undefined)
    select(next)
    const el = panel.current
    if (el && el.scrollHeight > el.clientHeight + 1) el.scrollTop = el.scrollHeight
  }
  async function save() {
    warn(undefined)
    wait(true)
    try {
      await download(project.title + " - " + t("btcTitle"), "csv", coverageCsv(matches, columns, t))
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="btc" aria-label={t("btcTitle")}>
      <div className="btc-tools">
        <Lookup
          key={activeStory}
          label={t("arcOne")}
          selected={activeStory || "*"}
          rows={[
            { id: "*", label: t("ctAllStories") },
            ...(project.storylines ?? []).map((s) => ({
              id: s.id,
              label: s.title,
            })),
          ]}
          choose={(value) => filterStory(value === "*" ? "" : value)}
        />
        {endings.length > 2 &&
          choices.map((scene, i) => (
            <Lookup
              key={i + scene.id}
              label={t("ending") + " " + (i ? "B" : "A")}
              selected={scene.id}
              rows={endings
                .filter((s) => s !== choices[1 - i])
                .map((s) => ({
                  id: s.id,
                  label: index.scenes.get(s.id)!.label + " · " + s.title,
                }))}
              choose={(id) => {
                setPicks(choices.map((s, n) => (n === i ? id : s.id)))
                select({ ending: id, beatId: row?.beat.id ?? "" })
                filter(undefined)
              }}
            />
          ))}
        <span className="spacer" />
        <SearchField aria-label={t("peFind")} value={query} onChange={search}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input
              placeholder={t("peFind")}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.preventDefault()
              }}
            />
            <SearchField.ClearButton aria-label={t("clear")} />
          </SearchField.Group>
        </SearchField>
        <Icon label={t("arCsv")} disabled={busy || !matches.length} run={save}>
          <Download />
        </Icon>
      </div>
      {!!warning && (
        <div className="btc-note" role="alert">
          {failure(t, warning)}
        </div>
      )}
      {!index.entries.length ? (
        <p className="btc-empty">{t("btcEmpty")}</p>
      ) : !data ? (
        <Progress error={error} reload={reload} />
      ) : (
        <>
          <div className="btc-filters">
            <Menu
              label={t("btcScope")}
              items={columns.map((s) => ({ id: s.id || "*", label: s.title }))}
              select={(id) => {
                select({
                  ending: id === "*" ? "" : id,
                  beatId: row?.beat.id ?? "",
                })
                filter(undefined)
              }}
            >
              <GitBranch />
              <span className="ellipsis">{scope.title}</span>
              <ChevronDown />
            </Menu>
            <span className="divider" />
            <Button
              size="sm"
              variant={!status ? "tertiary" : "ghost"}
              aria-pressed={!status}
              onPress={() => filter(undefined)}
            >
              {t("all")} <small>{rows.length}</small>
            </Button>
            {statuses.map((v) =>
              !counts.has(v) && v !== status ? null : (
                <Button
                  size="sm"
                  key={v}
                  variant={v === status ? "tertiary" : "ghost"}
                  aria-pressed={v === status}
                  onPress={() => filter(status === v ? undefined : v)}
                >
                  <Badge status={v} />
                  <small>{counts.get(v) ?? 0}</small>
                </Button>
              ),
            )}
          </div>
          {!data.complete && (
            <div className="btc-note">
              <TriangleAlert />
              {t("btcPartial")}
            </div>
          )}
          {row ? (
            <div className="btc-main" ref={panel}>
              <Matrix
                rows={matches}
                columns={columns}
                selected={{ beatId: row.beat.id, ending: scope.id }}
                pick={pick}
              />
              <DetailPanel
                key={JSON.stringify([row.beat.id, scope.id])}
                {...props}
                row={row}
                index={index}
                scope={scope}
                status={row.cells[col]}
              />
            </div>
          ) : (
            <p className="btc-empty">{t("noResults")}</p>
          )}
        </>
      )}
    </section>
  )
}
