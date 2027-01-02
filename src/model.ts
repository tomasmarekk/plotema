import type { Translate } from "./i18n"
import {
  divideShots,
  legalBoundary,
  numberIssue,
  reservedNumbers,
  suggestNumber,
  type SplitOptions,
} from "./sceneSplit.ts"
import { matchesEntry, withoutTarget } from "./worldModel.ts"
import { detachBeatTargets, incomingChoices, unplaceBeat } from "./beatAnchors.ts"
import { detachFactBlocks } from "./knowledgeModel.ts"
import { detachTrackBlocks } from "./worldTrackModel.ts"
import { choiceLabels, choiceNames, variableIndex } from "./stateModel.ts"
import {
  canAddScene,
  excludeScene,
  groupIndex,
  insertAfter,
  insertScene,
  locate,
  sceneLimit,
  validTitle,
} from "./outline.ts"
import { makeChoice, makeScene, uid, type Beat, type Choice, type Project, type Scene } from "./project.ts"
export * from "./project.ts"

export function move<T>(list: T[], index: number, delta: number) {
  const next = list.slice()
  next.splice(index + delta, 0, ...next.splice(index, 1))
  return next
}

export function search(project: Project, query: string, t?: Translate, saved?: ReadonlySet<string>) {
  const q = query.trim().normalize("NFC").toLowerCase()
  if (!q) return project.scenes
  const names = choiceNames(project, t)
  const match = (str: string) => str.normalize("NFC").toLowerCase().includes(q)
  const speakers = new Set(project.characters.filter((c) => match(c.name)).map((c) => c.id))
  const places = new Set(project.locations?.filter((p) => match(p.name)).map((p) => p.id))
  const grouped = new Set<string>()
  for (const event of project.events ?? []) {
    if (event.sceneId && [event.title, event.description, event.branch].some(match))
      grouped.add(event.sceneId)
  }
  if (project.outline) {
    for (const { group, start, count } of groupIndex(project.outline)) {
      if (![group.title, group.summary].some(match)) continue
      for (let i = start; i < start + count; i++) grouped.add(project.scenes[i].id)
    }
  }
  if (project.world) {
    const templates = new Map(project.world.templates.map((t) => [t.id, t]))
    for (const entry of project.world.entries) {
      const template = templates.get(entry.templateId)
      if (template && matchesEntry(entry, template, q, false, t))
        for (const edge of entry.links) if (edge.kind === "scene") grouped.add(edge.target)
    }
  }
  const vars = variableIndex(project.variables)
  return project.scenes.filter(
    (s) =>
      saved?.has(s.id) ||
      grouped.has(s.id) ||
      s.castIds?.some((id) => speakers.has(id)) ||
      (!!s.locationId && places.has(s.locationId)) ||
      [
        s.title,
        s.productionNumber ?? "",
        s.productionNumber ? "#" + s.productionNumber : "",
        s.heading,
        s.synopsis,
        s.notes,
        s.id,
        s.section ?? "",
      ].some(match) ||
      // Paged cards contain excerpts. Only the revision index can answer text queries.
      (!project.paged &&
        s.blocks.some(
          (b) =>
            match(b.text) ||
            match(b.id) ||
            speakers.has(b.speaker) ||
            speakers.has(b.meta?.listener ?? "") ||
            [b.meta?.tags, b.meta?.assignee, b.meta?.direction].some((v) => v && match(v)),
        )) ||
      s.choices.some((c) => {
        const { condition, effect } = choiceLabels(c, vars, t, names)
        return [c.id, c.label, condition, effect].some(match)
      }),
  )
}

export function addScene(project: Project, scene: Scene, link: boolean) {
  const previous = project.scenes[project.scenes.length - 1]
  if (project.outline) {
    const at = locate(project.outline, { type: "scene", id: previous.id })!
    return insertScene(project, scene, { ...at, index: at.index + 1 }, link)
  }
  if (!canAddScene(project, scene)) return project
  const scenes = project.scenes.slice()
  if (link && !previous.choices.length)
    scenes[scenes.length - 1] = { ...previous, choices: [makeChoice(scene.id)] }
  return { ...project, scenes: [...scenes, scene] }
}
// Removing a scene can remove incoming and outgoing choices together. Only
// surviving owners need their conditions repaired before the edit.
export function choiceDependents(project: Project, removed: Set<string>): { scene: Scene; choice: Choice }[] {
  const found: { scene: Scene; choice: Choice }[] = []
  if (!removed.size) return found
  for (const scene of project.scenes) {
    for (const choice of scene.choices) {
      if (!removed.has(choice.id) && choice.prior?.tests.some((test) => removed.has(test.choice))) {
        found.push({ scene, choice })
      }
    }
  }
  return found
}

export function sceneDependents(project: Project, id: string) {
  const removed = new Set<string>()
  for (const scene of project.scenes) {
    for (const choice of scene.choices) {
      if (scene.id === id || choice.target === id) removed.add(choice.id)
    }
  }
  return choiceDependents(project, removed)
}
export function removeScene(project: Project, id: string) {
  if (project.scenes.length === 1 || sceneDependents(project, id).length) return project
  if (project.storylines?.length) project = detachBeatTargets(project, "choice", incomingChoices(project, id))
  if (project.facts?.length || project.worldTracks?.length) {
    const scene = project.scenes.find((s) => s.id === id)
    if (scene) {
      const ids = new Set(scene.blocks.map((b) => b.id))
      project = detachTrackBlocks(detachFactBlocks(project, ids), ids)
    }
  }
  return {
    ...withoutTarget(project, "scene", id),
    startSceneId: project.startSceneId === id ? undefined : project.startSceneId,
    characterArcs: project.characterArcs?.map((arc) =>
      arc.points.some((p) => p.sceneId === id)
        ? { ...arc, points: arc.points.map((p) => (p.sceneId === id ? { ...p, sceneId: undefined } : p)) }
        : arc,
    ),
    relationships: project.relationships?.map((link) =>
      link.turns?.some((turn) => turn.sceneId === id)
        ? {
            ...link,
            turns: link.turns.map((turn) => (turn.sceneId === id ? { ...turn, sceneId: undefined } : turn)),
          }
        : link,
    ),
    outline: project.outline ? excludeScene(project.outline, id) : undefined,
    storylines: project.storylines?.map((a) => ({
      ...a,
      beats: a.beats.map((b) => (b.sceneId === id ? unplaceBeat(b) : b)),
    })),
    scenes: project.scenes
      .filter((s) => s.id !== id)
      .map((s) => ({ ...s, choices: s.choices.filter((c) => c.target !== id) })),
  }
}
export function asCopy(project: Project, title: string) {
  // A translated copy suffix can put an otherwise valid title over the byte limit.
  if (title.startsWith(project.title + " – ") && !validTitle(title)) title = project.title
  return { ...project, id: uid(), revision: 0, updatedAt: 0, title }
}

export { legalBoundary as canSplitAfter }

// Preserve line identity, outgoing links and the existing order of every later scene.
export function splitScene(
  project: Project,
  sceneId: string,
  after: string,
  title: string,
  options?: SplitOptions,
): Project {
  if (project.scenes.length >= sceneLimit || !validTitle(title)) return project
  const idx = project.scenes.findIndex((s) => s.id === sceneId)
  const scene = project.scenes[idx]
  if (!scene) return project
  const boundary = scene.blocks.findIndex((b) => b.id === after)
  if (!legalBoundary(scene.blocks, boundary)) return project
  const productionNumber = options?.number ?? suggestNumber(project, scene)
  if (numberIssue(scene, productionNumber, reservedNumbers(project))) return project
  const cut = boundary + 1
  const tail: Scene = {
    ...makeScene(title.trim()),
    ...(productionNumber && { productionNumber }),
    ...(scene.omitted && { omitted: true }),
    ...(options?.copyCast && scene.castIds && { castIds: scene.castIds }),
    ...(options?.copyAssets && scene.assetIds && { assetIds: scene.assetIds }),
    section: scene.section,
    heading: scene.heading,
    locationId: scene.locationId,
    floorId: scene.floorId,
    storylineIds: scene.storylineIds,
    status: scene.status,
    blocks: scene.blocks.slice(cut),
    choices: scene.choices,
  }
  const head: Scene = { ...scene, blocks: scene.blocks.slice(0, cut), choices: [makeChoice(tail.id)] }
  if (scene.shots?.length && options) {
    const { first, second } = divideShots(scene.shots, options, uid)
    if (first.length) head.shots = first
    else delete head.shots
    if (second.length) tail.shots = second
  }
  const moved = new Set(tail.blocks.map((block) => block.id))
  // A plain structural split leaves production placements as authored. The
  // editor passes an inspected production plan to relocate them as well.
  const breakdown =
    options &&
    project.breakdown?.map((tag) =>
      tag.anchor.blockId && moved.has(tag.anchor.blockId)
        ? { ...tag, anchor: { ...tag.anchor, sceneId: tail.id } }
        : tag,
    )
  const followsCut = (beat: Beat) =>
    beat.sceneId === scene.id &&
    (beat.anchor ? beat.anchor.kind === "choice" || moved.has(beat.anchor.id) : options?.beats.has(beat.id))
  const storylines = project.storylines?.map((story) =>
    story.beats.some(followsCut)
      ? { ...story, beats: story.beats.map((b) => (followsCut(b) ? { ...b, sceneId: tail.id } : b)) }
      : story,
  )
  const scenes = project.scenes.slice()
  scenes.splice(idx, 1, head, tail)
  return {
    ...project,
    scenes,
    ...(breakdown && { breakdown }),
    ...(storylines && { storylines }),
    outline: project.outline ? insertAfter(project.outline, scene.id, tail.id) : undefined,
  }
}
