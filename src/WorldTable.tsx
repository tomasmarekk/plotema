import { Button, Table, Pagination } from "@heroui/react"
import { useT, useGridLabels } from "./i18n"
import { SelectionMark, StatusIcon } from "./ui"
import { cell, type WorldRow, type WorldSort } from "./worldGrid"
import type { WorldField, WorldTemplate } from "./model"
import { useLayoutEffect, useRef } from "react"

export const pageSize = 48
export function WorldTable({
  rows,
  marked,
  mark,
  selected,
  template,
  sort,
  order,
  select,
  page,
  turn,
}: {
  rows: WorldRow[]
  marked: Set<string>
  mark: (ids: string[], checked: boolean) => void
  selected: string
  template?: WorldTemplate
  sort: WorldSort
  order: (s: WorldSort) => void
  select: (id: string) => void
  page: number
  turn: (n: number) => void
}) {
  const t = useT(),
    l = useGridLabels()
  const ref = useRef<HTMLDivElement>(null)
  const first = page * pageSize
  const items = rows.slice(first, first + pageSize)
  const checked = items.filter((r) => marked.has(r.entry.id)).length
  const cols: { key: string; name: string; field?: WorldField; width: number }[] = [
    { key: "name", name: t("name"), width: 215 },
    ...(!template ? [{ key: "type", name: t("worldTemplate"), width: 148 }] : []),
    { key: "status", name: t("status"), width: 112 },
    { key: "worldLinks", name: t("worldLinks"), width: 79 },
    ...(template?.fields.map((field) => ({
      key: "field:" + field.id,
      name: field.name,
      field,
      width: field.kind === "paragraph" ? 260 : field.kind === "text" ? 190 : 144,
    })) ?? []),
    { key: "tags", name: t("tags"), width: 185 },
    { key: "assets", name: t("assets"), width: 92 },
  ]
  useLayoutEffect(() => {
    ref.current?.querySelector("[data-current=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [selected, page])
  return (
    <Table variant="secondary" className="world-table">
      <Table.ScrollContainer ref={ref}>
        <Table.Content
          key={(template?.id ?? "all") + ":" + page}
          aria-label={t("worldEntries")}
          sortDescriptor={sort}
          style={{ minWidth: cols.reduce((sum, c) => sum + c.width, 38) }}
          onRowAction={(key) => select(String(key))}
          onSortChange={(s) => order({ column: String(s.column), direction: s.direction })}
        >
          <Table.Header>
            <Table.Column className="world-mark" id="mark" aria-label={l("selectPage")} style={{ width: 38 }}>
              <SelectionMark
                label={l("selectPage")}
                checked={!!checked && checked === items.length}
                partial={!!checked && checked !== items.length}
                set={(value) =>
                  mark(
                    items.map((r) => r.entry.id),
                    value,
                  )
                }
              />
            </Table.Column>
            {cols.map((col) => (
              <Table.Column
                id={col.key}
                key={col.key}
                isRowHeader={col.key === "name"}
                allowsSorting
                style={{ width: col.width }}
              >
                {({ sortDirection }) => (
                  <Table.SortableColumnHeader sortDirection={sortDirection}>
                    <span className="ellipsis" title={col.name}>
                      {col.name}
                    </span>
                  </Table.SortableColumnHeader>
                )}
              </Table.Column>
            ))}
          </Table.Header>
          <Table.Body renderEmptyState={() => <p className="world-no-results">{t("noResults")}</p>}>
            {items.map((row) => (
              <Table.Row
                id={row.entry.id}
                key={row.entry.id}
                textValue={row.entry.name}
                data-current={selected === row.entry.id}
              >
                <Table.Cell key="mark" className="world-mark">
                  <SelectionMark
                    label={row.entry.name}
                    checked={marked.has(row.entry.id)}
                    set={(value) => mark([row.entry.id], value)}
                  />
                </Table.Cell>
                {cols.map((col) => {
                  const text = cell(row, col.key, t, col.field)
                  return (
                    <Table.Cell key={col.key} data-col={col.key}>
                      {col.key === "name" ? (
                        <Button variant="ghost" size="sm" onPress={() => select(row.entry.id)}>
                          <i className="world-dot" style={{ background: row.template.color }} />
                          <span className="ellipsis" title={row.entry.name}>
                            {row.entry.name}
                          </span>
                        </Button>
                      ) : col.key === "status" ? (
                        <span className="row world-cell-status">
                          <StatusIcon status={row.entry.status} />
                          {text}
                        </span>
                      ) : (
                        <span className="ellipsis" title={text}>
                          {text || "—"}
                        </span>
                      )}
                    </Table.Cell>
                  )
                })}
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
      <Table.Footer>
        <span>
          {t("worldEntries")} · {rows.length}
        </span>
        <Pagination size="sm" aria-label={t("worldEntries")}>
          <Pagination.Summary>
            {rows.length ? first + 1 : 0}–{first + items.length} / {rows.length}
          </Pagination.Summary>
          <Pagination.Content>
            <Pagination.Item>
              <Pagination.Previous
                isDisabled={!page}
                aria-label={l("previous")}
                onPress={() => turn(page - 1)}
              >
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            <Pagination.Item>
              <Pagination.Next
                isDisabled={first + items.length >= rows.length}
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
  )
}
