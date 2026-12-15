import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input } from "@heroui/react"
import { ArrowRight, ArrowUpRight, ChevronDown, ListChecks, Search, X } from "lucide-react"
import { Language, useT, type Translate } from "./i18n"
import { Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import { sceneLabel } from "./model"
import { type DialogueRow } from "./grid"
import { formatClock } from "./timing"
import {
  workloadText,
  workloadStatus,
  columns,
  changes,
  matchingLines,
  tags,
  value,
  type Metric,
  type GroupRow,
  type Report,
  type WorkRow,
} from "./workloadModel"

export function metricTitle(t: Translate, key: Metric) {
  return key === "both"
    ? t("all")
    : key === "translated"
      ? t("translation")
      : key === "lines"
        ? t("wlCurrent")
        : t(columns[key])
}

function Version({ row, locale, was }: { row: DialogueRow; locale: string; was?: boolean }) {
  const t = useT()
  const actor = row.speaker?.profile?.actor?.trim()
  return (
    <div className={was ? "wl-version wl-old" : "wl-version"}>
      <div className="wl-speaker">
        <b>{row.speaker?.name || t("noteUnassigned")}</b>
        {actor && <span>{actor}</span>}
        {was && <small>{t("spBefore")}</small>}
      </div>
      <div className="wl-caption">
        {sceneLabel(row.scene, row.sceneIndex)} · {row.scene.title}
      </div>
      <p dir="auto">{row.block.text}</p>
      {locale && (
        <p dir="auto" className="wl-translation">
          <small>{locale}</small> {workloadText(row, locale) || t("wlTargetMissing")}
        </p>
      )}
    </div>
  )
}

type DetailProps = {
  data: Report
  groups: GroupRow[]
  rows: WorkRow[]
  index: number | null
  metric: Metric
  inspect: (index: number | null, metric: Metric) => void
  open: (scene: string, id: string) => void
  mark: (rows: DialogueRow[]) => void
}

function Reading({
  row,
  data,
  groups,
  index,
  open,
}: Pick<DetailProps, "data" | "groups" | "index" | "open"> & { row: WorkRow }) {
  const t = useT(),
    { current, prior, line } = row
  const { locale } = data
  const info = data.baseline ? tags(row, index) : []
  const transfer = current && prior && line.group !== line.priorGroup
  const old = !!(current && prior && (line.edited || line.recast || line.moved))
  const status = current ? workloadStatus(current, locale) : undefined
  return (
    <article className="wl-reading" data-id={line.id}>
      <div className="wl-meta">
        <code>{line.id}</code>
        {current && (
          <Icon label={t("cbOpen") + " · " + line.id} run={() => open(current.scene.id, line.id)}>
            <ArrowUpRight />
          </Icon>
        )}
      </div>
      {transfer && (
        <div className="wl-transfer">
          <span>{groups[line.priorGroup!].name}</span>
          <ArrowRight />
          <span>{groups[line.group!].name}</span>
        </div>
      )}
      {info.length > 0 && (
        <div className="wl-tags">
          {info.map((k) => (
            <span key={k} data-kind={k}>
              {t(columns[k])}
            </span>
          ))}
        </div>
      )}
      {prior && (old || !current) && <Version row={prior} locale={locale} was />}
      {current && <Version row={current} locale={locale} />}
      <div className="wl-line-state">
        <span title={t("wlSourceTime")}>
          {line.estimated ? "≈ " : ""}
          {formatClock(line.speechMs)}
        </span>
        {status && <span title={t("status")}>{status === "missing" ? t("locMissing") : t(status)}</span>}
        {current && (
          <span title={t("wlSourceVoice")} data-kind={current.block.meta?.voice}>
            {t(current.block.meta?.voice ?? "pending")}
          </span>
        )}
      </div>
    </article>
  )
}

export function WorkloadDetail({ data, groups, rows, metric, index, inspect, open, mark }: DetailProps) {
  const t = useT(),
    lang = useContext(Language)
  const [query, search] = useState("")
  const list = useRef<HTMLDivElement>(null)
  const current = index === null ? undefined : groups[index]
  const c = current?.counts ?? data.totals
  const options: Metric[] = ["lines", "notFinal", "remaining", "pickup", "pending", "recorded"]
  if (data.locale) options.push("missing", "translated")
  options.push("draft", "review", "final", "estimated")
  if (data.baseline) options.push("beforeLines", "both", ...changes)
  const matches = useMemo(
    () => matchingLines(rows, index, metric, data.locale, query),
    [rows, index, metric, data.locale, query],
  )
  const batch = useMemo(() => {
    const active: DialogueRow[] = []
    let words = 0,
      target = 0,
      ms = 0,
      estimated = false
    for (const { current, line } of matches) {
      if (!current) continue
      active.push(current)
      words += line.words
      target += line.targetWords
      ms += line.speechMs
      estimated ||= line.estimated
    }
    return { active, words, target, ms, estimated }
  }, [matches])
  const { active } = batch
  useLayoutEffect(() => search(""), [metric, index])
  const id = String(index) + "/" + metric + "/" + query
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [id, rows])
  return (
    <aside className="wl-detail" aria-label={t("wlDetails")}>
      <header>
        <div className="wl-bar">
          <strong title={current?.name}>{current?.name ?? t("wlAllGroups")}</strong>
          {index !== null && (
            <Icon label={t("wlAllGroups")} run={() => inspect(null, metric)}>
              <X />
            </Icon>
          )}
        </div>
        <div className="wl-bar">
          <Menu
            style="wl-metric"
            label={t("wlMetric")}
            items={options.map((k) => {
              const count = k === "both" ? undefined : k === "translated" ? c.lines - c.missing : value(c, k)
              return {
                id: k,
                label: metricTitle(t, k) + (count === undefined ? "" : " · " + count.toLocaleString(lang)),
              }
            })}
            select={(k) => inspect(index, k as Metric)}
          >
            <span>{metricTitle(t, metric)}</span>
            <b>{matches.length.toLocaleString(lang)}</b>
            <ChevronDown />
          </Menu>
        </div>
        <div className="wl-find">
          <Search />
          <Input
            aria-label={t("wlLineSearch")}
            placeholder={t("wlLineSearch")}
            value={query}
            maxLength={256}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <Icon label={t("clear")} run={() => search("")}>
              <X />
            </Icon>
          )}
        </div>
      </header>
      <div ref={list} className="wl-readings">
        {!matches.length && <p className="wl-empty">{t("wlNoLines")}</p>}
        <Windowed key={id} items={matches} size={12} label={t("wlDetails")}>
          {(row) => <Reading key={row.line.id} {...{ row, data, index, groups, open }} />}
        </Windowed>
      </div>
      <footer>
        {active.length > 0 && (
          <div className="wl-batch" aria-label={t("wlCurrent")} role="group">
            <span title={t("wlSourceWords")}>
              {t("wlSourceWords")} <b>{batch.words.toLocaleString(lang)}</b>
            </span>
            {data.locale && (
              <span title={t("wlTargetWords")}>
                {t("wlTargetWords")} <b>{batch.target.toLocaleString(lang)}</b>
              </span>
            )}
            <span title={t("wlSourceTime")} aria-label={t("wlSourceTime")}>
              {batch.estimated && <span title={t("wlEstimate")}>≈ </span>}
              <b>{formatClock(batch.ms)}</b>
            </span>
          </div>
        )}
        <Button size="sm" isDisabled={!active.length} onPress={() => mark(active)}>
          <ListChecks />
          {t("wlShow")} · {active.length.toLocaleString(lang)}
        </Button>
      </footer>
    </aside>
  )
}
