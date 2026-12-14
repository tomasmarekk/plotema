import type { Block, Project, Scene } from "./model"
import type { GroupEntry } from "./outline"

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

// Project only the fields needed by the Rust screenplay encoders. Structural
// IDs belong to this export and must be unique even for visits to the same scene.
export function readingCopy(project: Project, order: readonly Scene[]): Project {
  const speakers = new Set<string>()
  const scenes = order.map(({ title, heading, blocks }, i): Scene => ({
    id: "s" + i,
    title,
    heading,
    status: "draft",
    notes: "",
    synopsis: "",
    choices: [],
    blocks: blocks.map(({ kind, speaker, text }, j) => {
      if (speaker) speakers.add(speaker)
      return { id: "b" + i + "-" + j, kind, speaker, text }
    }),
  }))
  const characters = project.characters
    .filter((c) => speakers.has(c.id))
    .map(({ id, name, color }) => ({ id, name, color, description: "" }))
  return { id: project.id, title: project.title, revision: 0, updatedAt: 0, scenes, characters }
}

// Keep the same cue grouping and implicit parenthetical speaker as the Rust
// Fountain and Final Draft writers.
export function readingBlocks(blocks: readonly Block[]) {
  let speaker: string | undefined
  return blocks.map((block, i) => {
    const { kind, text } = block
    const parenthesis = kind === "parenthetical"
    const next = blocks[i + 1]
    const current =
      parenthesis && !block.speaker && next?.kind === "dialogue"
        ? next.speaker
        : parenthesis || kind === "dialogue"
          ? block.speaker
          : undefined
    const cue = current && current !== speaker ? current : undefined
    const continued = current !== undefined && current === speaker
    speaker = current
    const body = parenthesis && !(text.startsWith("(") && text.endsWith(")")) ? "(" + text + ")" : text
    return { id: block.id, kind, cue, continued, body }
  })
}
