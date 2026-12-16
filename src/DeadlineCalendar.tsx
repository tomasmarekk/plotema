import { useContext, type SetStateAction } from "react"
import { Button, Calendar, ToggleButton, ToggleButtonGroup } from "@heroui/react"
import { parseDate } from "@internationalized/date"
import { CalendarDays, CalendarOff, ChevronLeft, ChevronRight, List } from "lucide-react"
import { Language, useT } from "./i18n"
import { Icon } from "./ui"
import type { calendarAgenda, CalendarView } from "./assignments"

export function DeadlineView({ calendar, change }: { calendar: boolean; change: (show: boolean) => void }) {
  const t = useT()
  return (
    <ToggleButtonGroup
      size="sm"
      selectionMode="single"
      disallowEmptySelection
      className="adl-switch"
      aria-label={t("axSchedule")}
      selectedKeys={[calendar ? "month" : "list"]}
      onSelectionChange={(keys) => change(keys.has("month"))}
    >
      <ToggleButton id="list" aria-label={t("adlList")}>
        <List size={15} />
        <span>{t("adlList")}</span>
      </ToggleButton>
      <ToggleButton id="month" aria-label={t("eventCalendar")}>
        <CalendarDays size={15} />
        <span>{t("eventCalendar")}</span>
      </ToggleButton>
    </ToggleButtonGroup>
  )
}

type Props = {
  view: CalendarView
  agenda: ReturnType<typeof calendarAgenda>
  today: string
  change: (view: SetStateAction<CalendarView | undefined>) => void
}

export function DeadlineCalendar({ view, agenda, today, change }: Props) {
  const t = useT(),
    language = useContext(Language)
  const count = (n: number) => n.toLocaleString(language)
  const day = (focus: string) => change({ focus, mode: "day" })
  const { focus, mode } = view
  const { days, previous, next, inMonth, undated } = agenda
  const current = parseDate(focus)
  return (
    <div className="adl-calendar">
      <Calendar
        aria-label={t("eventCalendar")}
        minValue={parseDate("1000-01-01")}
        maxValue={parseDate("9999-12-31")}
        value={mode === "day" ? current : null}
        focusedValue={current}
        onFocusChange={(value) => {
          const date = value.toString()
          // A click selects a day before moving focus. Apply both updates
          // in order so focus cannot restore the previous month or tray.
          change((prev) => {
            if (!prev || prev.focus === date) return prev
            return { focus: date, mode: date.slice(0, 7) === prev.focus.slice(0, 7) ? prev.mode : "month" }
          })
        }}
        onChange={(value) => day(value.toString())}
      >
        <Calendar.Header>
          <Calendar.Heading />
          <Calendar.NavButton slot="previous" />
          <Calendar.NavButton slot="next" />
        </Calendar.Header>
        <Calendar.Grid weekdayStyle="short">
          <Calendar.GridHeader>
            {(name) => <Calendar.HeaderCell>{name}</Calendar.HeaderCell>}
          </Calendar.GridHeader>
          <Calendar.GridBody>
            {(value) => {
              const date = value.toString()
              const entry = days.get(date)
              const detail = entry
                ? [
                    t("scenes") + " · " + count(entry.count),
                    entry.overdue ? t("axLate") + " · " + count(entry.overdue) : "",
                  ]
                    .filter(Boolean)
                    .join(", ")
                : ""
              return (
                <Calendar.Cell
                  date={value}
                  data-date={date}
                  data-load={entry ? (entry.overdue ? "late" : "due") : undefined}
                  aria-description={detail || undefined}
                >
                  {({ formattedDate }) => (
                    <>
                      <span>{formattedDate}</span>
                      <b title={detail || undefined}>
                        {entry ? (entry.count > 999 ? "999+" : count(entry.count)) : ""}
                      </b>
                    </>
                  )}
                </Calendar.Cell>
              )
            }}
          </Calendar.GridBody>
        </Calendar.Grid>
      </Calendar>
      <div className="adl-nav">
        <Icon label={t("adlPrevious")} disabled={!previous} run={() => day(previous)}>
          <ChevronLeft />
        </Icon>
        <Button size="sm" variant="ghost" onPress={() => day(today)}>
          {t("adlToday")}
        </Button>
        <Icon label={t("adlNext")} disabled={!next} run={() => day(next)}>
          <ChevronRight />
        </Icon>
      </div>
      <div className="adl-trays">
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("adlMonth")}
          aria-pressed={mode === "month"}
          onPress={() => change({ focus, mode: "month" })}
        >
          <CalendarDays />
          <span>{t("adlMonth")}</span>
          <b>{count(inMonth)}</b>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("adlUndated")}
          aria-pressed={mode === "undated"}
          onPress={() => change({ focus, mode: "undated" })}
        >
          <CalendarOff />
          <span>{t("adlUndated")}</span>
          <b>{count(undated)}</b>
        </Button>
      </div>
    </div>
  )
}
