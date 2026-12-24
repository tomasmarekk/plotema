import type { Block, Project, Scene, Shot } from "./model"
import type { Preview } from "./passageModel"
import { dualLayout, type DualLayout } from "./dualDialogue.ts"
import { planNumbers, setupRows, validSceneNumber } from "./screenplaySetup.ts"

type Clock = { durationMs: number; estimated: boolean }
export type ShotPlan = { id: string; panels: string[]; free: boolean }
export type SplitPreview = {
  first: Clock
  second: Clock
  before: Clock
  impact: Preview["impact"]
  shots: ShotPlan[]
  tests: string[]
}
export type SplitOptions = {
  number: string
  shots: ShotPlan[]
  freeShots: Set<string>
  beats: Set<string>
  copyCast: boolean
  copyAssets: boolean
}
export type ScriptSplitWrite = {
  sceneId: string
  after: string
  title: string
  number: string
  freeShots: string[]
  beats: string[]
  copyCast: boolean
  copyAssets: boolean
}

// Called for every visible paragraph. Reuse the script's layout during render.
export function legalBoundary(blocks: Block[], index: number, layout?: DualLayout) {
  const next = blocks[index + 1]
  if (!blocks[index] || !next) return false
  if (blocks[index].kind === "parenthetical" && (next.kind === "dialogue" || next.kind === "parenthetical"))
    return false
  const pair = (layout ?? dualLayout(blocks)).paired[index]
  return !pair || pair.end === index + 1
}

export function suggestNumber(project: Project | { position: number; numbers: (string | null)[] }, scene: Scene, before = false) {
  if (!scene.productionNumber) return ""
  const rows = "numbers" in project
    ? project.numbers.map((n, i) => ({ id: String(i), number: n ?? "", omitted: false, pageBreak: false }))
    : setupRows(project.scenes)
  const position = "numbers" in project ? project.position : rows.findIndex((r) => r.id === scene.id)
  const index = position + (before ? 0 : 1)
  rows.splice(index, 0, { id: "", number: "", omitted: !!scene.omitted, pageBreak: false })
  return planNumbers(rows, "fill").rows[index].number
}

export function numberIssue(scene: Scene, value: string, reserved: Set<string>) {
  if (!value) return scene.omitted ? "spMissing" : undefined
  if (!validSceneNumber(value)) return "spFormat"
  return reserved.has(value.toLowerCase()) ? "spUnique" : undefined
}

export function reservedNumbers(p: { scenes: Pick<Scene, "productionNumber">[] }) {
  return new Set(p.scenes.flatMap((s) => (s.productionNumber ? [s.productionNumber.toLowerCase()] : [])))
}

// Linked panels follow the engine plan. Preserve panel IDs and shot order on
// each side. Charge setup time once, even when a shot spans the cut.
export function divideShots(shots: Shot[], options: SplitOptions, uid: () => string) {
  const plans = new Map(options.shots.map((plan) => [plan.id, plan]))
  const first: Shot[] = [],
    second: Shot[] = []
  for (const shot of shots) {
    const plan = plans.get(shot.id)
    if (!plan || (plan.free && !options.freeShots.has(shot.id))) first.push(shot)
    else if (plan.free || plan.panels.length === shot.panels.length) second.push(shot)
    else {
      const moving = new Set(plan.panels)
      first.push({ ...shot, panels: shot.panels.filter((panel) => !moving.has(panel.id)) })
      second.push({
        ...shot,
        id: uid(),
        minutes: 0,
        panels: shot.panels.filter((panel) => moving.has(panel.id)),
      })
    }
  }
  return { first, second }
}
