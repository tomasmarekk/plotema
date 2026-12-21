import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Checkbox, Input, Label, Pagination, Spinner, Table } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  ChartNoAxesGantt,
  ChevronDown,
  Combine,
  Download,
  Search,
  X,
} from "lucide-react"
import { call, download, type Failure } from "./api"
import { failure, useGridLabels, useT } from "./i18n"
import { Icon, Menu } from "./ui"
import { readIdentities } from "./scriptCastData"
import { useCastTotals } from "./useCastTotals"
import type { Character } from "./model"
import "./cast.css"
import {
  breakdownCsv,
  castBreakdown,
  castColumns,
  filterBreakdown,
  quantities,
  type BreakdownFilter,
  type CastSort,
  type CastIdentity,
  type Credits,
} from "./castModel"

export function SearchBox({ label, value, set }: { label: string; value: string; set: (v: string) => void }) {
  const t = useT()
  return (
    <div className="cast-search search row">
      <Search size={14} />
      <Input aria-label={label} placeholder={label} value={value} onChange={(e) => set(e.target.value)} />
      {value && (
        <Icon label={t("clear")} run={() => set("")}>
          <X />
        </Icon>
      )}
    </div>
  )
}

const defaults: BreakdownFilter = {
  name: "",
  actor: "",
  unassigned: false,
  metric: "lines",
  op: "≥",
  value: "",
}

export function CastBreakdown({
  book,
  merge,
  presence,
  cast,
  credits,
  close,
  open,
}: {
  book: { id: string; revision: number; total: number }
  merge?: () => void
  presence?: () => void
  cast?: Character[]
  credits?: Map<string, Credits>
  close: () => void
  open: (id: string) => void
}) {
  const t = useT(),
    l = useGridLabels()
  const [filter, set] = useState(defaults)
  const [sort, order] = useState<CastSort>({ column: "lines", direction: "descending" })
  const [page, turn] = useState(0)
  const [error, fail] = useState<unknown>()
  const [saving, busy] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const { id, revision, total } = book
  const { counts, error: countError, retry: retryCounts } = useCastTotals(book, credits, "", true, true)
  const [roster, receive] = useState<CastIdentity[]>()
  const [attempt, retry] = useState(0)
  const writing = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      writing.current?.abort()
    },
    [],
  )
  useEffect(() => {
    if (cast) return
    const task = new AbortController()
    void readIdentities({ id, revision, total }, task.signal).then(
      (rows) => {
        if (!task.signal.aborted) receive(rows)
      },
      (e) => {
        if (!task.signal.aborted) fail(e)
      },
    )
    return () => task.abort()
  }, [cast, id, revision, total, attempt])
  const people = useMemo(
    () => (cast ? cast.map((c) => ({ id: c.id, name: c.name, actor: c.profile?.actor ?? "" })) : roster),
    [cast, roster],
  )
  const all = useMemo(() => (people && counts ? castBreakdown(people, counts) : []), [people, counts])
  const issue = error ?? countError
  const stale = (issue as Failure)?.code === "conflict"
  const rows = useMemo(() => filterBreakdown(all, filter, sort), [all, filter, sort])
  const totals = rows.reduce(
    (v, r) => ({ lines: v.lines + r.lines, words: v.words + r.words, pickup: v.pickup + r.pickup }),
    { lines: 0, words: 0, pickup: 0 },
  )
  const size = 40,
    last = Math.max(0, Math.ceil(rows.length / size) - 1)
  const start = Math.min(page, last) * size,
    visible = rows.slice(start, start + size)
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [start, filter, sort])
  function apply(patch: Partial<BreakdownFilter>) {
    turn(0)
    set({ ...filter, ...patch })
  }
  async function save() {
    if (writing.current) return
    const task = new AbortController()
    writing.current = task
    fail(undefined)
    busy(true)
    try {
      if (!cast) {
        // An empty page after the last row checks revision and access again.
        await call("scriptCastTable", { id, revision, offset: total, breakdown: true }, task.signal)
        task.signal.throwIfAborted()
      }
      await download(t("castBreakdown"), "csv", breakdownCsv(rows, t))
    } catch (e) {
      if (!task.signal.aborted) fail(e)
    } finally {
      writing.current = null
      if (!task.signal.aborted) busy(false)
    }
  }
  return (
    <section className="cast-breakdown" aria-label={t("castBreakdown")}>
      <div className="cast-breakdown-head row">
        <Icon label={t("back")} run={close}>
          <ArrowLeft />
        </Icon>
        <h2>{t("castBreakdown")}</h2>
        <span className="ordinal">
          {rows.length} / {all.length}
        </span>
        <span className="spacer" />
        {presence && total > 0 && (
          <Icon label={t("cpTitle")} run={presence}>
            <ChartNoAxesGantt />
          </Icon>
        )}
        {merge && total > 1 && (
          <Icon label={t("cmMerge")} className="cm-open" run={merge}>
            <Combine />
          </Icon>
        )}
        <Button
          size="sm"
          variant="secondary"
          isDisabled={saving || !rows.length || !!issue}
          onPress={() => void save()}
        >
          <Download />
          {l("exportAll")} · CSV
        </Button>
      </div>
      {!!issue && (
        <div className="cast-breakdown-issue row wrap">
          <p role="alert">{stale ? t("pgChanged") : failure(t, issue)}</p>
          {!stale && (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                if (countError) retryCounts()
                if (!people) retry(attempt + 1)
                fail(undefined)
              }}
            >
              {t("retry")}
            </Button>
          )}
        </div>
      )}
      <div className="cast-breakdown-filter row wrap">
        <SearchBox label={t("name")} value={filter.name} set={(name) => apply({ name })} />
        {!filter.unassigned && (
          <SearchBox label={t("castActor")} value={filter.actor} set={(actor) => apply({ actor })} />
        )}
        <Checkbox isSelected={filter.unassigned} onChange={(unassigned) => apply({ unassigned })}>
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
            <Label>{t("castUnassigned")}</Label>
          </Checkbox.Content>
        </Checkbox>
        <div className="cast-threshold row">
          <Menu
            label={l("filterHint")}
            items={quantities.map((id) => ({ id, label: t(id) }))}
            select={(metric) => apply({ metric: metric as BreakdownFilter["metric"] })}
          >
            {t(filter.metric)}
            <ChevronDown />
          </Menu>
          <Menu
            label={t("compare")}
            items={["≥", "=", "≤"].map((id) => ({ id, label: id }))}
            select={(op) => apply({ op })}
          >
            {filter.op}
            <ChevronDown />
          </Menu>
          <Input
            type="number"
            min={0}
            step={1}
            aria-label={t(filter.metric) + " " + filter.op}
            placeholder={t("all")}
            value={filter.value}
            onChange={(e) => apply({ value: e.target.value })}
          />
        </div>
        <Icon label={l("clear")} run={() => apply(defaults)}>
          <X />
        </Icon>
      </div>
      <Table variant="secondary" className="cast-table">
        <Table.ScrollContainer ref={viewport}>
          <Table.Content
            key={start}
            aria-label={t("castBreakdown")}
            sortDescriptor={sort}
            onRowAction={(id) => open(String(id))}
            onSortChange={(v) => {
              order(v as CastSort)
              turn(0)
            }}
          >
            <Table.Header>
              {castColumns.map((key) => (
                <Table.Column key={key} id={key} isRowHeader={key === "character"} allowsSorting>
                  {({ sortDirection }) => (
                    <Table.SortableColumnHeader sortDirection={sortDirection}>
                      {t(key)}
                    </Table.SortableColumnHeader>
                  )}
                </Table.Column>
              ))}
            </Table.Header>
            <Table.Body
              renderEmptyState={() =>
                issue ? null : people && counts ? (
                  <p className="cast-empty">{t("noResults")}</p>
                ) : (
                  <Spinner size="sm" aria-label={t("loading")} />
                )
              }
            >
              {visible.map((r) => (
                <Table.Row key={r.id} id={r.id} textValue={r.character}>
                  {castColumns.map((key) => (
                    <Table.Cell key={key}>
                      {key === "character" ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t("castProfile") + " · " + r.character}
                          onPress={() => open(r.id)}
                        >
                          <span className="ellipsis" title={r.character}>
                            {r.character}
                          </span>
                          <ArrowUpRight />
                        </Button>
                      ) : key === "castActor" ? (
                        <span className="ellipsis" title={r.castActor}>
                          {r.castActor || "—"}
                        </span>
                      ) : (
                        <span className={key === "pickup" && r.pickup ? "cast-pickups" : ""}>{r[key]}</span>
                      )}
                    </Table.Cell>
                  ))}
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
        <Table.Footer>
          <span>
            {t("castTotal")} · {t("lines")} {totals.lines} · {totals.words} {t("words")} · {t("pickup")}{" "}
            {totals.pickup}
          </span>
          <Pagination size="sm" aria-label={t("characters")}>
            <Pagination.Summary>
              {rows.length ? start + 1 : 0}–{start + visible.length} / {rows.length}
            </Pagination.Summary>
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  isDisabled={!start}
                  aria-label={l("previous")}
                  onPress={() => turn(page - 1)}
                >
                  <Pagination.PreviousIcon />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  isDisabled={page >= last}
                  aria-label={l("next")}
                  onPress={() => turn(page + 1)}
                >
                  <Pagination.NextIcon />
                </Pagination.Next>
              </Pagination.Item>
            </Pagination.Content>
          </Pagination>
        </Table.Footer>
      </Table>
    </section>
  )
}
