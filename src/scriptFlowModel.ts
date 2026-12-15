import type { Project, Scene } from "./model"
import { groupIndex, outlineTree } from "./outline.ts"

export type ScriptView = "scene" | "group" | "all"

export function flowScope(
  project: Project,
  index: number,
  view: ScriptView,
): { start: number; end: number; title?: string } {
  if (view === "all") return { start: 0, end: project.scenes.length }
  if (view === "group") {
    const root = groupIndex(outlineTree(project)).find(
      ({ parent, start, count }) => !parent && start <= index && index < start + count,
    )
    if (root) return { start: root.start, end: root.start + root.count, title: root.group.title }
  }
  return { start: index, end: index + 1 }
}

// Keep estimates tied to immutable scene objects. An edit with the same scene ID
// gets a fresh estimate, while other scenes can reuse theirs across revisions.
const estimates = new WeakMap<Scene, number>()
const maxEstimate = 8_000_000

// One line is already included in the row height. Count extra lines without
// splitting long pasted paragraphs into a separate string for each break.
function extraLines(text: string, columns: number) {
  if (!/[\r\n]/.test(text)) return Math.max(0, Math.ceil(text.length / columns) - 1)
  let extra = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "\r" && text[i] !== "\n") continue
    extra += Math.max(1, Math.ceil((i - start) / columns))
    if (text[i] === "\r" && text[i + 1] === "\n") i++
    start = i + 1
  }
  return extra + Math.max(0, Math.ceil((text.length - start) / columns) - 1)
}

export function sceneEstimate(scene: Scene): number {
  const cached = estimates.get(scene)
  if (cached !== undefined) return cached
  let height = 195 + 20 * extraLines(scene.title, 64) + 24 * extraLines(scene.heading, 64)
  if (scene.pageBreakBefore || scene.omitted) height += 32
  for (const block of scene.blocks) {
    const columns = block.kind === "dialogue" ? 42 : block.kind === "parenthetical" ? 32 : 64
    height += (block.kind === "dialogue" ? 65 : 43) + 24 * extraLines(block.text, columns)
    if (block.pageBreakBefore) height += 36
    if (height >= maxEstimate) break
  }
  height = Math.min(height, maxEstimate)
  estimates.set(scene, height)
  return height
}

export function pageOffsets(
  scenes: Scene[],
  start: number,
  end: number,
  heights: ReadonlyMap<string, number>,
  visits?: readonly { at: number }[],
): number[] {
  const offsets = [0]
  let total = 0
  for (let i = start; i < end; i++) {
    const scene = scenes[i]
    const measured = heights.get(visits ? visits[i].at + "/" + scene.id : scene.id)
    total += measured && measured > 0 && Number.isFinite(measured) ? measured : sceneEstimate(scene)
    offsets.push(total)
  }
  return offsets
}

// Search scene ends. A scene ending exactly at top is already above the
// viewport, while one ending exactly at bottom is the last visible scene.
export function visiblePages(offsets: number[], top: number, bottom: number): { from: number; to: number } {
  const count = offsets.length - 1
  if (count < 1) return { from: 0, to: 0 }
  function boundary(pixel: number, skipEqual: boolean) {
    let lo = 1
    let hi = count
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (offsets[mid] < pixel || (skipEqual && offsets[mid] === pixel)) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const first = boundary(top, true)
  return { from: first - 1, to: Math.max(first, boundary(bottom, false)) }
}
