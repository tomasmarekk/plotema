import { type ReactNode, useMemo, useRef, useState } from "react"
import { Button, Input, Label, TextField } from "@heroui/react"
import { ArrowUpRight, AudioLines, Play, RotateCcw, Undo2 } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { VariableValue } from "./RuleEditor"
import { Windowed } from "./Windowed"
import { Seconds } from "./ResponseForms"
import {
  eventProblems,
  eventVariables,
  ms,
  reasons,
  validTime,
  type Built,
  type Index,
  type Rehearsal,
  type Step,
} from "./responseDeskModel"
import type { Project, ResponseEvent } from "./model"
import { testLabel, validValue, valueLabel, variableIndex } from "./stateModel"

type Session = { revision: number; steps: Step[]; result: Rehearsal }
type Props = {
  project: Project
  event: ResponseEvent
  index: Index
  flush: () => Promise<Project>
  inspect: (id: string) => void
  extend: (seed: number, steps: Step[]) => void
}

export function ResponseRehearsal({ project, event, index, flush, inspect, extend }: Props) {
  const t = useT()
  const [wait, delay] = useState("0")
  const [seed, setSeed] = useState("1")
  const [edits, setEdits] = useState<Record<string, number>>({})
  const [session, setSession] = useState<Session>()
  const [error, warn] = useState("")
  const [busy, working] = useState(false)
  const pending = useRef(false)
  const variables = useMemo(() => eventVariables(project, event), [project, event])
  const vars = variableIndex(variables)
  const variants = new Map(event.variants.map((v) => [v.id, v]))
  const steps = session?.steps ?? []
  const result = session?.result
  const validSeed = /^\d+$/.test(seed) && Number(seed) <= 4294967295
  const elapsed = ms(wait)
  const problem = !event.variants.length
    ? t("rsIncomplete")
    : eventProblems(index, event)
      ? t("rsMissing")
      : session && session.revision !== project.revision
        ? t("rsChanged")
        : steps.length >= 200
          ? t("rsMax")
          : ""
  const valid =
    validSeed &&
    validTime(elapsed) &&
    !problem &&
    Object.entries(edits).every(([k, n]) => validValue(vars.get(k)!, n))
  function reset() {
    setSession(undefined)
    setEdits({})
    warn("")
    delay("0")
  }
  function caption(id: string | null) {
    const variant = id ? variants.get(id) : undefined
    const line = variant && index.byId.get(variant.lineIds[0])
    return line ? line.name + " · " + line.block.text : t("rsSilent")
  }
  async function replay(next: Step[]) {
    if (pending.current) return
    if (!next.length) {
      reset()
      return
    }
    pending.current = true
    working(true)
    warn("")
    try {
      const saved = await flush()
      if (saved.id !== project.id || (session && session.revision !== saved.revision)) {
        warn(t("rsChanged"))
        return
      }
      const run = await call<Rehearsal | Built>("responseRehearse", {
        id: saved.id,
        revision: saved.revision,
        eventId: event.id,
        seed: Number(seed),
        steps: next,
      })
      if ("report" in run) {
        warn(t("rsMissing"))
        return
      }
      setSession({ steps: next, revision: saved.revision, result: run })
      setEdits({})
    } catch (err) {
      const e = err as { code?: string; message?: string }
      warn(
        e.code === "conflict"
          ? t("rsChanged")
          : e.message?.includes("16 MiB")
            ? t("rsTooLarge")
            : failure(t, err),
      )
    } finally {
      pending.current = false
      working(false)
    }
  }
  return (
    <div className="rs-lab" aria-busy={busy}>
      <div className="rs-controls" inert={busy}>
        <div className="rs-bar">
          <Seconds label={t("rsWait")} value={wait} change={delay} />
          <Button
            isDisabled={busy || !valid}
            onPress={() =>
              void replay([...steps, { atMs: (steps.at(-1)?.atMs ?? 0) + elapsed, values: edits }])
            }
          >
            <Play />
            {t("rsFire")}
          </Button>
        </div>
        <div className="rs-bar rs-reset">
          <Button
            size="sm"
            variant="tertiary"
            isDisabled={!steps.length || busy}
            onPress={() => void replay(steps.slice(0, -1))}
          >
            <Undo2 />
            {t("rsUndo")}
          </Button>
          <Button size="sm" variant="ghost" onPress={reset}>
            <RotateCcw />
            {t("rsRestart")}
          </Button>
        </div>
        {event.policy === "shuffle" && (
          <TextField
            fullWidth
            isInvalid={!validSeed}
            value={seed}
            onChange={(s) => {
              setSeed(s)
              reset()
            }}
          >
            <Label>{t("rsSeed")}</Label>
            <Input inputMode="numeric" maxLength={10} />
            <small>{t("rsResetHelp")}</small>
          </TextField>
        )}
        {(error || problem) && (
          <p role="alert" className="rs-danger">
            {error || problem}
          </p>
        )}
        {!!variables.length && (
          <section className="rs-state">
            <h4>{t("rsState")}</h4>
            <Windowed items={variables} label={t("rsState")} size={12}>
              {(v) => (
                <div key={v.id} className="rs-pair">
                  <span dir="auto">{v.name}</span>
                  <VariableValue
                    variable={v}
                    label={v.name}
                    value={Object.hasOwn(edits, v.id) ? edits[v.id] : (result?.values[v.id] ?? v.initial)}
                    change={(n) => setEdits({ ...edits, [v.id]: n })}
                  />
                </div>
              )}
            </Windowed>
          </section>
        )}
        {!!steps.length && (
          <Button size="sm" variant="tertiary" onPress={() => extend(Number(seed), steps)}>
            {t("rbExtend")}
            <ArrowUpRight />
          </Button>
        )}
        <section className="rs-history">
          <h4>
            {t("rsHistory")} · {steps.length}
          </h4>
          <Windowed
            key={steps.length}
            items={result?.history.slice().reverse() ?? []}
            label={t("rsHistory")}
            size={24}
          >
            {(row, i) => (
              <div key={i} className="rs-bar">
                <small>{row.atMs / 1000}s</small>
                <span className="ellipsis" title={caption(row.selected)}>
                  {caption(row.selected)}
                </span>
              </div>
            )}
          </Windowed>
        </section>
      </div>
      <div key={steps.length} className="rs-trace">
        {!result ? (
          <div className="rs-placeholder">
            <AudioLines />
            <p>{t("rsTry")}</p>
          </div>
        ) : (
          <ResponseDecision
            event={event}
            index={index}
            project={project}
            atMs={steps.at(-1)!.atMs}
            result={result}
            inspect={inspect}
          />
        )}
      </div>
    </div>
  )
}

export function ResponseDecision({
  project,
  event,
  index,
  atMs,
  result,
  inspect,
  inputs,
}: Pick<Props, "project" | "event" | "index" | "inspect"> & {
  atMs: number
  result: Omit<Rehearsal, "history">
  inputs?: ReactNode
}) {
  const t = useT()
  const variables = useMemo(() => eventVariables(project, event), [project, event])
  const vars = variableIndex(variables)
  const variants = new Map(event.variants.map((v) => [v.id, v]))
  const chosen = result.decision.selected ? variants.get(result.decision.selected) : undefined
  const changes = variables.filter((v) => result.before[v.id] !== result.values[v.id])
  function caption(id: string) {
    const variant = variants.get(id)
    const line = variant && index.byId.get(variant.lineIds[0])
    return line ? line.name + " · " + line.block.text : t("rsSilent")
  }
  return (
    <>
      <section className="rs-played" aria-live="polite">
        <h4>
          {t("rsWinner")} · {atMs / 1000}s
        </h4>
        {chosen ? (
          chosen.lineIds.map((id) => {
            const item = index.byId.get(id)!
            return (
              <div key={id}>
                <strong dir="auto">
                  <i className="rs-speaker" style={{ backgroundColor: item.color }} />
                  {item.name}
                </strong>
                <p dir="auto">{item.block.text}</p>
              </div>
            )
          })
        ) : (
          <p>{t("rsSilent")}</p>
        )}
      </section>
      {inputs}
      {changes.length > 0 && (
        <section className="rs-changes">
          <h4>{t("rsChangedState")}</h4>
          {changes.map((v) => (
            <div key={v.id}>
              {v.name} · {valueLabel(v, result.before[v.id], t)} →{" "}
              <strong>{valueLabel(v, result.values[v.id], t)}</strong>
            </div>
          ))}
        </section>
      )}
      <section className="rs-candidates">
        <h4>{t("rsInspect")}</h4>
        <Windowed
          items={result.decision.candidates}
          size={16}
          label={t("rsInspect")}
          initialIndex={result.decision.candidates.findIndex((c) => c.id === chosen?.id)}
        >
          {(c) => {
            const v = variants.get(c.id)!
            return (
              <div key={c.id} className="rs-candidate">
                <div className="rs-bar">
                  <strong className={c.reason === "selected" ? "rs-selected" : ""}>
                    {t(reasons[c.reason])}
                  </strong>
                  <small>
                    {t("rsPriority")} {v.priority}
                  </small>
                  <small>
                    {t("rsCount")} {c.uses}
                  </small>
                </div>
                <Button variant="ghost" size="sm" onPress={() => inspect(c.id)}>
                  <span className="ellipsis">{caption(c.id)}</span>
                  <ArrowUpRight />
                </Button>
                {c.remainingMs > 0 && (
                  <small>
                    {t("rsUntil")} · {c.remainingMs / 1000}
                  </small>
                )}
                {c.reason === "condition" &&
                  c.failed.map((i) => {
                    const r = v.logic!.tests[i]
                    const variable = vars.get(r.variable)!
                    return (
                      <small key={i}>
                        {testLabel(variable, r, t)} · {t("rsBeforeResponse")}{" "}
                        {valueLabel(variable, result.before[variable.id], t)}
                      </small>
                    )
                  })}
              </div>
            )
          }}
        </Windowed>
      </section>
    </>
  )
}
