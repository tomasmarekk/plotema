import { dualLayout } from "./dualDialogue.ts"
import { routeChoices, routeLengths } from "./issueRoutes.ts"
import { fold } from "./navigation.ts"
import { sceneStart } from "./outline.ts"
import type { Analysis, Block, Choice, Project, Scene } from "./model"
import type { ScriptPath } from "./scriptPathModel"
import type { TestIndex } from "./storyTests"

type Example = { witness: number; departure: number }
export type LeadReport = {
  examples: Example[]
  complete: boolean
  routes: NonNullable<Analysis["routes"]>
}
export type Link = { scene: Scene; choice: Choice }
export type Lead = {
  key: string
  example?: Example
  from?: Link
  via?: Link
  distance: number
  span: number
  cues: Block[]
}
const spoken = (b: Block) => b.kind === "dialogue" && /[^\p{White_Space}\p{Cc}]/u.test(b.text)

// Preserve both halves of simultaneous dialogue. Show the cue in context,
// including a preceding direction and action up to the next boundary.
export function excerpt(scene: Scene, last: boolean) {
  const blocks = scene.blocks
  const at = last ? blocks.findLastIndex(spoken) : blocks.findIndex(spoken)
  if (at < 0) return { cues: [], blocks }
  const pair = dualLayout(blocks).paired[at]
  let start = pair?.start ?? at
  while (start && blocks[start - 1].kind === "parenthetical") start--
  const end = pair?.end ?? at + 1
  return {
    cues: blocks.slice(start, end).filter(spoken),
    blocks: last ? blocks.slice(start) : blocks.slice(0, end),
  }
}

export function leadRows(index: TestIndex, target: string, report: LeadReport) {
  const lengths = routeLengths(report.routes)
  const link = (slot: number) => (slot ? index.choices.get(report.routes[slot]!.choice)! : undefined)
  const count = new Map<string, number>()
  const sources = new Map<string, Block[]>()
  const found: Lead[] = report.examples.map((example) => {
    const via = link(example.witness),
      from = link(example.departure)
    if (via) count.set(via.choice.id, 1 + (count.get(via.choice.id) ?? 0))
    if (from && !sources.has(from.scene.id)) sources.set(from.scene.id, excerpt(from.scene, true).cues)
    return {
      key: "p" + example.witness,
      example,
      via,
      from,
      distance: lengths[example.witness],
      span: example.departure ? lengths[example.witness] - lengths[example.departure] + 1 : 0,
      cues: from ? sources.get(from.scene.id)! : [],
    }
  })
  const missing: Lead[] = []
  for (const edge of index.choices.values()) {
    if (edge.choice.target === target && !count.has(edge.choice.id))
      missing.push({ key: "m" + edge.choice.id, via: edge, distance: 0, span: 0, cues: [] })
  }
  return { found, missing, count }
}

export function leadPath(
  project: Project,
  index: TestIndex,
  report: LeadReport,
  row: Lead,
  name: string,
): ScriptPath | undefined {
  const path = routeChoices(report.routes, row.example?.witness)
  if (!path) return
  const start = sceneStart(project)
  return {
    name,
    route: { start, initial: [], initialValues: {}, path },
    scenes: [start, ...path.map((id) => index.choices.get(id)!.choice.target)],
  }
}

// A shared tail can occur thousands of times. Search each distinct choice
// and cue once, then propagate only the depth of the most recent match.
export function filterLeads(
  rows: Lead[],
  index: TestIndex,
  report: LeadReport,
  names: Map<string, string>,
  query: string,
) {
  const q = fold(query)
  if (!q) return rows
  const matches = (value: string) => fold(value).includes(q)
  const links = new Map<string, boolean>(),
    scenes = new Map<string, boolean>(),
    blocks = new Map<string, boolean>()
  function match(edge: Link) {
    const { scene, choice } = edge
    if (!scenes.has(scene.id))
      scenes.set(
        scene.id,
        matches(scene.id) ||
          matches(scene.title) ||
          matches(scene.heading) ||
          matches(scene.productionNumber ?? ""),
      )
    if (!links.has(choice.id)) links.set(choice.id, matches(choice.id) || matches(choice.label))
    return scenes.get(scene.id) || links.get(choice.id)
  }
  const lengths = routeLengths(report.routes)
  const last = [0]
  for (let i = 1; i < report.routes.length; i++) {
    const step = report.routes[i]!
    last.push(match(index.choices.get(step.choice)!) ? lengths[i] : last[step.parent])
  }
  return rows.filter((row) => {
    if (!row.example) return row.via && match(row.via)
    const { departure, witness } = row.example
    if (departure && last[witness] >= lengths[departure]) return true
    return row.cues.some((b) => {
      if (!blocks.has(b.id))
        blocks.set(b.id, matches(b.id) || matches(b.text) || matches(names.get(b.speaker) ?? ""))
      return blocks.get(b.id)
    })
  })
}

// Both routes come from the same checked report. A common suffix identifies
// the last join, even when both sides went through several other scenes first.
export function replyFork(index: TestIndex, selected: ScriptPath, pinned: ScriptPath) {
  const path = selected.route.path
  const keep = pinned.route.path
  let i = path.length,
    j = keep.length
  while (i && j && path[i - 1] === keep[j - 1]) {
    i--
    j--
  }
  if (!i || !j || i === path.length || path.length - i > 64 || keep.includes(path[i - 1])) return
  const seen = new Set(selected.scenes.slice(0, i))
  const stages: Link[] = []
  for (const id of path.slice(i)) {
    const step = index.choices.get(id)
    if (!step || seen.has(step.scene.id) || step.scene.blocks.some(spoken)) return
    stages.push(step)
    seen.add(step.scene.id)
  }
  const target = selected.scenes.at(-1)!
  const entry = index.choices.get(path[i - 1])
  const original = index.choices.get(keep[j - 1])
  if (!entry || !original || seen.has(target) || pinned.scenes.at(-1) !== target) return
  return { pair: { path, keep }, entry, original, stages, target }
}
export type ReplyFork = NonNullable<ReturnType<typeof replyFork>>
