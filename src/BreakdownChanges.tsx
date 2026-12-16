import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Download,
  GitCompare,
  ListFilter,
  RotateCw,
  Search,
  Tags,
  TriangleAlert,
  X,
} from "lucide-react"
import { call, download } from "./api"
import { failure, useT } from "./i18n"
import { Icon, Picker, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { Lookup } from "./KnowledgeEditor"
import { operations, type Revision } from "./historyModel"
import { useDates } from "./RevisionParts"
import { stateLabels } from "./breakdownIndex"
import { ElementStatus, Category, type Actions } from "./BreakdownSheet"
import {
  compareUses,
  filterChanges,
  indexChanges,
  initial,
  kinds,
  placeLabel,
  reasons,
  startingPair,
  type ComparedRow,
  type Part,
  type Report,
  type Use,
} from "./breakdownDelta"
import "./breakdownChanges.css"

type Pair = { fromRevision: number; toRevision: number }
type Tools = Pick<Actions, "project" | "inspect" | "sheet" | "go" | "index">
type Props = { actions: Tools }

function Waiting({ error, retry }: { error?: unknown; retry: () => void }) {
  const t = useT()
  return (
    <div className="bd-empty" role={error ? "alert" : "status"}>
      {error ? (
        <>
          <p>{failure(t, error)}</p>
          <Button variant="secondary" onPress={retry}>
            {t("retry")}
          </Button>
        </>
      ) : (
        <Spinner aria-label={t("compare")} />
      )}
    </div>
  )
}
export function BreakdownChanges({ actions }: Props) {
  const { id, revision } = actions.project
  const t = useT()
  const [attempt, refresh] = useState(0)
  const [history, setHistory] = useState<Revision[]>()
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    if (revision < 2) return
    let active = true
    call<Revision[]>("history", { id }).then(
      (rows) => {
        if (active) setHistory(rows.filter((r) => r.revision <= revision))
      },
      (e) => {
        if (active) fail(e)
      },
    )
    return () => {
      active = false
    }
  }, [attempt, id, revision])
  if (revision < 2 || (history && history.length < 2))
    return (
      <div className="bd-empty">
        <GitCompare />
        <h2>{t("bcWait")}</h2>
        <p>{t("bcStart")}</p>
      </div>
    )
  if (!history)
    return (
      <Waiting
        error={error}
        retry={() => {
          fail(undefined)
          refresh((n) => n + 1)
        }}
      />
    )
  return <Versions actions={actions} history={history} />
}
function Versions({ actions, history }: Props & { history: Revision[] }) {
  const t = useT(),
    { full } = useDates()
  const [pair, pick] = useState(() => startingPair(history))
  const { fromRevision, toRevision } = pair
  const options = useMemo(
    () =>
      history.map((row) => ({
        id: String(row.revision),
        label: "#" + row.revision + " · " + (row.checkpoint?.name ?? full(row.updatedAt)),
        detail: row.checkpoint ? full(row.updatedAt) : t(operations[row.operation]),
      })),
    [history, full, t],
  )
  const from = useMemo(() => options.filter((row) => Number(row.id) < toRevision), [options, toRevision])
  const to = useMemo(() => options.slice(0, -1), [options])
  return (
    <section className="bc" aria-label={t("bcTitle")}>
      <div className="bc-versions">
        <div className="bc-head">
          <GitCompare />
          <div>
            <h2>{t("bcTitle")}</h2>
            <small>{t("bcSaved")}</small>
          </div>
        </div>
        <Lookup
          label={t("bcFrom")}
          rows={from}
          selected={String(fromRevision)}
          choose={(id) => pick({ fromRevision: Number(id), toRevision })}
        />
        <ArrowRight className="bc-arrow" />
        <Lookup
          label={t("bcTo")}
          rows={to}
          selected={String(toRevision)}
          choose={(id) => {
            const next = Number(id)
            pick(next <= fromRevision ? startingPair(history, next) : { fromRevision, toRevision: next })
          }}
        />
      </div>
      <LoadChanges key={fromRevision + "-" + toRevision} actions={actions} pair={pair} />
    </section>
  )
}
function LoadChanges({ actions, pair }: Props & { pair: Pair }) {
  const [report, show] = useState<Report>()
  const [error, fail] = useState<unknown>()
  const [attempt, refresh] = useState(0)
  const t = useT()
  const { id } = actions.project
  useEffect(() => {
    let active = true
    call<Report>("breakdownChanges", { id, ...pair }).then(
      (data) => {
        if (active) show(data)
      },
      (e) => {
        if (active) fail(e)
      },
    )
    return () => {
      active = false
    }
  }, [id, pair, attempt])
  if (!report)
    return (
      <Waiting
        error={error}
        retry={() => {
          fail(undefined)
          refresh((n) => n + 1)
        }}
      />
    )
  if (!report.rows.length)
    return (
      <div className="bd-empty">
        <CheckCheck />
        <h2>{t("bcNone")}</h2>
        <p>{t("bcScope")}</p>
      </div>
    )
  return <Results actions={actions} pair={pair} report={report} />
}

function Results({ report, actions, pair }: Props & { report: Report; pair: Pair }) {
  const t = useT()
  const { rows, categories, owners } = useMemo(() => indexChanges(report, t), [report, t])
  const [filters, set] = useState(initial)
  const [marked, mark] = useState<Set<number>>(() => new Set())
  const [selected, pick] = useState<number>()
  const [exporting, save] = useState(false)
  const [expanded, expand] = useState(false)
  const { visible, counts } = useMemo(() => filterChanges(rows, filters, t), [rows, filters, t])
  const active = visible.findIndex((row) => row.index === selected)
  const current = visible[Math.max(0, active)]
  const [detail, focus] = useState(false)
  const work = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = work.current
    if (!box || selected === undefined) return
    const list = box.querySelector<HTMLElement>(".bc-line[data-active=true]")
    const inspector = box.querySelector<HTMLElement>(".bc-detail")
    if (inspector) inspector.scrollTop = 0
    if (list?.clientWidth) list.scrollIntoView({ block: "nearest" })
    else if (detail) inspector?.scrollIntoView({ block: "start" })
  }, [selected, detail])
  const kindsById = { all: "all", ...kinds, review: "bdNeeds" } as const
  const open = (row: ComparedRow) => {
    pick(row.index)
    focus(true)
  }
  const change = (options: Partial<typeof initial>) => {
    set({ ...filters, ...options })
    mark(new Set())
    pick(undefined)
    focus(false)
  }
  const all = marked.size === visible.length
  const label = (row: ComparedRow) => placeLabel(row.display.scene) + " · " + row.display.item.name
  return (
    <>
      <div className="bc-filters" data-open={expanded}>
        <WorldSearch label={t("bcFind")} value={filters.query} update={(query) => change({ query })} />
        <Button
          className="bc-expand tool"
          isIconOnly
          size="sm"
          aria-label={t(expanded ? "findHide" : "findMore")}
          aria-expanded={expanded}
          variant={expanded || filters.category || filters.owner ? "secondary" : "ghost"}
          onPress={() => expand(!expanded)}
        >
          <ListFilter />
        </Button>
        <div className="bc-facets">
          <Lookup
            label={t("beCategory")}
            rows={[{ id: "*", label: t("bdAllCats") }, ...categories]}
            selected={filters.category || "*"}
            choose={(id) => change({ category: id === "*" ? "" : id })}
          />
          <Lookup
            label={t("beOwner")}
            rows={[{ id: "*", label: t("bcOwners") }, ...owners]}
            selected={filters.owner || "*"}
            choose={(id) => change({ owner: id === "*" ? "" : id })}
          />
          <Icon
            label={t("ctClear")}
            disabled={!filters.query && !filters.owner && !filters.category && filters.kind === "all"}
            run={() => change(initial)}
          >
            <RotateCw />
          </Icon>
        </div>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t("bcExport") + " · " + (marked.size || visible.length)}
          isDisabled={!visible.length}
          onPress={() => save(true)}
        >
          <Download />
          <span className="bc-export-label">{t("bcExport")} ·</span> {marked.size || visible.length}
        </Button>
      </div>
      <div className="bc-kinds">
        {(Object.keys(kindsById) as (keyof typeof kindsById)[]).map((id) => (
          <Button
            key={id}
            size="sm"
            variant="ghost"
            data-kind={id}
            aria-pressed={id === filters.kind}
            onPress={() => change({ kind: id })}
          >
            {id === "review" ? <TriangleAlert /> : id !== "all" && <i />}
            {t(kindsById[id])}
            <b>{counts[id]}</b>
          </Button>
        ))}
      </div>
      {current ? (
        <div className="bc-work" data-detail={detail} ref={work}>
          <div className="bc-list">
            <div className="bc-selection">
              <SelectionMark
                checked={all}
                partial={!!marked.size && !all}
                label={t("bdSelectAll")}
                set={(value) => mark(new Set(value ? visible.map((r) => r.index) : []))}
              />
              {marked.size ? (
                <>
                  <span>
                    {t("bdCount")} · {marked.size}
                  </span>
                  <Icon label={t("bdSelectNone")} run={() => mark(new Set())}>
                    <X />
                  </Icon>
                </>
              ) : (
                <span>
                  {t("bdTagsTitle")} · {visible.length}
                </span>
              )}
            </div>
            <div className="bc-items" key={JSON.stringify(filters)}>
              <Windowed
                label={t("bcTitle")}
                items={visible}
                size={24}
                cursor={{
                  index: Math.max(0, active),
                  select: (row) => pick(row.index),
                }}
              >
                {(row) => (
                  <div key={row.index} className="bc-line" data-active={current === row} data-kind={row.kind}>
                    <SelectionMark
                      label={label(row)}
                      checked={marked.has(row.index)}
                      set={(value) => {
                        const next = new Set(marked)
                        if (value) next.add(row.index)
                        else next.delete(row.index)
                        mark(next)
                      }}
                    />
                    <Button
                      className="bc-open"
                      variant="ghost"
                      aria-label={label(row) + " · " + t(kinds[row.kind])}
                      aria-pressed={row === current}
                      onPress={() => open(row)}
                    >
                      <span className="bc-top">
                        <strong className="ellipsis" dir="auto">
                          {row.display.item.name}
                        </strong>
                        <span className="bc-qty">
                          {row.before?.peak ?? "–"} <ArrowRight /> {row.after?.peak ?? "–"}
                        </span>
                      </span>
                      <span className="ellipsis" dir="auto">
                        {placeLabel(row.display.scene)} · {row.display.scene.title}
                      </span>
                      <span className="bc-caption">
                        <span className="bc-kind">
                          <i />
                          {t(kinds[row.kind])}
                        </span>
                        <span className="ellipsis">{row.fields.map((f) => t(reasons[f])).join(" · ")}</span>
                        {!!row.after?.review && (
                          <TriangleAlert aria-label={t("bdNeeds")} className="bc-warn" />
                        )}
                      </span>
                    </Button>
                  </div>
                )}
              </Windowed>
            </div>
          </div>
          <Inspector
            row={current}
            actions={actions}
            pair={pair}
            back={() => focus(false)}
            position={Math.max(0, active)}
            count={visible.length}
            move={(index) => open(visible[index])}
          />
        </div>
      ) : (
        <div className="bd-empty">
          <Search />
          <h2>{t("noResults")}</h2>
          <Button variant="secondary" size="sm" onPress={() => change(initial)}>
            {t("ctClear")}
          </Button>
        </div>
      )}
      {exporting && (
        <ReportDialog
          actions={actions}
          pair={pair}
          rows={visible.filter((r) => !marked.size || marked.has(r.index))}
          close={() => save(false)}
        />
      )}
    </>
  )
}

function Inspector({
  row,
  actions,
  pair,
  back,
  position,
  count,
  move,
}: Props & {
  row: ComparedRow
  pair: Pair
  back: () => void
  position: number
  count: number
  move: (index: number) => void
}) {
  const t = useT()
  const uses = useMemo(() => compareUses(row), [row])
  const current = pair.toRevision === actions.project.revision
  const passages = useMemo(
    () =>
      new Map(
        (actions.index.byScene.get(row.sceneId) ?? [])
          .filter((r) => r.item.id === row.elementId && r.line)
          .map((r) => [r.tag.id, r]),
      ),
    [actions.index, row.sceneId, row.elementId],
  )
  const scene = current && actions.project.scenes.find((s) => s.id === row.sceneId)
  const item = current && actions.project.elements?.some((e) => e.id === row.elementId)
  return (
    <aside className="bc-detail" data-kind={row.kind}>
      <div className="bc-linehead">
        <Button size="sm" className="bc-back" variant="secondary" onPress={back}>
          {t("back")}
        </Button>
        <span className="bc-kind">
          <i />
          {t(kinds[row.kind])}
        </span>
        <div className="bc-step">
          <Icon label={t("rsPrevious")} disabled={position === 0} run={() => move(position - 1)}>
            <ChevronLeft />
          </Icon>
          <small>
            {position + 1} / {count}
          </small>
          <Icon label={t("rsNext")} disabled={position + 1 >= count} run={() => move(position + 1)}>
            <ChevronRight />
          </Icon>
        </div>
        <span className="spacer" />
        {item && (
          <Button variant="ghost" size="sm" onPress={() => actions.inspect(row.elementId)}>
            <Tags />
            {t("beElement")}
            <ArrowUpRight />
          </Button>
        )}
        {scene && (
          <Button size="sm" variant="secondary" onPress={() => actions.sheet(row.sceneId)}>
            <BookOpen />
            {t("bdViewTag")}
          </Button>
        )}
      </div>
      <h2 dir="auto">{row.display.item.name}</h2>
      <p className="bc-fields">{row.fields.map((f) => t(reasons[f])).join(" · ")}</p>
      <div className="bc-side-by-side">
        <Side part={row.before} row={row} revision={pair.fromRevision} previous />
        <Side part={row.after} row={row} revision={pair.toRevision} />
      </div>
      <div className="bc-uses">
        <h3>
          {t("bdUses")} · {uses.length}
        </h3>
        <div className="bc-tag-line bc-key">
          <span>#{pair.fromRevision}</span>
          <span>#{pair.toRevision}</span>
        </div>
        <Windowed key={row.index} label={t("bdUses")} items={uses} size={16}>
          {({ id, before, after }) => {
            const source = current && after && passages.get(id)
            return (
              <div className="bc-tag-line" key={id}>
                <Usage tag={before} />
                <Usage
                  tag={after}
                  jump={
                    source
                      ? () => {
                          const { tag, check } = source
                          const start = check.start
                          actions.go(
                            row.sceneId,
                            tag.anchor.blockId,
                            start,
                            start === undefined ? undefined : start + (tag.anchor.quote?.length ?? 0),
                          )
                        }
                      : undefined
                  }
                />
              </div>
            )
          }}
        </Windowed>
        <p>{t("bdPeakHelp")}</p>
      </div>
    </aside>
  )
}
function Usage({ tag, jump }: { tag?: Use; jump?: () => void }) {
  const t = useT()
  if (!tag) return <span>—</span>
  const issue = !["exact", "scene"].includes(tag.state)
  return (
    <div className={issue ? "bc-warn" : ""}>
      {issue && <TriangleAlert />}
      {tag.paragraph && <span>¶{tag.paragraph}</span>}
      <span>{t(stateLabels[tag.state])}</span>
      <b>× {tag.quantity}</b>
      {jump && (
        <Icon label={t("bdShow")} run={jump}>
          <ArrowUpRight />
        </Icon>
      )}
    </div>
  )
}

function Side({
  part,
  revision,
  previous,
  row,
}: {
  part?: Part
  revision: number
  previous?: boolean
  row: ComparedRow
}) {
  const t = useT()
  const fields = row.fields
  const { scene, item } = part ?? row.display
  const location = [scene.location, scene.floor].filter(Boolean).join(" · ")
  return (
    <section className="bc-side" data-current={!previous}>
      <div className="bc-version">
        <span>{t(previous ? "spBefore" : "spAfter")}</span>
        <b>#{revision}</b>
      </div>
      {!part ? (
        <div className="bc-absent">{t("bcAbsent")}</div>
      ) : (
        <>
          <div className="bc-card">
            <h3 data-changed={fields.includes("name")} dir="auto">
              {item.name}
            </h3>
            <div data-changed={fields.includes("category")}>
              <Category item={item} />
            </div>
            <p className="bc-peak" data-changed={row.before?.peak !== row.after?.peak}>
              <span>{t("bdPeak")}</span>
              <b>{part.peak}</b>
            </p>
            <p data-changed={fields.includes("owner")}>
              <small>{t("beOwner")}</small> <bdi>{item.owner.trim() || t("bdOwner")}</bdi>
            </p>
            <div data-changed={fields.includes("status")}>
              <ElementStatus item={item} />
            </div>
            {(item.entry || fields.includes("entry")) && (
              <p data-changed={fields.includes("entry")}>
                <small>{t("beWorld")}</small> <bdi>{item.entry || "—"}</bdi>
              </p>
            )}
          </div>
          <div className="bc-place">
            <strong data-changed={fields.includes("number") || fields.includes("scene")}>
              {placeLabel(scene)} · <bdi>{scene.title}</bdi>
            </strong>
            {scene.heading && (
              <p dir="auto" data-changed={fields.includes("scene")}>
                {scene.heading}
              </p>
            )}
            {(location || fields.includes("location")) && (
              <p dir="auto" data-changed={fields.includes("location")}>
                {location || "—"}
              </p>
            )}
          </div>
        </>
      )}
    </section>
  )
}
function ReportDialog({
  actions,
  pair,
  rows,
  close,
}: Props & { pair: Pair; rows: ComparedRow[]; close: () => void }) {
  const t = useT()
  const [format, set] = useState("sheets")
  const { id, title } = actions.project
  const review = rows.reduce((sum, row) => sum + (row.after?.review ?? 0), 0)
  return (
    <Popup
      title={t("bcExport")}
      close={close}
      button={t("export") + " · " + rows.length}
      submit={async () => {
        const result = await call<{ count: number; content: string }>("breakdownChanges", {
          id,
          ...pair,
          export: { rows: rows.map((row) => row.index), format },
        })
        if (result.count !== rows.length) throw { code: "conflict" }
        if (
          await download(
            title + " - " + t("bcTitle") + " " + pair.fromRevision + "-" + pair.toRevision,
            format === "sheets" ? "html" : "csv",
            result.content,
          )
        )
          close()
      }}
    >
      <div className="bd-counts">
        <strong>
          #{pair.fromRevision} → #{pair.toRevision}
        </strong>
        <span>
          {t("changes")} · {rows.length}
        </span>
        {!!review && (
          <span className="bd-warn">
            <TriangleAlert />
            {t("bdReviewCount")} · {review}
          </span>
        )}
      </div>
      <Picker
        label={t("format")}
        options={{ sheets: t("bcPrint"), csv: t("bcCsv") }}
        value={format}
        change={set}
      />
      <p>{t("bcShare")}</p>
      <div className="bd-batch-list">
        <Windowed label={t("changes")} items={rows} size={12}>
          {(row) => (
            <div key={row.index}>
              {placeLabel(row.display.scene)} · {row.display.item.name} · {t(kinds[row.kind])}
            </div>
          )}
        </Windowed>
      </div>
    </Popup>
  )
}
