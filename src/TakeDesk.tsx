import { Emphasized } from "./Emphasized"
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Label, ListBox, Pagination, Tabs, TextArea, TextField } from "@heroui/react"
import {
  ArrowUpRight,
  Archive,
  AudioLines,
  FilePlus2,
  Link2,
  MoreHorizontal,
  Sheet,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleDot,
  FileText,
  Flag,
  Hash,
  MessageSquareQuote,
  Pencil,
  Plus,
  Search,
  TriangleAlert,
  X,
} from "lucide-react"
import { call, download, type Failure } from "./api"
import { activeOverlay } from "./overlays"
import { failure, Language, useT, type Key } from "./i18n"
import { number, uid, type Asset } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import {
  recordingTrack, wording, type ChangeReason, type Log, type RecordingIndex,
  type RecordingSource, type Row, type Session, type Sync,
} from "./recordingModel"
import { AssetMedia } from "./AssetBrowser"
import { Icon, Menu, Popup } from "./ui"
import { AudioHandoff } from "./AudioHandoff"
import { ReadAudio, type AudioPlace } from "./ReadAudio"
import { ReadTarget } from "./ReadTarget"
import { WaveIntake } from "./WaveIntake"
import { audioCsv, concerns, ready, type ApplyAudio } from "./wav"
import { RecordingHistory, type RecordingTravel } from "./RecordingHistory"
import "./take-desk.css"
import "./sessionAudio.css"

interface Props {
  travel?: RecordingTravel & { run: (task: () => Promise<void>) => void }
  id: string
  index: RecordingIndex
  visible: boolean
  project: RecordingSource
  link?: ApplyAudio
  undo?: () => void
  session: Session
  update: (next: Session) => void
  locate: (lineId: string) => void
  refresh: () => Promise<void>
  onDirty?: (dirty: boolean) => void
  unsentEdits?: UnsentEdits
  initial?: TakePlace
  remember: (place: TakePlace) => void
}
type Command =
  | { action: "take"; takeId: string; actual: string; note: string }
  | { action: "choose"; takeId: string }
  | { action: "pickup"; reason: string }
type Draft = {
  actual: string
  note: string
  reason?: string
  retry?: { takeId: string; version: number }
}
type Entry = { row: Row; order: number; log: Log; changes: ChangeReason[] }
const filters = [
  "all",
  "pending",
  "recorded",
  "takeSelected",
  "pickup",
  "recChanged",
  "unsaved",
  "waHasAudio",
  "waNoAudio",
  "waIssues",
  "waChosen",
] as const
type Filter = (typeof filters)[number]
export type TakePlace = {
  readId: string
  empty: boolean
  query: string
  filter: Filter
  audio: boolean
  monitor?: AudioPlace
}
const reasons: Record<ChangeReason, Key> = {
  missing: "removed",
  speaker: "speakerLabel",
  text: "text",
  translation: "translation",
  cue: "recCue",
  direction: "recDirection",
  listener: "recListener",
  scene: "scene",
}
const timings: Record<Sync, Key> = { free: "recFree", timed: "recTimed", lip: "recLip" }
const blank: Draft = { actual: "", note: "" }
const pageSize = 100
const unrecorded: Log = { takes: [], chosen: "", pickup: "" }
const encoder = new TextEncoder()
const tooLong = (text: string, limit: number) => encoder.encode(text).length > limit
const invalid = (text: string) => /\p{Cc}/u.test(text.replace(/[\t\n\r]/g, ""))

function status(log: Log) {
  if (log.pickup) return "pickup"
  if (log.chosen) return "takeSelected"
  return log.takes.length ? "recorded" : "pending"
}

function matches(entry: Entry, filter: Filter, dirty: Set<string>, fps: number) {
  switch (filter) {
    case "waHasAudio":
      return entry.log.takes.some((t) => !!t.audio)
    case "waNoAudio":
      return !entry.log.takes.some((t) => t.audio)
    case "waIssues":
      return entry.log.takes.some((t) => t.audio && concerns(t.audio, entry.row, fps).length)
    case "waChosen":
      return !!ready(entry.log, entry.changes)
    case "pending":
      return !entry.log.takes.length
    case "recorded":
      return !!entry.log.takes.length
    case "takeSelected":
      return !!entry.log.chosen
    case "pickup":
      return !!entry.log.pickup
    case "recChanged":
      return !!entry.changes.length
    case "unsaved":
      return dirty.has(entry.row.readId)
    default:
      return true
  }
}

function contains(entry: Entry, q: string) {
  const { row, order, log } = entry
  return (
    !q ||
    [
      number(order),
      String(row.scene),
      row.filename,
      row.text,
      row.variant,
      row.listener,
      row.direction,
      row.cue,
      log.pickup,
    ].some((value) => value.toLocaleLowerCase().includes(q)) ||
    log.takes.some(
      (take) => take.actual.toLocaleLowerCase().includes(q) || take.note.toLocaleLowerCase().includes(q),
    )
  )
}

const Queue = memo(function Queue({
  entries,
  position,
  dirty,
  choose,
}: {
  entries: Entry[]
  position: number
  dirty: Set<string>
  choose: (readId: string) => void
}) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  const selected = entries[position]?.row.readId
  const start = position - (position % pageSize)
  const stop = start + pageSize
  const range = (offset: number) => offset + 1 + "–" + Math.min(entries.length, offset + pageSize)
  useLayoutEffect(() => {
    // The list box can finish mounting its collection after the queue.
    const frame = requestAnimationFrame(() => {
      list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  }, [selected, entries])
  if (!entries.length) return <p className="take-none">{t("noResults")}</p>
  return (
    <>
      <ListBox
        ref={list}
        aria-label={t("takeQueue")}
        className="take-list"
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[selected]}
        onSelectionChange={(keys) => {
          if (keys !== "all" && keys.size) choose(String([...keys][0]))
        }}
      >
        {entries.slice(start, stop).map(({ row, order, log, changes }) => {
          const state = status(log)
          const Mark = { pending: Circle, recorded: CircleDot, takeSelected: CheckCircle2, pickup: Flag }[
            state
          ]
          return (
            <ListBox.Item id={row.readId} key={row.readId} className="take-option" textValue={row.text}>
              <span className="take-index">{number(order)}</span>
              <span className="take-caption">
                <strong className="ellipsis" dir="auto">
                  {row.text}
                </strong>
                <span className="take-sub row">
                  <span className="ellipsis">
                    {t("scene")} {row.scene}
                    {row.variant && " · " + row.variant}
                  </span>
                  {!!changes.length && <TriangleAlert size={12} aria-label={t("recChanged")} />}
                  {dirty.has(row.readId) && <Pencil size={12} aria-label={t("unsaved")} />}
                  <span className="spacer" />
                  {log.takes.some((t) => t.audio) && <AudioLines size={13} aria-label={t("waHasAudio")} />}
                  {!!log.takes.length && (
                    <span>
                      {t("takeHeading")} {log.takes.length}
                    </span>
                  )}
                </span>
              </span>
              <span data-state={state} title={t(state)}>
                <Mark size={15} aria-label={t(state)} />
              </span>
            </ListBox.Item>
          )
        })}
      </ListBox>
      {entries.length > pageSize && (
        <Pagination aria-label={t("takeQueue")} size="sm" className="take-pages">
          <Pagination.Summary aria-live="polite">
            {range(start)} / {entries.length}
          </Pagination.Summary>
          <Pagination.Content>
            <Pagination.Item>
              <Pagination.Previous
                type="button"
                aria-label={t("takeQueue") + " · " + range(Math.max(0, start - pageSize))}
                isDisabled={!start}
                onPress={() => choose(entries[start - pageSize].row.readId)}
              >
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            <Pagination.Item>
              <Pagination.Next
                type="button"
                aria-label={t("takeQueue") + " · " + range(stop >= entries.length ? start : stop)}
                isDisabled={stop >= entries.length}
                onPress={() => choose(entries[stop].row.readId)}
              >
                <Pagination.NextIcon />
              </Pagination.Next>
            </Pagination.Item>
          </Pagination.Content>
        </Pagination>
      )}
    </>
  )
})

export function TakeDesk(props: Props) {
  return <Desk key={props.id + "/" + props.session.summary.sessionId} {...props} />
}

// Load only the requested project clip, independently of private takes.
function LinkedClip({ asset }: { asset: Asset }) {
  const t = useT()
  const [open, show] = useState(false)
  return (
    <div className="take-linked">
      <Button
        size="sm"
        variant="secondary"
        aria-expanded={open}
        aria-label={t("tmListen") + " · " + asset.name}
        onPress={() => show(!open)}
      >
        <AudioLines size={15} />
        <span className="ellipsis">{t("tmListen")} · {asset.name}</span>
      </Button>
      {open && <AssetMedia asset={asset} />}
    </div>
  )
}

function Desk({
  id,
  index,
  session,
  update,
  locate,
  refresh,
  onDirty,
  unsentEdits,
  visible,
  project,
  link,
  undo,
  travel,
  initial,
  remember,
}: Props) {
  const t = useT()
  const language = useContext(Language)
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(language, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    [language],
  )
  const [linked, acknowledge] = useState<{ saved: RecordingSource; version: number; count: number }>()
  const [picked, choose] = useState(initial?.readId ?? "")
  const [finding, findRead] = useState(false)
  const [audio, audition] = useState(initial?.audio ?? false)
  const [monitor, compare] = useState(initial?.monitor)
  const [start, jump] = useState<{ readId: string; takeId: string }>()
  const [panel, present] = useState<"link" | "zip" | { readId?: string; takeId?: string }>()
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>())
  const [error, warn] = useState<unknown>()
  const [busy, wait] = useState(false)
  const [modal, show] = useState<"brief" | { reset: string }>()
  const running = useRef(false)
  const mounted = useRef(false)
  const latest = useRef(session)
  const viewport = useRef<HTMLDivElement>(null)
  const { packet, summary, plan } = session
  const entries = useMemo(
    () =>
      packet.reads.map((row, order) => ({
        order,
        row,
        log: session.logs[row.readId] ?? unrecorded,
        changes: session.changes[row.readId] ?? [],
      })),
    [packet, session.logs, session.changes],
  )
  // Keep the queue stable when typing several lines of notes into one draft.
  const draftKeys = JSON.stringify([...drafts.keys()])
  const dirty = useMemo(() => new Set<string>(JSON.parse(draftKeys)), [draftKeys])
  // A colleague may have changed the read's status or notes since the
  // last visit. Relax only the criteria that would hide the selected read.
  const [restored] = useState(() => {
    const row =
      initial?.readId && !initial.empty
        ? entries.find((entry) => entry.row.readId === initial.readId)
        : undefined
    const filter = initial?.filter ?? "all"
    const query = initial?.query ?? ""
    return {
      filter: row && !matches(row, filter, dirty, packet.fps) ? ("all" as const) : filter,
      query: row && !contains(row, query.trim().toLocaleLowerCase()) ? "" : query,
    }
  })
  const [query, search] = useState(restored.query)
  const [filter, setFilter] = useState<Filter>(restored.filter)
  const q = query.trim().toLocaleLowerCase()
  const shown = useMemo(
    () =>
      entries.filter((entry) => {
        if (!matches(entry, filter, dirty, packet.fps)) return false
        return contains(entry, q)
      }),
    [entries, filter, q, dirty, packet.fps],
  )
  const position = Math.max(
    0,
    shown.findIndex((entry) => entry.row.readId === picked),
  )
  const current = shown[position]
  const active = current?.row.readId ?? ""
  useLayoutEffect(() => {
    remember({
      readId: active || picked,
      empty: !active,
      query,
      filter: filter === "unsaved" ? "all" : filter,
      audio,
      monitor,
    })
  }, [remember, active, picked, query, filter, audio, monitor])
  const draft = drafts.get(active) ?? blank
  const saving = busy || drafts.size > 0 || !!panel
  useLayoutEffect(() => {
    onDirty?.(saving)
  }, [onDirty, saving])
  const { sessionId, version } = session.summary
  useLayoutEffect(() => {
    if (!unsentEdits || !drafts.size) return
    // Export only unfinished entries, never the issued script or saved take log.
    const recover = () => JSON.stringify({
      id, sessionId, version,
      takes: Array.from(drafts, ([readId, { actual, note, reason, retry }]) => ({
        readId, actual: actual || undefined, note: note || undefined, reason, takeId: retry?.takeId,
      })),
    }, null, 2)
    unsentEdits.current = recover
    return () => {
      if (unsentEdits.current === recover) unsentEdits.current = undefined
    }
  }, [unsentEdits, id, sessionId, version, drafts])
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useLayoutEffect(() => {
    latest.current = session
  }, [session])
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [active, audio])

  function write(readId: string, patch: Partial<Draft>) {
    setDrafts((previous) => {
      const next = new Map(previous)
      const value = { ...(next.get(readId) ?? blank), ...patch }
      if (value.actual || value.note || value.reason !== undefined || value.retry) next.set(readId, value)
      else next.delete(readId)
      return next
    })
  }

  // A refresh may return a successful append whose response was lost. Clear
  // only the matching draft. Other reads and in-progress pickups stay intact.
  useEffect(() => {
    for (const [readId, entry] of drafts) {
      if (entry.retry && session.logs[readId]?.takes.some((take) => take.takeId === entry.retry?.takeId)) {
        write(readId, { ...blank, retry: undefined })
      }
    }
  }, [session.logs, drafts])

  async function send(command: Command) {
    if (!active || running.current) return
    running.current = true
    wait(true)
    warn(undefined)
    const version = command.action === "take" && draft.retry ? draft.retry.version : summary.version
    try {
      const result = await call<Session>("recordingLog", {
        id,
        sessionId: summary.sessionId,
        version,
        readId: active,
        ...command,
      })
      if (!mounted.current) return
      if (result.summary.version >= latest.current.summary.version) update(result)
      if (command.action === "take") write(active, { ...blank, retry: undefined })
      if (command.action === "pickup") write(active, { reason: undefined })
    } catch (e) {
      if (!mounted.current) return
      const code = (e as Failure)?.code
      if (command.action === "take") {
        // A retry after transport failure must use the exact original ID
        // and version. A rejected stale version needs a new attempt.
        const retry =
          !code || code === "storage" || code === "internal" ? { takeId: command.takeId, version } : undefined
        write(active, { retry })
      }
      if (code === "conflict") {
        warn({ code: "takeConflict" })
        try {
          await refresh()
        } catch (refreshError) {
          warn(refreshError)
        }
      } else warn(e)
    } finally {
      running.current = false
      wait(false)
    }
  }
  const row = current?.row
  const block = current && index.blocks.get(plan.reads[current.order].lineId)?.block
  const track = block && block.speaker === session.speaker && wording(block, plan.locale) === row?.text
    ? recordingTrack(block, plan.locale)
    : undefined
  const audioId = track?.audioId
  const clip = useMemo(() => audioId && project.assets?.find((a) => a.id === audioId), [project.assets, audioId])
  const log = current?.log ?? unrecorded
  const changes = current?.changes ?? []
  const reason = draft.reason ?? log.pickup
  const limit = log.takes.length >= 128
  const actualLong = tooLong(draft.actual, 16384)
  const notesLong = tooLong(draft.note, 4096)
  const reasonLong = tooLong(reason.trim(), 4096)
  const takeInvalid = invalid(draft.actual) || invalid(draft.note)
  const disabled = busy || limit || actualLong || notesLong || takeInvalid
  function append() {
    if (disabled) return
    void send({
      action: "take",
      takeId: draft.retry?.takeId ?? uid(),
      actual: draft.actual,
      note: draft.note,
    })
  }

  // A take-log edit is independent of the manuscript. Offer project undo
  // only while this desk still shows the exact revision just linked.
  const linkedNow = visible && linked?.saved === project && linked.version === summary.version
  const offerUndo = linkedNow && !!undo
  useEffect(() => {
    if (!offerUndo || panel || modal || saving) return
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        !(e.ctrlKey || e.metaKey) ||
        e.shiftKey ||
        e.altKey ||
        e.key.toLowerCase() !== "z"
      )
        return
      if (activeOverlay('[role="dialog"], [role="menu"]')) return
      if (
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest("input,textarea,.reference-pane,.review-panel"))
      )
        return
      e.preventDefault()
      acknowledge(undefined)
      undo?.()
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [offerUndo, panel, modal, saving, undo])
  const withAudio = entries.filter((e) => e.log.takes.some((v) => v.audio)).length
  const downloadable = entries.filter((e) => ready(e.log, e.changes)).length
  function enter(focus?: { readId: string; takeId: string }) {
    present(undefined)
    if (!focus) return
    search("")
    setFilter("all")
    choose(focus.readId)
    jump(focus)
    audition(true)
  }
  return (
    <div className="take-desk" data-audio={audio}>
      <aside className="take-queue">
        <div className="take-toolbar row">
          <strong className="ellipsis">{t("takeQueue")}</strong>
          <span>
            {shown.length} / {entries.length}
          </span>
          <span className="spacer" />
          <Menu
            style="take-filter"
            label={t("filter")}
            select={(key) => setFilter(key as Filter)}
            items={filters.map((key) => ({
              id: key,
              label: t(key),
              icon: key === filter ? <CheckCircle2 /> : undefined,
            }))}
          >
            <span className="ellipsis">{t(filter)}</span>
            <ChevronDown />
          </Menu>
        </div>
        <div className="row search">
          <Search size={14} />
          <Input
            aria-label={t("takeSearch")}
            placeholder={t("takeSearch")}
            value={query}
            onChange={(event) => search(event.target.value)}
          />
          {query && (
            <Icon label={t("clear")} run={() => search("")}>
              <X />
            </Icon>
          )}
          {entries.length > 1 && (
            <Icon label={t("recGo")} run={() => findRead(true)}>
              <Hash />
            </Icon>
          )}
        </div>
        <Queue entries={shown} position={position} dirty={dirty} choose={choose} />
      </aside>
      {finding && (
        <ReadTarget
          current={current?.order ?? -1}
          count={entries.length}
          preview={(index) => {
            const entry = entries[index]
            return { text: entry.row.text, variant: entry.row.variant, hidden: !shown.includes(entry) }
          }}
          apply={(index) => {
            const entry = entries[index]
            if (!matches(entry, filter, dirty, packet.fps)) setFilter("all")
            if (!contains(entry, q)) search("")
            choose(entry.row.readId)
            findRead(false)
          }}
          close={() => findRead(false)}
        />
      )}
      <section className="take-details" aria-label={t("takeHeading")}>
        <div className="wa-tools wa-row">
          <Tabs
            selectedKey={audio ? "waAudio" : "waLog"}
            onSelectionChange={(k) => audition(k === "waAudio")}
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label={t("waSession")}>
                <Tabs.Tab id="waLog">
                  {t("waLog")}
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="waAudio">
                  <AudioLines />
                  {t("audio")} · {withAudio}/{entries.length}
                  <Tabs.Indicator />
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          <span className="spacer" />
          <Button size="sm" isDisabled={busy} variant="secondary" onPress={() => present({})}>
            <FilePlus2 />
            {t("waImport")}
          </Button>
          <Menu
            label={t("waDeliveryActions")}
            select={(k) => {
              if (k === "report")
                void download(
                  "Plotema - " + summary.sessionId.slice(0, 8) + " - audio",
                  "csv",
                  audioCsv(session),
                ).catch(warn)
              else present(k === "link" ? "link" : "zip")
            }}
            items={[
              {
                id: "zip",
                label: t("waZip") + " · " + downloadable,
                disabled: busy || !downloadable,
                icon: <Archive />,
              },
              ...(link
                ? [{ id: "link", label: t("waLink"), disabled: busy || !downloadable, icon: <Link2 /> }]
                : []),
              { id: "report", label: t("waReport"), icon: <Sheet /> },
            ]}
          >
            <MoreHorizontal />
          </Menu>
        </div>
        {travel && (
          <RecordingHistory
            {...travel}
            id={id}
            revision={project.revision}
            session={summary}
            disabled={!visible || saving || !!modal}
          />
        )}
        {!travel && linkedNow && (
          <div className="wa-row wa-notice" role="status">
            <CheckCircle2 className="wa-ok" size={15} />
            {t("waLink")} · {linked.count} · {t("revision")} {project.revision}
            <span className="spacer" />
            {offerUndo && (
              <Button
                size="sm"
                variant="tertiary"
                isDisabled={busy}
                onPress={() => {
                  acknowledge(undefined)
                  undo?.()
                }}
              >
                {t("undo")}
              </Button>
            )}
            <Icon label={t("close")} run={() => acknowledge(undefined)}>
              <X />
            </Icon>
          </div>
        )}
        {!!error && (
          <div className="row take-warning" role="alert">
            <TriangleAlert size={15} />
            <span>{failure(t, error)}</span>
            <span className="spacer" />
            <Icon label={t("close")} run={() => warn(undefined)}>
              <X />
            </Icon>
          </div>
        )}
        {row ? (
          <>
            <div className="take-toolbar row">
              <Icon
                label={t("takePrevious")}
                disabled={position === 0}
                run={() => choose(shown[position - 1].row.readId)}
              >
                <ChevronLeft />
              </Icon>
              <strong>{number(current.order)}</strong>
              <Icon
                label={t("takeNext")}
                disabled={position + 1 === shown.length}
                run={() => choose(shown[position + 1].row.readId)}
              >
                <ChevronRight />
              </Icon>
              <span className="divider" />
              <span className="ellipsis take-file" title={t("recFilename") + " · " + row.filename}>
                {row.filename}
              </span>
              <span className="spacer" />
              {packet.brief && (
                <Icon label={t("recBrief")} run={() => show("brief")}>
                  <FileText />
                </Icon>
              )}
              <Icon
                label={t("noteGo")}
                disabled={changes.includes("missing")}
                run={() => locate(plan.reads[current.order].lineId)}
              >
                <ArrowUpRight />
              </Icon>
            </div>
            <div ref={viewport} className="take-scroll">
              <div className="take-sheet">
                {changes.length > 0 && (
                  <div className="take-change row">
                    <TriangleAlert size={14} />
                    <span>
                      {t("recChanged")} · {t("revision")} {session.currentRevision} ·{" "}
                      {changes.map((r) => t(reasons[r])).join(", ")}
                    </span>
                  </div>
                )}
                <div className="take-info row">
                  <strong>
                    {t("scene")} {row.scene}
                  </strong>
                  {track && (
                    <span>{plan.locale || t("locOriginal")} · {t(track.voice ?? "pending")}</span>
                  )}
                  {row.variant && (
                    <span>
                      {t("recVariant")} · {row.variant}
                    </span>
                  )}
                  <span className="spacer" />
                  <span>{t(timings[row.sync])}</span>
                  {row.inTime && (
                    <span className="take-time">
                      {row.inTime} – {row.outTime} · {packet.fps} fps
                    </span>
                  )}
                </div>
                {row.cue && (
                  <div className="take-cue">
                    <MessageSquareQuote size={15} />
                    <b>{t("recCue")}</b>
                    <span dir="auto">
                      <Emphasized text={row.cue} emphasis={row.cueEmphasis} />
                    </span>
                  </div>
                )}
                <p className="take-copy" dir="auto">
                  <Emphasized text={row.text} emphasis={row.emphasis} />
                </p>
                {visible && !panel && !modal && !audio && clip && (
                  <LinkedClip key={active + "/" + clip.id} asset={clip} />
                )}
                {(row.listener || row.direction) && (
                  <dl className="take-direction">
                    {row.listener && (
                      <>
                        <dt>{t("recListener")}</dt>
                        <dd dir="auto">{row.listener}</dd>
                      </>
                    )}
                    {row.direction && (
                      <>
                        <dt>{t("recDirection")}</dt>
                        <dd dir="auto">{row.direction}</dd>
                      </>
                    )}
                  </dl>
                )}
                {audio ? (
                  <ReadAudio
                    key={active + "/" + (start?.takeId ?? "")}
                    id={id}
                    session={session}
                    row={row}
                    log={log}
                    initial={start?.readId === active ? start.takeId : undefined}
                    monitor={monitor?.readId === active ? monitor : undefined}
                    remember={compare}
                    select={(takeId) => void send({ action: "choose", takeId })}
                    attach={(takeId) => present({ readId: active, takeId })}
                    visible={visible && !panel && !modal}
                    busy={busy}
                    update={update}
                  />
                ) : (
                  <>
                    <div
                      className="take-form"
                      onKeyDown={(event) => {
                        if (
                          event.target instanceof HTMLTextAreaElement &&
                          (event.ctrlKey || event.metaKey) &&
                          event.key === "Enter" &&
                          !event.nativeEvent.isComposing &&
                          !event.repeat
                        ) {
                          event.preventDefault()
                          event.stopPropagation()
                          append()
                        }
                      }}
                    >
                      <TextField
                        fullWidth
                        isReadOnly={busy}
                        isInvalid={actualLong || invalid(draft.actual)}
                        value={draft.actual}
                        onChange={(actual) => write(active, { actual, retry: undefined })}
                      >
                        <Label>{t("takeActual")}</Label>
                        <TextArea rows={2} placeholder={t("takeActualHint")} dir="auto" />
                      </TextField>
                      <TextField
                        fullWidth
                        isReadOnly={busy}
                        isInvalid={notesLong || invalid(draft.note)}
                        value={draft.note}
                        onChange={(note) => write(active, { note, retry: undefined })}
                      >
                        <Label>{t("takeNote")}</Label>
                        <TextArea rows={2} placeholder={t("notesHint")} dir="auto" />
                      </TextField>
                      <div className="take-submit row">
                        {(actualLong || notesLong || takeInvalid || limit) && (
                          <span role="alert">
                            {t(limit ? "takeLimit" : takeInvalid ? "invalid" : "takeTooLong")}
                          </span>
                        )}
                        <span className="spacer" />
                        {(draft.actual || draft.note || draft.retry) && (
                          <Icon label={t("takeReset")} disabled={busy} run={() => show({ reset: active })}>
                            <X />
                          </Icon>
                        )}
                        <Button size="sm" isDisabled={disabled} onPress={append} aria-label={t("takeLog")}>
                          <Plus />
                          {t("takeLog")}
                        </Button>
                      </div>
                    </div>
                    <div className="take-pickup" data-flagged={!!log.pickup}>
                      <TextField
                        fullWidth
                        value={reason}
                        isReadOnly={busy}
                        isInvalid={reasonLong || invalid(reason)}
                        onChange={(value) =>
                          write(active, { reason: value === log.pickup ? undefined : value })
                        }
                      >
                        <Label>
                          <Flag size={13} />
                          {t("takeReason")}
                        </Label>
                        <TextArea rows={1} dir="auto" />
                      </TextField>
                      <div className="row">
                        {draft.reason !== undefined && (
                          <Icon
                            label={t("accessReset")}
                            disabled={busy}
                            run={() => write(active, { reason: undefined })}
                          >
                            <X />
                          </Icon>
                        )}
                        {log.pickup && (draft.reason === undefined || !reason.trim()) ? (
                          <Button
                            size="sm"
                            variant="tertiary"
                            isDisabled={busy}
                            onPress={() => void send({ action: "pickup", reason: "" })}
                          >
                            {t("takeClear")}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={
                              busy ||
                              !reason.trim() ||
                              reasonLong ||
                              invalid(reason) ||
                              reason.trim() === log.pickup
                            }
                            onPress={() => void send({ action: "pickup", reason: reason.trim() })}
                          >
                            {t(log.pickup ? "accessSave" : "takeRequest")}
                          </Button>
                        )}
                      </div>
                      {log.pickup && draft.reason !== undefined && (
                        <small>
                          {t("currentVersion")} · {log.pickup}
                        </small>
                      )}
                      {(reasonLong || invalid(reason)) && (
                        <span role="alert">{t(reasonLong ? "takeTooLong" : "invalid")}</span>
                      )}
                    </div>
                    <div className="take-history">
                      <h2 className="row">
                        {t("takeHeading")} · {log.takes.length}
                        <span className="spacer" />
                        <span data-state={status(log)}>{t(status(log))}</span>
                      </h2>
                      {log.takes
                        .map((take, index) => {
                          const selected = take.takeId === log.chosen
                          const label = t(selected ? "takeUnselect" : "takeSelect") + " " + (index + 1)
                          return (
                            <article key={take.takeId} data-selected={selected}>
                              <Icon
                                label={label}
                                disabled={busy}
                                run={() =>
                                  void send({ action: "choose", takeId: selected ? "" : take.takeId })
                                }
                              >
                                {selected ? <CheckCircle2 /> : <Circle />}
                              </Icon>
                              <strong>
                                {t("takeNumber")} {number(index)}
                              </strong>
                              <div>
                                {take.audio && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onPress={() => enter({ readId: active, takeId: take.takeId })}
                                  >
                                    <AudioLines />
                                    {t("waReview")}
                                  </Button>
                                )}
                                {take.actual ? (
                                  <p dir="auto">{take.actual}</p>
                                ) : (
                                  <small>{t("takeAsWritten")}</small>
                                )}
                                {take.note && (
                                  <p dir="auto" className="take-note">
                                    {take.note}
                                  </p>
                                )}
                              </div>
                              <time dateTime={new Date(take.createdAt).toISOString()}>
                                {date.format(take.createdAt)}
                              </time>
                            </article>
                          )
                        })
                        .reverse()}
                    </div>
                  </>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="take-none">
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                search("")
                setFilter("all")
              }}
            >
              {t("all")}
            </Button>
          </div>
        )}
      </section>
      {panel &&
        (typeof panel === "object" ? (
          <WaveIntake
            id={id}
            session={session}
            target={panel.readId ? { readId: panel.readId, takeId: panel.takeId } : undefined}
            refresh={refresh}
            update={update}
            close={enter}
          />
        ) : (
          <AudioHandoff
            session={session}
            project={project}
            apply={
              link &&
              (async (...args) => {
                const saved = await link(...args)
                if (saved.revision > args[2]) acknowledge({ saved, version: args[1], count: args[3].length })
                return saved
              })
            }
            mode={panel}
            close={() => present(undefined)}
          />
        ))}
      {modal === "brief" && (
        <Popup title={t("recBrief")} close={() => show(undefined)}>
          <p className="take-brief" dir="auto">
            {packet.brief}
          </p>
        </Popup>
      )}
      {modal && modal !== "brief" && (
        <Popup
          title={t("takeReset")}
          button={t("takeReset")}
          close={() => show(undefined)}
          danger
          submit={() => {
            write(modal.reset, { ...blank, retry: undefined })
            show(undefined)
          }}
        >
          <p>{t("takeResetHint")}</p>
        </Popup>
      )}
    </div>
  )
}
