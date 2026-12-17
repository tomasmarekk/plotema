import type { Block, Character, CharacterArc, Scene } from "./model.ts"
import type { PathControls } from "./useScriptPath"

// The current exchange comes first, followed by the other people in the
// scene, including silent roles. Looking up a character never recasts a line.
export function scenePeople(scene: Scene, selected?: Block) {
  const roles = new Map<string, "speakerLabel" | "listener" | "cast">()
  const add = (id?: string, role: "speakerLabel" | "listener" | "cast" = "cast") => {
    if (id && !roles.has(id)) roles.set(id, role)
  }
  if (selected?.kind === "dialogue") {
    add(selected.speaker, "speakerLabel")
    add(selected.meta?.listener, "listener")
  }
  for (const block of scene.blocks) {
    if (block.kind !== "dialogue") continue
    add(block.speaker)
    add(block.meta?.listener)
  }
  for (const id of scene.castIds ?? []) add(id)
  return roles
}

export function orderedCast(cast: Character[], people: ReturnType<typeof scenePeople>) {
  const byId = new Map(cast.map((c) => [c.id, c]))
  const here: Character[] = []
  for (const id of people.keys()) {
    const person = byId.get(id)
    if (person) here.push(person)
  }
  return [...here, ...cast.filter((c) => !people.has(c.id))]
}

export type CastPath = Pick<
  PathControls,
  "at" | "through" | "path" | "visit" | "open" | "error" | "report" | "present"
>

// For a single character we only need the destination of the first spoken
// line, or the first exchange they listen to if they never speak. Reuse
// the existing visit rows for loops instead of duplicating the cast index.
export function castAppearances(
  scenes: Scene[],
  person: string,
  path?: Pick<CastPath, "present" | "through">,
) {
  const blocks = new Map<number, string | undefined>()
  for (const [index, scene] of scenes.entries()) {
    let first
    for (const block of scene.blocks) {
      if (block.kind !== "dialogue") continue
      if (block.speaker === person) {
        first = block.id
        break
      }
      if (block.meta?.listener === person) first ??= block.id
    }
    if (first !== undefined || scene.castIds?.includes(person)) blocks.set(index, first)
  }
  const visits: { index: number; at?: number }[] = path
    ? path.present.filter(({ at, index }) => at <= path.through && blocks.has(index))
    : Array.from(blocks.keys(), (index) => ({ index }))
  return { blocks, visits }
}

// Record the last occurrence *before* the current visit. Including the
// current scene in this map would erase its previous visit on a loop.
export function castHistory(
  scenes: Scene[],
  sceneId: string,
  path?: Pick<CastPath, "path" | "at" | "through">,
) {
  const prior = new Map<string, number>()
  if (path) {
    const {
      at,
      through,
      path: { scenes: visits },
    } = path
    if (at < 0 || at > through || visits[at] !== sceneId) return
    for (let i = 0; i < at; i++) prior.set(visits[i], i)
    return { prior, arcPrior: prior, sceneId, omitted: false }
  }
  const arcPrior = new Map<string, number>()
  for (const [i, scene] of scenes.entries()) {
    if (scene.id === sceneId) return { prior, arcPrior, sceneId, omitted: !!scene.omitted }
    prior.set(scene.id, i)
    // The arc chart excludes omitted scenes in script order. Relationships
    // follow all manuscript scenes, as in the relationship map.
    if (!scene.omitted) arcPrior.set(scene.id, arcPrior.size)
  }
}
export type CastHistory = NonNullable<ReturnType<typeof castHistory>>

export function arcHere(arc: CharacterArc, history: CastHistory) {
  let from = -1
  let source, point
  for (const p of arc.points) {
    if (!p.sceneId) continue
    if (p.sceneId === history.sceneId) point = p
    const position = history.arcPrior.get(p.sceneId)
    if (position !== undefined && position > from) {
      from = position
      source = p
    }
  }
  const before = source?.value ?? arc.initial
  return {
    before,
    after: point?.value ?? before,
    point,
    source,
    from,
    mismatch: point?.expected !== undefined && point.expected !== before,
  }
}
