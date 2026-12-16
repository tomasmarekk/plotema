import type { Project } from "./model.ts"
import type { ScriptPath } from "./scriptPathModel.ts"

export type Stop = { scene: string } | { choice: string }
export type Plan = { stops: Stop[]; avoid: Stop[]; ending: boolean }
export type Answer = {
  outcome: "found" | "unreachable" | "limit"
  path: string[]
  steps: number[]
  states: number
}

export const stopLimit = 32
export const stopKey = (s: Stop) => ("scene" in s ? "s:" + s.scene : "c:" + s.choice)
export const stopValue = (key: string): Stop =>
  key.startsWith("s:") ? { scene: key.slice(2) } : { choice: key.slice(2) }

export function startingPlan(project: Project, target?: string): Plan {
  const aim = target && target !== (project.startSceneId || project.scenes[0].id)
  return { stops: aim ? [{ scene: target }] : [], avoid: [], ending: !aim }
}

export function moveStop(plan: Plan, at: number, by: number): Plan {
  const stops = plan.stops.slice()
  if (!stops[at] || !stops[at + by]) return plan
  stops.splice(at + by, 0, stops.splice(at, 1)[0])
  return { ...plan, stops }
}

export function extendPlan(
  project: Project,
  prefix: ScriptPath | undefined,
  answer: Answer,
  name: string,
): ScriptPath {
  const route = prefix?.route ?? { start: "", initial: [], initialValues: {}, path: [] }
  const scenes = prefix ? [...prefix.scenes] : [project.startSceneId || project.scenes[0].id]
  const choices = new Map(
    project.scenes.flatMap((scene) => scene.choices.map((c) => [c.id, c.target] as const)),
  )
  for (const id of answer.path) scenes.push(choices.get(id)!)
  return { name, scenes, route: { ...route, path: [...route.path, ...answer.path] } }
}

// A visit can match both an arrival and its departing decision.
export function markedVisits(steps: number[]) {
  const map = new Map<number, number[]>()
  steps.forEach((at, index) => {
    const stops = map.get(at) ?? []
    stops.push(index)
    map.set(at, stops)
  })
  return map
}

// Only relax exclusions crossed by one actual solution. A repeated scene
// counts again, but the history already played before planning never does.
export function crossedExclusions(avoid: Stop[], path: ScriptPath, prefix?: ScriptPath) {
  const first = prefix?.scenes.length ?? 0
  const scenes = new Set(path.scenes.slice(first))
  const choices = new Set(path.route.path.slice(prefix?.route.path.length ?? 0))
  return avoid.filter((item) => ("scene" in item ? scenes.has(item.scene) : choices.has(item.choice)))
}
