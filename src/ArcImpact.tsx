import { useEffect, useMemo, useState } from "react"
import { Button, SearchField, Spinner, Tabs } from "@heroui/react"
import { ArrowLeft, Check, ListChecks, RefreshCw, TriangleAlert } from "lucide-react"
import { call } from "./api"
import {
  arcImpact,
  filterImpact,
  type ArcImpact,
  type ArcVisits,
  type Checkpoint,
  type Proposal,
} from "./arcImpactModel"
import { level } from "./characterArc"
import { failure, useT } from "./i18n"
import type { ArcPoint, CharacterArc } from "./model"
import { Popup, Icon } from "./ui"
import { Windowed } from "./Windowed"
import "./arcImpact.css"

type Context = {
  id: string
  revision: number
  original?: CharacterArc
  arc: CharacterArc
  point?: ArcPoint
  remove: boolean
  busy?: boolean
}

type Snapshot = { key: string; data?: ArcVisits; error?: unknown }

export function useArcImpact({ id, revision, original, arc, point, remove, busy }: Context) {
  const t = useT()
  const [snapshot, set] = useState<Snapshot>()
  const [attempt, reload] = useState(0)
  const [opened, show] = useState(false)
  const arcId = original?.id
  const key = JSON.stringify([id, revision, arcId, attempt])
  const current = snapshot?.key === key ? snapshot : undefined
  const requested = !!arcId && !!id && revision > 0
  useEffect(() => {
    if (!requested) return
    let live = true
    void call<ArcVisits>("storyTestArcVisits", { id, revision, arcId }).then(
      (data) => {
        if (live) set({ key, data })
      },
      (error) => {
        if (live) set({ key, error })
      },
    )
    return () => {
      live = false
    }
  }, [id, revision, arcId, key, requested])

  // Narrative prose and authored expectations cannot change the outcome of
  // previously captured checks. Recompute only for placement or level changes.
  const { initial, characterId } = arc
  const pointId = point?.id,
    sceneId = point?.sceneId,
    value = point?.value
  const report = useMemo(() => {
    if (!original || !current?.data?.tests.length) return
    let change: Proposal
    if (remove) change = pointId ? { kind: "removePoint", pointId } : { kind: "removeArc" }
    else if (pointId && value !== undefined)
      change = { kind: "point", point: { id: pointId, value, sceneId } }
    else change = { kind: "arc", initial, characterId }
    return arcImpact(current.data, original, change)
  }, [current, original, pointId, value, sceneId, initial, characterId, remove])
  const refresh = () => reload((n) => n + 1)
  let leading
  if (requested && !current) leading = <Spinner className="ai-pending" size="sm" aria-label={t("caImpact")} />
  else if (current?.error || report) {
    const label = current?.error
      ? "qaUnavailable"
      : report?.broken
        ? "ixNew"
        : report?.fixed
          ? "ixFixed"
          : "revCheckpoints"
    const total = report?.broken || report?.fixed || report?.rows.length
    const warn = !!current?.error || !!report?.broken
    leading = (
      <Button
        size="sm"
        type="button"
        isDisabled={busy}
        variant="ghost"
        className="ai-trigger"
        data-warn={warn}
        onPress={() => show(true)}
        aria-label={t("caImpact") + " · " + t(label) + (total ? " · " + total : "")}
      >
        {warn ? <TriangleAlert size={15} /> : <ListChecks size={15} />}
        <span>{t(label)}</span>
        {total}
      </Button>
    )
  }
  const dialog =
    opened && requested ? (
      <Preview
        key="impact"
        title={original!.title}
        report={report}
        data={current?.data}
        error={current?.error}
        close={() => show(false)}
        refresh={refresh}
      />
    ) : null
  return { leading, dialog }
}

function Reading({
  label,
  values,
  issue,
}: {
  label: string
  values?: { arrival: number; after: number }
  issue?: string
}) {
  const t = useT()
  return (
    <div>
      <small>{label}</small>
      <strong>
        {values ? level(values.arrival) + " → " + level(values.after) : (issue ?? t("locMissing"))}
      </strong>
    </div>
  )
}

function Comparison({ row }: { row: Checkpoint }) {
  const t = useT()
  const { effect, test, site, check, proposed, before } = row
  const issue = effect === "ixMiss" || effect === "qaMoved" ? t(effect) : undefined
  return (
    <article className="ai-check" data-effect={effect}>
      <header className="row">
        <strong dir="auto">{test.name}</strong>
        <span>
          {effect === "ixNew" || effect === "ixFail" ? (
            <TriangleAlert size={13} />
          ) : !issue ? (
            <Check size={13} />
          ) : null}
          {t(effect === "ixNew" ? "caNewFailure" : effect)}
        </span>
      </header>
      <div className="ai-scene">
        {t("cpStep")} {check.step + 1} · <bdi>{site.title || site.sceneId}</bdi>
        {row.point && (
          <>
            {" "}
            · <bdi>{row.point}</bdi>
          </>
        )}
      </div>
      <section className="ai-levels">
        <Reading label={t("qaExpected")} values={check} />
        <Reading label={t("currentVersion")} values={before} issue={issue} />
        <Reading label={t("draft")} values={proposed} issue={issue} />
      </section>
      {!issue && !proposed && <small>{t("qtTurnMissing")}</small>}
      {proposed && before?.arrival !== proposed.arrival && (
        <small>
          {t("caVia")} ·{" "}
          {proposed.source === undefined ? t("caStart") : t("cpStep") + " " + (proposed.source + 1)}
        </small>
      )}
    </article>
  )
}

function Results({ report }: { report: ArcImpact }) {
  const t = useT()
  const [all, choose] = useState(!report.changed.length)
  const [query, search] = useState("")
  const visible = useMemo(() => filterImpact(all ? report.rows : report.changed, query), [all, report, query])
  return (
    <>
      <div className="ai-totals">
        <span data-warn={report.broken > 0}>
          {t("ixNew")} <b>{report.broken}</b>
        </span>
        <span data-repaired={report.fixed > 0}>
          {t("ixFixed")} <b>{report.fixed}</b>
        </span>
        <span>
          {t("ixMiss")} <b>{report.missed}</b>
        </span>
      </div>
      <small>
        {t("caArrival")} → {t("caAfter")}
      </small>
      <Tabs selectedKey={all ? "all" : "changes"} onSelectionChange={(id) => choose(id === "all")}>
        <Tabs.ListContainer>
          <Tabs.List aria-label={t("revCheckpoints")}>
            <Tabs.Tab id="changes">
              {t("changes")} · {report.changed.length}
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="all">
              {t("all")} · {report.rows.length}
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>
      </Tabs>
      {report.rows.length > 3 && (
        <SearchField fullWidth aria-label={t("caImpactSearch")} value={query} onChange={search}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder={t("caImpactSearch")} />
            <SearchField.ClearButton aria-label={t("clear")} />
          </SearchField.Group>
        </SearchField>
      )}
      {!visible.length && <p>{t(query ? "noResults" : "cbKeep")}</p>}
      <Windowed key={String(all) + query} items={visible} label={t("revCheckpoints")} size={6}>
        {(row) => <Comparison key={row.test.testId + ":" + row.check.step} row={row} />}
      </Windowed>
    </>
  )
}

function Preview({
  title,
  report,
  data,
  error,
  close,
  refresh,
}: {
  title: string
  report?: ArcImpact
  data?: ArcVisits
  error?: unknown
  close: () => void
  refresh: () => void
}) {
  const t = useT()
  return (
    <Popup title={t("caImpact")} wide close={close}>
      <section className="ai-report">
        <div className="row">
          <Button size="sm" variant="secondary" onPress={close}>
            <ArrowLeft size={14} />
            {t("back")}
          </Button>
          <strong className="ellipsis" dir="auto">
            {title}
          </strong>
          <span className="spacer" />
          <Icon label={t("qaRefresh")} run={refresh} disabled={!data && !error}>
            <RefreshCw size={15} />
          </Icon>
        </div>
        {error ? (
          <p role="alert">{failure(t, error)}</p>
        ) : !data ? (
          <Spinner size="sm" aria-label={t("loading")} />
        ) : (
          <>
            <small>
              {t("revision")} {data.revision} · {t("qaCases")} {data.tests.length}
            </small>
            <p>{t("caImpactScope")}</p>
            {report ? <Results report={report} /> : <p>{t("cbKeep")}</p>}
          </>
        )}
      </section>
    </Popup>
  )
}
