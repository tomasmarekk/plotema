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
export type Kind = "action" | "dialogue" | "parenthetical" | "transition"
export type Status = "draft" | "review" | "final"
export type ProductionElement = {
  id: string
  name: string
  category: string
  notes: string
  owner: string
  status: "planned" | "active" | "ready"
  entryId?: string
}
export type TagAnchor = { sceneId: string; blockId?: string; start?: number; quote?: string }
export type ProductionTag = {
  id: string
  elementId: string
  quantity: number
  notes: string
  anchor: TagAnchor
}
export interface Character {
  id: string
  name: string
  description: string
  color: string
  profile?: CharacterProfile
}
export type CharacterProfile = {
  arc?: string
  role?: string
  age?: string
  gender?: string
  aliases?: string
  occupation?: string
  goals?: string
  conflict?: string
  backstory?: string
  personality?: string
  voice?: string
  actor?: string
  pronunciation?: string
  notes?: string
  portrait?: string
  assetIds?: string[]
  fields?: { name: string; value: string }[]
}
export interface ArcPoint {
  id: string
  sceneId?: string
  title: string
  motivation: string
  action: string
  outcome: string
  value: number
  expected?: number
}
export interface CharacterArc {
  id: string
  characterId: string
  storylineId?: string
  title: string
  description: string
  low: string
  high: string
  initial: number
  points: ArcPoint[]
}
export interface KnowledgeEvent {
  id: string
  blockId?: string
  kind: "learn" | "forget" | "tell" | "knows" | "unaware"
  characterId: string
  recipientId?: string
}
export interface Fact {
  id: string
  title: string
  notes: string
  initial: string[]
  events: KnowledgeEvent[]
}
export interface TrackState {
  id: string
  label: string
  link?: { kind: "entry" | "location" | "character"; target: string }
  assetId?: string
}
export interface TrackEvent {
  id: string
  blockId?: string
  expected?: string
  next?: string
  note: string
}
export interface WorldTrack {
  id: string
  entryId: string
  title: string
  notes: string
  initial: string
  states: TrackState[]
  events: TrackEvent[]
}
export interface StoryEvent {
  id: string
  title: string
  description: string
  color: string
  status: Status
  start?: number
  duration: number
  sceneId?: string
  locationId?: string
  characterIds: string[]
  storylineIds: string[]
  branch: string
  after: { eventId: string; delay: number }[]
}
export interface Storyline {
  id: string
  title: string
  color: string
  summary: string
  status: Status
  beats: Beat[]
}
export interface Beat {
  id: string
  title: string
  description: string
  sceneId?: string
  status: Status
  anchor?: { kind: "line" | "choice"; id: string }
  payoff?: { setups: string[]; origins?: Record<string, string>; mode: "all" | "any"; required: boolean }
}
export interface Location {
  id: string
  name: string
  description: string
  mapId?: string
  assetIds?: string[]
}
export type Floor = { id: string; locationId: string; name: string; assetId?: string }
export type MapPoint = { x: number; y: number }
export type MapLink = { kind: "scene" | "character" | "entry" | "location"; target: string }
export type MapMark = {
  id: string
  locationId: string
  floorId?: string
  kind: "spot" | "path" | "zone"
  points: MapPoint[]
  label: string
  notes: string
  color: string
  link?: MapLink
}
export type RelationshipTone = "warm" | "neutral" | "tense" | "mixed"
export interface RelationshipTurn {
  id: string
  sceneId?: string
  label: string
  description: string
  tone?: RelationshipTone
}
export interface Relationship {
  tone?: RelationshipTone
  turns?: RelationshipTurn[]
  id: string
  from: string
  to: string
  label: string
  description: string
}
export interface Asset {
  id: string
  name: string
  mime: string
  bytes: number
  hash: string
  description: string
}
export type Voice = "pending" | "recorded" | "pickup"
export type LineField = Omit<WorldField, "kind"> & { kind: "text" | "number" | "switch" | "list" }
export type LineValue = string | number | boolean
export type VoiceTrack = { voice?: Voice; audioId?: string }
export type LineMeta = {
  values?: Record<string, LineValue>
  listener?: string
  direction?: string
  assignee?: string
  tags?: string
  status?: Status
  voice?: Voice
  voiceTracks?: Record<string, VoiceTrack>
  translations?: Record<string, { text: string; status: Status }>
}
export type ObjectiveTrigger = { kind: "scene" | "choice"; target: string }
export type ObjectiveOutcome = "active" | "completed" | "failed"
export interface ObjectiveStage {
  id: string
  title: string
  text: string
  notes: string
  translations?: LineMeta["translations"]
  outcome: ObjectiveOutcome
  trigger?: ObjectiveTrigger
  mode: "all" | "any"
  requires: string[]
}
export interface Objective {
  id: string
  title: string
  notes: string
  published: boolean
  translations?: LineMeta["translations"]
  characterId?: string
  locationId?: string
  storylineId?: string
  stages: ObjectiveStage[]
}
export interface JournalEntry {
  objectiveId: string
  stageId: string
  outcome: ObjectiveOutcome
  title: string
  text: string
  step: number
}
export type Timing = {
  durationMs?: number
  gapMs?: number
  audioId?: string
  offsetMs?: number
}
export interface Emphasis {
  start: number
  end: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
}
export interface Block {
  emphasis?: Emphasis[]
  cueExtension?: string
  dualWith?: string
  timing?: Timing
  pageBreakBefore?: boolean
  meta?: LineMeta
  id: string
  kind: Kind
  speaker: string
  text: string
}
export type WorldField = {
  id: string
  name: string
  kind: "text" | "paragraph" | "number" | "switch" | "list"
  options?: { id: string; name: string }[]
}
export type WorldTemplate = { id: string; name: string; color: string; fields: WorldField[] }
export type WorldKind = "scene" | "entry" | "character" | "location" | "storyline" | "variable"
export type WorldLink = { kind: WorldKind; target: string; label: string }
export type WorldEntry = {
  id: string
  templateId: string
  name: string
  description: string
  aliases: string
  tags: string
  status: Status
  values: Record<string, string | number | boolean>
  links: WorldLink[]
  assetIds: string[]
  cover?: string
}
export type World = { templates: WorldTemplate[]; entries: WorldEntry[] }
export interface Variable {
  id: string
  name: string
  description: string
  kind: "number" | "switch" | "enum"
  initial: number
  min?: number
  max?: number
  options?: string[]
}
export interface RuleTest {
  variable: string
  op: "eq" | "ne" | "gt" | "ge" | "lt" | "le"
  value: number
}
export interface RuleEffect {
  variable: string
  op: "set" | "add" | "toggle"
  value: number
}
export interface ChoiceLogic {
  mode: "all" | "any"
  tests: RuleTest[]
  effects: RuleEffect[]
}
export interface ResponseEvent {
  id: string
  key: string
  description: string
  policy: "ordered" | "rotate" | "shuffle"
  cooldownMs: number
  variants: ResponseVariant[]
}
export interface ResponseVariant {
  id: string
  lineIds: string[]
  priority: number
  once: boolean
  cooldownMs: number
  logic?: ChoiceLogic
}
export interface Choice {
  translations?: LineMeta["translations"]
  logic?: ChoiceLogic
  once?: boolean
  prior?: { mode: "all" | "any"; tests: { choice: string; taken: boolean }[] }
  id: string
  label: string
  target: string
  condition: string
  effect: string
}
export type Panel = {
  id: string
  action: string
  durationMs: number
  imageId?: string
  lineId?: string
}
export type Shot = {
  id: string
  title: string
  framing: string
  movement: string
  lens: string
  setup: string
  minutes: number
  notes: string
  castIds: string[]
  panels: Panel[]
}
export interface Scene {
  shots?: Shot[]
  productionNumber?: string
  omitted?: boolean
  pageBreakBefore?: boolean
  section?: string
  storylineIds?: string[]
  castIds?: string[]
  locationId?: string
  assetIds?: string[]
  floorId?: string
  pin?: MapPoint
  id: string
  title: string
  heading: string
  synopsis: string
  notes: string
  status: Status
  blocks: Block[]
  choices: Choice[]
}
export interface Summary {
  initialScene?: string
  paged?: boolean
  id: string
  title: string
  revision: number
  updatedAt: number
}
export const groupKinds = [
  "folder",
  "chapter",
  "act",
  "episode",
  "sequence",
  "quest",
  "conversation",
] as const
export type GroupKind = (typeof groupKinds)[number]
export interface OutlineGroup {
  type: "group"
  id: string
  title: string
  kind: GroupKind
  summary: string
  children: OutlineItem[]
}
export type OutlineItem = OutlineGroup | { type: "scene"; id: string }
export type TitlePage = {
  credit?: string
  authors?: string
  source?: string
  draftDate?: string
  contact?: string
  notes?: string
}
export interface GlossaryTerm {
  id: string
  locale: string
  source: string
  target: string
  alternatives: string[]
  notes: string
  caseSensitive: boolean
}
export type WritingKind = "phrase" | "intro" | "place" | "time" | "heading" | "parenthetical" | "transition"
export type WritingTerm = {
  id: string
  kind: WritingKind
  text: string
  shortcut?: string
  hidden?: boolean
}
export interface Project extends Summary {
  characterArcs?: CharacterArc[]
  writingTerms?: WritingTerm[]
  glossary?: GlossaryTerm[]
  elements?: ProductionElement[]
  breakdown?: ProductionTag[]
  facts?: Fact[]
  objectives?: Objective[]
  events?: StoryEvent[]
  calendarOrigin?: string
  titlePage?: TitlePage
  lineFields?: LineField[]
  world?: World
  worldTracks?: WorldTrack[]
  variables?: Variable[]
  responses?: ResponseEvent[]
  outline?: OutlineItem[]
  startSceneId?: string
  storylines?: Storyline[]
  locations?: Location[]
  floors?: Floor[]
  mapMarks?: MapMark[]
  relationships?: Relationship[]
  assets?: Asset[]
  scenes: Scene[]
  characters: Character[]
}
export interface Analysis {
  words: number
  endings: number
  reachable: number
  complete: boolean
  issues: { code: string; sceneId: string; message: string; witness?: number; choiceIds?: string[] }[]
  routes?: (null | { parent: number; choice: string })[]
}
export type Format = "json" | "csv" | "fountain" | "fdx"
export type Page =
  | "breakdown"
  | "knowledge"
  | "cards"
  | "objectives"
  | "storyTests"
  | "delivery"
  | "chronology"
  | "timing"
  | "storyboard"
  | "conversations"
  | "localization"
  | "recordings"
  | "world"
  | "variables"
  | "structure"
  | "script"
  | "map"
  | "characters"
  | "storylines"
  | "locations"
  | "assets"
  | "dialogue"
export const uid = () => crypto.randomUUID()
export const number = (i: number) => String(i + 1).padStart(2, "0")
export const sceneLabel = (scene: Pick<Scene, "productionNumber">, i: number) =>
  scene.productionNumber ? "#" + scene.productionNumber : number(i)
export const palette = ["#9ab9fc", "#f0b68a", "#84cebe", "#c5a6eb", "#dd96af", "#c3cf83"]
export const makeBlock = (kind: Kind = "action", text = "", speaker = ""): Block => ({
  id: uid(),
  kind,
  text,
  speaker,
})
export const makeChoice = (target: string, label = "", effect = "", condition = ""): Choice => ({
  id: uid(),
  target,
  label,
  condition,
  effect,
})
export const makeScene = (title: string): Scene => ({
  id: uid(),
  title,
  heading: "",
  synopsis: "",
  notes: "",
  status: "draft",
  blocks: [makeBlock()],
  choices: [],
})
export const makeProject = (title: string, scene: string): Project => ({
  id: uid(),
  title,
  revision: 0,
  updatedAt: 0,
  scenes: [makeScene(scene)],
  characters: [],
})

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
