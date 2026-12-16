import { useEffect, useRef, useState } from "react"
import { Button, Input, Modal, Spinner } from "@heroui/react"
import {
  ArrowDownToLine,
  ArrowUpRight,
  CheckCircle2,
  CircleDashed,
  CircleOff,
  FileDown,
  ListChecks,
  ListRestart,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
  GitCompareArrows,
} from "lucide-react"
import { call, download } from "./api"
import { failure, useT, type Key } from "./i18n"
import { Field, Icon, Popup } from "./ui"
import { wordChanges } from "./mergeModel"
import { Windowed } from "./Windowed"
import { secondsLabel, type Recording, type Trace, type TraceIssue } from "./responseTraceModel"
import type { Project } from "./model"
import "./response-checks.css"

type Reference = { id: string; revision: number }
type Test = { testId: string; version: number; name: string; author: string; revision: number; calls: number }
type Issue = Omit<TraceIssue, "issue"> & { issue: TraceIssue["issue"] | "rcLimit"; key?: string }
type Assignment = { id: string; name?: string; value: number }
type Line = { id: string; speaker: string; name: string; text: string }
type Side = { event: string; response: string; lines: Line[]; effects: Assignment[] }
type Pair<T> = { before: T; after: T }
type Change = {
  step: number
  key: string
  atMs: number
  selection: boolean
  dialogue: boolean
  effects: boolean
}
type Result = { changes: Change[]; initial: Pair<Assignment[]> | null } | Issue
type Task = "rename" | "qaDelete" | "qaUpdate" | "qaSuite"
const key = ({ testId, version }: Test) => ({ testId, version })
const invalidName = (s: string) => !s.trim() || [...s.trim()].length > 120 || /\p{Cc}/u.test(s)
const filters = ["all", "rbChanged", "rcBlocked", "qaPassed"] as const

function status(result?: Result) {
  if (!result) return "qaIdle"
  if ("issue" in result) return "rcBlocked"
  return result.changes.length || result.initial ? "rbChanged" : "qaPassed"
}
function Status({ result }: { result?: Result }) {
  const t = useT()
  const state = status(result)
  const Glyph = {
    qaIdle: CircleDashed,
    qaPassed: CheckCircle2,
    rbChanged: GitCompareArrows,
    rcBlocked: CircleOff,
  }[state]
  return (
    <span className="rc-status" data-state={state}>
      <Glyph />
      {t(state)}
    </span>
  )
}

function Name({ value, change }: { value: string; change: (s: string) => void }) {
  const t = useT()
  return (
    <>
      <Field label={t("qaName")} required focus value={value} change={change} />
      {value && invalidName(value) && <p role="alert">{t("qaNameHint")}</p>}
      <small>{t("qaShared")}</small>
    </>
  )
}

export function CaptureResponseCheck({
  id,
  revision,
  trace,
  close,
}: Reference & { trace: Trace; close: (name?: string) => void }) {
  const t = useT()
  const [name, title] = useState("")
  const [issue, warn] = useState<Key>()
  return (
    <Popup
      title={t("qaCapture")}
      close={() => close()}
      button={t("qaSave")}
      disabled={invalidName(name)}
      submit={async () => {
        const reply = await call<Test | Issue>("responseTestSave", {
          id,
          revision,
          trace: JSON.stringify(trace),
          name: name.trim(),
        })
        if ("issue" in reply) warn(reply.issue)
        else close(reply.name)
      }}
    >
      <div>
        {t("revision")} #{revision} · {t("rcCalls")} {trace.steps.length}
      </div>
      <Name value={name} change={title} />
      <p>{t("rcHint")}</p>
      {issue && <p role="alert">{t(issue)}</p>}
    </Popup>
  )
}

function Values({ values }: { values: Assignment[] }) {
  return (
    <div className="rc-values">
      {values.map((v) => (
        <span key={v.id} title={v.id}>
          <span dir="auto">{v.name || v.id}</span>
          <b>{v.value}</b>
        </span>
      ))}
    </div>
  )
}

export function Reading({ side, other, open }: { side: Side; other: Side; open?: (id: string) => void }) {
  const t = useT()
  return (
    <>
      {(side.response !== other.response || side.event !== other.event) && (
        <small className="rc-ids">
          {side.event} / {side.response || "—"}
        </small>
      )}
      {!side.lines.length && <p className="rc-quiet">{t("rsSilent")}</p>}
      {side.lines.map((line, i) => {
        const previous = other.lines[i]
        const relinked = previous && (line.id !== previous.id || line.speaker !== previous.speaker)
        const difference = relinked || line.text !== previous?.text || line.name !== previous.name
        return (
          <div key={line.id} className="rc-line" data-different={!!difference}>
            <div className="rc-speaker">
              <strong dir="auto">{line.name}</strong>
              {open && (
                <Icon label={t("rsLaunch") + " · " + (i + 1)} run={() => open(line.id)}>
                  <ArrowUpRight />
                </Icon>
              )}
            </div>
            {relinked && (
              <small className="rc-ids">
                {line.speaker} / {line.id}
              </small>
            )}
            <p dir="auto">
              {previous?.id === line.id
                ? wordChanges(previous.text, line.text).map(({ changed, text }, part) =>
                    changed ? <mark key={part}>{text}</mark> : text,
                  )
                : line.text}
            </p>
          </div>
        )
      })}
      {!!side.effects.length && (
        <>
          <small>{t("rsChangedState")}</small>
          <Values values={side.effects} />
        </>
      )}
    </>
  )
}

function Compare({
  test,
  reference,
  change,
  inspect,
  open,
  busy,
}: {
  test: Test
  reference: Reference
  change: Change
  inspect: (step: number) => void
  open: (id: string) => void
  busy: boolean
}) {
  const t = useT()
  const [pair, setPair] = useState<Pair<Side>>()
  const [error, warn] = useState("")
  useEffect(() => {
    let cancelled = false
    call<Pair<Side> | Issue>("responseTestRun", { ...reference, test: key(test), step: change.step })
      .then((reply) => {
        if (cancelled) return
        if ("issue" in reply) warn(t(reply.issue))
        else setPair(reply)
      })
      .catch((e) => {
        if (!cancelled) warn(failure(t, e))
      })
    return () => {
      cancelled = true
    }
  }, [reference, test, change, t])
  return (
    <section className="rc-comparison">
      <div className="rc-tools">
        <h3>
          #{change.step + 1} · {change.key} <small>{secondsLabel(change.atMs)}s</small>
        </h3>
        <span className="spacer" />
        <Button size="sm" variant="secondary" onPress={() => inspect(change.step)} isDisabled={busy}>
          <ListRestart />
          {t("rcInspect")}
        </Button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !pair ? (
        <Spinner size="sm" aria-label={t("loading")} />
      ) : (
        <div className="rc-pair">
          <div>
            <h4>
              {t("qaExpected")} · #{test.revision}
            </h4>
            <Reading side={pair.before} other={pair.after} />
          </div>
          <div>
            <h4>
              {t("revHead")} · #{reference.revision}
            </h4>
            <Reading side={pair.after} other={pair.before} open={busy ? undefined : open} />
          </div>
        </div>
      )}
    </section>
  )
}

function Changes({
  test,
  result,
  reference,
  inspect,
  open,
  busy,
}: {
  test: Test
  result: Exclude<Result, Issue>
  reference: Reference
  inspect: (step: number) => void
  open: (id: string) => void
  busy: boolean
}) {
  const t = useT()
  const [at, select] = useState(0)
  const { initial, changes } = result
  const item = changes[at] ?? changes[0]
  return (
    <div className="rc-changes">
      {initial && (
        <section className="rc-initial">
          <h3>{t("playInitialValues")}</h3>
          <div className="rc-pair">
            <div>
              <h4>
                {t("qaExpected")} · #{test.revision}
              </h4>
              <Values values={initial.before} />
            </div>
            <div>
              <h4>
                {t("revHead")} · #{reference.revision}
              </h4>
              <Values values={initial.after} />
            </div>
          </div>
        </section>
      )}
      {item && (
        <>
          <div className="rc-tools rc-label">
            <h3>
              {t("rcChanged")} <small>{changes.length}</small>
            </h3>
          </div>
          <div className="rc-steps">
            <Windowed
              items={changes}
              size={20}
              label={t("rcChanged")}
              cursor={{ index: at, select: (first) => select(changes.indexOf(first)) }}
            >
              {(c, i) => (
                <Button
                  key={c.step}
                  variant="ghost"
                  size="sm"
                  aria-pressed={c.step === item.step}
                  onPress={() => select(i)}
                >
                  <span>#{c.step + 1}</span>
                  <strong className="ellipsis">{c.key}</strong>
                  <span>
                    {[
                      c.selection && t("rsVariant"),
                      c.dialogue && t("rsSource"),
                      c.effects && t("rsChangedState"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </Button>
              )}
            </Windowed>
          </div>
          <Compare
            key={item.step}
            test={test}
            reference={reference}
            change={item}
            inspect={inspect}
            open={open}
            busy={busy}
          />
        </>
      )}
    </div>
  )
}

type Props = {
  id: string
  flush: () => Promise<Project>
  close: () => void
  inspect: (recording: Recording) => void
  open: (lineId: string) => void
}

export function ResponseChecks({ id, flush, close, inspect, open }: Props) {
  const t = useT()
  const pending = useRef(false)
  const stop = useRef(false)
  const [busy, working] = useState(true)
  const [active, running] = useState("")
  const [error, warn] = useState("")
  const [ref, reference] = useState<Reference>()
  const [tests, list] = useState<Test[]>([])
  const [results, setResults] = useState<Record<string, Result>>({})
  const [current, select] = useState("")
  const [query, search] = useState("")
  const [filter, restrict] = useState<(typeof filters)[number]>("all")
  const [mode, show] = useState<"list" | "test">("list")
  const [task, prompt] = useState<Task>()
  const [name, title] = useState("")
  const [issue, note] = useState<Key>()
  const matches = tests.filter((test) => test.name.toLowerCase().includes(query.trim().toLowerCase()))
  const visible = matches.filter((test) => filter === "all" || status(results[test.testId]) === filter)
  const test = visible.find((v) => v.testId === current) ?? visible[0]
  const result = test && results[test.testId]
  const outcome = status(result)
  const selected = test ? visible.indexOf(test) : -1

  async function perform(fn: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    working(true)
    warn("")
    try {
      await fn()
    } catch (e) {
      warn(failure(t, e))
    } finally {
      working(false)
      pending.current = false
      running("")
    }
  }
  function refresh() {
    void perform(async () => {
      const project = await flush()
      if (project.id !== id) {
        warn(t("rsChanged"))
        return
      }
      const request = { id, revision: project.revision }
      const data = await call<Test[]>("responseTestList", request)
      list(data)
      reference(request)
      setResults({})
      restrict("all")
    })
  }
  useEffect(() => {
    refresh()
  }, [])

  function run(batch: Test[]) {
    void perform(async () => {
      stop.current = false
      if (batch.length > 1) setResults({})
      for (const entry of batch) {
        if (stop.current) break
        running(entry.testId)
        const next = await call<Result>("responseTestRun", { ...ref, test: key(entry) })
        setResults((old) => ({ ...old, [entry.testId]: next }))
      }
    })
  }
  function read(step?: number) {
    void perform(async () => {
      const saved = await call<Pick<Recording, "trace" | "winners">>("responseTestRead", {
        ...ref,
        ...key(test),
      })
      if (step === undefined) await download(test.name, "json", JSON.stringify(saved.trace))
      else inspect({ ...saved, current: step, revision: test.revision })
    })
  }
  function ask(action: Task) {
    note(undefined)
    title(test?.name ?? "")
    prompt(action)
  }
  async function change() {
    if (task === "qaSuite") {
      const { content } = await call<{ content: string }>("responseTestExport", {
        ...ref,
        tests: tests.map(key),
      })
      await download("Dialogue tests", "json", content)
    } else if (task === "qaDelete") {
      await call("responseTestDelete", { ...ref, ...key(test) })
      list(tests.filter((v) => v !== test))
      setResults((old) => {
        const next = { ...old }
        delete next[test.testId]
        return next
      })
      show("list")
    } else {
      const reply =
        task === "rename"
          ? await call<Test | Issue>("responseTestRename", { ...ref, test: key(test), name: name.trim() })
          : await call<Test | Issue>("responseTestAccept", { ...ref, ...key(test) })
      if ("issue" in reply) {
        note(reply.issue)
        return
      }
      list(tests.map((v) => (v === test ? reply : v)).sort((a, b) => a.name.localeCompare(b.name)))
      select(reply.testId)
      if (task === "qaUpdate") {
        setResults((old) => ({ ...old, [reply.testId]: { changes: [], initial: null } }))
        restrict("all")
      } else search("")
    }
    prompt(undefined)
  }
  return (
    <>
      <Modal.Backdrop
        isOpen
        isDismissable={false}
        isKeyboardDismissDisabled={!!task || busy}
        onOpenChange={(open) => {
          if (!open && !busy && !task) close()
        }}
      >
        <Modal.Container className="rs-shell" size="lg" scroll="inside" placement="center">
          <Modal.Dialog aria-label={t("rcTitle")} className="rs-dialog rc-dialog">
            <Modal.Header>
              <ListChecks />
              <Modal.Heading>{t("rcTitle")}</Modal.Heading>
              {ref && (
                <small>
                  {t("revision")} #{ref.revision}
                </small>
              )}
              <span className="spacer" />
              {busy && <Spinner size="sm" aria-label={t("loading")} />}
              <Icon label={t("qaRefresh")} disabled={busy} run={refresh}>
                <RefreshCw />
              </Icon>
              <Button
                variant="tertiary"
                size="sm"
                isDisabled={busy || !tests.length}
                onPress={() => ask("qaSuite")}
              >
                <FileDown />
                {t("qaSuite")}
              </Button>
              {active ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    stop.current = true
                  }}
                >
                  <Square />
                  {t("rcStop")}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  isDisabled={busy || !tests.length}
                  onPress={() => run(tests)}
                >
                  <Play />
                  {t("qaAll")} · {tests.length}
                </Button>
              )}
              <Icon label={t("close")} disabled={busy} run={close}>
                <X />
              </Icon>
            </Modal.Header>
            {error && (
              <div role="alert" className="rb-error">
                {error}
              </div>
            )}
            <Modal.Body data-mode={mode === "test" && test ? "test" : "list"}>
              <aside className="rc-list">
                <div className="rc-library">
                  <div className="rs-find">
                    <Search />
                    <Input
                      value={query}
                      aria-label={t("qaSearch")}
                      placeholder={t("qaSearch")}
                      onChange={(e) => search(e.target.value)}
                    />
                  </div>
                  <div className="rc-filters">
                    {filters.map((state) => (
                      <Button
                        key={state}
                        variant={filter === state ? "secondary" : "ghost"}
                        size="sm"
                        aria-pressed={filter === state}
                        onPress={() => restrict(state)}
                      >
                        {t(state)}
                        <span>
                          {state === "all"
                            ? matches.length
                            : matches.filter((v) => status(results[v.testId]) === state).length}
                        </span>
                      </Button>
                    ))}
                  </div>
                </div>
                <div className="rc-entries">
                  {!visible.length && !busy && (
                    <div className="rs-placeholder">
                      <ListChecks />
                      <strong>{t(tests.length ? "noResults" : "qaEmpty")}</strong>
                      {!tests.length && <p>{t("rcEmpty")}</p>}
                    </div>
                  )}
                  <Windowed
                    items={visible}
                    size={30}
                    label={t("qaCases")}
                    cursor={{ index: Math.max(selected, 0), select: (first) => select(first.testId) }}
                  >
                    {(entry) => (
                      <Button
                        key={entry.testId}
                        variant="ghost"
                        className="rc-entry"
                        aria-pressed={entry === test}
                        onPress={() => {
                          select(entry.testId)
                          show("test")
                        }}
                      >
                        <strong dir="auto">{entry.name}</strong>
                        <span>
                          <small>
                            {t("rcCalls")} {entry.calls} · #{entry.revision}
                          </small>
                          {active === entry.testId ? (
                            <Spinner size="sm" aria-label={t("qaPlaying")} />
                          ) : (
                            <Status result={results[entry.testId]} />
                          )}
                        </span>
                      </Button>
                    )}
                  </Windowed>
                </div>
                <small className="rc-count" aria-live="polite">
                  {t("qaScope")} {Object.keys(results).length} / {tests.length}
                </small>
              </aside>
              <section className="rc-main">
                {test && ref ? (
                  <>
                    <div className="rc-heading">
                      <Button size="sm" variant="ghost" className="rc-return" onPress={() => show("list")}>
                        {t("qaReturn")}
                      </Button>
                      <div className="rc-tools">
                        <h2 dir="auto">{test.name}</h2>
                        <span className="spacer" />
                        <Icon label={t("rename")} disabled={busy} run={() => ask("rename")}>
                          <Pencil />
                        </Icon>
                        <Icon label={t("rbSave")} disabled={busy} run={() => read()}>
                          <ArrowDownToLine />
                        </Icon>
                        <Icon label={t("qaDelete")} disabled={busy} run={() => ask("qaDelete")}>
                          <Trash2 />
                        </Icon>
                      </div>
                      <div className="rc-tools">
                        <span className="rc-by">
                          {test.author} · {t("revision")} #{test.revision} · {t("rcCalls")} {test.calls}
                        </span>
                        <span className="spacer" />
                        <Button variant="secondary" size="sm" isDisabled={busy} onPress={() => run([test])}>
                          <Play />
                          {t("qaRun")}
                        </Button>
                      </div>
                    </div>
                    <div className="rc-report" key={test.testId}>
                      <div className="rc-tools rc-result">
                        <Status result={result} />
                        <span className="spacer" />
                        {outcome === "rbChanged" && (
                          <Button
                            variant="secondary"
                            size="sm"
                            isDisabled={busy}
                            onPress={() => ask("qaUpdate")}
                          >
                            {t("qaUpdate")}
                          </Button>
                        )}
                        {outcome !== "rcBlocked" &&
                          (!result || !("changes" in result) || !result.changes.length) && (
                            <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => read(0)}>
                              <ListRestart />
                              {t("rcInspect")}
                            </Button>
                          )}
                      </div>
                      {!result ? (
                        <div className="rs-placeholder">
                          <ListChecks />
                          <p>{t("rcHint")}</p>
                        </div>
                      ) : "issue" in result ? (
                        <div className="rc-problem">
                          {result.step != null && (
                            <strong>
                              #{result.step + 1} · {result.key}
                            </strong>
                          )}
                          <p>{t(result.issue)}</p>
                        </div>
                      ) : outcome === "qaPassed" ? (
                        <div className="rs-placeholder rc-ok">
                          <CheckCircle2 />
                          <p>{t("qaNoTest")}</p>
                        </div>
                      ) : (
                        <Changes
                          key={test.version}
                          result={result}
                          reference={ref}
                          test={test}
                          inspect={read}
                          open={open}
                          busy={busy}
                        />
                      )}
                    </div>
                  </>
                ) : (
                  <div className="rs-placeholder">
                    <ListChecks />
                    <p>{t(tests.length ? "noResults" : "rcEmpty")}</p>
                  </div>
                )}
              </section>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {task && (
        <Popup
          title={t(task)}
          button={t(task === "rename" ? "save" : task)}
          close={() => prompt(undefined)}
          submit={change}
          danger={task === "qaDelete"}
          disabled={task === "rename" && invalidName(name)}
        >
          {task === "qaSuite" ? (
            <p>
              {t("rcExport")} ({tests.length})
            </p>
          ) : task === "rename" ? (
            <Name value={name} change={title} />
          ) : (
            <>
              <b dir="auto">{test.name}</b>
              <p>{t(task === "qaDelete" ? "rcRemove" : "rcReplace")}</p>
              {task === "qaUpdate" && (
                <small>
                  {t("revision")} #{test.revision} → #{ref?.revision}
                </small>
              )}
            </>
          )}
          {issue && <p role="alert">{t(issue)}</p>}
        </Popup>
      )}
    </>
  )
}
