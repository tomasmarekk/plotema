import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Label, Modal, Spinner, TextField } from "@heroui/react"
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Clock3,
  FileUp,
  ListChecks,
  ListRestart,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Trash2,
  Undo2,
  X,
} from "lucide-react"
import { call, download } from "./api"
import { failure, useT } from "./i18n"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import { Lookup } from "./KnowledgeEditor"
import { VariableValue } from "./RuleEditor"
import { ResponseDecision } from "./ResponseRehearsal"
import { CaptureResponseCheck } from "./ResponseChecks"
import { eventProblems, type Index } from "./responseDeskModel"
import { validValue, valueLabel } from "./stateModel"
import type { Project } from "./model"
import {
  compareWinners,
  gap,
  putCall,
  secondsLabel,
  traceEvents,
  traceLimit,
  traceState,
  traceVariables,
  waitMs,
  type Recording,
  type Run,
  type Trace,
  type TraceIssue,
} from "./responseTraceModel"
import "./knowledge-editor.css"
import "./response-trace.css"

type Props = {
  project: Project
  index: Index
  eventId?: string
  initial?: Recording
  previous?: Recording
  flush: () => Promise<Project>
  close: (next?: Recording, eventId?: string, variantId?: string) => void
}

type Frame = { run: Run; revision: number; changed: Set<number>; prior?: (string | null)[] }
type Scope = "all" | "silent" | "changed"

export function ResponseTrace({ project, index, eventId, initial, previous, flush, close }: Props) {
  const t = useT()
  const file = useRef<HTMLInputElement>(null)
  const pending = useRef(false)
  const [busy, working] = useState(!!initial)
  const [error, warn] = useState("")
  const [capture, setCapture] = useState(false)
  const [savedTest, notify] = useState("")
  const [frame, show] = useState<Frame>()
  const [fallback, keep] = useState(initial)
  const [history, remember] = useState<Recording | undefined>(previous)
  const [position, select] = useState(initial?.current ?? 0)
  const [editing, edit] = useState<number>()
  const [target, pick] = useState(eventId ?? "")
  const [seed, setSeed] = useState(String(initial?.trace.seed ?? 1))
  const [wait, delay] = useState("0")
  const [values, override] = useState<Record<string, number>>({})
  const [query, search] = useState("")
  const [scope, restrict] = useState<Scope>("all")
  const [filter, find] = useState("")
  const [panel, focus] = useState<"call" | "history" | "detail">("call")
  const run = frame?.run
  const steps = run?.trace.steps ?? []
  const vars = useMemo(() => traceVariables(project), [project])
  const events = useMemo(() => traceEvents(project.responses ?? []), [project.responses])
  const choices = useMemo(
    () => (project.responses ?? []).map((e) => ({ id: e.id, label: e.key, detail: e.description })),
    [project.responses],
  )
  const event = project.responses?.find((e) => e.id === target)
  const row = run?.rows[position]
  const step = steps[position]
  const source = step && events.get(step.key.toLowerCase())
  const selected = source?.event
  const state = useMemo(() => run && traceState(vars, run, position), [run, position, vars])
  const start = useMemo(
    () => (run && editing !== undefined ? traceState(vars, run, editing).prior : run?.values),
    [run, vars, editing],
  )
  const from = editing ?? steps.length
  const problem = !event
    ? t("rsEventKey")
    : !event.variants.length
      ? t("rsIncomplete")
      : eventProblems(index, event)
        ? t("rsMissing")
        : ""
  const invalidSeed = !/^\d{1,10}$/.test(seed) || Number(seed) > 4294967295
  const invalidTime = !Number.isSafeInteger(waitMs(wait))
  const blocked =
    !!problem ||
    invalidSeed ||
    invalidTime ||
    vars.some((v) => Object.hasOwn(values, v.id) && !validValue(v, values[v.id]))
  const shown = vars.filter((v) => !filter || v.name.toLowerCase().includes(filter.toLowerCase()))
  const items = useMemo(
    () =>
      steps.map((entry, i) => {
        const info = events.get(entry.key.toLowerCase())
        const id = run!.rows[i].decision.selected
        const lineId = id && info?.variants.get(id)?.lineIds[0]
        const line = lineId ? index.byId.get(lineId) : undefined
        return { i, entry, line, id, changed: frame!.changed.has(i) }
      }),
    [run, events, index, frame],
  )
  const hits = useMemo(() => {
    const term = query.trim().toLowerCase()
    // A response can be a whole exchange. Search each linked line at most
    // once, even when a recording repeats the same call thousands of times.
    const matches = new Map<string, boolean>()
    function lineMatches(id: string) {
      if (!matches.has(id)) {
        const line = index.byId.get(id)
        matches.set(
          id,
          !!line && (line.name.toLowerCase().includes(term) || line.block.text.toLowerCase().includes(term)),
        )
      }
      return matches.get(id)
    }
    return items.filter(
      ({ entry, changed, id }) =>
        (scope === "all" || (scope === "silent" ? !id : changed)) &&
        (!term ||
          entry.key.toLowerCase().includes(term) ||
          (id && events.get(entry.key.toLowerCase())?.variants.get(id)?.lineIds.some(lineMatches))),
    )
  }, [items, query, scope, events, index])
  const cursor = hits.findIndex((r) => r.i === position)
  useEffect(() => {
    if (cursor < 0 && hits.length) select(hits[0].i)
  }, [cursor, hits])
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = list.current
    const active = box?.querySelector('[aria-pressed="true"]')
    if (!box || !active) return
    const a = active.getBoundingClientRect(),
      b = box.getBoundingClientRect()
    if (a.top < b.top) box.scrollTop += a.top - b.top
    else if (a.bottom > b.bottom) box.scrollTop += a.bottom - b.bottom
  }, [position, hits, panel])
  function snapshot(): Recording | undefined {
    return frame
      ? {
          trace: frame.run.trace,
          current: position,
          revision: frame.revision,
          winners: frame.run.rows.map((row) => row.decision.selected),
        }
      : fallback
  }
  function resetInput() {
    edit(undefined)
    delay("0")
    override({})
    find("")
  }
  function view(i: number) {
    select(i)
    focus("detail")
  }
  function clearFilters() {
    search("")
    restrict("all")
  }
  function clear() {
    notify("")
    remember(snapshot())
    show(undefined)
    keep(undefined)
    resetInput()
    clearFilters()
    warn("")
    select(0)
    focus("call")
  }
  async function replay(input: string | Trace, at?: number, prior?: (string | null)[], initializing = false) {
    if (pending.current) return
    pending.current = true
    working(true)
    warn("")
    try {
      const trace = typeof input === "string" ? input : JSON.stringify(input)
      if (new TextEncoder().encode(trace).length > traceLimit) {
        warn(t("rtLimit"))
        return
      }
      const saved = await flush()
      if (saved.id !== project.id) {
        warn(t("rsChanged"))
        return
      }
      const reply = await call<Run | TraceIssue>("responseTrace", {
        id: saved.id,
        revision: saved.revision,
        trace,
      })
      if ("issue" in reply) {
        const bad = reply.step
        const code = reply.report?.issues[0]?.code
        warn(
          (bad == null ? "" : "#" + (bad + 1) + " · ") +
            t(reply.issue) +
            (code === "rsIncomplete" ? " " + t(code) : ""),
        )
        return
      }
      if (!initializing) remember(snapshot())
      notify("")
      const changed = compareWinners(reply, prior)
      show({ run: reply, revision: saved.revision, changed, prior })
      keep(undefined)
      select(Math.min(at ?? reply.rows.length - 1, reply.rows.length - 1))
      setSeed(String(reply.trace.seed))
      if (editing !== undefined || typeof input === "string" || initializing) delay("0")
      edit(undefined)
      override({})
      find("")
      clearFilters()
      focus("detail")
    } catch (e) {
      warn((e as { message?: string }).message?.includes("16 MiB") ? t("rsTooLarge") : failure(t, e))
    } finally {
      pending.current = false
      working(false)
    }
  }
  useEffect(() => {
    if (initial) void replay(initial.trace, initial.current, initial.winners, true)
  }, [])
  function submit() {
    if (!event || blocked) return
    const next = putCall(steps, from, event.key, waitMs(wait), values)
    if (!next) {
      warn(t("rtTime"))
      return
    }
    void replay({ seed: Number(seed), steps: next }, from, snapshot()?.winners)
  }
  function changeCall() {
    edit(position)
    pick(selected!.id)
    delay(secondsLabel(gap(steps, position)))
    override(step.values)
    find("")
    focus("call")
  }
  function remove() {
    if (steps.length === 1) {
      clear()
      return
    }
    const winners = snapshot()?.winners?.filter((_, i) => i !== position)
    void replay({ seed: run!.trace.seed, steps: steps.filter((_, i) => i !== position) }, position, winners)
  }
  async function load(file: File) {
    if (file.size > traceLimit) {
      warn(t("rtLimit"))
      return
    }
    try {
      await replay(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()))
    } catch {
      warn(t("rtFormat"))
    }
  }
  async function save() {
    const current = snapshot()
    if (!current) return
    try {
      await download("Event sequence", "json", JSON.stringify(current.trace))
    } catch (e) {
      warn(failure(t, e))
    }
  }
  function detail(id: string) {
    close(snapshot(), selected!.id, id)
  }
  function caption(id: string | null | undefined) {
    if (id === null) return t("rsSilent")
    if (id)
      for (const info of events.values()) {
        const lineId = info.variants.get(id)?.lineIds[0]
        const line = lineId ? index.byId.get(lineId) : undefined
        if (line) return line.name + " · " + line.block.text
      }
    return t("rsGone")
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open && !busy) close(snapshot())
      }}
    >
      <Modal.Container className="rs-shell" size="lg" scroll="inside" placement="center">
        <Modal.Dialog aria-label={t("rbTitle")} className="rs-dialog rb-dialog">
          <Modal.Header>
            <ListRestart />
            <Modal.Heading>{t("rbTitle")}</Modal.Heading>
            <small className="rs-project ellipsis">
              {project.title} · {t("revision")} #{frame?.revision ?? project.revision}
            </small>
            <span className="spacer" />
            {busy && <Spinner size="sm" aria-label={t("loading")} />}
            <Icon
              label={t("undo")}
              disabled={busy || !history}
              run={() => {
                if (history) void replay(history.trace, history.current, history.winners)
              }}
            >
              <Undo2 />
            </Icon>
            <Icon label={t("rsRestart")} disabled={busy || !(run || fallback)} run={clear}>
              <RotateCcw />
            </Icon>
            <input
              hidden
              ref={file}
              type="file"
              accept=".json,application/json"
              aria-label={t("rbLoad")}
              onChange={(e) => {
                const item = e.target.files?.[0]
                e.target.value = ""
                if (item) void load(item)
              }}
            />
            <Button variant="tertiary" size="sm" isDisabled={busy} onPress={() => file.current?.click()}>
              <FileUp />
              {t("rbLoad")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              isDisabled={busy || !(run || fallback)}
              onPress={() => void save()}
            >
              <ArrowDownToLine />
              {t("rbSave")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              isDisabled={busy || !frame}
              onPress={() => setCapture(true)}
            >
              <ListChecks />
              {t("qaCapture")}
            </Button>
            <Icon label={t("close")} disabled={busy} run={() => close(snapshot())}>
              <X />
            </Icon>
          </Modal.Header>
          {!!error && (
            <div role="alert" className="rb-error">
              <span>{error}</span>
              <Icon label={t("close")} run={() => warn("")}>
                <X />
              </Icon>
            </div>
          )}
          <nav className="rb-tabs">
            {(["call", "history", "detail"] as const).map((id) => (
              <Button
                key={id}
                size="sm"
                aria-pressed={panel === id}
                variant={panel === id ? "secondary" : "ghost"}
                onPress={() => focus(id)}
              >
                {t(id === "call" ? "rbCall" : id === "history" ? "rsHistory" : "rsInspect")}
              </Button>
            ))}
          </nav>
          <Modal.Body data-panel={panel} aria-busy={busy}>
            <section className="rb-call" inert={busy}>
              <div className="rs-bar">
                <h3>
                  {editing === undefined ? t("rbCall") : t("rbEdit")} <small>#{from + 1}</small>
                </h3>
                {editing !== undefined && (
                  <Icon label={t("cancel")} run={resetInput}>
                    <X />
                  </Icon>
                )}
              </div>
              <Lookup label={t("rsEventKey")} selected={event?.id ?? ""} rows={choices} choose={pick} />
              <div className="rb-pair">
                <TextField value={wait} onChange={delay} isInvalid={invalidTime}>
                  <Label>{t("rsWait")}</Label>
                  <Input inputMode="decimal" maxLength={17} />
                </TextField>
                <TextField value={seed} onChange={setSeed} isInvalid={invalidSeed}>
                  <Label>{t("rsSeed")}</Label>
                  <Input inputMode="numeric" maxLength={10} />
                </TextField>
              </div>
              {!!problem && <p className="rs-danger">{problem}</p>}
              <Button onPress={submit} isDisabled={blocked} className="rb-fire">
                <Play />
                {t(editing === undefined ? "rsFire" : "rbUpdate")}
              </Button>
              {editing !== undefined && <small>{t("rbShift")}</small>}
              {run && Number(seed) !== run.trace.seed && !invalidSeed && (
                <Button
                  variant="tertiary"
                  size="sm"
                  onPress={() => void replay({ seed: Number(seed), steps }, position, snapshot()?.winners)}
                >
                  {t("rbReseed")}
                </Button>
              )}
              {!!vars.length && (
                <>
                  <div className="rs-bar">
                    <h4>
                      {t("rsState")} <small>· {vars.length}</small>
                    </h4>
                    <span className="spacer" />
                    {Object.keys(values).length > 0 && (
                      <Button variant="ghost" size="sm" onPress={() => override({})}>
                        {t("clear")}
                      </Button>
                    )}
                  </div>
                  {vars.length > 8 && (
                    <Input
                      aria-label={t("rsState")}
                      placeholder={t("search")}
                      value={filter}
                      onChange={(e) => find(e.target.value)}
                    />
                  )}
                  <div className="rb-inputs">
                    <Windowed key={filter} size={12} items={shown} label={t("rsState")}>
                      {(v) => (
                        <div key={v.id} className="rs-pair" data-override={Object.hasOwn(values, v.id)}>
                          <span dir="auto">{v.name}</span>
                          <VariableValue
                            label={v.name}
                            variable={v}
                            value={Object.hasOwn(values, v.id) ? values[v.id] : (start?.[v.id] ?? v.initial)}
                            change={(n) => override({ ...values, [v.id]: n })}
                          />
                          {Object.hasOwn(values, v.id) && (
                            <Icon
                              label={t("clear") + " · " + v.name}
                              run={() => {
                                const n = { ...values }
                                delete n[v.id]
                                override(n)
                              }}
                            >
                              <X />
                            </Icon>
                          )}
                        </div>
                      )}
                    </Windowed>
                  </div>
                </>
              )}
              <small className="rb-hint">{t("rbHint")}</small>
            </section>
            <section className="rb-history" inert={busy}>
              <div className="rb-history-head">
                <div className="rs-bar">
                  <h3>
                    {t("rsHistory")} <small>{steps.length}</small>
                  </h3>
                  <span className="spacer" />
                  <small>
                    <Clock3 /> {secondsLabel(steps.at(-1)?.atMs ?? 0)}s
                  </small>
                </div>
                {savedTest && (
                  <small role="status" className="rc-saved">
                    {t("qaSaved")} · {savedTest}
                  </small>
                )}
                <div className="rs-find">
                  <Search />
                  <Input
                    value={query}
                    aria-label={t("rbSearch")}
                    placeholder={t("rbSearch")}
                    onChange={(e) => search(e.target.value)}
                  />
                </div>
                <div className="rb-scopes">
                  {(["all", "silent", "changed"] as const).map((id) => (
                    <Button
                      key={id}
                      aria-pressed={scope === id}
                      variant={scope === id ? "secondary" : "ghost"}
                      size="sm"
                      onPress={() => restrict(id)}
                    >
                      {t(id === "all" ? "all" : id === "silent" ? "rsSilent" : "rbChanged")}{" "}
                      <span>
                        {id === "all"
                          ? items.length
                          : id === "silent"
                            ? items.filter((i) => !i.id).length
                            : (frame?.changed.size ?? 0)}
                      </span>
                    </Button>
                  ))}
                </div>
              </div>
              <div className="rb-list" ref={list}>
                {!hits.length && (
                  <div className="rs-placeholder">
                    <ListRestart />
                    <p>{t(!steps.length ? "rbEmpty" : "noResults")}</p>
                  </div>
                )}
                <Windowed
                  items={hits}
                  size={40}
                  label={t("rsHistory")}
                  cursor={{ index: Math.max(cursor, 0), select: (hit) => view(hit.i) }}
                >
                  {({ i, line, entry, changed }) => (
                    <Button
                      key={i}
                      variant="ghost"
                      className="rb-row"
                      aria-pressed={i === position}
                      onPress={() => view(i)}
                    >
                      <span className="rb-when">
                        <small>#{i + 1}</small>
                        {secondsLabel(entry.atMs)}s
                      </span>
                      <span className="rb-what">
                        <strong className="ellipsis">{entry.key}</strong>
                        <span className="ellipsis" dir="auto">
                          {line ? (
                            <>
                              <b>{line.name}</b> · {line.block.text}
                            </>
                          ) : (
                            <em>{t("rsSilent")}</em>
                          )}
                        </span>
                      </span>
                      {changed && <span className="rb-change">{t("rbChanged")}</span>}
                    </Button>
                  )}
                </Windowed>
              </div>
            </section>
            <section className="rb-detail" inert={busy}>
              {selected && state && row && frame ? (
                <>
                  <div className="rb-step">
                    <div className="rs-bar">
                      <h3 className="ellipsis" title={step.key}>
                        #{position + 1} · {step.key}
                      </h3>
                      <span className="spacer" />
                      <Icon
                        label={t("rsPrevious")}
                        disabled={cursor <= 0}
                        run={() => view(hits[cursor - 1].i)}
                      >
                        <ArrowLeft />
                      </Icon>
                      <Icon
                        label={t("rsNext")}
                        disabled={cursor < 0 || cursor >= hits.length - 1}
                        run={() => view(hits[cursor + 1].i)}
                      >
                        <ArrowRight />
                      </Icon>
                    </div>
                    <div className="rs-bar">
                      <Button variant="tertiary" size="sm" onPress={changeCall}>
                        <Pencil />
                        {t("rbEdit")}
                      </Button>
                      <Button variant="ghost" size="sm" onPress={remove}>
                        <Trash2 />
                        {t("rbRemove")}
                      </Button>
                    </div>
                  </div>
                  <div className="rs-trace" key={position}>
                    {frame.changed.has(position) && (
                      <div className="rb-prior">
                        <strong>{t("rbWas")}</strong>
                        <p dir="auto">{caption(frame.prior?.[position])}</p>
                      </div>
                    )}
                    <ResponseDecision
                      project={project}
                      index={index}
                      event={selected}
                      atMs={step.atMs}
                      inspect={detail}
                      result={{ decision: row.decision, before: state.before, values: state.after }}
                      inputs={
                        !!Object.keys(step.values).length && (
                          <section className="rs-changes rb-overrides">
                            <h4>{t("rbInputs")}</h4>
                            {vars
                              .filter((v) => Object.hasOwn(step.values, v.id))
                              .map((v) => (
                                <div key={v.id}>
                                  {v.name} · {valueLabel(v, state.prior[v.id], t)} →{" "}
                                  <strong>{valueLabel(v, state.before[v.id], t)}</strong>
                                </div>
                              ))}
                          </section>
                        )
                      }
                    />
                  </div>
                </>
              ) : (
                <div className="rs-placeholder">
                  <Play />
                  <p>{t("rsTry")}</p>
                </div>
              )}
            </section>
          </Modal.Body>
          {capture && frame && (
            <CaptureResponseCheck
              id={project.id}
              revision={frame.revision}
              trace={frame.run.trace}
              close={(name) => {
                setCapture(false)
                if (name) notify(name)
              }}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
