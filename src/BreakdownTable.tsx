import { useRef, useLayoutEffect } from "react"
import { Button, Table, Pagination } from "@heroui/react"
import { ArrowUpRight, Pencil, Search, TriangleAlert, Plus } from "lucide-react"
import { useGridLabels, useT, type Key } from "./i18n"
import { Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { Category, ElementStatus, TagRow, type Actions } from "./BreakdownSheet"
import { type ElementRow, type Sort } from "./breakdownIndex"

type Props = {
  actions: Actions
  marked: ReadonlySet<string>
  mark: (ids: string[], value: boolean) => void
  rows: ElementRow[]
  row?: ElementRow
  sort: Sort
  desc: boolean
  order: (column: Sort, desc: boolean) => void
  select: (id: string) => void
  edit: () => void
  suggest: () => void
  world: (id: string) => void
  clear: () => void
  add: () => void
}
const columns: [Sort, Key, number][] = [
  ["name", "beElement", 196],
  ["category", "beCategory", 134],
  ["status", "status", 127],
  ["scenes", "scenes", 86],
  ["tags", "bdUses", 74],
  ["peak", "bdPeak", 108],
  ["owner", "beOwner", 146],
  ["issues", "bdNeeds", 126],
]
const pageSize = 48
export function BreakdownTable({
  actions,
  marked,
  mark,
  rows,
  row,
  sort,
  desc,
  order,
  select,
  edit,
  suggest,
  world,
  clear,
  add,
}: Props) {
  const t = useT(),
    l = useGridLabels()
  const ref = useRef<HTMLDivElement>(null)
  const selected = row?.item
  const p = Math.max(0, Math.floor((row ? rows.indexOf(row) : -1) / pageSize))
  const pages = Math.ceil(rows.length / pageSize)
  const start = p * pageSize
  const current = rows.slice(start, start + pageSize)
  const checked = current.filter((r) => marked.has(r.item.id)).length
  const linked = actions.project.world?.entries.find((e) => e.id === selected?.entryId)
  useLayoutEffect(() => {
    // React Aria commits its sorted collection after the parent render.
    const frame = requestAnimationFrame(() => {
      const box = ref.current
      const node = box?.querySelector<HTMLElement>("[data-current=true]")
      if (box && node) {
        const section = box.getBoundingClientRect(),
          item = node.getBoundingClientRect()
        if (item.top < section.top + 36 || item.bottom > section.bottom)
          box.scrollTop += item.top - section.top - 48
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [selected, p, rows, sort, desc])
  useLayoutEffect(() => {
    const sheet = ref.current?.closest<HTMLElement>(".bd-sheet")
    if (sheet) sheet.scrollTop = 0
  }, [p, sort, desc])
  if (!selected || !row)
    return (
      <div className="bd-empty">
        <strong>{t("bdNoFilter")}</strong>
        <Button size="sm" variant="secondary" onPress={clear}>
          {t("ctClear")}
        </Button>
      </div>
    )
  return (
    <div
      className="bd-sheet"
      onKeyDownCapture={(e) => {
        if (e.key !== " " || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return
        // A grid can move focus from the checkbox to its row between
        // keydown and keyup. Resolve the original target before that happens.
        const target = e.target
        if (!(target instanceof HTMLElement)) return
        const row = target.matches('input[type="checkbox"]')
          ? target.closest<HTMLElement>("[data-element]")
          : target.matches('[role="row"]') ? target : null
        const id = row?.dataset.element
        if (!id) return
        e.preventDefault()
        e.stopPropagation()
        mark([id], !marked.has(id))
      }}
    >
      <Table variant="secondary" className="bd-table">
        <Table.ScrollContainer ref={ref}>
          <Table.Content
            aria-label={t("bdShelf")}
            key={p}
            style={{ minWidth: columns.reduce((s, c) => s + c[2], 36) }}
            onRowAction={(id) => select(String(id))}
            sortDescriptor={{ column: sort, direction: desc ? "descending" : "ascending" }}
            onSortChange={(s) => order(String(s.column) as Sort, s.direction === "descending")}
          >
            <Table.Header>
              <Table.Column id="select" aria-label={l("selectPage")} style={{ width: 36 }}>
                <SelectionMark
                  label={l("selectPage")}
                  checked={!!checked && checked === current.length}
                  partial={!!checked && checked < current.length}
                  set={(v) =>
                    mark(
                      current.map((r) => r.item.id),
                      v,
                    )
                  }
                />
              </Table.Column>
              {columns.map(([key, label, width]) => (
                <Table.Column key={key} id={key} isRowHeader={key === "name"} allowsSorting style={{ width }}>
                  {({ sortDirection }) => (
                    <Table.SortableColumnHeader sortDirection={sortDirection}>
                      <span className="ellipsis" title={key === "peak" ? t("bdPeakHelp") : t(label)}>
                        {t(label)}
                      </span>
                    </Table.SortableColumnHeader>
                  )}
                </Table.Column>
              ))}
            </Table.Header>
            <Table.Body>
              {current.map((r) => (
                <Table.Row
                  key={r.item.id}
                  id={r.item.id}
                  textValue={r.item.name}
                  data-current={r === row}
                  data-element={r.item.id}
                >
                  <Table.Cell key="select">
                    <SelectionMark
                      label={r.item.name}
                      checked={marked.has(r.item.id)}
                      set={(v) => mark([r.item.id], v)}
                    />
                  </Table.Cell>
                  <Table.Cell key="name">
                    <strong dir="auto" title={r.item.name}>
                      {r.item.name}
                    </strong>
                  </Table.Cell>
                  <Table.Cell key="category">
                    <Category item={r.item} />
                  </Table.Cell>
                  <Table.Cell key="status">
                    <ElementStatus item={r.item} />
                  </Table.Cell>
                  <Table.Cell key="scenes">{r.scenes}</Table.Cell>
                  <Table.Cell key="tags">{r.tags.length}</Table.Cell>
                  <Table.Cell key="peak">{r.peak || "—"}</Table.Cell>
                  <Table.Cell key="owner">
                    <span dir="auto" title={r.item.owner}>
                      {r.item.owner || "—"}
                    </span>
                  </Table.Cell>
                  <Table.Cell key="issues">
                    {r.issues ? (
                      <span className="bd-warn">
                        <TriangleAlert />
                        {r.issues}
                      </span>
                    ) : (
                      "—"
                    )}
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
        <Table.Footer>
          <span>
            {t("bdShelf")} · {rows.length}
          </span>
          <span>
            {t("bdReadyCount")} · {rows.filter((r) => r.item.status === "ready").length}
          </span>
          {pages > 1 && (
            <Pagination size="sm" aria-label={t("bdShelf")}>
              <Pagination.Summary>
                {start + 1}–{start + current.length} / {rows.length}
              </Pagination.Summary>
              <Pagination.Content>
                <Pagination.Item>
                  <Pagination.Previous
                    aria-label={t("back")}
                    isDisabled={!p}
                    onPress={() => select(rows[start - pageSize].item.id)}
                  >
                    <Pagination.PreviousIcon />
                  </Pagination.Previous>
                </Pagination.Item>
                <Pagination.Item>
                  <Pagination.Next
                    aria-label={t("continue")}
                    isDisabled={p + 1 >= pages}
                    onPress={() => select(rows[start + pageSize].item.id)}
                  >
                    <Pagination.NextIcon />
                  </Pagination.Next>
                </Pagination.Item>
              </Pagination.Content>
            </Pagination>
          )}
        </Table.Footer>
      </Table>
      <aside className="bd-inspector" key={selected.id} aria-label={t("beElement")}>
        <div className="bd-row">
          <h2 dir="auto">{selected.name}</h2>
          <span className="spacer" />
          <Icon label={t("beEditElement")} run={edit}>
            <Pencil />
          </Icon>
        </div>
        <div className="bd-row">
          <Category item={selected} />
          <span className="spacer" />
          <ElementStatus item={selected} />
        </div>
        <div className="bd-owner">
          <small>{t("beOwner")}</small>
          <span dir="auto">{selected.owner || t("bdOwner")}</span>
        </div>
        {selected.notes && (
          <p className="bd-notes" dir="auto">
            {selected.notes}
          </p>
        )}
        {linked && (
          <Button size="sm" variant="ghost" className="bd-name-link" onPress={() => world(linked.id)}>
            {t("beWorld")} · {linked.name}
            <ArrowUpRight />
          </Button>
        )}
        <div className="bd-numbers" title={t("bdPeakHelp")}>
          <div>
            <small>{t("scenes")}</small>
            <strong>{row.scenes}</strong>
          </div>
          <div>
            <small>{t("bdUses")}</small>
            <strong>{row.tags.length}</strong>
          </div>
          <div>
            <small>{t("bdPeak")}</small>
            <strong>{row.peak || "—"}</strong>
          </div>
        </div>
        <div className="bd-row bd-tools">
          <Button size="sm" variant="secondary" onPress={suggest}>
            <Search />
            {t("bdFind")}
          </Button>
          <Button size="sm" variant="secondary" onPress={add}>
            <Plus />
            {t("beAddScene")}
          </Button>
        </div>
        <div className="bd-row bd-divide">
          <h3>{t("bdWhere")}</h3>
          {!!row.issues && (
            <span className="bd-warn">
              <TriangleAlert />
              {row.issues}
            </span>
          )}
        </div>
        {!row.tags.length && <p>{t("bdUnused")}</p>}
        <Windowed items={row.tags} label={t("bdWhere")} size={16}>
          {(r) => <TagRow row={r} key={r.tag.id} where actions={actions} />}
        </Windowed>
      </aside>
    </div>
  )
}
