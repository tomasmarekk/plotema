import type { TestIndex, StoryTest, TestRoute } from "./storyTests"
import type { Scene } from "./model"
import { ruleKey, type RuleRef } from "./suiteContinuity.ts"

export const focuses = ["choices", "scenes", "endings", "guards", "continuity"] as const
export type Focus = (typeof focuses)[number]
export type Target = {
  found: boolean
  covered: boolean
} & (
  | { kind: "scene" | "taken" | "allowed" | "denied"; id: string; rule?: never }
  | { kind: "met" | "mismatch"; rule: RuleRef }
)

export function focusRule(plan: TestPlan, key?: string) {
  if (!key || plan.focus !== "continuity") return { active: 0 }
  for (const [active, row] of plan.rows.entries()) {
    const i = row.hits.findIndex((slot) => {
      const ref = plan.targets[slot].rule
      return ref && ruleKey(ref) === key
    })
    if (i !== -1) return { active, visit: row.visits[i], target: row.hits[i] }
  }
  return { active: -1 }
}
export type Proposal = {
  path: string[]
  hits: number[]
  visits: number[]
  mismatches?: Record<number, { actual: RuleRef["expected"]; origin?: { id: string; step: number } }>
  status: StoryTest["status"]
  observations: number
  bytes: number
}
export type TestPlan = {
  stamp: string
  focus: Focus
  existing: number
  custom: number
  failed: number
  complete: boolean
  remaining: { count: number; steps: number; observations: number; bytes: number }
  targets: Target[]
  rows: Proposal[]
}

export function proposedRoute(row: Proposal, step = row.path.length): TestRoute {
  return { start: "", initial: [], initialValues: {}, path: row.path.slice(0, step) }
}

export function targetsByVisit(plan: TestPlan, row: Proposal) {
  const byStep = new Map<number, Target[]>()
  row.hits.forEach((id, i) => {
    const at = row.visits[i]
    const turn = byStep.get(at)
    if (turn) turn.push(plan.targets[id])
    else byStep.set(at, [plan.targets[id]])
  })
  return byStep
}

export function routeScenes(index: TestIndex, start: string, row: Proposal) {
  const ids = [start, ...row.path.map((id) => index.choices.get(id)!.choice.target)]
  return ids.map((id) => index.scenes.get(id)!)
}

export function testNames(plan: TestPlan, index: TestIndex, start: string, tests: StoryTest[]) {
  const used = new Set(tests.map((test) => test.name.toLowerCase()))
  return plan.rows.map((row) => {
    const last = index.choices.get(row.path.at(-1) ?? "")?.choice
    const destination = index.scenes.get(last?.target ?? start)!.scene.title
    const label =
      [last?.label, destination]
        .filter(Boolean)
        .join(" → ")
        .replace(/\p{Cc}/gu, " ")
        .trim() ||
      last?.id ||
      start
    const base = [...label].slice(0, 110).join("").trim()
    let name = base
    for (let i = 2; used.has(name.toLowerCase()); i++) name = base + " (" + i + ")"
    used.add(name.toLowerCase())
    return name
  })
}

export const targetStates = ["covered", "added", "remaining", "missing"] as const
export type TargetState = (typeof targetStates)[number]
export function projectSelection(plan: TestPlan, selected: Set<number>, names: string[]) {
  const reached = new Set<number>()
  let { count, steps, observations, bytes } = plan.remaining
  let badName = false
  const picks = []
  const owners = plan.targets.map(() => [] as number[])
  const encoder = new TextEncoder()
  for (const [index, row] of plan.rows.entries()) {
    for (const hit of row.hits) owners[hit].push(index)
    if (!selected.has(index)) continue
    const name = names[index].trim()
    picks.push({ index, name })
    if (!name || [...name].length > 120 || /\p{Cc}/u.test(name)) badName = true
    count--
    steps -= row.path.length
    observations -= row.observations
    bytes -= row.bytes + encoder.encode(JSON.stringify(name)).length - 2
    for (const hit of row.hits) reached.add(hit)
  }
  const totals = { covered: 0, added: 0, remaining: 0, missing: 0 }
  const states = plan.targets.map((target, slot): TargetState => {
    const state = target.covered
      ? "covered"
      : reached.has(slot)
        ? "added"
        : target.found
          ? "remaining"
          : "missing"
    totals[state]++
    return state
  })
  return { picks, owners, states, totals, badName, full: Math.min(count, steps, observations, bytes) < 0 }
}

export function describeTarget(
  index: TestIndex,
  target: Extract<Target, { id: string }>,
  fallback: string,
): { title: string; scene: Scene } {
  const ref = target.kind !== "scene" ? index.choices.get(target.id) : undefined
  const scene = ref?.scene ?? index.scenes.get(target.id)!.scene
  return { scene, title: ref ? ref.choice.label || fallback : scene.title }
}
