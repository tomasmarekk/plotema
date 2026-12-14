import { useMemo, useState, useContext } from "react"
import { Button, Input } from "@heroui/react"
import { AlertCircle, Check, ChevronRight, Search } from "lucide-react"
import { Language, useT } from "./i18n"
import { type MergeReview, resultChanges } from "./mergeModel"
import { mergeContext } from "./mergeContext"
import { Wording } from "./MergeComparison"
import { Windowed } from "./Windowed"
import type { Project } from "./model"

export function MergeSummary({ review }: { review: MergeReview }) {
  const t = useT()
  const { preview, local, latest } = review
  const result = preview.result
  const [mine, compare] = useState(false)
  const before = mine ? local : latest
  const label = mine ? t("mergeMine") : t("mergeSaved")
  return (
    <div className="merge-scroll merge-review">
      <div className="merge-page">
        <h1>{t("mergeResult")}</h1>
        {preview.problem || !result ? (
          <p className="merge-alert row" role="alert">
            <AlertCircle size={16} />
            {preview.problem || t("invalid")}
          </p>
        ) : (
          <>
            <p className="merge-meta">{t("mergeReady")}</p>
            {!!preview.notices.length && <ApprovalChanges result={result} notices={preview.notices} />}
            <div className="merge-filter row">
              <small>{t("mergeCompareTo")}</small>
              <Button
                size="sm"
                variant={!mine ? "tertiary" : "ghost"}
                aria-pressed={!mine}
                onPress={() => compare(false)}
              >
                {t("mergeSaved")} · {latest.revision}
              </Button>
              <Button
                size="sm"
                variant={mine ? "tertiary" : "ghost"}
                aria-pressed={mine}
                onPress={() => compare(true)}
              >
                {t("mergeMine")}
              </Button>
            </div>
            <Comparison key={String(mine)} before={before} result={result} label={label} />
          </>
        )}
      </div>
    </div>
  )
}

export function Comparison({
  before,
  result,
  label,
  resultLabel,
}: {
  before: Project
  result: Project
  label: string
  resultLabel?: string
}) {
  const language = useContext(Language)
  const t = useT()
  const [query, search] = useState("")
  const rows = useMemo(() => resultChanges(before, result), [before, result])
  const describe = useMemo(() => mergeContext(before, before, result, t), [before, result, language])
  const q = query.trim().toLowerCase()
  const matches = useMemo(
    () =>
      !q
        ? rows
        : rows.filter((row) => {
            const info = describe(row)
            return [info.title, info.subtitle, info.field, info.local, info.latest].some((text) =>
              text.toLowerCase().includes(q),
            )
          }),
    [q, rows, describe],
  )
  if (!rows.length)
    return (
      <p className="merge-meta row">
        <Check size={16} />
        {t("mergeEqual")}
      </p>
    )
  return (
    <div className="merge-changes">
      <div className="row spread">
        <strong>
          {t("changes")} · {matches.length}
        </strong>
        {rows.length > 4 && (
          <div className="search row">
            <Search size={14} />
            <Input
              aria-label={t("filter")}
              placeholder={t("filter")}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
        )}
      </div>
      {!matches.length && <p>{t("noResults")}</p>}
      <Windowed label={t("changes")} items={matches} size={12} key={q}>
        {(item) => {
          const info = describe(item)
          return (
            <article key={item.id}>
              <div className="row">
                <strong>{info.title}</strong>
                <ChevronRight size={13} />
                <span>{info.field}</span>
                <span className="spacer" />
                <small>
                  {t(item.kind === "add" ? "added" : item.kind === "delete" ? "removed" : "edited")}
                </small>
              </div>
              {info.subtitle && <p className="merge-meta">{info.subtitle}</p>}
              <div className="merge-versions">
                <div>
                  <small>{label}</small>
                  <Wording text={info.local} asset={info.localAsset} missing={false} />
                </div>
                <div>
                  <small>{resultLabel ?? t("mergeResult")}</small>
                  <Wording
                    text={info.latest}
                    from={info.local}
                    asset={info.latestAsset}
                    missing={item.latest == null}
                  />
                </div>
              </div>
            </article>
          )
        }}
      </Windowed>
    </div>
  )
}

function ApprovalChanges({
  result,
  notices,
}: {
  result: Project
  notices: MergeReview["preview"]["notices"]
}) {
  const t = useT()
  const affected = useMemo(() => {
    const flags = new Map(notices.map((v) => [v.lineId, v]))
    return result.scenes.flatMap((s, i) =>
      s.blocks.flatMap((line) => {
        const note = flags.get(line.id)
        return note ? [{ note, title: String(i + 1) + " · " + s.title, text: line.text }] : []
      }),
    )
  }, [result, notices])
  return (
    <div className="merge-notices">
      <strong className="row">
        <AlertCircle size={14} />
        {t("mergeReviewFlags")} · {affected.length}
      </strong>
      <Windowed label={t("mergeReviewFlags")} size={5} items={affected}>
        {({ note, title, text }) => (
          <div key={note.lineId}>
            <span>{title}</span>
            <strong>
              {[
                note.status ? t("review") : "",
                note.pickup ? t("pickup") : "",
                ...note.locales.map((l) => l + " · " + t("review")),
              ]
                .filter(Boolean)
                .join(" / ")}
            </strong>
            <p dir="auto">{text}</p>
          </div>
        )}
      </Windowed>
    </div>
  )
}
