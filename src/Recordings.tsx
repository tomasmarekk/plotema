import { Emphasized } from "./Emphasized"
import { memo, useState, useRef, useEffect, useLayoutEffect, useContext, useMemo } from "react"
import { Button, Checkbox, Input, Label, Spinner } from "@heroui/react"
import {
  AudioLines,
  ArrowLeft,
  ChevronDown,
  Check,
  ClipboardList,
  ClipboardCheck,
  Download,
  FilePenLine,
  FileText,
  Headphones,
  LockKeyhole,
  Mic,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  UserRound,
  X,
} from "lucide-react"
import { call, download, type Failure } from "./api"
import { failure, Language, languages, useT, useGridLabels } from "./i18n"
import { uid } from "./model"
import {
  blankDraft,
  checkReads,
  fromSession,
  pickups,
  recordingIndex,
  seedDraft,
  type Draft,
  type DraftSummary,
  type Packet,
  type RecordingIndex,
  type RecordingSeed,
  type RecordingSource,
  type Session,
  type SessionSummary,
} from "./recordingModel"
import { Icon, Menu, Popup } from "./ui"
import { Windowed } from "./Windowed"
import { SessionBuilder, type PlanPlace } from "./SessionBuilder"
import { missingSpeaker } from "./sessionRecovery"
import type { ApplyAudio } from "./wav"
import type { UnsentEdits } from "./sceneDraft"
import { TakeDesk, type TakePlace } from "./TakeDesk"
import { VoiceUpdates, type ApplyRecording } from "./VoiceUpdates"
import "./recording.css"

type PagedTools = {
  travel: import("./RecordingHistory").RecordingTravel
  leave: React.RefObject<(() => void) | null>
  prepare: (item: Pick<Draft, "speaker" | "plan">) => Promise<void>
  select: (
    start: (draft: Draft) => void,
    busy: boolean,
    catalog: React.ReactNode,
    count: number,
  ) => React.ReactNode
  close: () => void
}

type RecordingItem = { draftId: string; plan?: PlanPlace } | { sessionId: string; takes?: TakePlace }
// Only keep the position for this visit. Always re-read the authorized
// recording and its source when crossing the editor boundary.
export type RecordingPlace = { id: string; query: string; item?: RecordingItem }

type Props = {
  position: React.RefObject<RecordingPlace | undefined>
  project: RecordingSource
  paged?: PagedTools
  visible: boolean
  flush: () => Promise<Pick<RecordingSource, "revision">>
  apply?: ApplyRecording
  applyAudio?: ApplyAudio
  undo?: () => void
  go: (sceneId: string, blockId: string) => void
  seed?: RecordingSeed
  onDirty: (value: boolean) => void
  unsentEdits?: UnsentEdits
}
type Pending =
  | { kind: "drop"; next: () => void }
  | { kind: "delete"; draft: DraftSummary }
  | { kind: "log" }
  | { kind: "voice"; snapshot: Session }
type Contents = { sessions: SessionSummary[]; drafts: DraftSummary[] }
type PlanBase = { draft?: Draft; sessionId?: string; copies?: Map<string, string> }

// Keep the order of the writer's selection, but not inherited directions,
// public briefs, speaker profiles, dialogue or issued session contents.
function planChanges(id: string, revision: number, draft: Draft, base: PlanBase) {
  const { summary, speaker, plan } = draft
  const before = base.draft
  const prior = new Map(before?.plan.reads.map((r) => [r.readId, r]))
  const { reads } = plan
  const orderChanged = !summary.version || reads.length !== prior.size ||
    reads.some((r, i) => r.readId !== before?.plan.reads[i].readId)
  const changed = (text: string, saved = "") => text !== saved ? text : undefined
  return {
    id, revision, draftId: summary.draftId, version: summary.version, fromSession: base.sessionId,
    speaker, locale: plan.locale,
    name: changed(summary.name, before?.summary.name),
    alias: changed(plan.alias, before?.plan.alias),
    role: changed(plan.role, before?.plan.role),
    brief: changed(plan.brief, before?.plan.brief),
    picture: changed(plan.picture, before?.plan.picture),
    fps: plan.fps !== (before?.plan.fps ?? 24) ? plan.fps : undefined,
    order: orderChanged ? reads.map((r) => r.readId) : undefined,
    reads: reads.flatMap(({ readId, lineId, ...read }) => {
      const copiedFrom = base.copies?.get(readId)
      const old = prior.get(copiedFrom ?? readId)
      const changes = {
        cueId: changed(read.cueId, old?.cueId),
        direction: changed(read.direction, old?.direction),
        listener: changed(read.listener, old?.listener),
        variant: changed(read.variant, old?.variant),
        sync: changed(read.sync, old?.sync ?? "free"),
        inTime: changed(read.inTime, old?.inTime),
        outTime: changed(read.outTime, old?.outTime),
      }
      if (summary.version && !copiedFrom && old && Object.values(changes).every((v) => v === undefined)) return []
      return [{ readId, lineId, copiedFrom, ...changes }]
    }),
  }
}

// Keep unsaved work mounted, but skip rebuilding the dialogue index on every
// manuscript keystroke while the recording workspace is out of view.
export const Recordings = memo(RecordingRoom, (prev, next) => !prev.visible && !next.visible)

function RecordingRoom({
  position,
  project,
  paged,
  flush,
  apply,
  applyAudio,
  undo,
  go,
  seed,
  visible,
  onDirty,
  unsentEdits,
}: Props) {
  const t = useT()
  const { id } = project
  const [initial, forget] = useState(() =>
    !seed && position.current?.id === id ? position.current : undefined,
  )
  const [resuming, resume] = useState(!!initial?.item)
  const [query, search] = useState(initial?.query ?? "")
  function remember(item?: RecordingItem) {
    position.current = { id, query, item }
  }
  const index = useMemo(() => recordingIndex(project), [project])
  const [library, list] = useState<Contents>()
  const [draft, setDraft] = useState<Draft | undefined>(() => (seed ? seedDraft(index, seed) : undefined))
  const original = useRef<PlanBase>({})
  const [session, load] = useState<Session>()
  const [preview, show] = useState<{ packet: Packet; sessionId: string }>()
  const [limited, limit] = useState<string[] | undefined>(seed?.ids.length ? seed.ids : undefined)
  const [dirty, mark] = useState(!!seed?.ids.length)
  const [pending, prompt] = useState<Pending>()
  const [busy, wait] = useState(false)
  const [error, warn] = useState<unknown>()
  const [saved, ack] = useState(false)
  const request = useRef(0)
  const opened = useRef<string | undefined>(undefined)
  const lock = useRef(false)
  const room = useRef<HTMLElement>(null)
  const issues = useMemo(() => (draft ? checkReads(index, draft) : new Map()), [index, draft])
  const needsSpeaker = !!draft && missingSpeaker(index, draft)
  const unresolved =
    !!issues.size || !draft?.plan.alias.trim() || !draft.plan.role.trim() || !draft.plan.reads.length
  const previewing = !!(preview && draft)
  const activeSession = session?.summary.sessionId
  useLayoutEffect(() => onDirty(dirty), [dirty, onDirty])
  useLayoutEffect(() => {
    if (!unsentEdits || !draft || !dirty) return
    const base = original.current
    const recover = () => JSON.stringify(planChanges(id, project.revision, draft, base), null, 2)
    unsentEdits.current = recover
    return () => {
      if (unsentEdits.current === recover) unsentEdits.current = undefined
    }
  }, [unsentEdits, id, project.revision, draft, dirty])
  useEffect(() => {
    if (!dirty) return
    const prevent = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [dirty])
  function report(e: unknown) {
    const code = (e as Failure)?.code
    warn(code === "conflict" ? { code: "recConflict" } : e)
  }
  async function catalog() {
    const seq = ++request.current
    try {
      const [sessions, drafts] = await Promise.all([
        call<SessionSummary[]>("recordingList", { id }),
        call<DraftSummary[]>("recordingDraftList", { id }),
      ])
      if (seq === request.current) list({ sessions, drafts })
    } catch (e) {
      if (seq === request.current) report(e)
    }
  }
  function update(latest: Session) {
    load((prev) =>
      prev &&
      prev.summary.sessionId === latest.summary.sessionId &&
      prev.summary.version > latest.summary.version
        ? prev
        : latest,
    )
  }
  async function refresh() {
    if (!activeSession) return
    const seq = ++request.current
    try {
      const value = await call<Session>("recordingGet", { id, sessionId: activeSession })
      if (seq === request.current) update(value)
    } catch (e) {
      if (seq === request.current) report(e)
    }
  }
  const inLibrary = !draft && !session
  useLayoutEffect(() => {
    if (inLibrary && !resuming) remember()
  }, [inLibrary, resuming, query, id])
  async function openItem(item: RecordingItem) {
    if ("draftId" in item) {
      const value = await call<Draft>("recordingDraftGet", { id, draftId: item.draftId })
      await paged?.prepare(value)
      if (!resuming) reset()
      original.current = { draft: value }
      setDraft(value)
    } else {
      await flush()
      const value = await call<Session>("recordingGet", { id, sessionId: item.sessionId })
      await paged?.prepare(value)
      if (!resuming) reset()
      opened.current = value.summary.sessionId
      load(value)
    }
  }
  useEffect(() => {
    if (!visible) return
    if (resuming && initial?.item) {
      const item = initial.item
      void run(() => openItem(item).finally(() => resume(false)))
    } else if (inLibrary) void catalog()
    else if (activeSession && opened.current !== activeSession) void refresh()
    // Opening an issued session already fetched its snapshot. Refresh only
    // when returning to the tab or when the manuscript changes afterward.
    opened.current = undefined
    return () => {
      request.current++
    }
  }, [visible, inLibrary, activeSession, project.revision, resuming, initial])
  async function run(task: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    warn(undefined)
    wait(true)
    try {
      await task()
    } catch (e) {
      report(e)
    } finally {
      lock.current = false
      wait(false)
    }
  }
  function reset() {
    forget(undefined)
    remember()
    request.current++
    warn(undefined)
    show(undefined)
    mark(false)
    ack(false)
    limit(undefined)
    load(undefined)
    original.current = {}
    setDraft(undefined)
  }
  function leave(next: () => void) {
    if (dirty) prompt({ kind: "drop", next })
    else next()
  }
  useLayoutEffect(() => {
    if (!paged) return
    paged.leave.current = () => {
      if (!busy && !pending) leave(paged.close)
    }
    return () => {
      paged.leave.current = null
    }
  })
  function edit(value: Draft, copy?: { from: string; to: string }) {
    if (copy && unsentEdits && original.current.draft) {
      const copies = original.current.copies ??= new Map()
      copies.set(copy.to, copies.get(copy.from) ?? copy.from)
    }
    warn(undefined)
    ack(false)
    show(undefined)
    mark(true)
    setDraft(value)
  }
  function start(next: Draft, sessionId?: string) {
    reset()
    if (sessionId) original.current = { draft: next, sessionId }
    setDraft(next)
    mark(next.plan.reads.length > 0)
  }
  async function save(copy = false) {
    if (!draft || needsSpeaker) return
    const head = await flush()
    const { plan, summary, speaker } = draft
    const name =
      summary.name.trim() || plan.alias.trim() || index.characters.get(speaker)?.name || t("recNew")
    const updated = await call<Draft>("recordingDraftSave", {
      id,
      draftId: copy ? uid() : summary.draftId,
      name: copy ? name + " – " + t("copyTitle") : name,
      version: copy ? 0 : summary.version,
      revision: head.revision,
      speaker,
      plan,
    })
    original.current = { draft: updated }
    setDraft(updated)
    mark(false)
    ack(true)
  }
  useEffect(() => {
    if (!visible || !draft || previewing) return
    const key = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "s" &&
        !e.isComposing &&
        (paged
          ? e.target instanceof Node && room.current?.contains(e.target)
          : !document.querySelector('[role="dialog"]'))
      ) {
        e.preventDefault()
        e.stopPropagation()
        if (dirty && !needsSpeaker) void run(() => save())
      }
    }
    window.addEventListener("keydown", key, true)
    return () => window.removeEventListener("keydown", key, true)
  })
  async function makePreview() {
    if (!draft || unresolved) return
    const head = await flush()
    const packet = await call<Packet>("recordingPreview", { id, revision: head.revision, plan: draft.plan })
    show({ packet, sessionId: uid() })
  }
  async function issue() {
    if (!draft || !preview) return
    const { revision } = preview.packet
    if ((await flush()).revision !== revision) throw { code: "recChangedHint" }
    const value = await call<Session>("recordingIssue", {
      id,
      revision,
      sessionId: preview.sessionId,
      plan: draft.plan,
    })
    reset()
    opened.current = value.summary.sessionId
    load(value)
  }
  function locate(lineId: string) {
    const src = index.blocks.get(lineId)
    if (src) go(src.scene.id, lineId)
    else warn({ code: "recExclude" })
  }
  async function output(format: "html" | "csv" | "log") {
    if (!session) return
    const data = await call<string>("recordingExport", { id, sessionId: session.summary.sessionId, format })
    const alias = session.packet.alias.replace(/[\u0000-\u001f]/g, " ").slice(0, 70)
    const suffix = format === "log" ? " - INTERNAL" : format === "html" ? " - sides" : " - reads"
    await download(
      alias + suffix + " - " + session.summary.sessionId.slice(0, 8),
      format === "html" ? "html" : "csv",
      data,
    )
  }
  function reopen(changes: boolean) {
    if (!session) return
    const speaker = session.speaker
    leave(() => start(fromSession(session, speaker, changes), session.summary.sessionId))
  }
  async function reviewVoice() {
    if (!activeSession || dirty) return
    const head = await flush()
    const snapshot = await call<Session>("recordingGet", { id, sessionId: activeSession })
    update(snapshot)
    if (head.revision !== snapshot.currentRevision) throw { code: "recApplyConflict" }
    prompt({ kind: "voice", snapshot })
  }
  const count = session ? pickups(session).length : 0
  const close = () => prompt(undefined)
  return (
    <section ref={room} className="recording-workspace" hidden={!visible} aria-label={t("recHeading")}>
      <header className="rec-header row">
        {!inLibrary && (
          <Icon
            label={t(previewing ? "recReturn" : "recLibrary")}
            disabled={busy}
            run={() => {
              warn(undefined)
              if (previewing) show(undefined)
              else leave(reset)
            }}
          >
            <ArrowLeft />
          </Icon>
        )}
        {inLibrary && <AudioLines />}
        <h2 className="ellipsis">
          {draft && !previewing
            ? draft.summary.name.trim() || t("recNew")
            : t(inLibrary ? "recHeading" : previewing ? "recPreview" : "recTakes")}
        </h2>
        {draft && !previewing && (
          <>
            {dirty ? (
              <small className="rec-dirty">{t("unsaved")}</small>
            ) : (
              !!(saved || draft.summary.version) && (
                <small className="row">
                  <Check />
                  {t("saved")}
                </small>
              )
            )}
            <span className="spacer" />
            {draft.summary.version > 0 && (
              <Icon
                label={t("recSaveAs")}
                disabled={busy || needsSpeaker}
                run={() => void run(() => save(true))}
              >
                <FilePenLine />
              </Icon>
            )}
            <Button
              size="sm"
              variant="tertiary"
              isDisabled={busy || needsSpeaker || (!dirty && !!draft.summary.version)}
              onPress={() => void run(() => save())}
            >
              <Save />
              {t("recSave")}
            </Button>
            <Button size="sm" isDisabled={busy || unresolved} onPress={() => void run(makePreview)}>
              <FileText />
              {t("recPreview")}
            </Button>
          </>
        )}
        {inLibrary && (
          <>
            <span className="spacer" />
            <Icon label={t("recReload")} disabled={busy} run={() => void run(catalog)}>
              <RefreshCw />
            </Icon>
            {!paged && (
              <Button size="sm" isDisabled={busy} onPress={() => start(blankDraft(""))}>
                <Plus />
                {t("recNew")}
              </Button>
            )}
          </>
        )}
        {session && (
          <>
            <span className="rec-session-title ellipsis">
              {session.packet.alias} · {session.packet.role}
              {session.plan.locale && " · " + session.plan.locale}
            </span>
            <small>
              {t("recIssued")} · {t("revision")} {session.packet.revision}
            </small>
            <span className="spacer" />
            <Icon label={t("recReload")} disabled={busy} run={() => void run(refresh)}>
              <RefreshCw />
            </Icon>
            <Button
              size="sm"
              variant="ghost"
              isDisabled={busy || !count}
              aria-label={t("recPickup")}
              onPress={() => reopen(true)}
            >
              <RotateCcw />
              <span className="rec-wide">{t("recPickup")} · </span>
              {count}
            </Button>
            <Menu
              label={t("more")}
              items={[
                { id: "sides", label: t("recPreview"), icon: <FileText /> },
                { id: "copy", label: t("recReissue"), icon: <FilePenLine /> },
                ...(!apply
                  ? []
                  : [
                      {
                        id: "voice",
                        label: t("recApply"),
                        icon: <ClipboardCheck />,
                        disabled: busy || dirty,
                      },
                    ]),
                { id: "log", label: t("recLog"), icon: <LockKeyhole /> },
              ]}
              select={(key) => {
                if (key === "sides") show({ packet: session.packet, sessionId: session.summary.sessionId })
                else if (key === "copy") reopen(false)
                else if (key === "voice") void run(reviewVoice)
                else prompt({ kind: "log" })
              }}
            >
              <span className="rec-wide">{t("more")}</span>
              <ChevronDown />
            </Menu>
            <Menu
              style="rec-export"
              label={t("export")}
              items={[
                { id: "html", label: t("recHtml"), icon: <Printer /> },
                { id: "csv", label: t("recCsv"), icon: <ClipboardList /> },
              ]}
              select={(key) => void run(() => output(key === "html" ? "html" : "csv"))}
            >
              <Download />
              {t("export")}
              <ChevronDown />
            </Menu>
          </>
        )}
        {busy && <Spinner size="sm" aria-label={t("loading")} />}
        {paged && (
          <Icon className="pg-rec-exit" label={t("close")} disabled={busy} run={() => leave(paged.close)}>
            <X />
          </Icon>
        )}
      </header>
      {!!error && (
        <div className="rec-error row" role="alert">
          {failure(t, error)}
          <span className="spacer" />
          <Icon label={t("close")} run={() => warn(undefined)}>
            <X />
          </Icon>
        </div>
      )}
      {inLibrary &&
        !resuming &&
        (library ? (
          <SessionLibrary
            {...library}
            query={query}
            search={search}
            index={index}
            busy={busy}
            start={start}
            selection={
              paged &&
              ((catalog) =>
                paged.select(
                  (value) =>
                    void run(async () => {
                      await paged.prepare(value)
                      start(value)
                    }),
                  busy,
                  catalog,
                  library.sessions.length + library.drafts.length,
                ))
            }
            remove={(draft) => prompt({ kind: "delete", draft })}
            openDraft={(draftId) => void run(() => openItem({ draftId }))}
            openSession={(sessionId) => void run(() => openItem({ sessionId }))}
          />
        ) : (
          !error && <Spinner className="rec-loading" aria-label={t("loading")} />
        ))}
      {draft && (
        <div className="rec-frame" hidden={!!preview} inert={busy}>
          <SessionBuilder
            key={draft.summary.draftId}
            draft={draft}
            initial={
              initial?.item && "draftId" in initial.item && initial.item.draftId === draft.summary.draftId
                ? initial.item.plan
                : undefined
            }
            remember={(plan) => remember(plan && { draftId: draft.summary.draftId, plan })}
            revision={project.revision}
            index={index}
            limited={limited}
            paged={paged && { id, prepare: paged.prepare }}
            issues={issues}
            change={edit}
            locate={locate}
          />
        </div>
      )}
      {session && (
        <div className="rec-frame" hidden={!!preview} inert={busy}>
          <TakeDesk
            unsentEdits={unsentEdits}
            key={session.summary.sessionId}
            id={id}
            index={index}
            visible={visible && !preview && !pending}
            project={project}
            link={applyAudio}
            undo={undo}
            travel={paged && { ...paged.travel, run }}
            session={session}
            initial={
              initial?.item && "sessionId" in initial.item && initial.item.sessionId === activeSession
                ? initial.item.takes
                : undefined
            }
            remember={(takes) => remember({ sessionId: session.summary.sessionId, takes })}
            update={update}
            locate={locate}
            refresh={refresh}
            onDirty={mark}
          />
        </div>
      )}
      {preview && (
        <PacketPreview
          packet={preview.packet}
          issue={draft ? () => void run(issue) : undefined}
          back={() => show(undefined)}
          busy={busy}
        />
      )}
      {pending?.kind === "voice" && visible && apply && (
        <VoiceUpdates session={pending.snapshot} index={index} close={close} apply={apply} />
      )}
      {pending && pending.kind !== "voice" && visible && (
        <Popup
          title={t(
            pending.kind === "delete" ? "recDelete" : pending.kind === "log" ? "recLog" : "recordings",
          )}
          button={t(pending.kind === "log" ? "export" : pending.kind === "drop" ? "recDrop" : "delete")}
          danger={pending.kind !== "log"}
          close={close}
          submit={async () => {
            if (pending.kind === "delete") {
              const { draftId, version } = pending.draft
              await call("recordingDraftDelete", { id, draftId, version })
              await catalog()
            } else if (pending.kind === "log") await output("log")
            else pending.next()
            close()
          }}
        >
          <p>
            {pending.kind === "delete"
              ? pending.draft.name
              : t(pending.kind === "drop" ? "recUnsaved" : "recWarning")}
          </p>
        </Popup>
      )}
    </section>
  )
}

function SessionLibrary({
  query,
  search,
  index,
  sessions,
  drafts,
  start,
  remove,
  openDraft,
  openSession,
  busy,
  selection,
}: Contents & {
  query: string
  search: (query: string) => void
  selection?: (catalog: React.ReactNode) => React.ReactNode
  index: RecordingIndex
  start: (draft: Draft) => void
  remove: (d: DraftSummary) => void
  openDraft: (id: string) => void
  openSession: (id: string) => void
  busy: boolean
}) {
  const t = useT()
  const locale = useContext(Language)
  const [filter, find] = useState("")
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" })
  const matches = (a: string) => a.toLowerCase().includes(query.trim().toLowerCase())
  const issued = sessions.filter((s) => matches([s.alias, s.role, s.locale].join(" ")))
  const work = drafts.filter((d) => matches(d.name))
  const cast = [...index.bySpeaker].filter(([key]) =>
    index.characters.get(key)?.name.toLowerCase().includes(filter.trim().toLowerCase()),
  )
  const catalog = (
    <div className="rec-catalog">
      <div className="row spread wrap">
        <h2>
          {t("recLibrary")} <small>{work.length + issued.length}</small>
        </h2>
        <Query label={t("filter")} value={query} set={search} />
      </div>
      {!work.length && !issued.length && (
        <div className="rec-intro">
          <Headphones size={33} />
          <h2>{t(query ? "noResults" : "recNoSessions")}</h2>
          {!query && selection && <p>{t("pgRecIntro")}</p>}
          {!query && !selection && (
            <>
              <p>{t("recEmpty")}</p>
              <Button variant="tertiary" isDisabled={busy} onPress={() => start(blankDraft(""))}>
                <Mic />
                {t("recOpen")}
              </Button>
            </>
          )}
        </div>
      )}
      {!!work.length && (
        <h3>
          {t("recDrafts")} · {work.length}
        </h3>
      )}
      <Windowed key={"d" + query} label={t("recDrafts")} items={work} size={15}>
        {(d) => (
          <div className="row rec-session" key={d.draftId}>
            <Button
              size="sm"
              variant="ghost"
              isDisabled={busy}
              aria-label={d.name}
              onPress={() => openDraft(d.draftId)}
            >
              <FilePenLine />
              <span className="ellipsis">{d.name}</span>
              <small>
                {d.total} · {t("recReads")}
              </small>
              <small>
                {t("revision")} {d.revision}
              </small>
              <time>{date.format(d.updatedAt)}</time>
            </Button>
            <Icon label={t("recDelete") + " · " + d.name} disabled={busy} run={() => remove(d)}>
              <Trash2 />
            </Icon>
          </div>
        )}
      </Windowed>
      {!!issued.length && (
        <h3>
          {t("recIssued")} · {issued.length}
        </h3>
      )}
      <Windowed key={"s" + query} label={t("recIssued")} items={issued} size={36}>
        {(s) => (
          <div key={s.sessionId} className="row rec-session">
            <Button
              size="sm"
              variant="ghost"
              isDisabled={busy}
              aria-label={s.alias + " · " + s.role}
              onPress={() => openSession(s.sessionId)}
            >
              <AudioLines />
              <span className="ellipsis">
                {s.alias}
                <small className="ellipsis">
                  {s.role}
                  {s.locale ? " · " + (languages[s.locale] ?? s.locale) : ""}
                </small>
              </span>
              <small>
                {t("recSelected")} {s.selected}/{s.total}
              </small>
              {!!s.pickups && (
                <small className="rec-highlight">
                  {t("recPickups")} {s.pickups}
                </small>
              )}
              <small>
                {t("revision")} {s.revision}
              </small>
              <time>{date.format(s.createdAt)}</time>
            </Button>
          </div>
        )}
      </Windowed>
    </div>
  )
  return (
    <div className="rec-library">
      {selection ? (
        selection(catalog)
      ) : (
        <>
          <aside className="rec-cast">
            <h2>{t("characters")}</h2>
            <Query label={t("castSearch")} value={filter} set={find} />
            <Windowed key={filter} label={t("characters")} items={cast} size={48}>
              {([key, lines]) => {
                const c = index.characters.get(key)!
                return (
                  <Button
                    key={key}
                    size="sm"
                    variant="ghost"
                    className="rec-cast-row"
                    isDisabled={busy}
                    aria-label={t("recOpen") + " · " + c.name + " · " + lines.length + " " + t(lines.length === 1 ? "line" : "lines")}
                    onPress={() => start(blankDraft(key))}
                  >
                    <UserRound style={{ color: c.color }} />
                    <span className="ellipsis">{c.name}</span>
                    <small> {lines.length}</small>
                    <Plus />
                  </Button>
                )
              }}
            </Windowed>
            {!cast.length && <p>{t(filter ? "noResults" : "noCast")}</p>}
          </aside>
          {catalog}
        </>
      )}
    </div>
  )
}

function Query({ label, value, set }: { label: string; value: string; set: (s: string) => void }) {
  return (
    <div className="search row rec-query">
      <Search size={14} />
      <Input aria-label={label} placeholder={label} value={value} onChange={(e) => set(e.target.value)} />
      {value && (
        <Icon label={label + " · ×"} run={() => set("")}>
          <X />
        </Icon>
      )}
    </div>
  )
}

function PacketPreview({
  packet,
  issue,
  busy,
  back,
}: {
  packet: Packet
  issue?: () => void
  busy: boolean
  back: () => void
}) {
  const t = useT()
  const grid = useGridLabels()
  const [accepted, approve] = useState(false)
  return (
    <section className="rec-preview">
      <div className="rec-paper" aria-label={t("recPublic")}>
        <header>
          <small>
            {t("revision")} {packet.revision} · {packet.locale || grid("source")} · {packet.fps} fps
          </small>
          <h1 dir="auto">{packet.alias}</h1>
          <h2 dir="auto">{packet.role}</h2>
          {packet.picture && (
            <p>
              {t("recPicture")} · {packet.picture}
            </p>
          )}
          {packet.brief && <p dir="auto">{packet.brief}</p>}
        </header>
        <Windowed items={packet.reads} size={30} label={t("recReads")}>
          {(r, i) => (
            <article key={r.readId}>
              <div className="row wrap">
                <strong>{String(i + 1).padStart(3, "0")}</strong>
                <small>
                  {t("scene")} {r.scene} {r.variant && " · " + r.variant}
                </small>
                <span className="spacer" />
                <small>
                  {t(r.sync === "free" ? "recFree" : r.sync === "lip" ? "recLip" : "recTimed")}{" "}
                  {r.inTime && r.inTime + " – " + r.outTime}
                </small>
              </div>
              {r.cue && (
                <p className="rec-script-cue" dir="auto">
                  {t("recCue")} · <Emphasized text={r.cue} emphasis={r.cueEmphasis} />
                </p>
              )}
              {r.listener && (
                <p>
                  {t("recListener")} · {r.listener}
                </p>
              )}
              {r.direction && (
                <p dir="auto">
                  <em>{r.direction}</em>
                </p>
              )}
              <p className="rec-spoken" dir="auto">
                <Emphasized text={r.text} emphasis={r.emphasis} />
              </p>
              <small>{r.filename}</small>
            </article>
          )}
        </Windowed>
      </div>
      <aside>
        <h2>{t("recPublic")}</h2>
        <strong>
          {packet.reads.length} · {t("recReads")}
        </strong>
        <p>{t("recTitleHint")}</p>
        {issue ? (
          <>
            <p>{t("recIssueHint")}</p>
            <Checkbox isSelected={accepted} onChange={approve}>
              <Checkbox.Content>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Label>{t("recConsent")}</Label>
              </Checkbox.Content>
            </Checkbox>
            <Button fullWidth onPress={issue} isDisabled={!accepted || busy}>
              <Check />
              {t("recPublish")}
            </Button>
            <Button fullWidth variant="tertiary" onPress={back} isDisabled={busy}>
              {t("recReturn")}
            </Button>
          </>
        ) : (
          <Button fullWidth variant="tertiary" onPress={back}>
            {t("recTakes")}
          </Button>
        )}
      </aside>
    </section>
  )
}
