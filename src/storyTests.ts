import type { Key, Translate } from "./i18n"
import type { ArcPoint, CharacterArc, Choice, Project, Scene, Variable } from "./model"
import { level } from "./characterArc.ts"
import { choiceNames, validValue, valueLabel, variableIndex } from "./stateModel.ts"

export type TestRoute = {
  start: string
  initial: string[]
  initialValues: Record<string, number>
  path: string[]
}
export type TestPlay = { name: string; route: TestRoute; stageId?: string }
type Outcome = "playing" | "blocked" | "ending"
export type TurnCheck = {
  characterId: string
  arcId: string
  pointId: string
  step: number
  arrival: number
  after: number
}
export type TurnReading = Pick<TurnCheck, "arrival" | "after"> & {
  sourceStep?: number
}
export type VisitTarget = Pick<TurnCheck, "arcId" | "pointId" | "step">
type Point = Pick<ArcPoint, "id" | "title" | "sceneId" | "value" | "expected">
export type TurnArc = Pick<CharacterArc, "id" | "characterId" | "title" | "initial"> & { points: Point[] }
export type RoutePoint = {
  arc: TurnArc
  point: Point
  visits: number[]
}

// A single scene may contain thousands of points and be visited thousands
// of times. Share its step indices instead of expanding every combination.
export function routePoints(project: { characterArcs?: TurnArc[] }, trail: string[]) {
  const scenes = new Map<string, number[]>()
  trail.forEach((id, step) => {
    const visits = scenes.get(id)
    if (visits) visits.push(step)
    else scenes.set(id, [step])
  })
  const points: RoutePoint[] = []
  for (const arc of project.characterArcs ?? []) {
    for (const point of arc.points) {
      const visits = point.sceneId && scenes.get(point.sceneId)
      if (visits) points.push({ arc, point, visits })
    }
  }
  return points.sort((a, b) => b.visits.at(-1)! - a.visits.at(-1)!)
}

export function routeArrivals(arc: TurnArc, trail: string[]) {
  const values = new Map(arc.points.map((p) => [p.sceneId, p.value]))
  let score = arc.initial
  return trail.map((scene) => {
    const before = score
    score = values.get(scene) ?? score
    return before
  })
}

export const maxTurnChecks = 2048
export type SelectedTurn = {
  item: RoutePoint
  step: number
  arrival: number
  useExpected: boolean
}

// Stop at the first excess visit before calculating arrivals. A filtered
// selection either fits in full or leaves the existing choices untouched.
export function addTurns(selected: SelectedTurn[], items: RoutePoint[], trail: string[], visit?: number) {
  const taken = new Set(selected.map(({ item, step }) => turnKey(item, step)))
  const groups = new Map<TurnArc, { item: RoutePoint; step: number }[]>()
  for (const item of items) {
    for (const step of item.visits) {
      if (visit !== undefined && visit !== step) continue
      const key = turnKey(item, step)
      if (taken.has(key)) continue
      if (taken.size === maxTurnChecks) return undefined
      taken.add(key)
      if (!groups.has(item.arc)) groups.set(item.arc, [])
      groups.get(item.arc)!.push({ item, step })
    }
  }
  const next = selected.slice()
  for (const [arc, rows] of groups) {
    const values = routeArrivals(arc, trail)
    for (const { item, step } of rows) {
      const expected = item.point.expected
      const arrival = values[step]
      next.push({ item, step, arrival, useExpected: expected !== undefined && expected !== arrival })
    }
  }
  return next.sort(
    (a, b) => a.step - b.step || (a.item.arc.id < b.item.arc.id ? -1 : a.item.arc.id > b.item.arc.id ? 1 : 0),
  )
}

export const turnKey = (item: RoutePoint, step: number) => step + ":" + item.arc.id

export type StoryTest = {
  testId: string
  name: string
  notes: string
  version: number
  author: string
  revision: number
  sourceRevision?: number
  route: TestRoute
  scenes: string[]
  status: Outcome
  turn?: TurnCheck
  turns?: TurnCheck[]
}
export const reasons = {
  start: "qaStart",
  initial: "qaInitial",
  scene: "qaMoved",
  choice: "qaMissing",
  locked: "qaLocked",
  available: "qaVisibility",
  blocked: "qaHidden",
  variable: "qaVariable",
  flag: "qaFlag",
  status: "qaStatus",
  journal: "objChanged",
  journalOrder: "objOrderChange",
  arcArrival: "qtArrivalChanged",
  arcAfter: "qtAfterChanged",
  arcTurn: "qtTurnMissing",
} as const satisfies Record<string, Key>
export type Difference = {
  at: number
  code: keyof typeof reasons
  key: string
  expected: string
  actual: string
  objectiveId?: string
  turn?: TurnCheck
}
export type RunResult = {
  testId: string
  passed: boolean
  steps: number
  sceneId: string
  status: Outcome | "invalid"
  first?: Difference
  turn?: TurnReading
  turns?: (TurnReading | null)[]
}

export const checksOf = (test: StoryTest) => test.turns ?? (test.turn ? [test.turn] : [])
export function turnResults(test: StoryTest, result?: RunResult) {
  const reached = playableSteps(test, result)
  return checksOf(test).map((turn, i) => {
    const reading = test.turn ? result?.turn : result?.turns?.[i]
    const status = !result
      ? "qaIdle"
      : turn.step > reached
        ? "objUnreached"
        : !reading
          ? "locMissing"
          : turn.arrival !== reading.arrival || turn.after !== reading.after
            ? "qaFailed"
            : "qaPassed"
    return { turn, reading, status } as const
  })
}
export type Coverage = {
  scenes: string[]
  taken: string[]
  allowed: string[]
  denied: string[]
}
export type Run = {
  results: RunResult[]
  coverage: Coverage
  continuity?: import("./suiteContinuity").SuiteContinuity
}
export const outcomes = {
  playing: "qaPlaying",
  blocked: "qaBlocked",
  ending: "ending",
  invalid: "qaInvalid",
} as const
export const versionOf = ({ testId, version }: StoryTest) => ({
  testId,
  version,
})
export function routeTo(test: StoryTest, step: number): TestPlay {
  return {
    name: test.name,
    route: { ...test.route, path: test.route.path.slice(0, Math.max(0, step)) },
  }
}
export function customStart({ route }: Pick<StoryTest, "route">) {
  return !!(route.start || route.initial.length || Object.keys(route.initialValues).length)
}

export function testIndex(project: Project, fallback = "Continue") {
  const scenes = new Map<string, { scene: Scene; index: number }>()
  const choices = new Map<string, { scene: Scene; choice: Choice }>()
  project.scenes.forEach((scene, index) => {
    scenes.set(scene.id, { scene, index })
    for (const choice of scene.choices) choices.set(choice.id, { scene, choice })
  })
  const objectives = new Map<string, string>()
  const stages = new Map<string, { objectiveId: string; title: string }>()
  for (const goal of project.objectives ?? []) {
    objectives.set(goal.id, goal.title)
    for (const stage of goal.stages) stages.set(stage.id, { objectiveId: goal.id, title: stage.title })
  }
  return {
    scenes,
    choices,
    names: project.scenes.some((s) => s.choices.some((c) => c.prior))
      ? choiceNames(project, () => fallback)
      : undefined,
    variables: variableIndex(project.variables),
    objectives,
    stages,
    cast: new Map(project.characters?.map((c) => [c.id, c.name])),
    arcs: new Map(
      project.characterArcs?.map((a) => [
        a.id,
        {
          title: a.title,
          characterId: a.characterId,
          points: new Map(a.points.map((p) => [p.id, p.title])),
        },
      ]),
    ),
  }
}

export type TestIndex = ReturnType<typeof testIndex>

export type TurnIndex = Pick<TestIndex, "cast" | "arcs">

export type ScriptTestLabels = {
  scenes: number
  choices: number
  titles: Record<string, string>
  prompts: Record<string, string>
  objectives: Record<string, string>
  stages: Record<string, { objectiveId: string; title: string }>
  cast: Record<string, string>
  arcs: Record<string, { characterId: string; title: string; points: Record<string, string> }>
}

// A suite preview may reference scenes and character turns outside the
// current selection. Always use its own labels from the receiving revision.
export function scriptTestIndex(definitions: Variable[], labels?: ScriptTestLabels) {
  return {
    variables: variableIndex(definitions),
    cast: new Map(Object.entries(labels?.cast ?? {})),
    arcs: new Map(
      Object.entries(labels?.arcs ?? {}).map(([id, arc]) => [
        id,
        { ...arc, points: new Map(Object.entries(arc.points)) },
      ]),
    ),
    objectives: new Map(Object.entries(labels?.objectives ?? {})),
    stages: new Map(Object.entries(labels?.stages ?? {})),
    scenes: new Map(Object.entries(labels?.titles ?? {}).map(([id, title]) => [id, { scene: { title } }])),
    choices: new Map(Object.entries(labels?.prompts ?? {}).map(([id, label]) => [id, { choice: { label } }])),
  }
}

export function turnName(turn: TurnCheck, index: TurnIndex) {
  const arc = index.arcs.get(turn.arcId)
  const owner = index.cast.get(turn.characterId) || turn.characterId
  const matched = arc?.characterId === turn.characterId ? arc : undefined
  return [owner, matched?.title || turn.arcId, matched?.points.get(turn.pointId) || turn.pointId].join(" · ")
}

// Resolve IDs in the current revision. A renamed or removed record must
// never pick up the label of an unrelated row at the same position.
export function differenceText(
  d: Difference,
  index: TurnIndex &
    Pick<TestIndex, "variables" | "objectives" | "stages"> & {
      scenes: ReadonlyMap<string, { scene: Pick<Scene, "title"> }>
      choices: ReadonlyMap<string, { choice: Pick<Choice, "label"> }>
    },
  t: Translate,
) {
  const { key, code } = d
  if (d.turn) {
    return {
      subject: turnName(d.turn, index),
      expected: code === "arcTurn" ? d.turn.pointId : level(Number(d.expected)),
      actual: code === "arcTurn" ? t("removed") : level(Number(d.actual)),
    }
  }
  if (code === "journal" || code === "journalOrder") {
    const stage = index.stages.get(key)
    const goal = d.objectiveId ?? stage?.objectiveId
    const title = goal && (index.objectives.get(goal) || goal)
    const step = stage?.objectiveId === goal ? stage?.title || key : key
    const status = (value: string) => {
      switch (value) {
        case "missing":
          return t("objMissingStep")
        case "active":
          return t("objActive")
        case "completed":
          return t("objCompleted")
        case "failed":
          return t("objFailed")
        default:
          return value
      }
    }
    if (code === "journalOrder") {
      const current = index.stages.get(d.actual)
      const other =
        current &&
        current.objectiveId !== goal &&
        (index.objectives.get(current.objectiveId) || current.objectiveId)
      return {
        subject: title || key,
        expected: step,
        actual: [other, current?.title || d.actual].filter(Boolean).join(" · "),
      }
    }
    return {
      subject: [title, step].filter(Boolean).join(" · "),
      expected: status(d.expected),
      actual: status(d.actual),
    }
  }
  const choice = index.choices.get(key)
  const subject =
    code === "variable" || code === "initial"
      ? index.variables.get(key)?.name || key
      : code === "flag"
        ? key
        : choice
          ? choice.choice.label || t("continue")
          : key
  function label(value: string) {
    if (value === "missing") return t("removed")
    if (code === "scene" || code === "start")
      return index.scenes.get(value)?.scene.title || value || t("qaUnavailable")
    if (code === "initial" || code === "variable") {
      const v = index.variables.get(key)
      if (value === "invalid") return t("qaInvalid")
      return v && validValue(v, Number(value)) && v.kind !== "number"
        ? valueLabel(v, Number(value), t) + " (" + value + ")"
        : value
    }
    if (code === "status" && Object.hasOwn(outcomes, value)) return t(outcomes[value as Outcome])
    if (value === "true" || value === "false") return t(value === "true" ? "onValue" : "offValue")
    if (value === "available" || value === "blocked")
      return t(value === "available" ? "qaAllowed" : "qaDenied")
    return value || "—"
  }
  return { subject, expected: label(d.expected), actual: label(d.actual) }
}

export function playableSteps(test: StoryTest, result?: RunResult) {
  if (result?.status === "invalid") return -1
  return result?.steps ?? test.route.path.length
}
export function canAccept(test: StoryTest, result?: RunResult) {
  return (
    !!result &&
    !result.passed &&
    playableSteps(test, result) === test.route.path.length &&
    (!test.turn || !!result.turn) &&
    (!test.turns || (result.turns?.length === test.turns.length && result.turns.every(Boolean)))
  )
}
export function testFilter(
  items: StoryTest[],
  results: Map<string, RunResult>,
  filter: string,
  q: string,
  index: TestIndex,
) {
  const term = q.trim().toLocaleLowerCase()
  const match = (s: string) => s.toLocaleLowerCase().includes(term)
  return items.filter((test) => {
    const run = results.get(test.testId)
    if (filter !== "all" && filter !== (!run ? "qaIdle" : run.passed ? "qaPassed" : "qaFailed")) return false
    return (
      !term ||
      [test.name, test.notes, test.author, test.testId].some(match) ||
      checksOf(test).some((turn) =>
        [turn.characterId, turn.arcId, turn.pointId, turnName(turn, index)].some(match),
      ) ||
      test.scenes.some((id) => match(id) || match(index.scenes.get(id)?.scene.title ?? "")) ||
      test.route.path.some((id) => match(id) || match(index.choices.get(id)?.choice.label ?? ""))
    )
  })
}

export function coverageIndex(data: Coverage) {
  const visited = new Set(data.scenes)
  const taken = new Set(data.taken)
  const allowed = new Set(data.allowed)
  const denied = new Set(data.denied)
  const both = new Set([...allowed].filter((id) => denied.has(id)))
  return { visited, taken, allowed, denied, both }
}
export type Reach = ReturnType<typeof coverageIndex>
export type Hit = { scene: Scene; choice?: Choice }
export const filters = [
  "qaAllScenes",
  "qaVisited",
  "qaUnvisited",
  "choices",
  "qaUntaken",
  "qaTaken",
  "qaAllowed",
  "qaDenied",
  "qaBoth",
] as const
export type Filter = (typeof filters)[number]
export function coverageRows(index: TestIndex, reach: Reach, filter: Filter, query: string) {
  const term = query.trim().toLocaleLowerCase()
  const match = (s: string | undefined) => s?.toLocaleLowerCase().includes(term)
  const sceneMatch = (s: Scene) =>
    !term || match(s.title) || match(s.id) || match(s.heading) || match(s.productionNumber)
  const rows: Hit[] = []
  for (const { scene } of index.scenes.values()) {
    const matches = sceneMatch(scene)
    if (filter === "qaAllScenes" || filter === "qaVisited" || filter === "qaUnvisited") {
      if (matches && (filter === "qaAllScenes" || reach.visited.has(scene.id) === (filter === "qaVisited")))
        rows.push({ scene })
      continue
    }
    for (const choice of scene.choices) {
      const id = choice.id
      if (!matches && !match(choice.label) && !match(id) && !match(choice.target)) continue
      if (
        (filter === "qaTaken" && !reach.taken.has(id)) ||
        (filter === "qaUntaken" && reach.taken.has(id)) ||
        (filter === "qaAllowed" && !reach.allowed.has(id)) ||
        (filter === "qaDenied" && !reach.denied.has(id)) ||
        (filter === "qaBoth" && !reach.both.has(id))
      )
        continue
      rows.push({ scene, choice })
    }
  }
  return rows
}
