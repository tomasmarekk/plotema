import { memo, useId, useMemo, useState } from "react"
import { Button, Input, Label, NumberField } from "@heroui/react"
import { AudioLines, CircleAlert, CornerUpLeft, Filter, RotateCcw, Search, Timer, X } from "lucide-react"
import { useT } from "./i18n"
import { number, type Block, type Project, type Scene, type Timing } from "./model"
import { formatClock, hasCueAudio, characterCount, type TimingPlan } from "./timing"
import { followRow, Icon } from "./ui"
import { TimingAudio } from "./TimingAudio"
import { Windowed } from "./Windowed"

export function cueRows(project: Project, scene: Scene, plan: TimingPlan) {
  const cast = new Map(project.characters.map((c) => [c.id, c]))
  return plan.cues.map((cue, i) => {
    const block = scene.blocks[i],
      person = cast.get(block.speaker)
    const amount = block.kind === "dialogue" ? characterCount(cue.text) : 0
    return { i, block, person, cue, amount, rate: (amount * 1000) / (cue.endMs - cue.startMs) }
  })
}
type Row = ReturnType<typeof cueRows>[number]
export function warning(row: Row, limit: number) {
  return row.cue.clamped || row.cue.missing || row.rate > limit
}

// The transport can resize after the active cue mounts. Follow only the
// selected row in this scroller, without moving focus or the outer page.
function followCue(entry: HTMLSpanElement | null) {
  const row = entry?.closest(".tc-row")
  const list = row?.closest(".tc-rows")
  if (row && list) return followRow(row, list)
}

export const CueList = memo(function CueList({
  rows,
  selected,
  select,
  open,
  limit,
  active,
}: {
  rows: Row[]
  selected: string
  select: (id: string) => void
  open: (id: string) => void
  limit: number
  active: string
}) {
  const t = useT()
  const prefix = useId()
  const [query, search] = useState(""),
    [only, filter] = useState(false)
  const q = query.trim().toLocaleLowerCase()
  const hits = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!only || warning(r, limit)) &&
          (!q ||
            [r.i + 1, r.cue.text, r.person?.name, t(r.block.kind)]
              .join("\n")
              .toLocaleLowerCase()
              .includes(q)),
      ),
    [q, rows, only, limit, t],
  )
  const at = hits.findIndex((r) => r.cue.lineId === selected)
  const flagged = rows.filter((r) => warning(r, limit)).length
  return (
    <aside className="tc-list" aria-label={t("tmCues")}>
      <div className="tc-filter row">
        <div className="row search">
          <Search size={14} />
          <Input
            aria-label={t("tmSearch")}
            placeholder={t("tmSearch")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {!!query && (
            <Icon label={t("clear")} run={() => search("")}>
              <X />
            </Icon>
          )}
        </div>
        <Button
          size="sm"
          variant={only ? "secondary" : "ghost"}
          aria-label={t("tmWarnings") + " · " + flagged}
          aria-pressed={only}
          onPress={() => filter(!only)}
        >
          <Filter />
          {flagged}
        </Button>
      </div>
      <div className="tc-columns row">
        <span>{t("tmStart")}</span>
        <span>
          {t("tmCues")} · {hits.length}
        </span>
      </div>
      <div className="tc-rows">
        {hits.length === 0 && <small>{t("empty")}</small>}
        <Windowed
          items={hits}
          key={Math.floor(at / 45) + "-" + q + "-" + only}
          label={t("tmCues")}
          size={45}
          initialIndex={Math.max(at, 0)}
        >
          {({ cue, block, person, i, rate }) => {
            const title = person?.name || t(block.kind)
            const audio = hasCueAudio(cue, block)
            const id = prefix + "-" + i
            const issues = [
              cue.clamped && t("tmClamped"),
              cue.missing && t("tmMissing"),
              rate > limit && t("tmFast"),
            ].filter(Boolean)
            return (
              <div key={cue.lineId} className="tc-row" data-running={cue.lineId === active}>
                <Button
                  variant="ghost"
                  className="tc-select"
                  aria-labelledby={id + "-title"}
                  aria-describedby={id + "-time " + id + "-flags " + id + "-text"}
                  aria-current={cue.lineId === selected}
                  onPress={() => select(cue.lineId)}
                  onDoubleClick={() => open(cue.lineId)}
                />
                <time id={id + "-time"}>{formatClock(cue.startMs)}</time>
                <span className="tc-entry" ref={cue.lineId === selected ? followCue : undefined}>
                  <span className="row">
                    <i style={{ background: person?.color }} />
                    <b className="ellipsis" id={id + "-title"}>
                      <span className="sr-only">{t("tmCue")} {i + 1} · </span>
                      {title}
                    </b>
                    <span className="spacer" />
                    {audio && <AudioLines size={13} />}
                    {cue.estimated && <Timer size={13} />}
                    {issues.length > 0 && <CircleAlert className="tc-warn" size={13} />}
                  </span>
                  <span id={id + "-flags"} className="sr-only">
                    {[audio && t("audio"), cue.estimated && t("tmEstimate"), ...issues]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <span id={id + "-text"} dir="auto">
                    {cue.text || t("emptyBlock")}
                  </span>
                </span>
              </div>
            )
          }}
        </Windowed>
      </div>
    </aside>
  )
})

function Milliseconds({
  label,
  value,
  min,
  onChange,
  max = 3600000,
}: {
  label: string
  value: number
  min: number
  max?: number
  onChange: (n: number) => void
}) {
  return (
    <NumberField
      fullWidth
      minValue={min}
      maxValue={max}
      value={value}
      formatOptions={{ useGrouping: false, maximumFractionDigits: 0 }}
      onChange={(n) => {
        if (Number.isFinite(n)) onChange(Math.round(n))
      }}
    >
      <Label>{label}</Label>
      <NumberField.Group>
        <NumberField.DecrementButton />
        <NumberField.Input aria-label={label} />
        <NumberField.IncrementButton />
      </NumberField.Group>
    </NumberField>
  )
}

export const Inspector = memo(function Inspector({
  project,
  row,
  audioLanguage,
  denied,
  playing,
  limit,
  setLimit,
  edit,
  pickAudio,
  paged,
  open,
}: {
  project: Project
  row: Row
  audioLanguage: string
  denied?: () => void
  playing: boolean
  limit: number
  setLimit: (n: number) => void
  edit: (patch: Partial<Timing>) => void
  pickAudio: (block: Block) => void
  paged: boolean
  open: () => void
}) {
  const t = useT()
  const { block, cue, person, i, rate, amount } = row
  const timing = block.timing
  // The clock can lag behind an edit. Replaying its old duration resets the next selection.
  const span = timing?.durationMs ?? cue.endMs - cue.startMs
  const estimated = timing?.durationMs === undefined
  const required = Math.ceil((1000 * amount) / limit)
  return (
    <aside className="tc-inspector" aria-label={t("tmTitle")}>
      <div className="tc-in-head row">
        <b className="ellipsis">
          {t("tmCue")} {number(i)} · {person?.name || t(block.kind)}
        </b>
        <span className="spacer" />
        <Icon
          label={t("tmReset")}
          disabled={!timing?.durationMs && !timing?.gapMs}
          run={() => edit({ durationMs: undefined, gapMs: undefined })}
        >
          <RotateCcw />
        </Icon>
        <Icon label={t("noteGo")} run={open}>
          <CornerUpLeft />
        </Icon>
      </div>
      <div className="tc-settings">
        <div className="tc-bounds row">
          <span>
            {t("tmStart")} <time>{formatClock(cue.startMs)}</time>
          </span>
          <span>
            {t("tmEnd")} <time>{formatClock(cue.endMs)}</time>
          </span>
        </div>
        <div className="tc-pair">
          <Milliseconds
            label={t("tmSpan")}
            value={span}
            min={100}
            onChange={(durationMs) => {
              if (span !== durationMs) edit({ durationMs })
            }}
          />
          <Milliseconds
            label={t("tmGap")}
            value={timing?.gapMs ?? 0}
            min={i === 0 ? 0 : -3600000}
            onChange={(gapMs) => edit({ gapMs })}
          />
        </div>
        <div className="tc-estimate row">
          <Button
            size="sm"
            variant="tertiary"
            isDisabled={estimated}
            onPress={() => edit({ durationMs: undefined })}
          >
            <Timer />
            {t(estimated ? "tmEstimate" : "tmAuto")}
          </Button>
          <small className={cue.clamped ? "tc-warn" : ""}>{t(cue.clamped ? "tmClamped" : "tmOverlap")}</small>
        </div>
        {cue.missing && (
          <small className="tc-warn" role="status">
            {t("tmMissing")}
          </small>
        )}
        <TimingAudio
          key={JSON.stringify([block.id, audioLanguage])}
          paged={paged}
          language={audioLanguage}
          denied={denied}
          pickAudio={pickAudio}
          project={project}
          block={block}
          cue={cue}
          edit={edit}
          playing={playing}
        />
        {block.kind === "dialogue" && (
          <section className="tc-cps">
            <div className="row">
              <b>{t("tmRate")}</b>
              <span className="spacer" />
              <strong className={rate > limit ? "tc-warn" : ""}>{rate.toFixed(1)}</strong>
            </div>
            {rate > limit && <small className="tc-warn">{t("tmFast")}</small>}
            <div className="tc-pair">
              <Milliseconds label={t("tmLimit")} value={limit} min={1} max={100} onChange={setLimit} />
              <Button
                size="sm"
                variant="tertiary"
                isDisabled={required <= span || required > 3600000}
                onPress={() => edit({ durationMs: required })}
              >
                {t("tmFit")}
              </Button>
            </div>
          </section>
        )}
      </div>
    </aside>
  )
})

export function Monitor({
  scene,
  rows,
  active,
  art,
}: {
  scene: Scene
  rows: Row[]
  active: number[]
  art: React.ReactNode
}) {
  const t = useT()
  return (
    <section className="tc-monitor" aria-label={t("tmMonitor")}>
      {art}
      <div className="tc-monitor-meta row">
        <span className="ellipsis">{scene.heading || scene.title}</span>
        <span className="spacer" />
        {active.length > 0 && (
          <span>
            {number(active.at(-1)!)} / {number(rows.length - 1)}
          </span>
        )}
      </div>
      <div className="tc-lines">
        {active.map((i) => {
          const { person, block, cue } = rows[i]
          return (
            <div key={cue.lineId} data-voice={block.kind === "dialogue"}>
              <div className="tc-speaker">
                <i style={{ background: person?.color }} />
                {person?.name || t(block.kind)}
                {cue.missing && <span className="tc-warn"> · {t("tmMissing")}</span>}
              </div>
              <p dir="auto">{cue.text || t("emptyBlock")}</p>
            </div>
          )
        })}
      </div>
    </section>
  )
}
