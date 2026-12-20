import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowRight,
  Check,
  CheckCheck,
  ChevronDown,
  FileDiff,
  Minus,
  Plus,
  TriangleAlert,
  X,
} from "lucide-react"
import { eventCall } from "./chronologyApi"
import { failure, useT } from "./i18n"
import { Icon, Menu, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { sceneLabel, type Project, type StoryEvent } from "./model"
import {
  formatStoryTime,
  span,
  type ChronologyIndex,
  type ContinuityIssue,
  type eventSources,
} from "./chronologyModel"
import {
  count,
  impact,
  linkIds,
  links,
  requests,
  reviewRows,
  scalars,
  selectMember,
  selectRows,
  type Field,
  type LinkField,
  type Picks,
  type Preview,
  type Row,
} from "./eventReview"
import "./eventReview.css"

const labels = {
  title: "title",
  description: "description",
  location: "location",
  status: "status",
  addCast: "erAddCast",
  removeCast: "erRemoveCast",
  addStorylines: "erAddThreads",
  removeStorylines: "erRemoveThreads",
} as const
const fields = [...scalars, ...links]
type Props = {
  project: Project
  events: StoryEvent[]
  sources: ReturnType<typeof eventSources>
  index: ChronologyIndex
  selected?: string
  close: () => void
  apply: (value: Preview, id: string) => void
}
type Form = { row: Row; index: ChronologyIndex; picks: Picks; set: (p: Picks) => void }

function Members({ row, index, picks, set, field }: { field: LinkField } & Form) {
  const t = useT()
  const ids = linkIds(row, field)
  const names = field === "addCast" || field === "removeCast" ? index.cast : index.arcs
  const picked = picks.get(row.event.id)?.get(field)
  const n = count(row, picks, field)
  const add = field === "addCast" || field === "addStorylines"
  const Mark = add ? Plus : Minus
  const seen = new Set<string>(),
    duplicates = new Set<string>()
  for (const id of ids) {
    const name = names.get(id)!
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  return (
    <div className="er-group">
      <div className="row er-label">
        <SelectionMark
          label={t(labels[field])}
          caption
          checked={n === ids.length}
          partial={n > 0 && n < ids.length}
          set={(on) => set(selectRows(picks, [row], on, field))}
        />
        <span>
          {n} / {ids.length}
        </span>
      </div>
      <div className="er-people">
        <Windowed items={ids} label={t(labels[field])} size={10}>
          {(id) => {
            const name = names.get(id)!
            const label = duplicates.has(name) ? name + " · " + id : name
            return (
              <div className="row" key={id}>
                <Mark className={add ? "er-plus" : "er-minus"} size={14} />
                <SelectionMark
                  label={label}
                  caption
                  checked={picked === true || !!picked?.has(id)}
                  set={(on) => set(selectMember(picks, row, field, id, on))}
                />
              </div>
            )
          }}
        </Windowed>
      </div>
    </div>
  )
}

function Details({ row, index, picks, set }: Form) {
  const t = useT()
  const { event, source } = row
  const selected = count(row, picks)
  const scene = index.scenes.get(source.sceneId)!
  const values = (item: typeof source | StoryEvent) => ({
    title: item.title,
    description: item.description || "—",
    status: t(item.status),
    location: item.locationId ? index.locations.get(item.locationId) : t("wtUnset"),
  })
  const old = values(event),
    next = values(source)
  return (
    <>
      <div className="er-heading">
        <h2>
          {sceneLabel(scene, scene.index)} · {source.title}
        </h2>
        <SelectionMark
          caption
          label={t("erEvent")}
          checked={selected === row.total}
          partial={selected > 0 && selected < row.total}
          set={(on) => set(selectRows(picks, [row], on))}
        />
      </div>
      <div className="er-values" key={event.id}>
        {scalars.some((k) => row.counts.has(k)) && (
          <div className="er-pair er-columns">
            <strong>{t("storyTimeline")}</strong>
            <ArrowRight size={14} />
            <strong>{t("script")}</strong>
          </div>
        )}
        {scalars.map((field) => {
          if (!row.counts.has(field)) return null
          const selected = !!count(row, picks, field)
          return (
            <div className="er-group" key={field}>
              <div className="row er-label">
                <SelectionMark
                  label={t(labels[field])}
                  caption
                  checked={selected}
                  set={(on) => set(selectRows(picks, [row], on, field))}
                />
              </div>
              <div className="er-pair">
                <p>
                  {old[field]}
                  {field === "location" && old.location === next.location && " · " + event.locationId}
                </p>
                <ArrowRight size={14} />
                <p data-picked={selected}>
                  {next[field]}
                  {field === "location" && old.location === next.location && " · " + source.locationId}
                </p>
              </div>
            </div>
          )
        })}
        {links.map(
          (field) => row.counts.has(field) && <Members key={field} {...{ field, row, index, picks, set }} />,
        )}
      </div>
    </>
  )
}

function Overlaps({
  preview,
  index,
  project,
}: {
  preview: Preview
  index: ChronologyIndex
  project: Project
}) {
  const t = useT()
  const diff = impact(preview)
  const updated = new Map(preview.events.map((e) => [e.id, e]))
  function detail(id: string, added: boolean) {
    const event = (added && updated.get(id)) || index.events.get(id)!
    return (
      <div>
        <strong>{event.title}</strong>
        <small>
          {index.locations.get(event.locationId!)} ·{" "}
          {formatStoryTime(event.start!, project.calendarOrigin, t("storyDay"))}
        </small>
      </div>
    )
  }
  function issues(rows: ContinuityIssue[], added: boolean) {
    const label = t(added ? "erNew" : "erFixed")
    return (
      <div className="er-impact">
        <div className="row er-impact-title">
          {added && rows.length ? <TriangleAlert className="er-minus" size={16} /> : <CheckCheck size={16} />}
          <strong>{label}</strong>
          <span className="spacer" />
          <b>{rows.length}</b>
        </div>
        <Windowed items={rows} size={5} label={label}>
          {(issue, i) => (
            <div className="er-issue" key={i}>
              <div className="row">
                <b>{index.cast.get(issue.characterId!)}</b>
                <span>{span(issue.delta!, t("storyDays"))}</span>
              </div>
              {detail(issue.otherId, added)}
              {detail(issue.eventId, added)}
            </div>
          )}
        </Windowed>
      </div>
    )
  }
  if (!diff)
    return (
      <p role="status" className="er-minus">
        {t("erLimited")}
      </p>
    )
  return (
    <>
      {issues(diff.added, true)}
      {issues(diff.resolved, false)}
    </>
  )
}

export function EventReview({ project, events, sources, index, selected, apply, close }: Props) {
  const t = useT()
  const [initial] = useState(project)
  const [picks, set] = useState<Picks>(new Map())
  const [query, find] = useState("")
  const [only, filter] = useState(false)
  const [chosen, select] = useState(selected)
  const [retry, refresh] = useState(0)
  const { linked, rows } = useMemo(() => reviewRows(index, sources, events), [index, sources, events])
  const plan = useMemo(() => requests(rows, picks), [rows, picks])
  const stale = project !== initial
  const [result, receive] = useState<{
    project: Project
    plan: typeof plan
    value?: Preview
    error?: unknown
  }>()
  const ready = result?.project === project && result.plan === plan ? result : undefined
  useEffect(() => {
    if (stale || !plan?.changes.length) return
    let active = true
    const timer = setTimeout(
      () =>
        eventCall<Preview>("eventReview", { project, changes: plan.changes }).then(
          (value) => {
            if (active) receive({ project, plan, value })
          },
          (error) => {
            if (active) receive({ project, plan, error })
          },
        ),
      150,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [project, plan, retry, stale])
  const needle = query.toLocaleLowerCase().trim()
  const visible = rows.filter(
    ({ event, source }) =>
      (!only || picks.has(event.id)) &&
      (!needle ||
        [event.title, source.title, event.branch, event.id, source.sceneId].some((s) =>
          s.toLocaleLowerCase().includes(needle),
        )),
  )
  const hidden = picks.size - visible.filter((r) => picks.has(r.event.id)).length
  const pos = Math.max(
    0,
    visible.findIndex((r) => r.event.id === chosen),
  )
  const current = visible[pos]
  const value = ready?.value
  const report = useRef<HTMLElement>(null)
  const selectedFilter = useRef<HTMLButtonElement>(null)
  const warning = useMemo(() => {
    if (!value) return ""
    const diff = impact(value)
    return !diff ? t("continuity") + " …" : diff.added.length ? t("erNew") + " · " + diff.added.length : ""
  }, [value, t])
  const toolbar = fields.flatMap((field) => {
    const n = visible.filter((r) => r.counts.has(field)).length
    return n ? [{ id: field, label: t(labels[field]) + " · " + n }] : []
  })
  const time = (e: StoryEvent) =>
    e.start === undefined ? t("unscheduled") : formatStoryTime(e.start, project.calendarOrigin, t("storyDay"))
  return (
    <Modal.Backdrop
      className="proof-layer"
      isOpen
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog aria-label={t("erReview")} className="er-desk">
          <header className="row er-bar">
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
            <strong className="ellipsis">{t("erReview")}</strong>
            <span className="spacer" />
            {warning && (
              <Button
                size="sm"
                variant="ghost"
                className="er-alert"
                onPress={() => {
                  report.current?.focus({ preventScroll: true })
                  report.current?.scrollIntoView({ block: "start" })
                }}
              >
                <TriangleAlert />
                {warning}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              isDisabled={!picks.size}
              onPress={() => {
                // The clear button disables itself. Keep keyboard focus in the dialog.
                selectedFilter.current?.focus({ preventScroll: true })
                set(new Map())
                filter(false)
              }}
            >
              {t("findExclude")}
            </Button>
            <Button
              size="sm"
              isDisabled={stale || !value || !picks.size}
              aria-label={t("recApplyButton")}
              onPress={() => {
                if (!stale && value)
                  apply(value, current && picks.has(current.event.id) ? current.event.id : value.events[0].id)
              }}
            >
              <Check />
              {t("recApplyButton")}
              <span className="er-total">{picks.size}</span>
            </Button>
          </header>
          {stale ? (
            <p role="alert" className="problem">
              {t("staleEdit")}
            </p>
          ) : (
            <div className="er-layout">
              <aside className="er-sidebar">
                <div className="er-tools">
                  <div className="row">
                    <strong>
                      {t("erDifferent")} · {visible.length}
                    </strong>
                    <span className="spacer" />
                    <Button
                      size="sm"
                      variant={only ? "secondary" : "ghost"}
                      ref={selectedFilter}
                      aria-pressed={only}
                      onPress={() => {
                        filter(!only)
                        find("")
                      }}
                    >
                      {t("bdCount")} · {picks.size}
                    </Button>
                  </div>
                  <WorldSearch label={t("eventSearch")} value={query} update={find} />
                  {!!toolbar.length && (
                    <Menu
                      label={t("erField")}
                      style="er-menu"
                      items={toolbar}
                      select={(id) => set(selectRows(picks, visible, true, id as Field))}
                    >
                      {t("erField")}
                      <ChevronDown />
                    </Menu>
                  )}
                </div>
                <nav aria-label={t("erEvents")}>
                  <Windowed
                    items={visible}
                    size={20}
                    label={t("erEvents")}
                    cursor={{ index: pos, select: (r) => select(r.event.id) }}
                  >
                    {(r) => {
                      const n = count(r, picks)
                      return (
                        <Button
                          key={r.event.id}
                          variant="ghost"
                          size="sm"
                          aria-label={r.event.title}
                          aria-current={current === r ? "true" : undefined}
                          onPress={() => select(r.event.id)}
                        >
                          <i style={{ background: r.event.color }} />
                          <span>
                            <strong className="ellipsis">{r.event.title}</strong>
                            <small className="ellipsis">
                              {[time(r.event), r.event.branch].filter(Boolean).join(" · ")}
                            </small>
                          </span>
                          <span className="er-score" data-picked={!!n}>
                            {n} / {r.total}
                          </span>
                        </Button>
                      )
                    }}
                  </Windowed>
                </nav>
                <div className="er-source">
                  <b>
                    {t("erEvents")} · {linked}
                  </b>
                  <p>{t("erScope")}</p>
                </div>
              </aside>
              <main className="er-body">
                {current ? (
                  <Details row={current} {...{ picks, set, index }} />
                ) : (
                  <div className="er-empty">
                    <FileDiff size={28} />
                    <p>{t(rows.length ? "noResults" : linked ? "erMatching" : "erScope")}</p>
                  </div>
                )}
              </main>
              <aside className="er-summary">
                <section>
                  <strong>{t("dvPreview")}</strong>
                  <div className="row">
                    <span>{t("erSelected")}</span>
                    <b>{picks.size}</b>
                  </div>
                  <div className="row">
                    <span>{t("erDiff")}</span>
                    <b>{plan?.total ?? "—"}</b>
                  </div>
                  {hidden > 0 && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => {
                        filter(true)
                        find("")
                      }}
                    >
                      {t("erHidden")} · {hidden}
                    </Button>
                  )}
                  <p>{t("erHint")}</p>
                </section>
                <section ref={report} tabIndex={-1} aria-label={t("continuity")}>
                  <h3>{t("continuity")}</h3>
                  {!picks.size ? (
                    <p>{t("erChoose")}</p>
                  ) : !plan ? (
                    <p className="er-minus" role="alert">
                      {t("eventTooMany")}
                    </p>
                  ) : ready?.error ? (
                    <div role="alert">
                      <p className="er-minus">{failure(t, ready.error)}</p>
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() => {
                          receive(undefined)
                          refresh(retry + 1)
                        }}
                      >
                        {t("retry")}
                      </Button>
                    </div>
                  ) : value ? (
                    <Overlaps {...{ index, project, preview: value }} />
                  ) : (
                    <Spinner size="sm" aria-label={t("loading")} />
                  )}
                </section>
              </aside>
            </div>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
