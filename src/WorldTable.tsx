import { Button, Table, Pagination } from "@heroui/react"
import { useT } from "./i18n"
import { StatusIcon } from "./ui"
import { cell, type WorldRow, type WorldSort } from "./worldGrid"
import type { WorldField, WorldTemplate } from "./model"
import { useLayoutEffect, useRef } from "react"

export const pageSize = 48
export function WorldTable({
  rows,
  selected,
  template,
  sort,
  order,
  select,
  page,
  turn,
}: {
  rows: WorldRow[]
  selected: string
  template?: WorldTemplate
  sort: WorldSort
  order: (s: WorldSort) => void
  select: (id: string) => void
  page: number
  turn: (n: number) => void
}) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const first = page * pageSize
  const items = rows.slice(first, first + pageSize)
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
          style={{ minWidth: cols.reduce((sum, c) => sum + c.width, 0) }}
          onRowAction={(key) => select(String(key))}
          onSortChange={(s) => order({ column: String(s.column), direction: s.direction })}
        >
          <Table.Header>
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
                aria-label={t("worldEntries") + " · " + page}
                onPress={() => turn(page - 1)}
              >
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            <Pagination.Item>
              <Pagination.Next
                isDisabled={first + items.length >= rows.length}
                aria-label={t("worldEntries") + " · " + (page + 2)}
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
