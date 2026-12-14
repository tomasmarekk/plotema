import { useMemo, useContext, type ReactNode } from "react"
import { Button } from "@heroui/react"
import { Bookmark } from "lucide-react"
import { useT, Language } from "./i18n"
import { byline, fullName, operations, type Revision } from "./historyModel"
export function useDates() {
  const language = useContext(Language)
  return useMemo(() => {
    const date = new Intl.DateTimeFormat(language, { dateStyle: "medium" })
    const time = new Intl.DateTimeFormat(language, { timeStyle: "short" })
    const full = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "medium" })
    return { date: date.format, time: time.format, full: full.format }
  }, [language])
}

export function RevisionRow({
  row,
  active,
  select,
  label,
  extra,
  disabled,
}: {
  row: Revision
  active: boolean
  select: () => void
  label: string
  extra?: ReactNode
  disabled: boolean
}) {
  const t = useT(),
    { time } = useDates()
  const mark = row.checkpoint
  return (
    <Button
      className="rev-row"
      data-marker={mark?.color}
      aria-pressed={active}
      variant="ghost"
      isDisabled={disabled}
      onPress={select}
    >
      <span className="rev-rail">{mark ? <Bookmark size={15} fill="currentColor" /> : <i />}</span>
      <span className="rev-item">
        <span className="row">
          <b>#{row.revision}</b>
          <time>{time(row.updatedAt)}</time>
          <span className="spacer" />
          <span className="rev-tag">{label}</span>
        </span>
        <strong className="ellipsis">{mark?.name ?? t(operations[row.operation])}</strong>
        <span className="rev-meta ellipsis" title={fullName(row.author, t)}>
          {byline(row.author, t)}
          {mark ? " · " + t(operations[row.operation]) : ""}
        </span>
        {extra}
      </span>
    </Button>
  )
}

export function Stamp({ row }: { row: Revision }) {
  const t = useT(),
    { full } = useDates()
  const mark = row.checkpoint
  return (
    <div className="rev-stamp" data-marker={mark?.color}>
      <div className="row">
        <span className="rev-number">#{row.revision}</span>
        {mark && <Bookmark className="rev-bookmark" size={18} fill="currentColor" />}
        <h1>{mark?.name ?? t(operations[row.operation])}</h1>
      </div>
      <p className="rev-meta">
        {mark && t(operations[row.operation]) + " · "}
        {t("revSavedBy")} <bdi>{fullName(row.author, t)}</bdi> · {full(row.updatedAt)}
        {row.sourceRevision && " · " + t("revFrom") + " #" + row.sourceRevision}
      </p>
      {mark && (
        <div className="rev-caption">
          {mark.note && <p dir="auto">{mark.note}</p>}
          <small>
            {t("revPinned")} <bdi>{fullName(mark.author, t)}</bdi> · {full(mark.createdAt)}
          </small>
        </div>
      )}
    </div>
  )
}
