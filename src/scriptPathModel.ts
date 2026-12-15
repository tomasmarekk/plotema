import type { Choice, Project, Scene } from "./model.ts"
import type { Frame } from "./PlayState.tsx"
import type { TestPlay } from "./storyTests.ts"

export type ScriptPath = TestPlay & { scenes: string[] }
export type PathStop = "start" | "missing" | "moved" | "locked" | "redirected"
export type PathReport = {
  through: number
  stop: PathStop | null
  menu: (Pick<Frame, "available" | "blocked" | "values"> & { visit: number }) | null
}
export type Visit = { at: number; index: number; occurrence: number; total: number }
export const pathLimit = 100_000

// Stable scene IDs represent a fixed read-through, including any visits
// after a changed decision. Never silently substitute a new destination.
export function pathVisits(scenes: Scene[], path: ScriptPath) {
  const script = new Map(scenes.map((s, i) => [s.id, i]))
  const counts = new Map<string, number>()
  const visits = path.scenes.map((id, at) => {
    const occurrence = (counts.get(id) ?? 0) + 1
    counts.set(id, occurrence)
    return { at, index: script.get(id) ?? -1, occurrence, total: 0 }
  })
  for (const item of visits) item.total = counts.get(path.scenes[item.at])!
  const present = visits.filter((v) => v.index >= 0)
  return { visits, present, sequence: present.map((v) => v.index) }
}

export function throughVisit(source: ScriptPath, at: number): ScriptPath {
  return {
    ...source,
    scenes: source.scenes.slice(0, at + 1),
    route: { ...source.route, path: source.route.path.slice(0, at) },
  }
}

export function changePath(source: ScriptPath, at: number, choice: Choice): ScriptPath {
  if (choice.id === source.route.path[at] && source.scenes[at + 1] === choice.target) return source
  const next = throughVisit(source, at)
  next.scenes.push(choice.target)
  next.route.path.push(choice.id)
  return next
}

export function fromScene(id: string, name: string): ScriptPath {
  return { name, scenes: [id], route: { start: id, initial: [], initialValues: {}, path: [] } }
}

export function pathPosition(path: ScriptPath, scene: string, at: number) {
  return path.scenes[at] === scene ? at : path.scenes.indexOf(scene)
}

// With immutable edits, a change to a paragraph, synopsis or heading
// leaves the choice arrays intact and does not invalidate a replay.
export function sameRules(a: Project, b: Project) {
  if (a === b) return true
  if (a.variables !== b.variables || a.startSceneId !== b.startSceneId || a.scenes.length !== b.scenes.length)
    return false
  return a.scenes.every((s, i) => s.id === b.scenes[i].id && s.choices === b.scenes[i].choices)
}
