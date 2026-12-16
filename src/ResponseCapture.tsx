import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  Activity,
  ArrowDownToLine,
  ArrowUpRight,
  ChevronRight,
  CircleAlert,
  FileUp,
  GitCompareArrows,
  ListRestart,
  Pause,
  Play,
  Radio,
  VolumeX,
  X,
} from "lucide-react"
import { call, desktop } from "./api"
import { failure, useT, type Key } from "./i18n"
import type { Project } from "./model"
import { canWatch, snapshot, watchFile, type CaptureFile } from "./responseCaptureFile"
import type { Index } from "./responseDeskModel"
import { secondsLabel, traceEvents, type Recording, type Trace, type TraceIssue } from "./responseTraceModel"
import { Reading } from "./ResponseChecks"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import "./response-capture.css"

type Values = Record<string, number>
type Selection = { response: string; effects: Values }
type Change = { step: number; dialogue: boolean; selection: boolean; effects: boolean }
type Line = { id: string; name: string; speaker: string; text: string }
type Review = {
  previous?: { steps: Record<number, number>; lines: Line[][] } | null
  header: { locale: string; revision: number; sha256: string }
  trace: Trace
  stop: "finished" | "limit" | null
  recorded: Selection[]
  current?: Selection[]
  changes: Change[]
  blocked?: TraceIssue
}
type Props = {
  project: Project
  index: Index
  flush: () => Promise<Project>
  inspect: (next: Recording) => void
  open: (lineId: string) => void
  close: () => void
}

function Assignments({ values, names }: { values: Values; names: Map<string, string> }) {
  return (
    <div className="gl-values">
      {Object.entries(values).map(([id, value]) => (
        <span key={id} title={id}>
          {names.get(id) || id} <b>{value}</b>
        </span>
      ))}
    </div>
  )
}

export function ResponseCapture({ project, index, flush, inspect, open, close }: Props) {
  const t = useT()
  const [file, setFile] = useState<CaptureFile>()
  const [review, show] = useState<Review>()
  const [warning, warn] = useState("")
  const [busy, working] = useState(false)
  const [paused, pause] = useState(false)
  const [chosen, select] = useState<number>()
  const [filter, restrict] = useState<"all" | "rbChanged" | "rsSilent">("all")
  const input = useRef<HTMLInputElement>(null)
  const alive = useRef(false)
  const frozen = useRef(false)
  const save = useRef(flush)
  const list = useRef<HTMLDivElement>(null)
  const detail = useRef<HTMLElement>(null)
  const events = useMemo(() => traceEvents(project.responses ?? []), [project.responses])
  const names = useMemo(
    () => new Map((project.variables ?? []).map((v) => [v.id, v.name])),
    [project.variables],
  )
  useEffect(() => {
    save.current = flush
  }, [flush])
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => () => file?.close(), [file])

  function load(next: CaptureFile) {
    frozen.current = false
    pause(false)
    warn("")
    show(undefined)
    select(undefined)
    restrict("all")
    setFile(next)
  }

  async function choose() {
    working(true)
    try {
      const next = await watchFile()
      if (next && alive.current) load(next)
      else next?.close()
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") warn(t("glInvalid"))
    } finally {
      working(false)
    }
  }

  useEffect(() => {
    if (!file) return
    let active = true
    let timer: number | undefined
    let prefix = ""
    let revision: number | undefined
    async function update(source: CaptureFile) {
      try {
        if (!frozen.current) {
          const text = await source.read()
          if (!active) return
          if (text !== null && text !== prefix) {
            if (!text.startsWith(prefix)) {
              warn(t("glReplaced"))
              return
            }
            // Keep an unrelated file out of the workspace upload path.
            if (!text.startsWith('{"format":"plotema-live-1",')) {
              warn(t("glInvalid"))
              return
            }
            if (revision === undefined) {
              const saved = await save.current()
              if (!active) return
              if (saved.id !== project.id) {
                warn(t("rsChanged"))
                return
              }
              revision = saved.revision
            }
            const result = await call<Review | { issue: Key }>("responseCapture", {
              id: project.id,
              revision,
              trace: text,
            })
            if (!active) return
            if ("issue" in result) {
              warn(t(result.issue))
              return
            }
            prefix = text
            if (result.blocked) restrict("all")
            show(result)
            if (result.stop) return
          }
        }
        if (active && source.live) timer = window.setTimeout(() => void update(source), 850)
      } catch (e) {
        if (active) warn((e as { code?: string })?.code ? failure(t, e) : t("glInvalid"))
      }
    }
    void update(file)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [file, project.id, t])

  const changes = useMemo(() => new Map(review?.changes.map((c) => [c.step, c])), [review])
  const numbers = useMemo(() => review?.recorded.map((_, i) => i) ?? [], [review])
  const silence = useMemo(() => numbers.filter((i) => !review!.recorded[i].response), [numbers, review])
  const rows = filter === "rsSilent" ? silence : filter === "rbChanged" ? [...changes.keys()] : numbers
  const at = chosen ?? rows.at(-1)
  const step = at === undefined ? undefined : review?.trace.steps[at]
  const then = at === undefined ? undefined : review?.recorded[at]
  const now = at === undefined ? undefined : review?.current?.[at]
  const change = at === undefined ? undefined : changes.get(at)
  const variant = step && now && events.get(step.key.toLowerCase())?.variants.get(now.response)
  const prior = at === undefined ? undefined : review?.previous?.lines[review.previous.steps[at]]
  const wording = useMemo(
    () =>
      (variant?.lineIds ?? []).flatMap((id) => {
        const line = index.byId.get(id)
        if (!line) return []
        const translated = Object.entries(line.block.meta?.translations ?? {}).find(
          ([lang]) => lang.toLowerCase() === review?.header.locale.toLowerCase(),
        )?.[1].text
        return [
          {
            id,
            speaker: line.block.speaker,
            name: line.name,
            text: translated?.trim() ? translated : line.block.text,
          },
        ]
      }),
    [variant, index, review?.header.locale],
  )
  const oldReading = { event: "", response: then?.response ?? "", lines: prior ?? [], effects: [] }
  const newReading = { event: "", response: now?.response ?? "", lines: wording, effects: [] }
  const watching = file?.live && !review?.stop && !warning
  const status: Key =
    review?.stop === "limit"
      ? "glLimit"
      : review?.stop === "finished"
        ? "glComplete"
        : watching
          ? paused
            ? "glPaused"
            : "refLive"
          : "glPartial"

  useEffect(() => {
    const area = list.current
    if (!area) return
    if (detail.current) detail.current.scrollTop = 0
    function reveal() {
      if (!area) return
      if (chosen === undefined) {
        area.scrollTop = area.scrollHeight
        return
      }
      const box = area.getBoundingClientRect()
      const rect = area.querySelector('.gl-row[aria-pressed="true"]')?.getBoundingClientRect()
      if (rect && rect.top < box.top) area.scrollTop += rect.top - box.top
      else if (rect && rect.bottom > box.bottom) area.scrollTop += rect.bottom - box.bottom
    }
    reveal()
    const resize = new ResizeObserver(reveal)
    resize.observe(area)
    return () => resize.disconnect()
  }, [at, chosen, filter])

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(value) => {
        if (!value && !busy) close()
      }}
    >
      <Modal.Container className="rs-shell" size="lg" scroll="inside" placement="center">
        <Modal.Dialog aria-label={t("glTitle")} className="rs-dialog gl-dialog">
          <Modal.Header>
            <Activity />
            <Modal.Heading>{t("glTitle")}</Modal.Heading>
            <small className="rs-project ellipsis">
              {project.title} · {t("revision")} #{project.revision}
            </small>
            <span className="spacer" />
            {busy && <Spinner size="sm" aria-label={t("loading")} />}
            {watching && (
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  frozen.current = !paused
                  pause(!paused)
                }}
              >
                {paused ? <Play /> : <Pause />}
                {t(paused ? "glResume" : "tmPause")}
              </Button>
            )}
            {!desktop && (
              <>
                <input
                  hidden
                  ref={input}
                  type="file"
                  accept=".plotema-live"
                  onChange={(e) => {
                    const picked = e.target.files?.[0]
                    e.target.value = ""
                    if (picked) load(snapshot(picked))
                  }}
                />
                <Button
                  size="sm"
                  variant={canWatch ? "tertiary" : "primary"}
                  isDisabled={busy}
                  onPress={() => input.current?.click()}
                >
                  <FileUp />
                  {t("glOpen")}
                </Button>
              </>
            )}
            {canWatch && (
              <Button
                size="sm"
                variant={file ? "secondary" : "primary"}
                isDisabled={busy}
                onPress={() => void choose()}
              >
                <Radio />
                {t("glWatch")}
              </Button>
            )}
            <Icon label={t("close")} disabled={busy} run={close}>
              <X />
            </Icon>
          </Modal.Header>
          {warning && (
            <div className="gl-warning" role="alert">
              <CircleAlert />
              {warning}
            </div>
          )}
          {file && (
            <div className="gl-status">
              <b data-live={status === "refLive"} role="status">
                {t(status)}
              </b>
              <span className="ellipsis">{file.name}</span>
              {review && (
                <>
                  <span title={review.header.sha256}>
                    {t("revision")} #{review.header.revision} · {review.header.locale || t("revSource")}
                  </span>
                  <span>
                    {t("rsSeed")} {review.trace.seed}
                  </span>
                </>
              )}
            </div>
          )}
          {!review || !review.recorded.length ? (
            <Modal.Body className="gl-empty">
              <div>
                <Activity />
                <h3>{t(!file ? "glTitle" : watching ? "glWaiting" : "noResults")}</h3>
                <p>{t("glGuide")}</p>
                <code>plotema-runtime responses bank.json --stream 42 --capture run.plotema-live</code>
                {!desktop && <small>{t("glPrivacy")}</small>}
              </div>
            </Modal.Body>
          ) : (
            <Modal.Body>
              <section className="gl-history">
                <div className="gl-tabs">
                  {(["all", "rbChanged", "rsSilent"] as const).map((key, i) => (
                    <Button
                      key={key}
                      size="sm"
                      variant={filter === key ? "secondary" : "ghost"}
                      aria-pressed={key === filter}
                      isDisabled={key === "rbChanged" && !!review.blocked}
                      onPress={() => {
                        restrict(key)
                        select(undefined)
                      }}
                    >
                      {t(key)} <b>{[numbers.length, changes.size, silence.length][i]}</b>
                    </Button>
                  ))}
                </div>
                <div className="gl-list" ref={list}>
                  <Windowed
                    items={rows}
                    label={t("rcCalls")}
                    size={40}
                    cursor={{ index: at === undefined ? 0 : rows.indexOf(at), select }}
                  >
                    {(i) => {
                      const call = review.trace.steps[i]
                      return (
                        <Button
                          key={i}
                          variant="ghost"
                          aria-pressed={at === i}
                          className="gl-row"
                          onPress={() => select(i)}
                        >
                          <small>#{i + 1}</small>
                          <span className="ellipsis">{call.key}</span>
                          {changes.has(i) ? (
                            <GitCompareArrows className="gl-delta" aria-label={t("rbChanged")} />
                          ) : !review.recorded[i].response ? (
                            <VolumeX aria-label={t("rsSilent")} />
                          ) : (
                            <span />
                          )}
                          <small>{secondsLabel(call.atMs)}s</small>
                          <ChevronRight />
                        </Button>
                      )
                    }}
                  </Windowed>
                  {!rows.length && <p>{t(filter === "rbChanged" ? "qaNoTest" : "noResults")}</p>}
                </div>
                <div className="gl-tail">
                  <Button
                    size="sm"
                    variant={chosen === undefined ? "secondary" : "ghost"}
                    aria-pressed={chosen === undefined}
                    onPress={() => select(undefined)}
                  >
                    <ArrowDownToLine />
                    {t("glLatest")}
                  </Button>
                  <small>
                    {t("rcCalls")} {numbers.length}
                  </small>
                </div>
              </section>
              <section className="gl-detail" ref={detail}>
                {review.blocked && (
                  <div className="gl-warning" role="alert">
                    <CircleAlert />
                    {t("rcBlocked")} {review.blocked.step != null && "#" + (review.blocked.step + 1)} ·{" "}
                    {t(review.blocked.issue)}
                  </div>
                )}
                {at !== undefined && step && then && (
                  <>
                    <div className="gl-detail-head">
                      <div>
                        <small>
                          #{at + 1} · {secondsLabel(step.atMs)}s
                        </small>
                        <h2>{step.key}</h2>
                      </div>
                      {now && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onPress={() =>
                            inspect({
                              trace: review.trace,
                              current: at,
                              winners: review.recorded.map((r) => r.response || null),
                            })
                          }
                        >
                          <ListRestart />
                          {t("rcInspect")}
                        </Button>
                      )}
                    </div>
                    {!!Object.keys(step.values).length && (
                      <div className="gl-group">
                        <h4>{t("rbInputs")}</h4>
                        <Assignments values={step.values} names={names} />
                      </div>
                    )}
                    <div className="gl-compare">
                      {[then, now].map(
                        (side, i) =>
                          side && (
                            <div key={i}>
                              <h4>{t(i ? "wrCurrent" : "glPlayed")}</h4>
                              <strong className={change?.selection ? "gl-delta" : ""}>
                                {side.response || t("rsSilent")}
                              </strong>
                              {Object.keys(side.effects).length > 0 && (
                                <>
                                  <small className={change?.effects ? "gl-delta" : ""}>{t("effects")}</small>
                                  <Assignments values={side.effects} names={names} />
                                </>
                              )}
                            </div>
                          ),
                      )}
                    </div>
                    {change && (
                      <div className="gl-delta gl-note">
                        <GitCompareArrows />
                        {[
                          change.selection && t("rsWinner"),
                          change.dialogue && t("glLines"),
                          change.effects && t("effects"),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    )}
                    {prior ? (
                      <div className="rc-pair">
                        <div>
                          <h4>
                            {t("glPlayed")} · #{review.header.revision}
                          </h4>
                          <Reading side={oldReading} other={newReading} />
                        </div>
                        <div>
                          <h4>
                            {t("wrCurrent")} · #{project.revision}
                          </h4>
                          <Reading side={newReading} other={oldReading} open={open} />
                        </div>
                      </div>
                    ) : (
                      <>
                        {change?.dialogue && then.response && (
                          <small className="gl-unavailable">{t("glUnavailable")}</small>
                        )}
                        {variant && (
                          <section className="gl-group">
                            <h4>
                              {t("wrCurrent")} · {review.header.locale || t("rsSource")}
                            </h4>
                            {wording.map((line) => (
                              <div key={line.id} className="gl-line">
                                <div>
                                  <strong>{line.name}</strong>
                                  <p dir="auto">{line.text}</p>
                                </div>
                                <Icon label={t("rsLaunch")} run={() => open(line.id)}>
                                  <ArrowUpRight />
                                </Icon>
                              </div>
                            ))}
                          </section>
                        )}
                      </>
                    )}
                  </>
                )}
              </section>
            </Modal.Body>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
