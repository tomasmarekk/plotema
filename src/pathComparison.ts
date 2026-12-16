import type { Choice } from "./model"
import type { Translate, Key } from "./i18n"
import type { PathReport, ScriptPath } from "./scriptPathModel"
import type { TestIndex } from "./storyTests"
import { testLabel, valueLabel } from "./stateModel.ts"

type Menu = NonNullable<PathReport["menu"]>
export type Arrival = Menu & {
  details: {
    flags: Record<string, { on: boolean; step: number | null }>
    valueSteps: Record<string, number>
    journal: { id: string; step: number; outcome: "active" | "completed" | "failed" }[]
  }
}
export type Pair<T> = [T, T]
export type Paths = Pair<ScriptPath>
export type Positions = Pair<number>

function occurrences(path: ScriptPath) {
  const result = new Map<string, number[]>()
  path.scenes.forEach((id, at) => {
    const entries = result.get(id)
    if (entries) entries.push(at)
    else result.set(id, [at])
  })
  return result
}

// The common index is linear in visits, even when both paths loop through the
// same hub. A scene can have thousands of arrivals on either side.
export function compareVisits([a, b]: Paths) {
  const left = occurrences(a),
    right = occurrences(b)
  const last: Positions = [a.scenes.length - 1, b.scenes.length - 1]
  let fork = -1
  if (a.scenes[0] === b.scenes[0]) {
    for (let i = 0; i < Math.max(...last); i++) {
      if (a.route.path[i] !== b.route.path[i] || a.scenes[i + 1] !== b.scenes[i + 1]) {
        fork = i
        break
      }
    }
  }
  const shared: { id: string; visits: Pair<number[]>; at: Positions }[] = []
  let join: Positions | undefined
  for (const [id, aa] of left) {
    const bb = right.get(id)
    if (!bb) continue
    const x = aa.find((i) => i > fork),
      y = bb.find((i) => i > fork)
    const at: Positions = x !== undefined && y !== undefined ? [x, y] : [aa[0], bb[0]]
    shared.push({ id, visits: [aa, bb], at })
    if (x !== undefined && y !== undefined && (!join || x + y < join[0] + join[1])) join = at
  }
  const start = fork === -1 && a.scenes[0] === b.scenes[0] ? last : (join ?? last)
  return { shared, last, fork, start }
}

const label = (c: Choice, t: Translate) => c.label || t("continue")
export function unmet(
  choice: Choice,
  reason: Menu["blocked"][number],
  values: Menu["values"],
  index: TestIndex,
  t: Translate,
) {
  const hints: string[] = []
  if (reason.consumed) hints.push(t("hpConsumed"))
  if (reason.flagBlocked ?? !!reason.condition) hints.push(t("condition") + " " + reason.condition)
  const missing: string[] = []
  for (const i of reason.priorFailed ?? []) {
    const test = choice.prior?.tests[i],
      item = test && index.choices.get(test.choice)
    if (test && item)
      missing.push(label(item.choice, t) + " (" + t(test.taken ? "hcUntaken" : "hcTaken") + ")")
  }
  if (missing.length)
    hints.push(
      t(missing.length > 1 ? (choice.prior?.mode === "any" ? "hcAny" : "hcAll") : "playActual") +
        " · " +
        missing.join(" / "),
    )
  for (const i of reason.failed ?? []) {
    const test = choice.logic?.tests[i],
      v = test && index.variables.get(test.variable)
    if (test && v)
      hints.push(testLabel(v, test, t) + " (" + t("playActual") + " " + valueLabel(v, values[v.id], t) + ")")
  }
  return hints.join(" · ")
}

type Cell = { text: string; hint?: string; from?: number; mark?: "locked" | "picked" | "available" }
export type Group = "choices" | "variables" | "flags" | "objJournal" | "hcPrior"
export interface Row {
  group: Group
  id: string
  name: string
  extra?: string
  cells: Pair<Cell | undefined>
  different: boolean
}

const outcomes = {
  active: "objActive",
  completed: "objCompleted",
  failed: "objFailed",
} as const satisfies Record<string, Key>

function history(path: ScriptPath, at: number) {
  const result = new Map<string, { count: number; from: number }>()
  for (let i = 0; i < at; i++) {
    const id = path.route.path[i]
    result.set(id, { count: (result.get(id)?.count ?? 0) + 1, from: i })
  }
  return result
}

export function compareArrivals(
  paths: Paths,
  menus: Pair<Arrival>,
  index: TestIndex,
  t: Translate,
  through: Positions,
) {
  const rows: Row[] = []
  function add(
    group: Group,
    id: string,
    name: string,
    a: Cell | undefined,
    b: Cell | undefined,
    extra?: string,
    different?: boolean,
  ) {
    rows.push({
      group,
      id,
      name,
      extra,
      cells: [a, b],
      different: different ?? (a?.text !== b?.text || a?.mark !== b?.mark || a?.hint !== b?.hint),
    })
  }
  const available = menus.map((m) => new Set(m.available))
  const denied = menus.map((m) => new Map(m.blocked.map((c) => [c.id, c])))
  function option(c: Choice, i: number): Cell | undefined {
    const m = menus[i]
    const reason = denied[i].get(c.id)
    if (reason) return { text: t("qaDenied"), mark: "locked", hint: unmet(c, reason, m.values, index, t) }
    if (!available[i].has(c.id)) return undefined
    if (m.visit < through[i] && paths[i].route.path[m.visit] === c.id)
      return { text: t("qaTaken"), mark: "picked" }
    return { text: t("qaAllowed"), mark: "available" }
  }
  const sceneIds = new Set(menus.map((m, i) => paths[i].scenes[m.visit]))
  for (const scene of sceneIds) {
    for (const c of index.scenes.get(scene)?.scene.choices ?? []) {
      add("choices", c.id, label(c, t), option(c, 0), option(c, 1), index.scenes.get(c.target)?.scene.title)
    }
  }
  for (const [id, v] of index.variables) {
    const cell = (m: Arrival): Cell => {
      const src = m.details.valueSteps
      return { text: valueLabel(v, m.values[id], t), from: Object.hasOwn(src, id) ? src[id] : undefined }
    }
    add(
      "variables",
      id,
      v.name,
      cell(menus[0]),
      cell(menus[1]),
      undefined,
      menus[0].values[id] !== menus[1].values[id],
    )
  }
  const flags = new Set(menus.flatMap((m) => Object.keys(m.details.flags)))
  for (const id of flags) {
    const cell = (m: Arrival): Cell => {
      const v = Object.hasOwn(m.details.flags, id) ? m.details.flags[id] : undefined
      return { text: t(v?.on ? "onValue" : "offValue"), from: v?.step ?? undefined }
    }
    add("flags", id, id, cell(menus[0]), cell(menus[1]))
  }
  const books = menus.map((m) => new Map(m.details.journal.map((entry, i) => [entry.id, { ...entry, i }])))
  for (const id of new Set(books.flatMap((b) => Array.from(b.keys())))) {
    const stage = index.stages.get(id)
    const cell = (i: number): Cell => {
      const entry = books[i].get(id)
      return entry
        ? { text: t(outcomes[entry.outcome]), hint: "#" + (entry.i + 1), from: entry.step }
        : { text: t("objUnreached") }
    }
    add(
      "objJournal",
      id,
      stage?.title || id,
      cell(0),
      cell(1),
      stage && index.objectives.get(stage.objectiveId),
    )
  }
  const histories = paths.map((path, i) => history(path, menus[i].visit))
  for (const id of new Set(histories.flatMap((h) => Array.from(h.keys())))) {
    const item = index.choices.get(id)
    if (!item) continue
    const cell = (i: number): Cell => {
      const seen = histories[i].get(id)
      return seen
        ? { text: t("hcTaken") + (seen.count > 1 ? " × " + seen.count : ""), from: seen.from }
        : { text: t("hcUntaken") }
    }
    add("hcPrior", id, label(item.choice, t), cell(0), cell(1), item.scene.title)
  }
  return rows
}
