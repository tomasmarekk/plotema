import { withoutTarget } from "./worldModel.ts"
import type { Translate, Key } from "./i18n"
import type { Choice, ChoiceLogic, Project, RuleTest, RuleEffect, Scene, Variable } from "./model"
import { validTitle } from "./outline.ts"

export const variableLimit = 1000
export const valueLimit = 1_000_000
export const types = { switch: "varSwitch", number: "varNumber", enum: "varEnum" } as const
const ops = { eq: "=", ne: "≠", gt: ">", ge: "≥", lt: "<", le: "≤" }
export function validValue(v: Variable, n: number) {
  if (!Number.isInteger(n)) return false
  switch (v.kind) {
    case "switch":
      return n === 0 || n === 1
    case "number":
      return n >= v.min! && n <= v.max!
    case "enum":
      return n >= 0 && n < (v.options?.length ?? 0)
    default:
      return false
  }
}
function validTest(v: Variable, r: RuleTest) {
  return (
    validValue(v, r.value) &&
    (r.op === "eq" || r.op === "ne" || (v.kind === "number" && ["lt", "gt", "le", "ge"].includes(r.op)))
  )
}
function validEffect(v: Variable, e: RuleEffect) {
  return e.op === "set"
    ? validValue(v, e.value)
    : e.op === "add"
      ? v.kind === "number" && Number.isInteger(e.value) && Math.abs(e.value) <= valueLimit
      : e.op === "toggle" && v.kind === "switch" && e.value === 0
}
export function validLogic(vars: Variable[], logic?: ChoiceLogic) {
  if (!logic) return true
  if (!["all", "any"].includes(logic.mode) || logic.tests.length > 32 || logic.effects.length > 32)
    return false
  const byId = variableIndex(vars)
  const writes = new Set<string>()
  for (const test of logic.tests) {
    const v = byId.get(test.variable)
    if (!v || !validTest(v, test)) return false
  }
  for (const e of logic.effects) {
    const v = byId.get(e.variable)
    if (!v || writes.has(e.variable) || !validEffect(v, e)) return false
    writes.add(e.variable)
  }
  return true
}
export type Usage = { scene: Scene; index: number; choice: Choice; tests: RuleTest[]; effects: RuleEffect[] }
export function usageIndex(project: Project) {
  const index = new Map<string, Usage[]>()
  project.scenes.forEach((scene, i) => {
    for (const choice of scene.choices) {
      if (!choice.logic) continue
      const refs = new Map<string, Usage>()
      function forId(id: string) {
        let ref = refs.get(id)
        if (!ref) {
          ref = { scene, index: i, choice, tests: [], effects: [] }
          refs.set(id, ref)
          const usages = index.get(id) ?? []
          usages.push(ref)
          index.set(id, usages)
        }
        return ref
      }
      for (const r of choice.logic.tests) forId(r.variable).tests.push(r)
      for (const e of choice.logic.effects) forId(e.variable).effects.push(e)
    }
  })
  return index
}
function bounded(n?: number) {
  return Number.isInteger(n) && Math.abs(n!) <= valueLimit
}
const norm = (s: string) => s.trim().toLowerCase()
export function variableProblem(vars: Variable[], v: Variable, refs: Usage[]): Key | undefined {
  const prev = vars.find((x) => x.id === v.id)
  if (!prev && vars.length >= variableLimit) return "varLimit"
  if (!validTitle(v.name) || vars.some((x) => x.id !== v.id && norm(x.name) === norm(v.name)))
    return "varCollision"
  if (prev && prev.kind !== v.kind && refs.length) return "varRange"
  if (v.kind === "number" && (!bounded(v.min) || !bounded(v.max) || v.min! >= v.max!)) return "varBounds"
  if (v.kind === "enum") {
    const rows = v.options ?? []
    if (
      rows.length < 2 ||
      rows.length > 64 ||
      !rows.every(validTitle) ||
      new Set(rows.map(norm)).size !== rows.length
    )
      return "varUniqueItems"
  }
  if (
    !validValue(v, v.initial) ||
    refs.some((u) => u.tests.some((r) => !validTest(v, r)) || u.effects.some((e) => !validEffect(v, e)))
  )
    return "varRange"
}
export function storeVariable(project: Project, v: Variable) {
  const vars = project.variables ?? []
  const item: Variable = {
    id: v.id,
    name: v.name.trim(),
    description: v.description.trim(),
    kind: v.kind,
    initial: v.initial,
  }
  if (v.kind === "number") {
    item.min = v.min
    item.max = v.max
  }
  if (v.kind === "enum") item.options = v.options?.map((s) => s.trim())
  if (
    !/^[a-zA-Z0-9._-]{1,128}$/.test(item.id) ||
    variableProblem(vars, item, usageIndex(project).get(item.id) ?? [])
  )
    return project
  const variables = vars.some((o) => o.id === item.id)
    ? vars.map((o) => (o.id === item.id ? item : o))
    : [...vars, item]
  return { ...project, variables }
}
export function removeVariable(project: Project, id: string) {
  if (!project.variables?.some((v) => v.id === id) || usageIndex(project).has(id)) return project
  return {
    ...withoutTarget(project, "variable", id),
    variables: project.variables.filter((v) => v.id !== id),
  }
}
export function variableIndex(vars?: Variable[]) {
  return new Map((vars ?? []).map((v) => [v.id, v]))
}
export function valueLabel(v: Variable, n: number, t?: Translate): string {
  if (v.kind === "switch") return t ? t(n ? "onValue" : "offValue") : String(!!n)
  return v.kind === "enum" ? (v.options?.[n] ?? "—") : String(n)
}
export function testLabel(v: Variable, r: RuleTest, t?: Translate): string {
  return v.name + " " + ops[r.op] + " " + valueLabel(v, r.value, t)
}
export function effectLabel(v: Variable, e: RuleEffect, t?: Translate): string {
  if (e.op === "toggle") return (t ? t("toggleValue") : "Toggle") + " " + v.name
  if (e.op === "add") return v.name + (e.value < 0 ? " − " : " + ") + Math.abs(e.value)
  return v.name + " ← " + valueLabel(v, e.value, t)
}
export function choiceLabels(c: Choice, vars: Map<string, Variable>, t?: Translate) {
  if (!c.logic) return { condition: c.condition, effect: c.effect }
  const { tests, mode, effects } = c.logic
  const test = tests
    .map((r) => {
      const v = vars.get(r.variable)
      return v ? testLabel(v, r, t) : r.variable
    })
    .join(mode === "all" ? " ∧ " : " ∨ ")
  const condition = [c.condition, c.condition && tests.length > 1 ? "(" + test + ")" : test]
    .filter(Boolean)
    .join(" ∧ ")
  const effect = [
    c.effect,
    ...effects.map((e) => {
      const v = vars.get(e.variable)
      return v ? effectLabel(v, e, t) : e.variable
    }),
  ]
    .filter(Boolean)
    .join(" · ")
  return { condition, effect }
}
