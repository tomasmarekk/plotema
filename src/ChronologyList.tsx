import { useEffect, useRef, useState } from "react"
import { Button, Table } from "@heroui/react"
import { ArrowDownUp, ChevronLeft, ChevronRight, History, Pencil, TriangleAlert, X } from "lucide-react"
import { useT } from "./i18n"
import { sceneLabel, type StoryEvent } from "./model"
import { Icon, SelectionMark, StatusIcon } from "./ui"
import { span, type ChronologyIndex } from "./chronologyModel"
import { useWorldRecords } from "./WorldLinks"

type Props = {
  index: ChronologyIndex
  events: StoryEvent[]
  selected: string
  warnings: Set<string>
  scriptOrder: boolean
  sort: (value: boolean) => void
  select: (id: string) => void
  edit: (id: string) => void
  shift: (ids: string[], delta: number) => void
  time: (event: StoryEvent) => string
}
const size = 60
export function ChronologyList({
  index,
  events,
  selected,
  warnings,
  scriptOrder,
  sort,
  select,
  edit,
  shift,
  time,
}: Props) {
  const t = useT(),
    { open } = useWorldRecords()
  const [page, setPage] = useState(() =>
    Math.max(0, Math.floor(events.findIndex((e) => e.id === selected) / size)),
  )
  const [checked, mark] = useState(new Set<string>())
  const start = Math.min(page, Math.max(0, Math.ceil(events.length / size) - 1)) * size
  const scroll = useRef<HTMLDivElement>(null)
  const rows = events.slice(start, start + size)
  const scheduled = events.filter((e) => e.start !== undefined)
  const ids = scheduled.filter((e) => checked.has(e.id)).map((e) => e.id)
  const selectAll = (on: boolean) => mark(new Set(on ? scheduled.map((e) => e.id) : []))
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [start])
  useEffect(() => {
    scroll.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" })
  }, [selected, scriptOrder])
  return (
    <div className="ce-list">
      <div className="ce-row ce-order">
        <Button
          size="sm"
          variant={!scriptOrder ? "secondary" : "ghost"}
          onPress={() => {
            sort(false)
            setPage(0)
          }}
        >
          <ArrowDownUp />
          {t("chronology")}
        </Button>
        <Button
          size="sm"
          variant={scriptOrder ? "secondary" : "ghost"}
          onPress={() => {
            sort(true)
            setPage(0)
          }}
        >
          {t("scriptOrder")}
        </Button>
        {ids.length > 0 && (
          <>
            <Button size="sm" variant="tertiary" onPress={() => shift(ids, 60)}>
              {t("eventShift")} · {ids.length}
            </Button>
            <Icon label={t("clear")} run={() => selectAll(false)}>
              <X />
            </Icon>
          </>
        )}
        <span className="spacer" />
        {events.length > size && (
          <>
            <small>
              {start + 1}–{start + rows.length} / {events.length}
            </small>
            <Icon label={t("previous")} run={() => setPage(start / size - 1)} disabled={start === 0}>
              <ChevronLeft />
            </Icon>
            <Icon
              label={t("next")}
              run={() => setPage(start / size + 1)}
              disabled={start + size >= events.length}
            >
              <ChevronRight />
            </Icon>
          </>
        )}
      </div>
      <Table className="ce-grid" variant="secondary">
        <Table.ScrollContainer ref={scroll}>
          <Table.Content key={start} aria-label={t("eventList")} onRowAction={(id) => select(String(id))}>
            <Table.Header>
              <Table.Column style={{ width: 38 }} aria-label={t("selection")}>
                {!!scheduled.length && (
                  <SelectionMark
                    label={t("all") + " · " + scheduled.length}
                    checked={ids.length === scheduled.length}
                    partial={ids.length > 0 && ids.length < scheduled.length}
                    set={selectAll}
                  />
                )}
              </Table.Column>
              <Table.Column style={{ width: "24%" }} isRowHeader>
                {t("storyEvent")}
              </Table.Column>
              <Table.Column style={{ width: 168 }}>{t("eventTime")}</Table.Column>
              <Table.Column style={{ width: 112 }}>{t("eventDuration")}</Table.Column>
              <Table.Column>{t("scene")}</Table.Column>
              <Table.Column>{t("location")}</Table.Column>
              <Table.Column>{t("eventBranch")}</Table.Column>
              <Table.Column style={{ width: 42 }} aria-label={t("edit")} />
            </Table.Header>
            <Table.Body>
              {rows.map((e) => {
                const s = index.scenes.get(e.sceneId ?? "")
                return (
                  <Table.Row key={e.id} id={e.id} textValue={e.title} data-active={e.id === selected}>
                    <Table.Cell>
                      {e.start !== undefined && (
                        <SelectionMark
                          label={t("selection") + " · " + e.title}
                          checked={checked.has(e.id)}
                          set={(on) => {
                            const next = new Set(checked)
                            if (on) next.add(e.id)
                            else next.delete(e.id)
                            mark(next)
                          }}
                        />
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <div className="ce-row">
                        <i style={{ background: e.color }} />
                        <StatusIcon status={e.status} />
                        <span className="ellipsis" title={e.title}>
                          {e.title}
                        </span>
                        {warnings.has(e.id) && (
                          <TriangleAlert className="ce-warn" aria-label={t("continuity")} />
                        )}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="ce-row">
                        {time(e)}
                        {index.reverse.has(e.id) && (
                          <span title={t("eventReverse")}>
                            <History size={13} aria-label={t("eventReverse")} />
                          </span>
                        )}
                      </div>
                    </Table.Cell>
                    <Table.Cell>{span(e.duration, t("storyDays"))}</Table.Cell>
                    <Table.Cell>
                      {s ? (
                        <Button size="sm" variant="ghost" onPress={() => open("scene", s.id)}>
                          <span className="ellipsis" title={s.title}>
                            {sceneLabel(s, s.index)} · {s.title}
                          </span>
                        </Button>
                      ) : (
                        t("outsideScript")
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <div className="ellipsis">{index.locations.get(e.locationId ?? "") || "—"}</div>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="ellipsis">{e.branch || t("commonBranch")}</div>
                    </Table.Cell>
                    <Table.Cell>
                      <Icon label={t("editEvent") + " · " + e.title} run={() => edit(e.id)}>
                        <Pencil />
                      </Icon>
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
    </div>
  )
}
