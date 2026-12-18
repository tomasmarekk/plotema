import { useState, useEffect, useMemo, useRef } from "react"
import { Button, Spinner, Checkbox, Label } from "@heroui/react"
import { ChevronDown, Languages, RotateCcw, TextCursorInput, UserRound } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { type Project } from "./model"
import { Emphasized } from "./Emphasized"
import { Wording } from "./MergeComparison"
import { LineChange, RestoreImpact } from "./LineChange"
import { Menu } from "./ui"
import { Stamp, RevisionRow, useDates } from "./RevisionParts"
import {
  changeLabels,
  currentLine,
  changedWording,
  localeOptions,
  restoreReason,
  wording,
  fullName,
  type Revision,
  type LineTarget,
  type LineSource,
  type LineEvent,
  type LinePage,
  type LineVersion,
} from "./historyModel"

type Props = {
  rows: Revision[]
  project: LineSource
  target: LineTarget
  busy: boolean
  blocked: boolean
  restore: (from: number, locale: string) => void
}

export function LineHistory({ project, rows, target, busy, blocked, restore }: Props) {
  const t = useT(),
    { date } = useDates()
  const { id, revision } = project
  const { lineId, fromRevision } = target
  const [locale, pick] = useState(target.locale ?? "")
  const [events, set] = useState<LineEvent[]>([])
  const [pinned, pin] = useState<LineEvent>()
  const [next, cursor] = useState<number>()
  const [selected, select] = useState(fromRevision)
  const [textOnly, filter] = useState(false)
  const [loading, wait] = useState(true)
  const [error, fail] = useState<unknown>()
  const [detail, show] = useState(false)
  const request = useRef(0)
  const today = useMemo(() => currentLine(project, lineId), [project, lineId])
  const index = useMemo(() => new Map(rows.map((r) => [r.revision, r])), [rows])
  async function load(before?: number) {
    const seq = ++request.current
    wait(true)
    fail(undefined)
    try {
      const read = (before?: number) => call<LinePage>("lineHistory", { id, revision, lineId, before })
      let data = await read(before)
      // Earlier saved projects can have long stretches without this line.
      // Cross empty pages automatically, with a bound on each request chain.
      for (let i = 1; i < 8 && !data.entries.length && data.nextBefore; ++i) {
        if (seq !== request.current) return
        data = await read(data.nextBefore)
      }
      if (seq !== request.current) return
      // A chosen checkpoint need not be an edit to this particular line.
      // Keep that exact snapshot available without assigning writing credit.
      if (!before && fromRevision && !data.entries.some((e) => e.revision === fromRevision)) {
        const snapshot = project.paged
          ? await call<LineSource>("scriptLineSnapshot", { id, revision: fromRevision, lineId })
          : await call<Project>("get", { id, revision: fromRevision })
        if (seq !== request.current) return
        pin({ revision: fromRevision, line: currentLine(snapshot, lineId), changes: [], locales: [] })
      }
      if (seq !== request.current) return
      set((prior) => (before ? [...prior, ...data.entries] : data.entries))
      cursor(data.nextBefore ?? undefined)
    } catch (e) {
      if (seq === request.current) fail(e)
    } finally {
      if (seq === request.current) wait(false)
    }
  }
  useEffect(() => {
    void load()
    return () => {
      request.current++
    }
  }, [id, revision, lineId, fromRevision])
  const locales = localeOptions(today, pinned ? [...events, pinned] : events, target.locale)
  const shown = events.filter((e) => !textOnly || changedWording(e, locale))
  const extra =
    !textOnly && pinned && !events.some((e) => e.revision === pinned.revision) ? pinned : undefined
  const entries = extra ? [extra, ...shown] : shown
  const selectedEntry = entries.find((e) => e.revision === selected)
  const active = selectedEntry ?? entries.find((e) => !restoreReason(today, e, locale)) ?? entries[0]
  const last = events.find((e) => changedWording(e, locale))
  const writer = last && index.get(last.revision)
  const row = active && index.get(active.revision)
  const reason = active && restoreReason(today, active, locale)
  const current = wording(today, locale)
  const prior = wording(active?.line, locale)
  return (
    <section className="rev-layout" data-detail={detail}>
      <aside className="rev-list">
        <div className="rev-tools">
          <div className="row spread">
            <strong>{t("revLineChanges")}</strong>
            <small>
              {shown.length}
              {next ? "+" : ""}
            </small>
          </div>
          {!!locales.size && (
            <Menu
              label={t("translation")}
              style="rev-locale"
              items={[
                { id: "*", label: t("revSource"), icon: <TextCursorInput /> },
                ...[...locales.values()].map((l) => ({ id: l, label: l, icon: <Languages /> })),
              ]}
              select={(id) => {
                pick(id === "*" ? "" : id)
                select(undefined)
              }}
            >
              <Languages />
              {locale || t("revSource")}
              <ChevronDown />
            </Menu>
          )}
          <Checkbox
            isSelected={textOnly}
            onChange={(value) => {
              filter(value)
              select(undefined)
            }}
          >
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              <Label>{t("revTextOnly")}</Label>
            </Checkbox.Content>
          </Checkbox>
        </div>
        <div className="rev-timeline">
          {entries.map((event, i) => {
            const r = index.get(event.revision)
            if (!r) return null
            const text = wording(event.line, locale)
            const day = date(r.updatedAt)
            const label =
              event === extra ? t("revFrom") : event.changes.map((c) => t(changeLabels[c])).join(" · ")
            return (
              <div key={event.revision}>
                {(i === 0 ||
                  entries[i - 1] === extra ||
                  day !== date(index.get(entries[i - 1].revision)!.updatedAt)) && <h3>{day}</h3>}
                <RevisionRow
                  row={r}
                  active={event === active}
                  select={() => {
                    select(event.revision)
                    show(true)
                  }}
                  disabled={busy}
                  label={label}
                  extra={
                    <span dir="auto" className="rev-excerpt">
                      {text?.slice(0, 240) || t(text === undefined ? "revNoText" : "mergeNone")}
                    </span>
                  }
                />
              </div>
            )
          })}
          {loading && <Spinner className="rev-spinner" size="sm" aria-label={t("loading")} />}
          {!loading && !entries.length && !error && !next && <p className="rev-empty">{t("revEmpty")}</p>}
          {!!error && (
            <p role="alert" className="rev-alert">
              {failure(t, error)}
            </p>
          )}
          {!!(next || error) && (
            <Button
              size="sm"
              fullWidth
              variant="tertiary"
              isDisabled={busy || loading}
              onPress={() => void load(next)}
            >
              {t("revLoad")}
            </Button>
          )}
        </div>
      </aside>
      {row && active && (
        <section className="rev-content">
          <div className="rev-controls row">
            <Button size="sm" variant="ghost" className="rev-phone" onPress={() => show(false)}>
              {t("back")}
            </Button>
            <span className="rev-meta">{locale || t("revSource")}</span>
            {writer && (
              <span className="rev-credit row">
                <UserRound size={14} />
                <span>
                  {t("revSavedText")} · <bdi>{fullName(writer.author, t)}</bdi> · #{writer.revision}
                </span>
              </span>
            )}
          </div>
          <div className="rev-scroll" key={active.revision + ":" + locale}>
            <div className="rev-page">
              <Stamp row={row} />
              <div className="rev-event row">
                {active.changes.map((c) => (
                  <span key={c}>{t(changeLabels[c])}</span>
                ))}
                {active.locales.map((l) => (
                  <bdi key={l}>{l}</bdi>
                ))}
                {active.changes.length > 0 && active.revision > 1 && (
                  <LineChange project={project} lineId={lineId} revision={active.revision} />
                )}
              </div>
              <div className="rev-texts">
                <Passage
                  label={t(active.revision === revision ? "revision" : "revPrevious")}
                  n={active.revision}
                  line={active.line}
                  text={prior}
                  other={current}
                  locale={locale}
                />
                <Passage
                  label={t("revHead")}
                  n={revision}
                  line={today}
                  text={current}
                  other={prior}
                  locale={locale}
                />
              </div>
              {reason && <p className="rev-hint">{t(reason)}</p>}
              {!reason && prior !== undefined && (
                <RestoreImpact project={project} lineId={lineId} replacement={prior} locale={locale} />
              )}
              <Neighbors
                emphasis={active?.line?.emphasis}
                project={project}
                lineId={lineId}
                text={prior}
                today={today}
                locale={locale}
              />
            </div>
          </div>
          <footer className="rev-foot row">
            <div>
              <strong>
                {t("revFrom")} #{active.revision} · {locale || t("revSource")}
              </strong>
              <p>{t(locale ? "revOnlyTranslation" : "revOnlyText")}</p>
            </div>
            <Button
              size="sm"
              isDisabled={!!reason || blocked || active.revision >= revision}
              onPress={() => restore(active.revision, locale)}
            >
              <RotateCcw />
              {t("revUse")}
            </Button>
          </footer>
        </section>
      )}
    </section>
  )
}

function Passage({
  label,
  n,
  line,
  text,
  other,
  locale,
}: {
  label: string
  n: number
  line?: LineVersion | null
  text?: string
  other?: string
  locale: string
}) {
  const t = useT()
  return (
    <section>
      <div className="row">
        <strong>{label}</strong>
        <span className="spacer" />
        <small>#{n}</small>
      </div>
      <p className="rev-meta">
        {line ? [line.sceneTitle, line.speaker || t(line.kind)].join(" · ") : t("removed")}
      </p>
      <Wording
        text={text ?? ""}
        from={other ?? ""}
        missing={text === undefined}
        emphasis={locale ? undefined : line?.emphasis}
      />
      {line?.timing && (
        <small>
          {t("tmSpan")} {line.timing.durationMs ?? t("tmEstimate")} · {t("tmGap")} {line.timing.gapMs ?? 0}
        </small>
      )}
      {locale && line && (
        <div className="rev-original">
          <small>{t("revSource")}</small>
          <p dir="auto">
            <Emphasized text={line.text} emphasis={line.emphasis} />
          </p>
        </div>
      )}
    </section>
  )
}

function Neighbors({
  emphasis,
  project,
  lineId,
  text,
  today,
  locale,
}: {
  project: LineSource
  lineId: string
  text?: string
  emphasis?: LineVersion["emphasis"]
  today?: LineVersion
  locale: string
}) {
  const t = useT()
  if (!today || today.kind === "choices" || text === undefined || locale) return null
  const scene = project.scenes.find((s) => s.id === today.sceneId)
  if (!scene || scene.blocks.length === 1) return null
  const i = scene.blocks.findIndex((b) => b.id === lineId)
  return (
    <section className="rev-neighbors">
      <strong>
        {t("revContext")} · {scene.title}
      </strong>
      {scene.blocks.slice(Math.max(0, i - 2), i + 3).map((b) => (
        <div data-current={b.id === lineId} key={b.id}>
          <small>{project.characters.find((c) => c.id === b.speaker)?.name || t(b.kind)}</small>
          <p dir="auto">
            <Emphasized
              text={b.id === lineId ? text : b.text}
              emphasis={b.id === lineId ? emphasis : b.emphasis}
            />
          </p>
        </div>
      ))}
    </section>
  )
}
