import type { Analysis, Choice, Project, Scene } from "./model.ts"
import { addScene } from "./model.ts"
import { insertScene, locate, sceneLimit, siblings } from "./outline.ts"
import { detachBeatTargets } from "./beatAnchors.ts"
import { detachObjectiveTarget } from "./objectiveModel.ts"
import { routeChoices } from "./issueRoutes.ts"
import type { HistoryIndex } from "./priorChoices.ts"

export type Checks = { flag: boolean; unused: boolean; prior: boolean[]; tests: boolean[] }
export type Example = {
  witness: number
  allowed: boolean
  checks: Checks
  values: number[]
  priorPass: boolean
  variablesPass: boolean
}
export type Resolution = { remove: string[]; witness: number; opened: number }
export type Diagnosis = {
  clauses: string[]
  never: string[]
  conflict: string[]
  options: Resolution[]
  more: boolean
}
export type ChoiceReport = {
  diagnosis: Diagnosis | null
  complete: boolean
  states: number
  available: number
  locked: number
  examples: Example[]
  possible: Checks | null
  routes: NonNullable<Analysis["routes"]>
}

export type RequirementEdit = Partial<Pick<Choice, "condition" | "prior" | "logic">>

// Patch only the requirements the writer selected. In particular, the
// destination of a new scene still has a temporary ID during playback.
export function releaseRequirements(choice: Choice, remove: string[]): RequirementEdit {
  const keys = new Set(remove)
  if (!keys.size || keys.size !== remove.length) throw { code: "invalid" }
  function remaining<T>(group: "prior" | "variables", { mode, tests }: { mode: "all" | "any"; tests: T[] }) {
    if (mode === "any" && tests.length > 1) return keys.delete(group) ? [] : tests
    const prefix = group === "prior" ? "p" : "t"
    return tests.filter((_, i) => !keys.delete(prefix + i))
  }
  const edit: RequirementEdit = {}
  const { prior, logic } = choice
  if (choice.condition.trim() && keys.delete("flag")) edit.condition = ""
  if (prior) {
    const tests = remaining("prior", prior)
    if (tests.length !== prior.tests.length) edit.prior = tests.length ? { ...prior, tests } : undefined
  }
  if (logic) {
    const tests = remaining("variables", logic)
    if (tests.length !== logic.tests.length)
      edit.logic = tests.length || logic.effects.length ? { ...logic, tests } : undefined
  }
  if (keys.size) throw { code: "invalid" }
  return edit
}

// Preview and commit use the same insertion rules, including a new scene
// inside a nested outline and variables declared in the choice dialog.
export function withChoice(
  project: Project,
  scene: Scene,
  original: Choice | undefined,
  choice: Choice | null,
  created?: Scene,
) {
  const choices = scene.choices.filter((c) => c.id !== original?.id)
  if (choice)
    choices.splice(
      original ? scene.choices.findIndex((c) => c.id === original.id) : choices.length,
      0,
      choice,
    )
  const linked = {
    ...(!choice && original
      ? detachBeatTargets(
          detachObjectiveTarget(project, "choice", original.id),
          "choice",
          new Set([original.id]),
        )
      : project),
    scenes: project.scenes.map((s) => (s.id === scene.id ? { ...s, choices } : s)),
  }
  if (!created) return linked
  const at = project.outline && locate(project.outline, { type: "scene", id: scene.id })
  const result =
    at && project.outline
      ? insertScene(linked, created, {
          parent: at.parent,
          index: siblings(project.outline, at.parent)!.length,
        })
      : addScene(linked, created, false)
  if (result === linked) throw { code: project.scenes.length >= sceneLimit ? "sceneLimitReached" : "invalid" }
  return result
}

export function verdict(report: ChoiceReport) {
  if (report.available && report.locked) return "cxDepends"
  if (!report.complete) return "cxPartial"
  if (report.available) return "cxAlways"
  return report.locked ? "cxNever" : "cxUnreachable"
}

export function chooseExamples(rows: Example[]) {
  const first = rows.findIndex((r) => r.allowed)
  const left = Math.max(first, 0)
  const other = rows.findIndex((r, i) => i !== left && !r.allowed)
  const right = other >= 0 ? other : rows.findIndex((_, i) => i !== left)
  return right >= 0 ? [left, right] : [left]
}

export function replaceExample(columns: number[], column: number, index: number) {
  return columns.map((id, i) => (i === column ? index : id === index ? columns[column] : id))
}

export function evidence(report: ChoiceReport, row: Example, history: HistoryIndex) {
  const path = routeChoices(report.routes, row.witness)!
  // Attribute the most recent assignment even when it kept the old value.
  const assignments = new Map<string, number>(),
    flags = new Map<string, number>(),
    decisions = new Map<string, number>()
  path.forEach((id, index) => {
    decisions.set(id, index)
    const { choice } = history.byId.get(id)!
    const flag = choice.effect.trim().replace(/^!/, "")
    if (flag) flags.set(flag, index)
    for (const e of choice.logic?.effects ?? []) assignments.set(e.variable, index)
  })
  return { row, path, assignments, flags, decisions }
}
