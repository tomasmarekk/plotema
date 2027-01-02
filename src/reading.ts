import type { Block, Project, Scene } from "./model"
import type { GroupEntry } from "./outline"
import { speechCues, speechExtensions } from "./dualDialogue.ts"
export { readingCopy } from "./pageProof.ts"

export type SavedVisit = { position: number; sceneId: string }
export type CustomRange = { kind: "range"; from: string; to: string }
export type ReadingSelection = { kind: "all" } | { kind: "group"; id: string } | CustomRange

// An explicit path is a sequence of visits. Never replace an empty or stale
// playback path with the entire project.
export function readingOrder(project: Project, trail?: readonly string[]): Scene[] {
  if (trail === undefined) return project.scenes
  const index = new Map(project.scenes.map((s) => [s.id, s]))
  const ordered: Scene[] = []
  for (const id of trail) {
    const scene = index.get(id)
    if (!scene) return []
    ordered.push(scene)
  }
  return ordered
}

// Keep both ends anchored to scene IDs. Crossing the other end explicitly
// selects one scene. If a later edit reverses the endpoints, require a new choice.
export function moveEndpoint(
  scenes: Scene[],
  range: CustomRange,
  end: "from" | "to",
  id: string,
): CustomRange {
  const updated = { ...range, [end]: id }
  const from = scenes.findIndex((scene) => scene.id === updated.from)
  const to = scenes.findIndex((scene) => scene.id === updated.to)
  return from >= 0 && to >= 0 && from > to ? { kind: "range", from: id, to: id } : updated
}

export function readingScope(
  project: Project,
  groups: GroupEntry[],
  selection: ReadingSelection,
  trail?: readonly string[],
) {
  const { scenes } = project
  const invalid = { order: [] as Scene[], start: 0, valid: false }
  if (trail !== undefined) {
    const order = readingOrder(project, trail)
    return { order, start: 0, valid: order.length > 0 }
  }
  if (selection.kind === "all") return { order: scenes, start: 0, valid: true }
  if (selection.kind === "group") {
    const group = groups.find((entry) => entry.group.id === selection.id)
    if (!group || group.start < 0 || group.start + group.count > scenes.length) return invalid
    const { start, count } = group
    return { order: scenes.slice(start, start + count), start, valid: true }
  }
  const start = scenes.findIndex((scene) => scene.id === selection.from)
  const last = scenes.findIndex((scene) => scene.id === selection.to)
  if (start < 0 || last < start) return invalid
  return { order: scenes.slice(start, last + 1), start, valid: true }
}

// Keep the same cue grouping and implicit parenthetical speaker as the Rust
// Fountain and Final Draft writers.
export function readingBlocks(blocks: readonly Block[]) {
  let speaker: string | undefined
  const cues = speechCues(blocks)
  const extensions = speechExtensions(blocks, cues)
  return blocks.map((block, i) => {
    const { kind, text } = block
    if (block.pageBreakBefore) speaker = undefined
    const parenthesis = kind === "parenthetical"
    const current = cues[i]
    const continued = current !== undefined && current === speaker && extensions[i] === extensions[i - 1]
    const cue = current && !continued ? current : undefined
    speaker = current
    const body = parenthesis && !(text.startsWith("(") && text.endsWith(")")) ? "(" + text + ")" : text
    const emphasis =
      body !== text
        ? block.emphasis?.map((m) => ({ ...m, start: m.start + 1, end: m.end + 1 }))
        : block.emphasis
    return {
      id: block.id,
      kind,
      cue,
      ...(cue && extensions[i] ? { cueExtension: extensions[i] } : {}),
      continued,
      body,
      pageBreakBefore: block.pageBreakBefore,
      ...(emphasis?.length ? { emphasis } : {}),
    }
  })
}
