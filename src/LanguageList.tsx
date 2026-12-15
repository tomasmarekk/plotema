import { useLayoutEffect, useRef } from "react"
import { Pagination, Table } from "@heroui/react"
import { CircleDashed, TriangleAlert } from "lucide-react"
import { useT } from "./i18n"
import { type Segment, type Findings } from "./localization"
import { contextTitle } from "./LocalizationDialogs"
import { SelectionMark, StatusIcon } from "./ui"

const size = 40
type Props = {
  rows: Segment[]
  current?: Segment
  neighbor?: Segment
  select: (s: Segment) => void
  checked: Set<string>
  mark: (set: Set<string>) => void
  report: Findings
}
export function LanguageList({ rows, current, neighbor, checked, select, mark, report }: Props) {
  const t = useT(),
    viewport = useRef<HTMLDivElement>(null)
  const index = current ? rows.indexOf(current) : -1
  const anchor = index < 0 && neighbor ? rows.indexOf(neighbor) : index
  const offset = Math.max(0, Math.floor(anchor / size) * size)
  const visible = rows.slice(offset, offset + size)
  const selected = rows.filter((s) => checked.has(s.key))
  useLayoutEffect(() => {
    const box = viewport.current
    const item = box?.querySelector('[data-active="true"]')
    if (!box || !item) return
    const align = () => {
      const bounds = item.getBoundingClientRect(),
        area = box.getBoundingClientRect()
      const top = area.top + (box.querySelector("thead")?.getBoundingClientRect().height ?? 0)
      if (index % size === 0) box.scrollTop = 0
      else if (bounds.top < top) box.scrollTop += bounds.top - top
      else if (bounds.bottom > area.bottom) box.scrollTop += bounds.bottom - area.bottom
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(box)
    observer.observe(item)
    return () => observer.disconnect()
  }, [current?.key, index])
  return (
    <Table variant="secondary" className="lz-list">
      <Table.ScrollContainer ref={viewport}>
        <Table.Content
          key={offset}
          aria-label={t("locStrings")}
          onRowAction={(key) => {
            const s = visible.find((v) => v.key === key)
            if (s) select(s)
          }}
        >
          <Table.Header>
            <Table.Column className="lz-check" aria-label={t("locMatching")}>
              <SelectionMark
                label={t("locMatching")}
                checked={!!rows.length && selected.length === rows.length}
                partial={!!selected.length && selected.length < rows.length}
                set={(v) => mark(new Set(v ? rows.map((s) => s.key) : []))}
              />
            </Table.Column>
            <Table.Column isRowHeader>{t("locOriginal")}</Table.Column>
            <Table.Column className="lz-translated">{t("translation")}</Table.Column>
            <Table.Column className="lz-state" aria-label={t("status")}>
              {t("status")}
            </Table.Column>
          </Table.Header>
          <Table.Body renderEmptyState={() => <p className="lz-hint">{t("locNoSelection")}</p>}>
            {visible.map((s) => {
              const problems = report.issues.get(s.key)
              const name = contextTitle(s, t)
              return (
                <Table.Row key={s.key} id={s.key} textValue={s.source} data-active={s.key === current?.key}>
                  <Table.Cell className="lz-check">
                    <SelectionMark
                      label={name + " · " + s.source.slice(0, 120)}
                      checked={checked.has(s.key)}
                      set={(v) => {
                        const next = new Set(checked)
                        if (v) next.add(s.key)
                        else next.delete(s.key)
                        mark(next)
                      }}
                    />
                  </Table.Cell>
                  <Table.Cell>
                    <small className="ellipsis" title={name} dir="auto">
                      {s.row?.speaker && <i style={{ background: s.row.speaker.color }} />}
                      {name}
                    </small>
                    <span className="lz-clip" title={s.source} dir="auto">
                      {s.source}
                    </span>
                    <span className="lz-compact lz-clip" lang={s.locale} dir="auto">
                      {s.text || t("locMissing")}
                    </span>
                  </Table.Cell>
                  <Table.Cell className="lz-translated">
                    {s.status === "missing" ? (
                      <small>{t("locMissing")}</small>
                    ) : (
                      <span dir="auto" lang={s.locale} className="lz-clip" title={s.text}>
                        {s.text}
                      </span>
                    )}
                  </Table.Cell>
                  <Table.Cell className="lz-state">
                    <div className="lz-row" title={t(s.status === "missing" ? "locMissing" : s.status)}>
                      {s.status === "missing" ? (
                        <CircleDashed aria-label={t("locMissing")} />
                      ) : (
                        <StatusIcon status={s.status} />
                      )}
                      {problems && <TriangleAlert className="lz-warn" aria-label={t("locIssues")} />}
                    </div>
                  </Table.Cell>
                </Table.Row>
              )
            })}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
      <Table.Footer>
        <Pagination size="sm" aria-label={t("locStrings")}>
          <Pagination.Summary aria-live="polite">
            {rows.length ? offset + 1 : 0}–{offset + visible.length} / {rows.length}
          </Pagination.Summary>
          {rows.length > size && (
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  aria-label={t("findPrevPage")}
                  isDisabled={!offset}
                  onPress={() => select(rows[offset - size])}
                >
                  <Pagination.PreviousIcon />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  aria-label={t("findNextPage")}
                  isDisabled={offset + size >= rows.length}
                  onPress={() => select(rows[offset + size])}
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
