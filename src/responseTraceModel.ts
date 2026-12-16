import type { Project, ResponseEvent, Variable } from "./model"
import type { Decision, Step } from "./responseDeskModel.ts"

export type TraceStep = Step & { key: string }
export type Trace = { seed: number; steps: TraceStep[] }
type Values = Record<string, number>
export type TraceRow = { decision: Decision; effects: Values }
export type Run = { trace: Trace; rows: TraceRow[]; values: Values }
export type TraceIssue = {
  issue: "rtLimit" | "rtFormat" | "rtUnknown" | "rtTime" | "rtValues" | "rsMissing"
  step?: number | null
  report?: { issues: { code: string }[] }
}
export type Recording = { trace: Trace; current: number; winners?: (string | null)[]; revision?: number }
export const traceLimit = 2 * 1024 * 1024

export function traceVariables(project: Project) {
  const ids = new Set<string>()
  for (const event of project.responses ?? [])
    for (const v of event.variants) {
      for (const test of v.logic?.tests ?? []) ids.add(test.variable)
      for (const effect of v.logic?.effects ?? []) ids.add(effect.variable)
    }
  return (project.variables ?? []).filter((v) => ids.has(v.id))
}

export function traceEvents(events: ResponseEvent[]) {
  return new Map(
    events.map((e) => [
      e.key.toLowerCase(),
      {
        event: e,
        variants: new Map(e.variants.map((v) => [v.id, v])),
      },
    ]),
  )
}

export function secondsLabel(ms: number) {
  return (
    String(Math.floor(ms / 1000)) +
    (ms % 1000
      ? "." +
        String(ms % 1000)
          .padStart(3, "0")
          .replace(/0+$/, "")
      : "")
  )
}

export function waitMs(seconds: string) {
  const match = /^(\d{1,13})(?:[.,](\d{1,3}))?$/.exec(seconds)
  if (!match) return NaN
  const ms = Number(match[1] + (match[2] ?? "").padEnd(3, "0"))
  return Number.isSafeInteger(ms) ? ms : NaN
}

export function gap(steps: TraceStep[], at: number) {
  return steps[at].atMs - (steps[at - 1]?.atMs ?? 0)
}

// Editing the delay shifts the rest of the recording by the same amount.
// Removing a call is different: the other calls keep their absolute times.
export function putCall(
  steps: TraceStep[],
  at: number,
  key: string,
  wait: number,
  values: Values,
): TraceStep[] | undefined {
  const atMs = (steps[at - 1]?.atMs ?? 0) + wait
  // Preserve the host's spelling when the writer only changed the delay or input values.
  const previous = steps[at]?.key
  if (previous?.toLowerCase() === key.toLowerCase()) key = previous
  const shift = steps[at] ? atMs - steps[at].atMs : 0
  if (
    !Number.isSafeInteger(atMs) ||
    wait < 0 ||
    at < 0 ||
    at > steps.length ||
    (at < steps.length && !Number.isSafeInteger(steps[steps.length - 1].atMs + shift))
  )
    return
  return [
    ...steps.slice(0, at),
    { key, atMs, values },
    ...steps.slice(at + 1).map((s) => (shift ? { ...s, atMs: s.atMs + shift } : s)),
  ]
}

// Store effects as sparse assignments from Rust. Reconstruct only the
// selected frame. A silent event still keeps all incoming assignments.
export function traceState(variables: Variable[], run: Run, at: number) {
  const prior: Values = Object.create(null)
  for (const variable of variables) prior[variable.id] = variable.initial
  for (let i = 0; i < at; i++) Object.assign(prior, run.trace.steps[i].values, run.rows[i].effects)
  const before = { ...prior, ...run.trace.steps[at].values }
  const after = { ...before, ...run.rows[at].effects }
  return { prior, before, after }
}

export function compareWinners(run: Run, previous?: (string | null)[]) {
  const changed = new Set<number>()
  if (previous)
    run.rows.forEach((row, i) => {
      if (i < previous.length && row.decision.selected !== previous[i]) changed.add(i)
    })
  return changed
}
