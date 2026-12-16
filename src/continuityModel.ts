import type { Analysis, Beat, Project, Scene, Storyline } from "./model"
import type { Key, Translate } from "./i18n"
import { anchorKey, beatCaptions } from "./beatAnchors.ts"
import { sceneStart } from "./outline.ts"
import { routeChoices } from "./issueRoutes.ts"
import { sceneLabel } from "./model.ts"

export type Reading = "outline" | "paths"
export const descriptions = {
  early: "ctEarly",
  skipped: "ctSkipped",
  unplaced: "ctUnplaced",
  needsPath: "baPath",
  neverReady: "ctNeverReady",
  unreachable: "ctUnreachable",
  good: "ctGood",
} as const satisfies Record<string, Key>
export type Finding = {
  code: Exclude<keyof typeof descriptions, "good">
  missing?: string[]
  sceneId: string
  witness?: number
}
export type Result = {
  storylineId: string
  beatId: string
  complete: boolean
  issues: Finding[]
  success?: number
}
export type Report = { complete: boolean; results: Result[]; routes: Analysis["routes"] }
export type Check = { result: Result; routes: Analysis["routes"] }
export type Outcome = Finding | { code: "good"; sceneId: string; witness: number }
export type Entry = {
  beat: Beat
  caption?: string
  story: Storyline
  index: number
  scene?: Scene
  label: string
  search: string
}
export type Step = { scene: Scene; via?: string }
// Steps include the entry scene. Compare choice IDs, since two choices can
// have identical labels and can even lead to the same scene.
export function firstSplit(a: string[], b: string[]) {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return a.length === b.length && i === a.length ? undefined : i + 1
}
export type BeatFilter = "all" | "rules" | "attention"

export function indexBeats(project: Project, t?: Translate) {
  const captions = t ? beatCaptions(project, t) : undefined
  const scenes = new Map(project.scenes.map((scene, i) => [scene.id, { scene, label: sceneLabel(scene, i) }]))
  const entries: Entry[] = []
  const outgoing = new Map<string, Entry[]>()
  const byId = new Map<string, Entry>()
  for (const story of project.storylines ?? []) {
    story.beats.forEach((beat, index) => {
      const { scene, label = "" } = scenes.get(beat.sceneId ?? "") ?? {}
      const caption = captions?.get(anchorKey(beat.anchor))
      const search = [
        beat.id,
        caption,
        beat.title,
        beat.description,
        story.title,
        label,
        scene?.title,
        scene?.heading,
      ]
        .join("\n")
        .toLowerCase()
      const entry = { story, beat, index, scene, label, search, caption }
      byId.set(beat.id, entry)
      entries.push(entry)
      for (const id of beat.payoff?.setups ?? []) {
        const items = outgoing.get(id) ?? []
        items.push(entry)
        outgoing.set(id, items)
      }
    })
  }
  return { scenes, entries, byId, outgoing, rules: entries.filter(({ beat }) => beat.payoff) }
}
export type Index = ReturnType<typeof indexBeats>

// A focused check has a separate route table. Retain the owning table with
// each result so a replay can never accidentally open a different route.
export function checkIndex(report?: Report, focused?: Report) {
  const byId = new Map<string, Check>()
  for (const source of [report, focused]) {
    if (source)
      for (const result of source.results) byId.set(result.beatId, { result, routes: source.routes })
  }
  return byId
}
export function concerns(row: Check | undefined) {
  return !!row && (!row.result.complete || row.result.issues.some((issue) => issue.code !== "needsPath"))
}
export function filterBeats(
  index: Index,
  checks: Map<string, Check>,
  filter: BeatFilter,
  query: string,
  story?: string,
) {
  const q = query.trim().toLowerCase()
  const entries = filter === "all" ? index.entries : index.rules
  return entries.filter(
    (row) =>
      (!story || row.story.id === story) &&
      (!q || row.search.includes(q)) &&
      (filter !== "attention" || concerns(checks.get(row.beat.id))),
  )
}

export function outcomes(check: Check, entry: Entry) {
  const result: Outcome[] = [...check.result.issues]
  if (check.result.success !== undefined && entry.beat.sceneId) {
    const anchor = entry.beat.anchor
    const sceneId =
      anchor?.kind === "choice"
        ? entry.scene?.choices.find((c) => c.id === anchor.id)?.target
        : entry.beat.sceneId
    if (sceneId) result.push({ code: "good", witness: check.result.success, sceneId })
  }
  return result
}

// Resolve choice IDs against their actual source on every visit. A loop can
// visit the same scene several times with a different incoming choice.
export function exampleRoute(project: Project, index: Index, check: Check, issue: Outcome) {
  return followWitness(project, index.scenes, check.routes, issue.witness, issue.sceneId)
}

export function followWitness(
  project: Project,
  scenes: Index["scenes"],
  routes: Analysis["routes"],
  witness: number | undefined,
  sceneId: string,
) {
  const path = routeChoices(routes, witness)
  const start = scenes.get(sceneStart(project))?.scene
  if (!path || !start) return
  const steps: Step[] = [{ scene: start }]
  const choices = new Map<string, Map<string, Scene["choices"][number]>>()
  let current = start
  for (const choice of path) {
    let table = choices.get(current.id)
    if (!table) {
      table = new Map(current.choices.map((c) => [c.id, c]))
      choices.set(current.id, table)
    }
    const selected = table.get(choice)
    const scene = selected && scenes.get(selected.target)?.scene
    if (!selected || !scene) return
    steps.push({ scene, via: selected.label })
    current = scene
  }
  if (current.id !== sceneId) return
  return { steps, path }
}
