import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { Button, Input, Label, Modal, Spinner, TextArea, TextField } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  History,
  GitCompareArrows,
  ListFilter,
  RefreshCw,
  Send,
  X,
  Undo2,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, Language, useT } from "./i18n"
import type { Project, Scene, Summary } from "./model"
import { readQueue, reviewReading } from "./reviewReading"
import type { UnsentEdits } from "./sceneDraft"
import { ChangedWords } from "./RevisionImpact"
import {
  actions,
  align,
  phase,
  phases,
  queueRows,
  reading,
  type ApplyReview,
  type Decision,
  type Head,
  type HistoryPage,
  type Phase,
  type Piece,
  type Queue,
  type Reading,
} from "./sceneReview"
import { Icon, Menu, Popup, SelectionMark, StatusIcon } from "./ui"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"
import "./scene-reviews.css"

type Props = {
  project: Project | Summary
  unsentEdits?: UnsentEdits
  current: string
  inbox?: () => void
  username?: string
  close: () => void
  guard: RefObject<((finish: () => void) => boolean) | null>
  apply: (...args: Parameters<ApplyReview>) => Promise<Summary>
  reload: () => Promise<number>
  write: (id: string) => void
}

function Passage({ part, peer, change }: { part?: Piece; peer?: Piece; change?: string }) {
  if (!part)
    return (
      <div className="sro-blank" aria-hidden="true">
        —
      </div>
    )
  return (
    <div>
      <small>
        {part.position && <b>#{part.position} </b>}
        {part.label}
        {change && <b> · {change}</b>}
      </small>
      <p dir="auto">
        <ChangedWords text={part.text} peer={peer?.text} emphasis={part.emphasis} />
      </p>
      {part.extra?.map((text, i) => (
        <code key={i}>{text}</code>
      ))}
      {peer && part.reference && peer.reference !== part.reference && <code>{part.reference}</code>}
    </div>
  )
}

function Manuscript({
  project,
  scene,
  previous,
  stop,
}: {
  project: Reading
  scene: Scene
  previous?: Reading
  stop: () => void
}) {
  const t = useT()
  const [only, filter] = useState(false)
  const pairs = useMemo(() => {
    const old = previous?.scenes.find((s) => s.id === scene.id)
    return align(previous && old ? reading(previous, old, t) : undefined, reading(project, scene, t))
  }, [project, previous, scene, t])
  const changes = useMemo(() => pairs.filter((p) => p.changed), [pairs])
  const rows = previous && only ? changes : pairs
  return (
    <>
      {previous && (
        <div className="sro-compare">
          <GitCompareArrows size={15} />
          <b>
            {t("revision")} {previous.revision} → {project.revision}
          </b>
          <SelectionMark
            label={t("edChangesOnly") + " · " + changes.length}
            checked={only}
            set={filter}
            caption
          />
          <Icon label={t("close") + " · " + t("compare")} run={stop}>
            <X />
          </Icon>
        </div>
      )}
      <div className="sro-script" data-compare={!!previous} key={String(!!previous && only)}>
        {previous && (
          <div className="sro-sides">
            <span>
              {t("spBefore")} · {previous.revision}
            </span>
            <span>
              {t("currentVersion")} · {project.revision}
            </span>
          </div>
        )}
        {previous && !changes.length && <p className="sro-same">{t("qaNoTest")}</p>}
        <Windowed key={String(!!previous && only)} items={rows} size={32} label={t("scene")}>
          {(pair) => (
            <article
              key={pair.id}
              data-change={
                !pair.changed ? "none" : !pair.now ? "removed" : !pair.earlier ? "added" : "edited"
              }
            >
              {previous && (
                <Passage part={pair.earlier} peer={pair.now} change={!pair.now ? t("removed") : undefined} />
              )}
              <Passage
                part={pair.now}
                peer={pair.earlier}
                change={pair.moved ? t("revMoved") : previous && !pair.earlier ? t("added") : undefined}
              />
            </article>
          )}
        </Windowed>
      </div>
    </>
  )
}

type TrailProps = {
  project: Summary
  sceneId: string
  head: Head
  selected?: number
  compare: (revision: number) => void
  stale: () => void
}
function Trail({ project: { id, revision }, sceneId, head, selected, compare, stale }: TrailProps) {
  const t = useT(),
    locale = useContext(Language)
  const [cursors, page] = useState<number[]>([])
  const [events, set] = useState<HistoryPage>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const before = cursors.at(-1),
    version = head.version
  const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" })
  useEffect(() => {
    let active = true
    set(undefined)
    fail(undefined)
    call<HistoryPage>("sceneReviewHistory", { id, revision, sceneId, version, before })
      .then((res) => {
        if (active) set(res)
      })
      .catch((e) => {
        if (!active) return
        if (e?.code === "conflict") stale()
        else fail(e)
      })
    return () => {
      active = false
    }
  }, [id, sceneId, revision, version, before, attempt, stale])
  return (
    <>
      <div className="sro-events">
        <History size={14} />
        <b>
          {t("sroTrail")} · {version}
        </b>
        <span className="spacer" />
        {!!(cursors.length || events?.before) && (
          <>
            <Icon label={t("saNewer")} disabled={!cursors.length} run={() => page((c) => c.slice(0, -1))}>
              <ChevronLeft />
            </Icon>
            <Icon
              label={t("saOlder")}
              disabled={!events?.before}
              run={() => {
                if (events?.before) page([...cursors, events.before])
              }}
            >
              <ChevronRight />
            </Icon>
          </>
        )}
      </div>
      {error != null ? (
        <div role="alert">
          {failure(t, error)}
          <Button size="sm" onPress={() => retry((x) => x + 1)}>
            {t("retry")}
          </Button>
        </div>
      ) : !events ? (
        <Spinner aria-label={t("loading")} />
      ) : (
        <div className="sro-trail" key={before ?? 0}>
          {events.items.map((e) => (
            <article key={e.version}>
              <div>
                <b data-state={phase({ ...e, current: true })}>{t(actions[e.action])}</b>
                <small>v{e.version}</small>
              </div>
              <span dir="auto">
                {e.author}
                {e.username && " · @" + e.username}
              </span>
              <small>{format.format(e.createdAt)}</small>
              {e.reviewer && e.action === "submit" && (
                <small>
                  {t("teamRole")} · <bdi>{e.reviewer}</bdi>
                </small>
              )}
              {e.note && <p dir="auto">{e.note}</p>}
              <div>
                <small>
                  {t("revision")} {e.revision}
                </small>
                {e.revision !== revision && (
                  <Button
                    size="sm"
                    variant={selected === e.revision ? "secondary" : "ghost"}
                    aria-pressed={selected === e.revision}
                    aria-label={t("compare") + " · " + t("revision") + " " + e.revision + " · v" + e.version}
                    onPress={() => compare(e.revision)}
                  >
                    <GitCompareArrows />
                    {t("compare")}
                  </Button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </>
  )
}

const states = { all: "recAll", ...phases } as const
const staleError = { code: "conflict" }

export default function SceneReviews({
  project,
  current,
  unsentEdits,
  inbox,
  username,
  close,
  guard,
  apply,
  reload,
  write,
}: Props) {
  const t = useT()
  const { id, revision } = project
  const full = "scenes" in project ? project : undefined
  const paged = !full
  const [selected, pick] = useState(() =>
    full
      ? (full.scenes.find((s) => s.id === current && !s.omitted)?.id ??
        full.scenes.find((s) => !s.omitted)?.id ??
        "")
      : current,
  )
  const [loaded, read] = useState<Reading>()
  const [queue, receive] = useState<Queue>()
  const [failureInfo, fail] = useState<unknown>()
  const [refresh, tick] = useState(0)
  const [query, search] = useState("")
  const [mine, personal] = useState(false)
  const [filter, narrow] = useState<"all" | Phase>("all")
  const [note, message] = useState("")
  const [reviewer, assign] = useState("")
  const [saved, ack] = useState<Decision>()
  const [busy, wait] = useState(false)
  const [discard, leave] = useState<() => void>()
  const [confirm, ask] = useState<"approve" | "load">()
  const [detail, show] = useState(!!inbox)
  const [previous, compare] = useState<Reading>()
  const [compareError, miss] = useState<unknown>()
  const [loading, fetching] = useState(false)
  const serial = useRef(0)
  const locked = useRef(false)
  const dirty = !!(note.trim() || reviewer.trim())
  const queueCurrent = queue?.revision === revision ? queue : undefined
  const scene = (full?.scenes ?? queueCurrent?.scenes)?.find((s) => s.id === selected && !s.omitted)
  const source =
    full ?? (loaded?.revision === revision && loaded.scenes[0].id === selected ? loaded : undefined)
  const manuscript = source?.scenes.find((s) => s.id === selected)
  const head =
    queueCurrent && Object.hasOwn(queueCurrent.entries, selected) ? queueCurrent.entries[selected] : undefined
  const state = phase(head)
  const { rows, counts } = useMemo(
    () =>
      queueCurrent
        ? queueRows(
            full ?? { scenes: queueCurrent.scenes ?? [] },
            queueCurrent,
            query,
            mine ? username : undefined,
          )
        : { rows: [], counts: undefined },
    [full, queueCurrent, query, mine, username],
  )
  const visible = filter === "all" ? rows : rows.filter((r) => r.phase === filter)
  const stale = (failureInfo as Failure)?.code === "conflict"
  const markStale = useMemo(() => () => fail(staleError), [])
  const outside = queueCurrent && !visible.some((row) => row.scene === scene)
  const disabled = busy || !queueCurrent || !!failureInfo || !scene || !manuscript || loading || !!outside
  const dismiss = (fn: () => void) => {
    if (locked.current) return true
    if (!dirty) return false
    leave(() => fn)
    return true
  }
  const exit = (fn: () => void) => {
    if (!dismiss(fn)) fn()
  }
  useLayoutEffect(() => {
    guard.current = dismiss
    const protect = (e: BeforeUnloadEvent) => {
      if (dirty || locked.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener("beforeunload", protect)
    return () => {
      guard.current = null
      window.removeEventListener("beforeunload", protect)
    }
  })
  useLayoutEffect(() => {
    if (!unsentEdits || !dirty) return
    const saved = unsentEdits.current
    unsentEdits.current = () => JSON.stringify({ id, revision, sceneId: selected, reviewer, note }, null, 2)
    return () => {
      unsentEdits.current = saved
    }
  }, [unsentEdits, dirty, id, revision, selected, reviewer, note])
  useEffect(() => {
    const task = new AbortController()
    receive(undefined)
    const request = paged
      ? readQueue(id, revision, task.signal)
      : call<Queue>("sceneReviewQueue", { id, revision }, task.signal)
    void request.then(
      (q) => {
        if (task.signal.aborted) return
        receive(q)
        if (q.scenes?.length) pick((id) => id || q.scenes![0].id)
      },
      (e) => {
        if (!task.signal.aborted) fail(e)
      },
    )
    return () => task.abort()
  }, [id, revision, paged, refresh])
  useEffect(() => {
    if (full || !scene) return
    const task = new AbortController()
    void reviewReading(id, revision, scene.id, revision, task.signal).then(
      (p) => {
        if (!task.signal.aborted) read(p)
      },
      (e) => {
        if (!task.signal.aborted) fail(e)
      },
    )
    return () => task.abort()
  }, [id, revision, full, scene, refresh])
  function resetCompare() {
    serial.current++
    compare(undefined)
    fetching(false)
    miss(undefined)
  }
  function clearDraft() {
    message("")
    assign("")
  }
  function choose(next: string) {
    const go = () => {
      resetCompare()
      clearDraft()
      ack(undefined)
      pick(next)
      show(true)
    }
    if (next === selected) show(true)
    else exit(go)
  }
  function clearFilters() {
    search("")
    personal(false)
    narrow("all")
  }
  function check() {
    fail(undefined)
    receive(undefined)
    tick((n) => n + 1)
  }
  async function reviewAgainst(old: number) {
    if (old === previous?.revision) {
      resetCompare()
      return
    }
    const request = ++serial.current
    fetching(true)
    miss(undefined)
    try {
      const p = await reviewReading(id, revision, selected, old)
      if (request === serial.current) compare(p)
    } catch (e) {
      if (request === serial.current) {
        if ((e as Failure)?.code === "conflict") markStale()
        else miss(e)
      }
    } finally {
      if (request === serial.current) fetching(false)
    }
  }
  async function send(action: Decision | "load") {
    if (locked.current || (action !== "load" && disabled)) return
    locked.current = true
    wait(true)
    ask(undefined)
    ack(undefined)
    try {
      if (action === "load") {
        await reload()
      } else {
        await apply(revision, {
          sceneId: selected,
          version: head?.version ?? 0,
          action,
          note,
          ...(action === "submit" ? { reviewer } : {}),
        })
        clearDraft()
        ack(action)
      }
      resetCompare()
      check()
    } catch (e) {
      fail(e)
    } finally {
      locked.current = false
      wait(false)
    }
  }
  return (
    <>
      <Modal.Backdrop
        isOpen
        isDismissable={!busy && !confirm && !discard}
        isKeyboardDismissDisabled={busy || !!confirm || !!discard}
        onOpenChange={(v) => {
          if (!v && !confirm && !discard) exit(close)
        }}
      >
        <Modal.Container size="lg" placement="center" scroll="inside" className="sro-shell">
          <Modal.Dialog className="sro-dialog" aria-label={t("sroTitle")}>
            <Modal.Header className="sro-head">
              {inbox ? (
                <Icon label={t("rqBack")} disabled={busy} run={() => exit(inbox)}>
                  <ArrowLeft />
                </Icon>
              ) : (
                <ClipboardCheck size={18} />
              )}
              <Modal.Heading>{t("sroTitle")}</Modal.Heading>
              <small className="ellipsis">
                {project.title} · {t("revision")} {revision}
              </small>
              <span className="spacer" />
              {busy ? (
                <Spinner size="sm" aria-label={t("loading")} />
              ) : (
                <Icon
                  label={t("saRefresh")}
                  run={() => {
                    ack(undefined)
                    check()
                  }}
                >
                  <RefreshCw />
                </Icon>
              )}
              <Icon label={t("close")} disabled={busy} run={() => exit(close)}>
                <X />
              </Icon>
            </Modal.Header>
            {failureInfo != null && (
              <div className="sro-alert" role="alert">
                <span>{stale ? t("sroConflict") : failure(t, failureInfo)}</span>
                <Button
                  variant="secondary"
                  size="sm"
                  isDisabled={busy}
                  onPress={() => (stale ? ask("load") : check())}
                >
                  {t(stale ? "latest" : "retry")}
                </Button>
              </div>
            )}
            <div className="sro-layout" data-detail={detail && !!scene} inert={busy}>
              <aside className="sro-rail">
                <div className="sro-filters">
                  <WorldSearch label={t("sroSearch")} value={query} update={search} />
                  <Menu
                    style="sro-filter"
                    label={t("filter") + " · " + t(states[filter])}
                    items={Object.entries(states).map(([id, label]) => ({
                      id,
                      label: t(label) + " · " + (counts?.[id as keyof typeof states] ?? "–"),
                      icon: id === filter ? <Check /> : undefined,
                    }))}
                    select={(v) => narrow(v as keyof typeof states)}
                  >
                    <ListFilter />
                    <span className="ellipsis">{t(states[filter])}</span>
                    <b>{counts?.[filter] ?? "–"}</b>
                    <ChevronDown />
                  </Menu>
                  {username && <SelectionMark label={t("sroMine")} checked={mine} set={personal} caption />}
                </div>
                {!scene && dirty && (
                  <TextField
                    className="sro-recovery"
                    value={[reviewer, note].filter(Boolean).join("\n")}
                    isReadOnly
                  >
                    <Label>{t("unsaved")}</Label>
                    <TextArea rows={4} />
                  </TextField>
                )}
                <div className="sro-list" key={JSON.stringify([filter, query, mine])}>
                  {!queueCurrent && !failureInfo ? (
                    <Spinner aria-label={t("loading")} />
                  ) : visible.length ? (
                    <Windowed
                      items={visible}
                      label={t("sroTitle")}
                      initialIndex={Math.max(
                        0,
                        visible.findIndex((r) => r.scene.id === selected),
                      )}
                      size={40}
                    >
                      {(row) => (
                        <Button
                          key={row.scene.id}
                          className="sro-entry"
                          variant="ghost"
                          aria-pressed={row.scene.id === selected}
                          onPress={() => choose(row.scene.id)}
                        >
                          <span>
                            <StatusIcon status={row.scene.status} />
                            <strong className="ellipsis" dir="auto">
                              {row.scene.title || t("scene")}
                            </strong>
                            <small>#{row.position}</small>
                          </span>
                          <span>
                            <small data-state={row.phase}>{t(phases[row.phase])}</small>
                            {row.head && (
                              <small className="ellipsis" dir="auto">
                                {row.head.action === "submit"
                                  ? row.head.reviewer || row.head.author
                                  : row.head.author}
                              </small>
                            )}
                          </span>
                        </Button>
                      )}
                    </Windowed>
                  ) : (
                    <div className="sro-empty">
                      <p>{t("adlEmpty")}</p>
                      {(mine || query || filter !== "all") && (
                        <Button variant="tertiary" size="sm" onPress={clearFilters}>
                          {t("findReset")}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </aside>
              {scene ? (
                <section className="sro-work">
                  <div className="sro-top">
                    <Icon className="sro-back" label={t("back")} run={() => show(false)}>
                      <ArrowLeft />
                    </Icon>
                    <div>
                      <h3 className="ellipsis" dir="auto">
                        {scene.title || t("scene")}
                      </h3>
                      <div className="sro-status">
                        <StatusIcon status={scene.status} />
                        {t(scene.status)}
                        {queueCurrent && <b data-state={state}>{t(phases[state])}</b>}
                      </div>
                    </div>
                    <span className="spacer" />
                    <Icon label={t("objBack")} run={() => exit(() => write(scene.id))}>
                      <ArrowUpRight />
                    </Icon>
                  </div>
                  {outside && (
                    <div className="sro-alert">
                      <span>{t("axOff")}</span>
                      <Button size="sm" variant="tertiary" onPress={clearFilters}>
                        {t("findReset")}
                      </Button>
                    </div>
                  )}
                  {state === "changed" && <div className="sro-alert">{t("sroAgain")}</div>}
                  {saved && (
                    <div className="sro-saved" role="status">
                      <Check size={14} />
                      {t(actions[saved])} · {t("revision")} {revision}
                    </div>
                  )}
                  <div className="sro-main">
                    <div className="sro-reading">
                      {loading && <Spinner aria-label={t("loading")} />}
                      {compareError != null && (
                        <div className="sro-alert" role="alert">
                          {failure(t, compareError)}
                        </div>
                      )}
                      {source && manuscript ? (
                        <Manuscript
                          project={source}
                          scene={manuscript}
                          previous={previous}
                          stop={resetCompare}
                          key={selected + ":" + previous?.revision}
                        />
                      ) : (
                        !failureInfo && <Spinner aria-label={t("loading")} />
                      )}
                    </div>
                    {head && (
                      <aside className="sro-history">
                        <Trail
                          key={JSON.stringify([selected, head.version, revision])}
                          project={project}
                          sceneId={selected}
                          head={head}
                          selected={previous?.revision}
                          compare={(old) => void reviewAgainst(old)}
                          stale={markStale}
                        />
                      </aside>
                    )}
                  </div>
                  <div className="sro-compose">
                    {state !== "pending" && (
                      <TextField
                        className="sro-to"
                        value={reviewer}
                        onChange={(v) => assign(Array.from(v).slice(0, 100).join(""))}
                      >
                        <Label>{t("teamRole")}</Label>
                        <Input placeholder={t("axSet")} autoComplete="off" />
                      </TextField>
                    )}
                    <TextField
                      className="sro-note"
                      value={note}
                      onChange={(v) => message(Array.from(v).slice(0, 4000).join(""))}
                    >
                      <Label>{t("sroNote")}</Label>
                      <TextArea rows={2} />
                    </TextField>
                    <div className="sro-actions">
                      <small>{state === "pending" ? t("sroNeed") : t("sroHint")}</small>
                      {state === "pending" ? (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={disabled || !note.trim()}
                            onPress={() => void send("return")}
                          >
                            <Undo2 />
                            {t("sroReturn")}
                          </Button>
                          <Button size="sm" isDisabled={disabled} onPress={() => ask("approve")}>
                            <Check />
                            {t("sroApprove")}
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" isDisabled={disabled} onPress={() => void send("submit")}>
                          <Send />
                          {t("sroSubmit")}
                        </Button>
                      )}
                    </div>
                  </div>
                </section>
              ) : (
                <div className="sro-empty">
                  {t("relChooseScene")}
                  {dirty && (
                    <TextField value={[reviewer, note].filter(Boolean).join("\n")} isReadOnly>
                      <Label>{t("unsaved")}</Label>
                      <TextArea rows={5} />
                    </TextField>
                  )}
                </div>
              )}
            </div>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {confirm && (
        <Popup
          title={t(confirm === "load" ? "latest" : "sroApprove")}
          button={t(confirm === "load" ? "latest" : "sroApprove")}
          close={() => ask(undefined)}
          submit={() => send(confirm)}
        >
          <strong dir="auto">{scene?.title}</strong>
          <p>{t(confirm === "load" ? (full ? "saUndo" : "sroRefresh") : "sroScope")}</p>
        </Popup>
      )}
      {discard && (
        <Popup
          title={t("sroTitle")}
          danger
          button={t("recDrop")}
          close={() => leave(undefined)}
          submit={() => {
            leave(undefined)
            clearDraft()
            discard()
          }}
        >
          <p>{t("sroDiscard")}</p>
        </Popup>
      )}
    </>
  )
}
