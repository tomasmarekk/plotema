import { useContext, useMemo, useState } from "react"
import { Button, Input, Pagination, Table, Tabs } from "@heroui/react"
import { Search, X, CornerUpLeft } from "lucide-react"
import { Language, useT, useGridLabels, type Key } from "./i18n"
import { Icon } from "./ui"
import { Portrait } from "./CastPortrait"
import { formatClock } from "./timing"
import type { Project } from "./model"
import {
  columns,
  inspectMetric,
  value,
  viewColumns,
  visibleGroups,
  type Column,
  type GroupRow,
  type Report,
  type Sort,
  type Metric,
  type Tab,
} from "./workloadModel"

type Props = {
  project: Project
  data: Report
  groups: GroupRow[]
  index: number | null
  metric: Metric
  heading: string
  inspect: (index: number | null, metric: Metric) => void
  tab: Tab
  changeTab: (tab: Tab) => void
  compare: () => void
}
const tabs: Record<Tab, Key> = { overview: "worldOverview", progress: "wlProgress", changes: "changes" }
const size = 35
function width(id: Column) {
  if (id === "speechMs") return 118
  if (id === "words" || id === "targetWords") return 95
  return 75
}

export function WorkloadTable({
  project,
  data,
  groups,
  index,
  metric,
  heading,
  inspect,
  tab,
  changeTab,
  compare,
}: Props) {
  const t = useT(),
    l = useGridLabels(),
    lang = useContext(Language)
  const [query, search] = useState("")
  const [page, go] = useState(0)
  const [order, sort] = useState<Sort>()
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c])), [project.characters])
  const keys = viewColumns(tab, data.locale, !!data.baseline)
  const effective = order && (order.column === "group" || keys.includes(order.column)) ? order : undefined
  const by = effective ?? { column: "lines" as const, direction: "descending" as const }
  const rows = useMemo(
    () => visibleGroups(groups, query, by, lang),
    [groups, query, by.column, by.direction, lang],
  )
  const peak = useMemo(() => groups.reduce((max, g) => Math.max(max, g.counts.lines), 1), [groups])
  const end = Math.max(0, Math.ceil(rows.length / size) - 1)
  const start = Math.min(page, end) * size
  const visible = rows.slice(start, start + size)
  const all: GroupRow = { name: t("castTotal"), index: -1, key: "", label: "", counts: data.totals }
  const minWidth = keys.reduce((sum, k) => sum + width(k), 188)
  const compareEmpty = tab === "changes" && !data.baseline
  const numbers = useMemo(() => new Intl.NumberFormat(lang), [lang])
  function label(row: GroupRow) {
    const person = data.groupBy === "speaker" ? cast.get(row.key) : undefined
    return (
      <Button
        variant="ghost"
        className="wl-name"
        size="sm"
        onPress={() => inspect(row.index === -1 ? null : row.index, "lines")}
      >
        {person && <Portrait character={person} assets={assets} />}
        <span dir="auto" title={row.name}>
          {row.name}
        </span>
      </Button>
    )
  }
  function cell(key: Column, row: GroupRow) {
    const n = value(row.counts, key)
    const delta = key === "delta" || key === "wordDelta"
    const clock = key === "speechMs"
    const time = clock && row.counts.estimated
    const text = clock
      ? (time ? "≈ " : "") + formatClock(Math.round(n / 100) * 100).slice(0, -2)
      : (delta && n > 0 ? "+" : "") + numbers.format(n)
    const target = inspectMetric(key)
    const group = row.index === -1 ? null : row.index
    const active =
      group === index && metric === target && (key === metric || key === "targetWords" || key === "delta")
    const title = t(columns[key]) + " · " + text + (time ? " · " + t("wlEstimate") : "")
    return (
      <Button
        variant="ghost"
        size="sm"
        className="wl-cell"
        data-key={key}
        data-zero={!n}
        data-sign={delta ? Math.sign(n) : undefined}
        aria-pressed={active}
        aria-label={row.name + " · " + title}
        onPress={() => inspect(group, target)}
      >
        {key === "lines" && row.index !== -1 && n > 0 && (
          <i aria-hidden style={{ width: Math.max(3, (100 * n) / peak) + "%" }} />
        )}
        <span title={title}>{n || (clock && row.counts.lines) || key === "lines" || delta ? text : "–"}</span>
      </Button>
    )
  }
  return (
    <div className="wl-master">
      <div className="wl-view">
        <Tabs
          selectedKey={tab}
          onSelectionChange={(k) => {
            changeTab(String(k) as Tab)
            go(0)
          }}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("wlTitle")}>
              {Object.entries(tabs).map(([k, v]) => (
                <Tabs.Tab id={k} key={k}>
                  {t(v)}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        <span className="spacer" />
        <div className="wl-find">
          <Search />
          <Input
            value={query}
            aria-label={t("wlSearch")}
            placeholder={t("wlSearch")}
            onChange={(e) => {
              search(e.target.value)
              go(0)
            }}
            maxLength={256}
          />
          {query && (
            <Icon
              label={t("clear")}
              run={() => {
                search("")
                go(0)
              }}
            >
              <X />
            </Icon>
          )}
        </div>
      </div>
      {compareEmpty ? (
        <div className="wl-empty">
          <p>{t("wlNoDraft")}</p>
          <Button size="sm" variant="secondary" onPress={compare}>
            {t("revCompareTo")}…
          </Button>
        </div>
      ) : (
        <Table variant="secondary" className="wl-table">
          <Table.ScrollContainer className="wl-scroll">
            <Table.Content
              key={tab + start}
              aria-label={t(tabs[tab]) + " · " + heading}
              sortDescriptor={by}
              onSortChange={(v) => {
                sort(v as Sort)
                go(0)
              }}
              style={{ minWidth }}
            >
              <Table.Header>
                {(["group", ...keys] as const).map((k) => {
                  const title = k === "group" ? heading : t(columns[k])
                  return (
                    <Table.Column
                      key={k}
                      id={k}
                      isRowHeader={k === "group"}
                      allowsSorting
                      style={{ width: (100 * (k === "group" ? 188 : width(k))) / minWidth + "%" }}
                    >
                      {({ sortDirection }) => (
                        <Table.SortableColumnHeader sortDirection={sortDirection}>
                          <span title={title}>{title}</span>
                        </Table.SortableColumnHeader>
                      )}
                    </Table.Column>
                  )
                })}
              </Table.Header>
              <Table.Body>
                {[all, ...visible].map((row) => (
                  <Table.Row
                    key={row.index}
                    id={"row-" + row.index}
                    textValue={row.name}
                    data-total={row.index === -1}
                    data-selected-group={row.index === (index ?? -1)}
                  >
                    <Table.Cell>{label(row)}</Table.Cell>
                    {keys.map((key) => (
                      <Table.Cell key={key}>{cell(key, row)}</Table.Cell>
                    ))}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Content>
            {!rows.length && <p className="wl-empty">{t(query ? "wlNoGroups" : "wlEmpty")}</p>}
          </Table.ScrollContainer>
          <Table.Footer>
            <Pagination size="sm" aria-label={heading}>
              <Pagination.Summary>
                {rows.length ? start + 1 : 0}–{start + visible.length} / {rows.length}
              </Pagination.Summary>
              {end > 0 && (
                <Pagination.Content>
                  <Pagination.Item>
                    <Pagination.Previous
                      aria-label={l("previous")}
                      isDisabled={!start}
                      onPress={() => go(start / size - 1)}
                    >
                      <Pagination.PreviousIcon />
                    </Pagination.Previous>
                  </Pagination.Item>
                  <Pagination.Item>
                    <Pagination.Next
                      aria-label={l("next")}
                      isDisabled={page >= end}
                      onPress={() => go(page + 1)}
                    >
                      <Pagination.NextIcon />
                    </Pagination.Next>
                  </Pagination.Item>
                </Pagination.Content>
              )}
            </Pagination>
            {order && (
              <Icon
                label={l("order")}
                run={() => {
                  sort(undefined)
                  go(0)
                }}
              >
                <CornerUpLeft />
              </Icon>
            )}
            <span className="spacer" />
            {tab === "overview" && !!data.totals.estimated && <span>≈ {t("wlEstimate")}</span>}
            {tab === "progress" && (
              <span>
                {t("wlSourceVoice")} · {t("pending")} / {t("pickup")} / {t("recorded")}
              </span>
            )}
            {tab === "changes" && data.baseline && (
              <span>
                #{data.baseline} → #{data.revision}
              </span>
            )}
          </Table.Footer>
        </Table>
      )}
    </div>
  )
}
