import { useVisibleRecord } from "./useNavigation"
import { useState, useEffect, useMemo } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  CalendarRange,
  CalendarDays,
  CheckCheck,
  CircleDashed,
  Clock3,
  Copy,
  ChevronDown,
  Download,
  FileDiff,
  FileText,
  Filter,
  History,
  Layers3,
  LocateFixed,
  MapPin,
  MoveHorizontal,
  PanelRight,
  Pencil,
  Plus,
  Table2,
  Trash2,
  TriangleAlert,
  Users,
  X,
  CornerDownRight,
  Link2,
} from "lucide-react"
import { useT, failure, type Key } from "./i18n"
import { useWorldRecords, WorldSearch, type EventLink } from "./WorldLinks"
import { uid, sceneLabel, type Scene, type StoryEvent } from "./model"
import { download } from "./api"
import { eventCall } from "./chronologyApi"
import { Windowed } from "./Windowed"
import { Icon, Menu, Popup, SelectionMark, StatusIcon } from "./ui"
import { ChronologyChart } from "./ChronologyChart"
import { ChronologyForm } from "./ChronologyForm"
import { ChronologyList } from "./ChronologyList"
import { CalendarDialog, FilterDialog, ShiftDialog, lensNames } from "./ChronologyTools"
import {
  chronologyIndex,
  suggestedDelay,
  clearLens,
  deleteEvent,
  draftEvent,
  eventLimit,
  eventSources,
  formatStoryTime,
  span,
  visibleEvents,
  withinEventLimits,
  type Continuity,
  type Lens,
} from "./chronologyModel"
import { EventReview } from "./EventReviewDesk"
import { applyEvents } from "./eventReview"
import "./chronology.css"

type Dialog =
  | "import"
  | "filter"
  | "calendar"
  | "review"
  | { remove: StoryEvent }
  | { edit: StoryEvent; isNew: boolean }
  | { ids: string[]; delta: number }
const empty: Continuity = { truncated: false, issues: [] }
export function Chronology({
  scene,
  selected,
  select,
  fromScene,
  link,
}: {
  link?: EventLink
  scene: Scene
  selected: string
  select: (id: string) => void
  fromScene: boolean
}) {
  const { project, change, open, paged } = useWorldRecords(),
    t = useT()
  const index = useMemo(() => chronologyIndex(project), [project])
  const sources = useMemo(() => eventSources(project), [project])
  const [dialog, show] = useState<Dialog | undefined>(() =>
    fromScene ? { edit: sources.fromScene(scene), isNew: true } : undefined,
  )
  const [lens, set] = useState<Lens>(() => (link ? { ...clearLens, [link.field]: link.id } : clearLens))
  const [list, setList] = useState(
    () =>
      index.events.size > 0 &&
      (selected
        ? index.events.get(selected)?.start === undefined
        : !project.events!.some((e) => e.start !== undefined)),
  )
  const [scriptOrder, sort] = useState(false)
  const [focus, requestFocus] = useState(1)
  const [info, inspect] = useState(true)
  const [error, setError] = useState<unknown>()
  // A render can remove a referenced event before the preceding request's effect cleans up.
  const [report, result] = useState<{ events: StoryEvent[]; check: Continuity }>()
  const check = !project.events?.length ? empty : report?.events === project.events ? report.check : undefined
  const [refresh, retry] = useState(0)
  const [checking, checkFailure] = useState<unknown>()
  const [exporting, busy] = useState(false)
  useEffect(() => {
    checkFailure(undefined)
    const events = project.events
    if (!events?.length) return
    result(undefined)
    let active = true
    eventCall<Continuity>("chronology", { project })
      .then((value) => {
        if (active) result({ events, check: value })
      })
      .catch((e) => {
        if (active) {
          paged?.scanFailed(e)
          checkFailure(e)
        }
      })
    return () => {
      active = false
    }
  }, [project, refresh])
  const warnings = useMemo(() => new Set(check?.issues.flatMap((i) => [i.eventId, i.otherId])), [check])
  const events = useMemo(
    () => visibleEvents(index, lens, warnings, list && scriptOrder),
    [index, lens, warnings, list, scriptOrder],
  )
  const current =
    events.find((e) => e.id === selected) ??
    (list ? events[0] : (events.find((e) => e.start !== undefined) ?? events[0]))
  useVisibleRecord("chronology", "event", current?.id)
  const unplaced = useMemo(
    () => [...index.events.values()].filter((e) => e.start === undefined).length,
    [index],
  )
  const missing = sources.missing
  const edits = Object.entries(lensNames(index, lens, t)).filter(([, label]) => !!label)
  const close = () => show(undefined)
  const time = (e: StoryEvent) =>
    e.start === undefined ? t("unscheduled") : formatStoryTime(e.start, project.calendarOrigin, t("storyDay"))
  const duration = (n: number) => span(n, t("storyDays"))
  const issue = (id: string) => check?.issues.filter((i) => i.eventId === id || i.otherId === id) ?? []
  const incoming = (id: string) =>
    [...index.events.values()].filter((e) => e.after.some((a) => a.eventId === id))
  const fail = (key: Key) => setError(t(key))
  function edit(id: string) {
    show({ edit: index.events.get(id)!, isNew: false })
  }
  function add(e: StoryEvent) {
    if (index.events.size >= 10_000) return fail("eventTooMany")
    show({ edit: e, isNew: true })
  }
  function create(start?: number) {
    const e = draftEvent(start)
    add({
      ...e,
      branch: lens.branch,
      sceneId: lens.scene || undefined,
      locationId: lens.location || undefined,
      characterIds: lens.character ? [lens.character] : [],
      storylineIds: lens.arc ? [lens.arc] : [],
    })
  }
  function reveal(id: string, chart = false) {
    if (!events.some((e) => e.id === id)) set(clearLens)
    if (chart || index.events.get(id)?.start === undefined) setList(index.events.get(id)?.start === undefined)
    select(id)
    requestFocus((n) => n + 1)
  }
  function shift(ids: string[], delta: number) {
    show({ ids, delta })
  }
  function save(e: StoryEvent) {
    const next = index.events.has(e.id)
      ? project.events!.map((item) => (item.id === e.id ? e : item))
      : [...(project.events ?? []), e]
    if (!withinEventLimits(next)) return fail("eventTooMany")
    change({ ...project, events: next })
    if (
      !visibleEvents({ ...index, events: new Map([[e.id, e]]) }, lens, warnings, false).length ||
      lens.scope === "continuity"
    )
      set(clearLens)
    if (e.start === undefined) setList(true)
    else if (!index.events.size || unplaced === index.events.size) setList(false)
    select(e.id)
    requestFocus((n) => n + 1)
    close()
  }
  function toggle(scope: string) {
    const next = lens.scope === scope ? "" : scope
    set({ ...lens, scope: next })
    if (next === "unscheduled" || next === "continuity") setList(true)
  }
  async function exportCsv() {
    busy(true)
    try {
      const csv = await eventCall<string>("eventCsv", { project, ids: events.map((e) => e.id) })
      await download(project.title + " - " + t("chronology"), "csv", csv)
    } catch (e) {
      paged?.scanFailed(e)
      setError(e)
    } finally {
      busy(false)
    }
  }
  const controls = { events, warnings, selected: current?.id ?? "", select, edit, shift }
  const editor = { project, change, close }
  const comparable = events.some((e) => e.sceneId && !index.scenes.get(e.sceneId)?.omitted)
  return (
    <div className="ce-workspace">
      <header className="ce-row ce-toolbar">
        <strong>{t("chronology")}</strong>
        <div className="ce-row ce-create">
          <Button
            size="sm"
            onPress={() =>
              create(
                current?.start === undefined ? 540 : Math.min(eventLimit, current.start + current.duration),
              )
            }
            isDisabled={index.events.size >= 10000}
          >
            <Plus />
            {t("newEvent")}
          </Button>
          <Menu
            label={t("eventFromScene")}
            items={[
              { id: "scene", label: t("eventFromScene") + " · " + scene.title, icon: <FileText /> },
              {
                id: "import",
                label: t("eventImport") + " · " + missing.length,
                disabled: !missing.length,
                icon: <Layers3 />,
              },
              { id: "review", label: t("erReview"), disabled: !comparable, icon: <FileDiff /> },
              { id: "unscheduled", label: t("unscheduled"), icon: <CircleDashed /> },
            ]}
            select={(id) =>
              id === "scene"
                ? add(sources.fromScene(scene))
                : id === "import"
                  ? show("import")
                  : id === "review"
                    ? show("review")
                    : create()
            }
          >
            <ChevronDown />
          </Menu>
        </div>
        <WorldSearch label={t("eventSearch")} value={lens.q} update={(q) => set({ ...lens, q })} />
        <Button size="sm" variant={edits.length ? "secondary" : "ghost"} onPress={() => show("filter")}>
          <Filter />
          {t("filter")}
          {edits.length > 0 && " · " + edits.length}
        </Button>
        <span className="spacer" />
        <Button size="sm" variant="ghost" onPress={() => show("calendar")}>
          <CalendarDays />
          {project.calendarOrigin || t("eventCalendar")}
        </Button>
        <Icon label={t("erReview")} disabled={!comparable} run={() => show("review")}>
          <FileDiff />
        </Icon>
        <Icon label={t("eventCsv")} run={exportCsv} disabled={exporting || !events.length}>
          <Download />
        </Icon>
        <Icon label={t("inspector")} className={info ? "chosen" : ""} run={() => inspect(!info)}>
          <PanelRight />
        </Icon>
      </header>
      <div className="ce-row ce-tools">
        <Button
          size="sm"
          variant={!list ? "secondary" : "ghost"}
          onPress={() => {
            setList(false)
            if (lens.scope === "unscheduled") toggle("unscheduled")
          }}
        >
          <CalendarRange />
          {t("storyTimeline")}
        </Button>
        <Button size="sm" variant={list ? "secondary" : "ghost"} onPress={() => setList(true)}>
          <Table2 />
          {t("eventList")}
        </Button>
        <small>
          {events.length} / {index.events.size}
        </small>
        <span className="spacer" />
        {(["outsideScript", "unscheduled", "continuity"] as const).map((scope) => (
          <Button
            key={scope}
            size="sm"
            variant={lens.scope === scope ? "secondary" : "ghost"}
            onPress={() => toggle(scope)}
          >
            {scope === "unscheduled" ? (
              <CircleDashed />
            ) : scope === "outsideScript" ? (
              <FileText />
            ) : !check ? (
              checking ? (
                <TriangleAlert />
              ) : (
                <Spinner size="sm" />
              )
            ) : warnings.size || check.truncated ? (
              <TriangleAlert className="ce-warn" />
            ) : (
              <CheckCheck />
            )}
            {t(scope)}
            {scope === "unscheduled"
              ? " · " + unplaced
              : scope === "continuity" && check
                ? " · " + check.issues.length + (check.truncated ? "+" : "")
                : ""}
          </Button>
        ))}
      </div>
      {!!edits.length && (
        <div className="ce-row ce-tools">
          {edits.map(([k, label]) => (
            <Button size="sm" key={k} variant="tertiary" onPress={() => set({ ...lens, [k]: "" })}>
              <span className="ellipsis">{label}</span>
              <X />
            </Button>
          ))}
          <Icon label={t("reset")} run={() => set(clearLens)}>
            <X />
          </Icon>
        </div>
      )}
      {check?.truncated && <p className="ce-notice">{t("eventTruncated")}</p>}
      {!!checking && (
        <div className="ce-row ce-notice" role="alert">
          {failure(t, checking)}
          <Button size="sm" variant="ghost" onPress={() => retry(refresh + 1)}>
            {t("retry")}
          </Button>
        </div>
      )}
      {!index.events.size || !events.length ? (
        <div className="ce-empty">
          <CalendarRange size={32} />
          <h2>{index.events.size ? t("noResults") : t("chronology")}</h2>
          {index.events.size ? (
            <Button size="sm" variant="secondary" onPress={() => set(clearLens)}>
              {t("reset")}
            </Button>
          ) : (
            <>
              <p>{t("eventIntro")}</p>
              <div className="ce-row">
                <Button size="sm" onPress={() => add(sources.fromScene(scene))}>
                  <FileText />
                  {t("eventFromScene")}
                </Button>
                {!!missing.length && (
                  <Button size="sm" variant="secondary" onPress={() => show("import")}>
                    <Layers3 />
                    {t("eventImport")} · {missing.length}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="ce-body">
          <div className="ce-main">
            {list ? (
              <ChronologyList
                {...controls}
                key={JSON.stringify([lens, focus])}
                index={index}
                time={time}
                scriptOrder={scriptOrder}
                sort={sort}
              />
            ) : (
              <ChronologyChart {...controls} project={project} focus={focus} create={create} />
            )}
          </div>
          {info && current && (
            <aside key={current.id} className="ce-inspector" aria-label={t("inspector")}>
              <section>
                <div className="ce-row">
                  <StatusIcon status={current.status} />
                  {t(current.status)}
                  <span className="spacer" />
                  <Icon
                    label={t("duplicate")}
                    run={() =>
                      add({
                        ...current,
                        id: uid(),
                        title: current.title + " — " + t("copyTitle"),
                        status: "draft",
                      })
                    }
                  >
                    <Copy />
                  </Icon>
                  <Icon label={t("eventDelete")} run={() => show({ remove: current })}>
                    <Trash2 />
                  </Icon>
                </div>
                <h2>
                  <i style={{ background: current.color }} />
                  {current.title}
                </h2>
                <small>{current.branch || t("commonBranch")}</small>
                <div className="ce-row ce-actions">
                  <Button variant="secondary" size="sm" onPress={() => edit(current.id)}>
                    <Pencil />
                    {t("editEvent")}
                  </Button>
                  <Icon
                    label={t("eventShift")}
                    disabled={current.start === undefined}
                    run={() => shift([current.id], 60)}
                  >
                    <MoveHorizontal />
                  </Icon>
                  <Icon
                    label={t("eventReveal")}
                    disabled={current.start === undefined}
                    run={() => reveal(current.id, true)}
                  >
                    <LocateFixed />
                  </Icon>
                  <Icon
                    label={t("eventAfterScene")}
                    run={() => {
                      const start = current.start === undefined ? undefined : current.start + current.duration
                      if (start !== undefined && start > eventLimit) return fail("eventRange")
                      add(draftEvent(start, current))
                    }}
                  >
                    <CornerDownRight />
                  </Icon>
                </div>
                <div className="ce-clock">
                  <Clock3 size={15} />
                  <div>
                    <b>{time(current)}</b>
                    {current.start !== undefined && current.duration > 0 && (
                      <div>
                        →{" "}
                        {formatStoryTime(
                          current.start + current.duration,
                          project.calendarOrigin,
                          t("storyDay"),
                        )}
                      </div>
                    )}
                  </div>
                  <small>{duration(current.duration)}</small>
                </div>
                {index.reverse.has(current.id) && (
                  <div className="ce-row ce-back">
                    <History />
                    {t("eventReverse")}
                  </div>
                )}
              </section>
              {warnings.has(current.id) && (
                <section className="ce-conflicts">
                  <h3>
                    <TriangleAlert />
                    {t("continuity")}
                  </h3>
                  <Windowed items={issue(current.id)} size={8} label={t("continuity")}>
                    {(i, n) => {
                      const other = index.events.get(current.id === i.eventId ? i.otherId : i.eventId)!
                      const delay = suggestedDelay(index, i)
                      return (
                        <div key={n}>
                          <b>
                            {t(
                              i.kind === "overlap"
                                ? "eventConflict"
                                : i.kind === "order"
                                  ? "eventOrder"
                                  : "eventMissing",
                            )}
                          </b>
                          {i.characterId && (
                            <p>
                              {index.cast.get(i.characterId)} · {duration(i.delta ?? 0)}
                              <br />
                              {index.locations.get(current.locationId!)} ↔{" "}
                              {index.locations.get(other.locationId!)}
                            </p>
                          )}
                          <Button size="sm" variant="ghost" onPress={() => reveal(other.id)}>
                            <Link2 />
                            <span className="ellipsis">{other.title}</span>
                          </Button>
                          {!!delay && (
                            <Button variant="secondary" size="sm" onPress={() => shift([i.eventId], delay)}>
                              <MoveHorizontal />
                              {index.events.get(i.eventId)?.title} +{duration(delay)}
                            </Button>
                          )}
                        </div>
                      )
                    }}
                  </Windowed>
                </section>
              )}
              {current.description && (
                <section>
                  <p>{current.description}</p>
                </section>
              )}
              <section className="ce-links">
                <h3>
                  <FileText />
                  {t("script")}
                </h3>
                {current.sceneId ? (
                  <Button variant="ghost" size="sm" onPress={() => open("scene", current.sceneId!)}>
                    {sceneLabel(index.scenes.get(current.sceneId)!, index.scenes.get(current.sceneId)!.index)}{" "}
                    · {index.scenes.get(current.sceneId)?.title}
                  </Button>
                ) : (
                  <span>{t("outsideScript")}</span>
                )}
                {current.sceneId && !index.scenes.get(current.sceneId)?.omitted && (
                  <Button size="sm" variant="tertiary" onPress={() => show("review")}>
                    <FileDiff />
                    {t("erReview")}
                  </Button>
                )}
                {current.locationId && (
                  <Button size="sm" variant="ghost" onPress={() => open("location", current.locationId!)}>
                    <MapPin />
                    {index.locations.get(current.locationId)}
                  </Button>
                )}
                {!!current.characterIds.length && (
                  <>
                    <h3>
                      <Users />
                      {t("characters")}
                    </h3>
                    <Windowed items={current.characterIds} size={12} label={t("characters")}>
                      {(id) => (
                        <Button key={id} size="sm" variant="ghost" onPress={() => open("character", id)}>
                          {index.cast.get(id)}
                        </Button>
                      )}
                    </Windowed>
                  </>
                )}
                {!!current.storylineIds.length && (
                  <>
                    <h3>
                      <Layers3 />
                      {t("storylines")}
                    </h3>
                    <Windowed items={current.storylineIds} size={12} label={t("storylines")}>
                      {(id) => (
                        <Button key={id} size="sm" variant="ghost" onPress={() => open("storyline", id)}>
                          {index.arcs.get(id)}
                        </Button>
                      )}
                    </Windowed>
                  </>
                )}
              </section>
              <section className="ce-links">
                <h3>
                  <Link2 />
                  {t("eventAfter")}
                </h3>
                <Windowed items={current.after} size={10} label={t("eventAfter")}>
                  {(a) => (
                    <Button key={a.eventId} variant="ghost" size="sm" onPress={() => reveal(a.eventId)}>
                      {index.events.get(a.eventId)?.title} · +{duration(a.delay)}
                    </Button>
                  )}
                </Windowed>
                <Button size="sm" variant="ghost" onPress={() => edit(current.id)}>
                  <Plus />
                  {t("eventAddAfter")}
                </Button>
                <h3>
                  <CornerDownRight />
                  {t("eventNext")}
                </h3>
                <Windowed items={incoming(current.id)} size={10} label={t("eventNext")}>
                  {(event) => (
                    <Button key={event.id} variant="ghost" size="sm" onPress={() => reveal(event.id)}>
                      {event.title} · {time(event)}
                    </Button>
                  )}
                </Windowed>
              </section>
            </aside>
          )}
        </div>
      )}
      {dialog === "review" && (
        <EventReview
          {...{ project, events, sources, index, close }}
          selected={current?.id}
          apply={(preview, id) => {
            const next = applyEvents(project, preview)
            change(next)
            const event = preview.events.find((e) => e.id === id)!
            if (
              lens.scope === "continuity" ||
              !visibleEvents({ ...index, events: new Map([[id, event]]) }, lens, warnings, false).length
            )
              set(clearLens)
            if (event.start === undefined) setList(true)
            select(id)
            requestFocus((n) => n + 1)
            close()
          }}
        />
      )}
      {dialog === "calendar" && <CalendarDialog {...editor} />}
      {dialog === "filter" && (
        <FilterDialog
          initial={lens}
          index={index}
          apply={(next) => {
            set(next)
            close()
          }}
          close={close}
        />
      )}
      {dialog === "import" && (
        <ImportEvents
          sources={sources}
          index={index}
          close={close}
          add={(scenes) => {
            const added = scenes.map(sources.fromScene)
            const events = [...(project.events ?? []), ...added]
            if (!withinEventLimits(events)) return fail("eventTooMany")
            change({ ...project, events })
            set({ ...clearLens, scope: "unscheduled" })
            select(added[0].id)
            setList(true)
            close()
          }}
        />
      )}
      {typeof dialog === "object" &&
        ("remove" in dialog ? (
          <Popup
            title={t("eventDelete")}
            close={close}
            button={t("delete")}
            danger
            submit={() => {
              change(deleteEvent(project, dialog.remove.id))
              close()
            }}
          >
            <strong>{dialog.remove.title}</strong>
            <p>{t("eventDeleteHint")}</p>
            <Windowed items={incoming(dialog.remove.id)} label={t("eventNext")} size={10}>
              {(event) => <small key={event.id}>{event.title}</small>}
            </Windowed>
          </Popup>
        ) : "edit" in dialog ? (
          <ChronologyForm
            project={project}
            initial={dialog.edit}
            isNew={dialog.isNew}
            save={save}
            close={close}
          />
        ) : (
          <ShiftDialog {...editor} request={dialog} index={index} />
        ))}
      {!!error && (
        <Popup title={t("chronology")} close={() => setError(undefined)}>
          <p role="alert">{typeof error === "string" ? error : failure(t, error)}</p>
        </Popup>
      )}
    </div>
  )
}

function ImportEvents({
  sources,
  index,
  close,
  add,
}: {
  sources: ReturnType<typeof eventSources>
  index: ReturnType<typeof chronologyIndex>
  close: () => void
  add: (scenes: Scene[]) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const { missing } = sources
  const size = 15
  // Only preselect a batch when the writer can see the entire list.
  const [picked, choose] = useState(() => new Set(missing.length <= size ? missing.map((s) => s.id) : []))
  const selected = useMemo(() => missing.filter((s) => picked.has(s.id)), [missing, picked])
  const fits = useMemo(() => {
    if (selected.length + index.events.size > 10_000) return false
    const links = selected.map((s) => ({ ...sources.details(s), after: [] }))
    return withinEventLimits([...index.events.values(), ...links])
  }, [selected, index, sources])
  const labels = useMemo(
    () =>
      missing.map((s) => ({
        id: s.id,
        label: sceneLabel(s, index.scenes.get(s.id)!.index) + " · " + s.title,
        heading: s.heading,
      })),
    [missing, index],
  )
  const needle = query.trim().toLowerCase()
  const matches = needle
    ? labels.filter((s) => (s.label + " " + s.heading).toLowerCase().includes(needle))
    : labels
  const count = matches.filter((s) => picked.has(s.id)).length
  function mark(items: typeof labels, value: boolean) {
    const next = new Set(picked)
    for (const { id } of items) {
      if (value) next.add(id)
      else next.delete(id)
    }
    choose(next)
  }
  return (
    <Popup
      title={t("eventImport") + " · " + missing.length}
      button={t("add")}
      close={close}
      disabled={!selected.length || !fits}
      submit={() => add(selected)}
      leading={
        <span role="status">
          {t("cbSelection")} · {picked.size}
        </span>
      }
    >
      <p>{t("eventImportHint")}</p>
      <WorldSearch label={t("spSearch")} value={query} update={search} />
      <div className="row spread">
        {matches.length ? (
          <SelectionMark
            caption
            label={t("cbSelect") + " · " + matches.length}
            checked={count === matches.length}
            partial={count > 0 && count < matches.length}
            set={(value) => mark(matches, value)}
          />
        ) : (
          <small>{t("noResults")}</small>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          isDisabled={!picked.size}
          onPress={() => choose(new Set())}
        >
          {t("cbClear")}
        </Button>
      </div>
      {!fits && <p role="alert">{t("eventTooMany")}</p>}
      <Windowed key={needle} items={matches} size={size} label={t("scenes")}>
        {(row) => (
          <SelectionMark
            key={row.id}
            caption
            label={row.label}
            checked={picked.has(row.id)}
            set={(value) => mark([row], value)}
          />
        )}
      </Windowed>
    </Popup>
  )
}
