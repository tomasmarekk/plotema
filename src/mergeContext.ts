import { writingLabels } from "./writingWords.ts"
import { markTypes as markKinds } from "./atlasModel.ts"
import { toneKeys } from "./relationshipModel.ts"
import { outcomeKeys } from "./objectiveModel.ts"
import { knowledgeLabels } from "./knowledgeModel.ts"
import { categoryLabel, statusLabels } from "./breakdownModel.ts"
import { formatStoryTime, span } from "./chronologyModel.ts"
import type { Key, Translate } from "./i18n"
import { samePanel, sameShotDetails, type MergeConflict } from "./mergeModel.ts"
import type {
  Asset,
  Beat,
  Block,
  Choice,
  Emphasis,
  KnowledgeEvent,
  MapLink,
  MapMark,
  MapPoint,
  ProductionTag,
  Project,
  ResponseVariant,
  Scene,
  Shot,
  TagAnchor,
  TrackEvent,
  TrackState,
  WritingKind,
  WorldKind,
  WorldLink,
} from "./model"
import { sceneLabel } from "./model.ts"
import { titleKeys } from "./screenplaySetup.ts"
import { groupIndex, outlineTree } from "./outline.ts"
import { choiceLabels, choiceNames, types, valueLabel, variableIndex } from "./stateModel.ts"
import { priorLabel } from "./priorChoices.ts"
import { worldKindKeys } from "./worldModel.ts"
import { lineValueLabel } from "./lineFields.ts"

export type MergeDescription = {
  title: string
  field: string
  subtitle: string
  previous?: string
  next?: string
  base: string
  local: string
  latest: string
  emphasis?: { base?: Emphasis[]; local?: Emphasis[]; latest?: Emphasis[] }
  sceneId?: string
  lineId?: string
  order?: number
  baseAsset?: Asset
  localAsset?: Asset
  latestAsset?: Asset
}

const collections: Record<string, Key> = {
  scenes: "scene",
  outline: "outline",
  children: "outline",
  blocks: "line",
  choices: "choices",
  characters: "character",
  assets: "file",
  locations: "location",
  floors: "atFloor",
  mapMarks: "atMark",
  relationships: "castRelation",
  characterArcs: "castArc",
  points: "relTurn",
  glossary: "locGlossary",
  writingTerms: "wcTitle",
  objectives: "objOne",
  stages: "objStage",
  facts: "knFact",
  knowledge: "storyEvent",
  worldTracks: "wctTrack",
  trackStates: "wctState",
  trackEvents: "wctEvent",
  responses: "rsEvent",
  variants: "rsVariant",
  elements: "beElement",
  breakdown: "bdManage",
  turns: "relTurn",
  variables: "ruleVariable",
  storylines: "arcOne",
  events: "storyEvent",
  after: "eventAfter",
  beats: "arcBeats",
  templates: "worldTemplate",
  entries: "worldEntry",
  fields: "wtFields",
  lineFields: "lfManage",
  options: "varOptions",
  links: "worldLinks",
}
const responseLabels: Record<string, Key> = {
  key: "rsEventKey",
  description: "rsPrivate",
  policy: "rsPolicy",
  cooldownMs: "rsSpacing",
  priority: "rsPriority",
  once: "rsOnce",
  lineIds: "rsSource",
  $response: "rsEvent",
}
const trackLabels: Record<string, Key> = {
  entryId: "worldEntry",
  states: "wctStates",
  events: "wctEvents",
  initial: "wctInitial",
  expected: "wctExpected",
  next: "wctNext",
  label: "wctState",
  link: "worldLinks",
  assetId: "image",
  note: "notes",
  $action: "wctEvent",
  $track: "wctTrack",
}
const mapFields: Record<string, Key> = {
  label: "atMark",
  link: "target",
  points: "position",
  $placement: "position",
}
const arcLabels: Record<string, Key> = {
  initial: "caStart",
  low: "caLow",
  high: "caHigh",
  motivation: "caWhy",
  action: "caDoes",
  outcome: "caResult",
  expected: "caExpected",
  value: "caEnd",
}
const fields: Record<string, Key> = {
  title: "title",
  titlePage: "spTitlePage",
  productionNumber: "spNumber",
  $production: "spNumber",
  $placement: "relPlacement",
  $objective: "objOne",
  $fact: "knFact",
  $action: "storyEvent",
  anchor: "bdSource",
  entryId: "beWorld",
  elementId: "beElement",
  quantity: "beQuantity",
  owner: "beOwner",
  category: "beCategory",
  blockId: "line",
  recipientId: "keRecipient",
  $requires: "objPrereqs",
  $published: "objReview",
  published: "objVisibility",
  characterId: "character",
  storylineId: "arcOne",
  payoff: "ctTitle",
  trigger: "objTrigger",
  outcome: "objOutcome",
  requires: "objPrereqs",
  tone: "relTone",
  omitted: "spOmitted",
  pageBreakBefore: "spBreak",
  cueExtension: "ceLabel",
  dualWith: "dualTitle",
  timing: "timing",
  calendarOrigin: "calendarOrigin",
  characterIds: "characters",
  start: "eventTime",
  duration: "eventDuration",
  branch: "eventBranch",
  after: "eventAfter",
  delay: "eventDelay",
  eventId: "storyEvent",
  audioId: "tmClip",
  offsetMs: "tmOffset",
  durationMs: "tmSpan",
  gapMs: "tmGap",
  name: "name",
  heading: "heading",
  section: "section",
  status: "status",
  description: "description",
  summary: "synopsis",
  synopsis: "synopsis",
  notes: "notes",
  shots: "storyboard",
  color: "color",
  kind: "type",
  shortcut: "wcShortcut",
  hidden: "wcHidden",
  startSceneId: "start",
  text: "text",
  speaker: "speakerLabel",
  meta: "production",
  voice: "voice",
  listener: "listener",
  direction: "direction",
  assignee: "assignee",
  tags: "tags",
  translations: "translation",
  label: "choiceLabel",
  target: "target",
  condition: "condition",
  effect: "effect",
  once: "hcOnce",
  prior: "hcPrior",
  logic: "mapConnections",
  mode: "ruleMatch",
  tests: "tests",
  effects: "effects",
  castIds: "sceneCast",
  storylineIds: "storylines",
  locationId: "location",
  floorId: "atFloor",
  assetId: "image",
  sceneId: "arcLinked",
  pin: "position",
  assetIds: "assets",
  mapId: "floorplan",
  cover: "image",
  portrait: "image",
  mime: "format",
  hash: "file",
  profile: "castProfile",
  arc: "castArc",
  role: "castRole",
  aliases: "castAliases",
  age: "castAge",
  gender: "castGender",
  occupation: "castOccupation",
  goals: "castGoals",
  conflict: "castConflict",
  backstory: "castBackstory",
  personality: "castPersonality",
  actor: "castActor",
  pronunciation: "castPronunciation",
  value: "castValue",
  from: "outgoing",
  to: "incoming",
  min: "varMinimum",
  max: "varMaximum",
  initial: "initialValue",
  templateId: "worldTemplate",
  values: "wtFields",
  world: "world",
  $order: "position",
  $parent: "parentGroup",
  $scene: "scene",
  $logic: "varUsage",
  $references: "usage",
  $file: "file",
  $values: "wtFields",
  $pins: "floorplan",
}
const targets: Record<string, string> = {
  entryId: "entries",
  elementId: "elements",
  $objective: "objectives",
  $fact: "facts",
  $track: "worldTracks",
  $response: "responses",
  recipientId: "characters",
  characterId: "characters",
  storylineId: "storylines",
  requires: "stages",
  audioId: "assets",
  eventId: "events",
  characterIds: "characters",
  speaker: "characters",
  listener: "characters",
  from: "characters",
  to: "characters",
  castIds: "characters",
  target: "scenes",
  startSceneId: "scenes",
  sceneId: "scenes",
  $scene: "scenes",
  $parent: "outline",
  locationId: "locations",
  floorId: "floors",
  assetId: "assets",
  storylineIds: "storylines",
  assetIds: "assets",
  mapId: "assets",
  portrait: "assets",
  cover: "assets",
  templateId: "templates",
}
const kinds: Record<WorldKind, string> = {
  character: "characters",
  scene: "scenes",
  storyline: "storylines",
  variable: "variables",
  location: "locations",
  entry: "entries",
}
// A scene header precedes its paragraphs and choices. Both lists together
// contain at most 100,000 rows, so a deleted line retains its original slot.
const sceneStride = 200_010
const choiceOffset = 100_003
const enumKeys: Record<string, Key> = {
  draft: "draft",
  review: "review",
  final: "final",
  pending: "pending",
  recorded: "recorded",
  pickup: "pickup",
  action: "action",
  dialogue: "dialogue",
  parenthetical: "parenthetical",
  transition: "transition",
  all: "allTests",
  any: "anyTests",
  ...types,
  text: "text",
  paragraph: "wtParagraph",
  list: "varEnum",
  folder: "folder",
  chapter: "chapter",
  act: "act",
  episode: "episode",
  sequence: "sequence",
  quest: "quest",
  conversation: "conversation",
}
const text = (value: unknown) => (typeof value === "string" ? value : "")
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ")
const clip = (value: string, limit = 180) => {
  const part = value.slice(0, limit).replace(/\s+/gu, " ").trim()
  return value.length <= limit ? part : part.replace(/[\uD800-\uDBFF]$/u, "") + "…"
}
const byId = <T extends { id: string }>(values: T[] = []) => new Map(values.map((value) => [value.id, value]))
const point = (x: number, y: number) =>
  [x, y].map((n) => Math.round(n * 1_000_000) / 10_000 + "%").join(" × ")
const planKey = (locationId: string, floorId?: string) =>
  floorId ? "floors:" + floorId : "locations:" + locationId
const coordinates = (points: MapPoint[]) => points.map(({ x, y }) => point(x, y)).join(" → ")
const fingerprint = (hash: string) => (hash.length > 20 ? hash.slice(0, 12) + "…" + hash.slice(-6) : hash)
type Position = { scene: Scene; index: number }
type Path = ReturnType<typeof classify>

// IDs and user-defined field names can themselves be words such as "status" or "choices".
// Interpret a path by its structure, never by scanning all of its segments.
function classify(raw: string[]) {
  let path = raw[0] === "world" && raw.length > 1 ? raw.slice(1) : raw
  // The result comparison walks the nested outline. Rust paths already start with the owning group.
  while (path[0] === "outline" && path[2] === "children" && path[3] && path[3] !== "$order")
    path = ["outline", ...path.slice(3)]
  const [area, id, sub, item, inner, detail] = path
  const key = path.at(-1) ?? ""
  let collection = area
  let depth = 2
  if (
    (area === "scenes" && (sub === "blocks" || sub === "choices")) ||
    (area === "storylines" && sub === "beats") ||
    (area === "relationships" && sub === "turns") ||
    (area === "characterArcs" && sub === "points") ||
    (area === "objectives" && sub === "stages") ||
    (area === "facts" && sub === "events") ||
    (area === "worldTracks" && (sub === "states" || sub === "events")) ||
    (area === "responses" && sub === "variants") ||
    (area === "events" && sub === "after") ||
    (area === "entries" && sub === "links") ||
    (area === "templates" && sub === "fields") ||
    (area === "lineFields" && sub === "options") ||
    (area === "outline" && sub === "children")
  ) {
    // Chronology, knowledge, and continuity events have separate ID namespaces.
    if (area === "worldTracks") collection = sub === "states" ? "trackStates" : "trackEvents"
    else collection = area === "facts" ? "knowledge" : sub
    depth = 4
    if (area === "templates" && inner === "options") {
      collection = inner
      depth = 6
    }
  }
  const whole = key !== "$order" && key !== "$placement" && path.length === depth
  const list = path.at(-2)
  if (
    key === "$order" &&
    (list === "characterIds" || list === "assetIds" || list === "castIds" || list === "storylineIds")
  )
    collection = targets[list]
  return { path, area, id, sub, item, inner, detail, key, collection, whole }
}

function version(project: Project, t: Translate) {
  const cast = byId(project.characters),
    assets = byId(project.assets),
    locations = byId(project.locations),
    floors = byId(project.floors),
    marks = byId(project.mapMarks)
  const events = byId(project.events)
  const glossary = byId(project.glossary)
  const writingTerms = byId(project.writingTerms)
  const facts = byId(project.facts)
  const tracks = byId(project.worldTracks)
  const trackStates = new Map<string, { state: TrackState; owner: string }>()
  const trackEvents = new Map<string, { event: TrackEvent; owner: string }>()
  for (const track of tracks.values()) {
    for (const state of track.states) trackStates.set(state.id, { state, owner: track.id })
    for (const event of track.events) trackEvents.set(event.id, { event, owner: track.id })
  }
  const responses = byId(project.responses)
  const variants = new Map<string, { variant: ResponseVariant; owner: string; index: number }>()
  for (const event of responses.values())
    event.variants.forEach((variant, index) => variants.set(variant.id, { variant, owner: event.id, index }))
  const elements = byId(project.elements)
  const tags = byId(project.breakdown)
  const knowledge = new Map<string, { event: KnowledgeEvent; owner: string }>()
  for (const fact of facts.values())
    for (const event of fact.events) knowledge.set(event.id, { event, owner: fact.id })
  const objectives = byId(project.objectives)
  const stages = byId(project.objectives?.flatMap((goal) => goal.stages))
  const arcs = byId(project.storylines),
    journeys = byId(project.characterArcs),
    relations = byId(project.relationships),
    variables = variableIndex(project.variables)
  const entries = byId(project.world?.entries),
    templates = byId(project.world?.templates)
  const production = byId(project.lineFields)
  function cell(id: string, raw: unknown) {
    const field = production.get(id)
    if (!field || (typeof raw !== "string" && typeof raw !== "boolean" && typeof raw !== "number")) return ""
    return lineValueLabel(field, raw, t) || t("lfEmptyText")
  }
  const scenes = new Map<string, { scene: Scene; index: number }>()
  const blocks = new Map<string, Position>(),
    choices = new Map<string, Position>()
  const groups = new Map<string, ReturnType<typeof groupIndex>[number]>()
  const sections = new Map<string, string>()
  const beats = new Map<string, { storyId: string; story: string; title: string }>()
  const links = new Map<string, string>()
  for (const arc of arcs.values())
    for (const beat of arc.beats) beats.set(beat.id, { storyId: arc.id, story: arc.title, title: beat.title })
  for (const entry of entries.values())
    for (const link of entry.links) links.set(entry.id + ":" + link.kind + ":" + link.target, link.label)
  for (const entry of groupIndex(outlineTree(project))) {
    groups.set(entry.group.id, entry)
    const section = clip(entry.path.join(" › "))
    for (const child of entry.group.children) if (child.type === "scene") sections.set(child.id, section)
  }
  project.scenes.forEach((scene, index) => {
    scenes.set(scene.id, { scene, index })
    scene.blocks.forEach((b, index) => blocks.set(b.id, { scene, index }))
    scene.choices.forEach((c, index) => choices.set(c.id, { scene, index }))
  })
  const character = (id: string) => cast.get(id)?.name
  function sceneTitle(id: string) {
    const found = scenes.get(id)
    return found && join(sceneLabel(found.scene, found.index), found.scene.title)
  }
  function blockCaption(b: Block) {
    return join(character(b.speaker) || t(b.kind), clip(b.text))
  }
  function responseLine(id: string) {
    return blocks.has(id) ? anchor(id) : join(t("rsGone"), id)
  }
  function logicCaption(logic: ResponseVariant["logic"]) {
    if (!logic) return t("none")
    const { condition, effect } = choiceLabels({ logic, condition: "", effect: "" }, variables, t)
    return join(
      t(logic.mode === "any" ? "anyTests" : "allTests"),
      condition,
      effect ? join(t("effect"), effect) : "",
    )
  }
  function variantCaption(id: string) {
    const row = variants.get(id)
    if (!row) return
    return join(t("rsVariant") + " " + (row.index + 1), clip(responseLine(row.variant.lineIds[0]), 100))
  }
  function variantRules(id: string) {
    const row = variants.get(id)!
    return join(responses.get(row.owner)?.key, variantCaption(id), logicCaption(row.variant.logic))
  }
  function anchor(blockId?: string) {
    if (!blockId) return t("keUnplaced")
    const pos = blocks.get(blockId)
    if (!pos) return t("wtUnset")
    return join(
      sceneTitle(pos.scene.id),
      t("line") + " " + (pos.index + 1),
      blockCaption(pos.scene.blocks[pos.index]),
    )
  }
  function passage({ blockId, sceneId, quote, start }: TagAnchor) {
    const original = sceneTitle(sceneId)
    if (!blockId) return join(original ?? t("bdMissing"), t("bdScene"))
    const pos = blocks.get(blockId)
    const location = pos && sceneTitle(pos.scene.id)
    // A moved block may still be tagged with its former scene. Retain the
    // historical quote and distinguish repeated matches within one line.
    return join(
      pos && pos.scene.id !== sceneId
        ? (original ?? t("bdMissing")) + " → " + location
        : (location ?? original),
      pos ? t("line") + " " + (pos.index + 1) : t("bdMissing"),
      start !== undefined ? t("position") + " " + (start + 1) : "",
      quote,
    )
  }
  function tagCaption(tag: ProductionTag) {
    return join(reference("elements", tag.elementId), "×" + tag.quantity, clip(passage(tag.anchor)))
  }
  function action(event: Pick<KnowledgeEvent, "kind" | "characterId" | "recipientId">) {
    const actor = character(event.characterId) || t("wtUnset")
    const receiver = event.kind === "tell" && (character(event.recipientId ?? "") || t("wtUnset"))
    return join(t(knowledgeLabels[event.kind]), receiver ? actor + " → " + receiver : actor)
  }
  function eventCaption(event: KnowledgeEvent) {
    return join(action(event), anchor(event.blockId))
  }
  function trackAction(event: Pick<TrackEvent, "expected" | "next">) {
    const state = (id: string) => trackStates.get(id)?.state.label ?? t("wtUnset")
    return join(
      event.expected && t("wctExpected") + " " + state(event.expected),
      event.next && t("wctNext") + " " + state(event.next),
    )
  }
  function trackCaption(event: TrackEvent) {
    return join(trackAction(event), anchor(event.blockId))
  }
  let names: Map<string, string> | undefined
  function prompts() {
    return (names ??= choiceNames(project, t))
  }
  function choiceCaption(c: Choice, logic = false) {
    const target = sceneTitle(c.target) ?? t("end")
    const first = (clip(c.label) || t("continue")) + " → " + target
    if (!logic) return first
    const { condition, effect } = choiceLabels(c, variables, t, c.prior ? prompts() : undefined)
    return join(first, condition, effect)
  }
  function relationName(id: string) {
    const r = relations.get(id)
    return r && [character(r.from), r.label, character(r.to)].filter(Boolean).join(" → ")
  }
  function entryField(id: string, key: string) {
    const owner = entries.get(id)
    return owner && templates.get(owner.templateId)?.fields.find((f) => f.id === key)
  }
  function customValue(id: string, key: string, raw: unknown) {
    const definition = entryField(id, key)
    if (definition?.kind === "list")
      return definition.options?.find((o) => o.id === raw)?.name ?? t("wtUnset")
    if (typeof raw === "boolean") return t(raw ? "onValue" : "offValue")
    return raw == null ? "" : String(raw)
  }
  function linkName(kind: WorldKind, target: string, label?: string) {
    const name = reference(kinds[kind], target)
    return join(label, t(worldKindKeys[kind]), name)
  }
  function reference(area: string, id: string, p?: Path): string | undefined {
    if (!id) return undefined
    switch (area) {
      case "scenes":
        return sceneTitle(id.replace(/^scene:/, ""))
      case "outline":
      case "children": {
        if (id.startsWith("scene:")) return sceneTitle(id.slice(6))
        return groups.get(id.replace(/^group:/, ""))?.group.title ?? sceneTitle(id)
      }
      case "blocks": {
        const pos = blocks.get(id)
        return pos && blockCaption(pos.scene.blocks[pos.index])
      }
      case "choices": {
        const pos = choices.get(id)
        return pos && choiceCaption(pos.scene.choices[pos.index])
      }
      case "after":
      case "events":
        return events.get(id)?.title
      case "writingTerms": {
        const word = writingTerms.get(id)
        return word && join(word.text, t(writingLabels[word.kind]))
      }
      case "glossary": {
        const term = glossary.get(id)
        return term && join(term.source, term.locale)
      }
      case "facts":
        return facts.get(id)?.title
      case "worldTracks":
        return tracks.get(id)?.title
      case "trackStates":
        return trackStates.get(id)?.state.label
      case "trackEvents": {
        const row = trackEvents.get(id)
        return row && trackCaption(row.event)
      }
      case "responses":
        return responses.get(id)?.key
      case "variants":
        return variantCaption(id)
      case "elements": {
        const element = elements.get(id)
        return element && join(element.name, categoryLabel(element.category, t))
      }
      case "breakdown": {
        const tag = tags.get(id)
        return tag && tagCaption(tag)
      }
      case "knowledge": {
        const row = knowledge.get(id)
        return row && eventCaption(row.event)
      }
      case "characters":
        return character(id)
      case "locations":
        return locations.get(id)?.name
      case "floors":
        return floors.get(id)?.name
      case "mapMarks":
        return marks.get(id)?.label
      case "assets":
        return assets.get(id)?.name
      case "characterArcs": {
        const a = journeys.get(id)
        return a && join(character(a.characterId), a.title)
      }
      case "points":
        return journeys.get(p?.id ?? "")?.points.find((v) => v.id === id)?.title
      case "storylines":
        return arcs.get(id)?.title
      case "objectives":
        return objectives.get(id)?.title
      case "stages":
        return stages.get(id)?.title
      case "beats": {
        const beat = beats.get(id)
        return beat && (beat.storyId === p?.id ? beat.title : join(beat.story, beat.title))
      }
      case "turns":
        return relations.get(p?.id ?? "")?.turns?.find((turn) => turn.id === id)?.label
      case "relationships":
        return relationName(id)
      case "variables":
        return variables.get(id)?.name
      case "templates":
        return templates.get(id)?.name
      case "entries":
        return entries.get(id)?.name
      case "fields":
        return templates.get(p?.id ?? "")?.fields.find((f) => f.id === id)?.name
      case "lineFields":
        return production.get(id)?.name
      case "options":
        if (p?.area === "lineFields") return production.get(p.id)?.options?.find((o) => o.id === id)?.name
        return templates
          .get(p?.id ?? "")
          ?.fields.find((f) => f.id === p?.item)
          ?.options?.find((o) => o.id === id)?.name
      case "links": {
        const [kind, target] = id.split(":")
        if (!Object.hasOwn(kinds, kind)) return
        return linkName(kind as WorldKind, target, links.get(p?.id + ":" + id))
      }
    }
  }

  // Build incoming references lazily. Most merges only change text. A deletion
  // review can request the same target many times, so cap stored excerpts too.
  let incoming: Map<string, { rows: string[]; count: number }> | undefined
  function usage(area: string, id: string) {
    if (!incoming) {
      const index = new Map<string, { rows: string[]; count: number }>()
      function add(target: string, key: string | undefined, caption: () => string) {
        if (!key) return
        const entry = index.get(target + ":" + key) ?? { rows: [], count: 0 }
        if (entry.count++ < 8) entry.rows.push(clip(caption(), 240))
        index.set(target + ":" + key, entry)
      }
      const media = (ids: string[] | undefined, label: string) =>
        ids?.forEach((key) => add("assets", key, () => label))
      for (const { group } of groups.values())
        for (const child of group.children) {
          add("outline", group.id, () => reference("outline", child.type + ":" + child.id) ?? "")
        }
      for (const e of elements.values())
        add("entries", e.entryId, () => join(t("beElement"), reference("elements", e.id)))
      for (const tag of tags.values())
        add("elements", tag.elementId, () => join("×" + tag.quantity, clip(passage(tag.anchor)), tag.notes))
      for (const track of tracks.values()) {
        const owner = join(t("wctTrack"), track.title)
        add("entries", track.entryId, () => owner)
        add("trackStates", track.initial, () => join(owner, t("wctInitial")))
        for (const state of track.states) {
          const caption = () => join(owner, state.label)
          add("worldTracks", track.id, () => state.label)
          if (state.link) add(kinds[state.link.kind], state.link.target, caption)
          add("assets", state.assetId, caption)
        }
        for (const event of track.events) {
          const caption = () => join(owner, trackCaption(event))
          add("worldTracks", track.id, () => trackCaption(event))
          add("blocks", event.blockId, caption)
          add("trackStates", event.expected, caption)
          if (event.next !== event.expected) add("trackStates", event.next, caption)
        }
      }
      for (const fact of facts.values()) {
        for (const holder of fact.initial)
          add("characters", holder, () => join(t("knFact"), fact.title, t("knAtStart")))
        for (const event of fact.events) {
          const caption = () => join(fact.title, eventCaption(event))
          add("facts", fact.id, () => eventCaption(event))
          add("blocks", event.blockId, caption)
          add("characters", event.characterId, caption)
          add("characters", event.recipientId, caption)
        }
      }
      for (const scene of project.scenes) {
        const name = sceneTitle(scene.id)!
        media(scene.assetIds, name)
        const placed = () =>
          join(
            name,
            scene.floorId && floors.get(scene.floorId)?.name,
            scene.pin && point(scene.pin.x, scene.pin.y),
          )
        add("locations", scene.locationId, placed)
        add("floors", scene.floorId, placed)
        scene.castIds?.forEach((c) => add("characters", c, () => join(name, t("sceneCast"))))
        scene.shots?.forEach((shot, i) => {
          const label = () => join(name, t("seShot") + " " + (i + 1), shot.title)
          for (const id of shot.castIds) add("characters", id, label)
          shot.panels.forEach((panel, j) => {
            const caption = () => join(label(), t("sePanel") + " " + (j + 1), panel.action)
            add("assets", panel.imageId, caption)
            if (panel.lineId && blocks.get(panel.lineId)?.scene === scene)
              add("blocks", panel.lineId, caption)
          })
        })
        scene.storylineIds?.forEach((a) => add("storylines", a, () => name))
        for (const b of scene.blocks) {
          add("assets", b.timing?.audioId, () => join(name, t("tmClip"), b.text))
          add("characters", b.speaker, () => join(name, t("speakerLabel"), b.text))
          add("characters", b.meta?.listener, () => join(name, t("listener"), b.text))
        }
        for (const c of scene.choices) {
          add("scenes", c.target, () => join(name, choiceCaption(c)))
          for (const test of c.prior?.tests ?? [])
            add("choices", test.choice, () =>
              join(prompts().get(c.id), t(test.taken ? "hcTaken" : "hcUntaken")),
            )
          if (c.logic)
            for (const v of new Set([...c.logic.tests, ...c.logic.effects].map((r) => r.variable))) {
              add("variables", v, () => join(name, choiceCaption(c, true)))
            }
        }
      }
      for (const { variant } of variants.values()) {
        const caption = () => variantRules(variant.id)
        const logic = variant.logic
        if (logic)
          for (const variable of new Set([...logic.tests, ...logic.effects].map((rule) => rule.variable)))
            add("variables", variable, caption)
      }
      for (const e of events.values()) {
        const event = () => join(t("chronology"), e.title)
        add("scenes", e.sceneId, event)
        add("locations", e.locationId, event)
        e.characterIds.forEach((c) => add("characters", c, event))
        e.storylineIds.forEach((a) => add("storylines", a, event))
        e.after.forEach((a) => add("events", a.eventId, event))
      }
      for (const goal of objectives.values()) {
        const title = () => join(t("objOne"), goal.title)
        add("characters", goal.characterId, title)
        add("locations", goal.locationId, title)
        add("storylines", goal.storylineId, title)
        for (const stage of goal.stages) {
          const caption = () => join(goal.title, stage.title, clip(stage.text, 100))
          add("objectives", goal.id, caption)
          if (stage.trigger)
            add(stage.trigger.kind === "scene" ? "scenes" : "choices", stage.trigger.target, caption)
          for (const prerequisite of stage.requires) add("stages", prerequisite, caption)
        }
      }
      add("scenes", project.startSceneId, () => t("start"))
      for (const a of journeys.values()) {
        add("characters", a.characterId, () => a.title)
        add("storylines", a.storylineId, () => a.title)
        for (const p of a.points) add("scenes", p.sceneId, () => join(a.title, p.title))
      }
      for (const r of relations.values()) {
        add("characters", r.from, () => relationName(r.id)!)
        add("characters", r.to, () => relationName(r.id)!)
      }
      for (const c of cast.values()) {
        media(c.profile?.assetIds, c.name)
        add("assets", c.profile?.portrait, () => join(c.name, t("image")))
      }
      for (const l of locations.values()) {
        media(l.assetIds, l.name)
        add("assets", l.mapId, () => join(l.name, t("floorplan")))
      }
      for (const floor of floors.values()) {
        add("locations", floor.locationId, () => join(t("atFloor"), floor.name))
        add("assets", floor.assetId, () => join(locations.get(floor.locationId)?.name, floor.name))
      }
      for (const mark of marks.values()) {
        const caption = () =>
          join(
            t(markKinds[mark.kind]),
            mark.label,
            locations.get(mark.locationId)?.name,
            mark.floorId && floors.get(mark.floorId)?.name,
          )
        add("locations", mark.locationId, caption)
        add("floors", mark.floorId, caption)
        if (mark.link) add(kinds[mark.link.kind], mark.link.target, caption)
      }
      for (const a of arcs.values())
        for (const b of a.beats) {
          add("scenes", b.sceneId, () => join(a.title, b.title))
          if (b.anchor)
            add(b.anchor.kind === "line" ? "blocks" : "choices", b.anchor.id, () => join(a.title, b.title))
        }
      for (const e of entries.values()) {
        media(e.assetIds, e.name)
        add("assets", e.cover, () => join(e.name, t("image")))
        add("templates", e.templateId, () => e.name)
        for (const l of e.links) add(kinds[l.kind], l.target, () => join(e.name, l.label))
      }
      incoming = index
    }
    const result = incoming.get(area + ":" + id)
    return (
      result &&
      [...result.rows, result.count > result.rows.length ? "… +" + (result.count - result.rows.length) : ""]
        .filter(Boolean)
        .join("\n")
    )
  }
  return {
    project,
    cast,
    assets,
    variables,
    locations,
    floors,
    marks,
    entries,
    objectives,
    stages,
    facts,
    tracks,
    trackEvents,
    trackStates,
    trackAction,
    trackCaption,
    elements,
    tags,
    passage,
    knowledge,
    variants,
    variantRules,
    responseLine,
    logicCaption,
    anchor,
    action,
    eventCaption,
    scenes,
    groups,
    sections,
    blocks,
    choices,
    prompts,
    blockCaption,
    choiceCaption,
    reference,
    entryField,
    customValue,
    production,
    cell,
    linkName,
    usage,
  }
}
type Version = ReturnType<typeof version>

// Show changed references first, even when the affected scene or entry would
// otherwise fall outside the excerpt. Build each index at most once.
function relatedRows(versions: Version[], t: Translate) {
  type Rows = Map<string, Map<string, string>>
  const cache = new Map<string, Map<Version, Rows>>()
  function index(v: Version, key: string) {
    const groups: Rows = new Map()
    function add(owner: string, id: string, value: string) {
      const rows = groups.get(owner) ?? new Map()
      rows.set(id, value)
      groups.set(owner, rows)
    }
    if (key === "$published") {
      for (const goal of v.objectives.values()) {
        add(goal.id, goal.id, goal.title)
        for (const [locale, entry] of Object.entries(goal.translations ?? {}))
          add(goal.id, goal.id + ":" + locale.toLowerCase(), join(locale, entry.text))
        for (const stage of goal.stages) {
          add(goal.id, stage.id, join(stage.title, stage.text))
          for (const [locale, entry] of Object.entries(stage.translations ?? {}))
            add(goal.id, stage.id + ":" + locale.toLowerCase(), join(stage.title, locale, entry.text))
        }
      }
    } else if (key === "$pins" || key === "$file") {
      function placement(locationId: string, floorId: string | undefined, row: string, value: string) {
        if (key === "$pins") return add(planKey(locationId, floorId), row, value)
        const floor = floorId ? v.floors.get(floorId) : undefined
        const location = v.locations.get(locationId)
        const image = floor ? floor.assetId : location?.mapId
        if (image) add(image, row, join(location?.name, floor?.name, value))
      }
      for (const { scene } of v.scenes.values())
        if (scene.locationId) {
          const pin = scene.pin
          placement(
            scene.locationId,
            scene.floorId,
            "scene:" + scene.id,
            join(v.reference("scenes", scene.id), pin ? point(pin.x, pin.y) : t("wtUnset")),
          )
        }
      for (const mark of v.marks.values())
        placement(
          mark.locationId,
          mark.floorId,
          "mark:" + mark.id,
          join(t(markKinds[mark.kind]), mark.label, coordinates(mark.points)),
        )
    } else if (key === "responses") {
      for (const { variant, owner } of v.variants.values()) {
        add(
          owner,
          variant.id,
          join(
            t("rsPriority") + " " + variant.priority,
            variant.once ? t("rsOnce") : "",
            t("rsCooldown") + " " + variant.cooldownMs / 1000,
            v.variantRules(variant.id),
            ...variant.lineIds.slice(1).map(v.responseLine),
          ),
        )
      }
    } else if (key === "$logic") {
      for (const { scene } of v.scenes.values())
        for (const choice of scene.choices) {
          if (!choice.logic) continue
          const caption = join(v.reference("scenes", scene.id), v.choiceCaption(choice, true))
          for (const clause of [...choice.logic.tests, ...choice.logic.effects])
            add(clause.variable, choice.id, caption)
        }
      for (const { variant } of v.variants.values()) {
        if (!variant.logic) continue
        const caption = v.variantRules(variant.id)
        for (const rule of [...variant.logic.tests, ...variant.logic.effects])
          add(rule.variable, "variant:" + variant.id, caption)
      }
    } else if (key === "lineFields") {
      for (const { scene } of v.scenes.values())
        for (const b of scene.blocks)
          for (const [field, raw] of Object.entries(b.meta?.values ?? {}))
            add(field, b.id, join(v.reference("scenes", scene.id), clip(b.text, 120), v.cell(field, raw)))
    } else if (key === "scenes") {
      // The comparison stores lines separately from the scene record.
      for (const { scene } of v.scenes.values()) {
        for (const line of scene.blocks) add(scene.id, line.id, v.blockCaption(line))
        for (const choice of scene.choices) add(scene.id, choice.id, v.choiceCaption(choice, true))
      }
    } else {
      for (const e of v.entries.values()) {
        const values = Object.entries(e.values).map(([field, raw]) =>
          join(v.entryField(e.id, field)?.name, v.customValue(e.id, field, raw)),
        )
        add(e.templateId, e.id, join(e.name, values.join(", ")))
      }
    }
    return groups
  }
  return (key: string, id: string, v: Version) => {
    if (!cache.has(key)) cache.set(key, new Map(versions.map((side) => [side, index(side, key)])))
    const maps = cache.get(key)!
    const rows = maps.get(v)?.get(id)
    if (!rows) return ""
    const changed: string[] = [],
      rest: string[] = []
    for (const [owner, value] of rows) {
      // When one author removes a whole event, compare surviving responses
      // to their original versions so newly edited rows stay visible first.
      const different = versions.some((side) => {
        const other = maps.get(side)?.get(id)
        if (key === "responses" && !other) return false
        return other?.get(owner) !== value
      })
      const list = different ? changed : rest
      if (list.length < 12) list.push(clip(value, 480))
    }
    const summary = [...changed, ...rest].slice(0, 12)
    if (summary.length < rows.size) summary.push("… +" + (rows.size - summary.length))
    return summary.join("\n")
  }
}

function idIsPayoff(p: Path) {
  return p.path.length === 2 && p.area === "storylines" && p.id === "$payoffs"
}

function label(p: Path, t: Translate, v: Version): string {
  const { area, key, whole, sub, item, inner, detail, path, collection } = p
  if (area === "characterArcs" && Object.hasOwn(arcLabels, key)) return t(arcLabels[key])
  if (area === "writingTerms" && key === "text") return t("wcText")
  if (area === "glossary") {
    if (key === "source") return t("locTerm")
    if (key === "target") return t("locTarget")
    if (key === "locale") return t("locLanguage")
    if (key === "alternatives") return t("locForms")
    if (key === "caseSensitive") return t("locSensitive")
    if (key === "notes") return t("locNotes")
  }
  if (area === "elements" && sub === "notes") return t("beDetails")
  if (area === "breakdown" && sub === "notes") return t("beTagNotes")
  if (area === "facts") {
    if (key === "$order") return join(t(sub === "events" ? "knEvents" : "knFacts"), t("position"))
    if (sub === "initial") return t("knAtStart")
    if (sub === "events" && !item) return t("knEvents")
  }
  if (area === "worldTracks" && !whole && Object.hasOwn(trackLabels, key)) return t(trackLabels[key])
  if (area === "mapMarks" && !whole && Object.hasOwn(mapFields, key)) return t(mapFields[key])
  if (area === "storylines" && sub === "beats" && inner === "$placement") return t("baAt")
  if (area === "scenes" && sub === "$placement") return t("position")
  if (
    area === "storylines" &&
    (idIsPayoff(p) || (sub === "beats" && (inner === "payoff" || item === "$payoffs")))
  )
    return t("ctTitle")
  if (area === "titlePage" && Object.hasOwn(titleKeys, key))
    return t(titleKeys[key as keyof typeof titleKeys])
  if (key === "$order") return join(t(collections[collection] ?? "outline"), t("position"))
  if (whole) return t(collections[collection] ?? "changes")
  if (area === "responses" && Object.hasOwn(responseLabels, key))
    return t(key === "cooldownMs" && sub === "variants" ? "rsCooldown" : responseLabels[key])
  if (area === "objectives") {
    const stage = sub === "stages"
    const locale = sub === "translations" ? item : stage && inner === "translations" ? detail : ""
    if (locale)
      return join(t("objTranslation"), locale, path.length > (stage ? 6 : 4) ? t(fields[key] ?? "text") : "")
    if (key === "title") return t(stage ? "objStageTitle" : "objTitle")
    if (key === "text") return t("objLog")
    if (key === "notes") return t("objNote")
    if (key === "mode") return t("objPrereqs")
  }
  if (area === "entries" && sub === "values" && item) return v.entryField(p.id, item)?.name ?? t("wtField")
  if (area === "entries" && sub === "links" && key === "label") return t("worldRelation")
  if (area === "relationships" && sub === "turns" && key === "label") return t("relTurn")
  if (area === "relationships" && key === "label") return t("castRelation")
  if (area === "characters" && sub === "profile") {
    if (key === "voice") return t("castVoiceDirection")
    if (key === "notes") return t("castPrivateNotes")
    if (key === "fields") return t("castFields")
  }
  if (area === "scenes" && sub === "choices" && inner === "translations" && detail)
    return join(t("translation"), detail, path.length > 6 ? t(fields[key] ?? "text") : "")
  if (area === "scenes" && sub === "blocks") {
    if (inner === "pageBreakBefore") return t("spManual")
    if (inner === "meta" && detail === "values" && path[6])
      return v.production.get(path[6])?.name ?? t("lfField")
    if (inner === "meta" && detail === "translations" && path[6])
      return join(t("translation"), path[6], path.length > 7 ? t(fields[key] ?? "text") : "")
    if (key === "kind") return t("block")
  }
  if (key === "logic") return join(t("tests"), t("effects"))
  if (key === "x" || key === "y") return join(t("position"), key.toUpperCase())
  if (key === "bytes") return "B"
  return t(
    Object.hasOwn(fields, key) ? fields[key] : Object.hasOwn(collections, key) ? collections[key] : "changes",
  )
}

function context(p: Path, v: Version, t: Translate): Omit<MergeDescription, "base" | "local" | "latest"> {
  const { area, id, sub, item, inner, key, collection, whole } = p
  const base = { field: label(p, t, v), title: t("script"), subtitle: "", order: Number.MAX_SAFE_INTEGER }
  if (idIsPayoff(p)) return { ...base, title: t("storylines"), subtitle: v.project.title }
  if (area === "titlePage") return { ...base, title: t("spTitlePage"), subtitle: v.project.title, order: -1 }
  if (area === "scenes") {
    const isChoice = sub === "choices"
    const pos = isChoice ? v.choices.get(item) : sub === "blocks" ? v.blocks.get(item) : undefined
    const location = v.scenes.get(pos?.scene.id ?? id)
    if (!location) return { ...base, title: t("scenes"), order: -1 }
    const { scene, index } = location
    const section = v.sections.get(scene.id) ?? scene.section
    const current = {
      ...base,
      title: v.reference("scenes", scene.id)!,
      subtitle: section ?? "",
      sceneId: scene.id,
      order: index * sceneStride,
    }
    if (!pos) {
      if (key === "$order" && isChoice) current.order += choiceOffset - 1
      return current
    }
    const i = pos.index
    const block = scene.blocks[i],
      choice = scene.choices[i]
    const speaker = !isChoice && (v.cast.get(block.speaker)?.name || t(block.kind))
    const excerpt = isChoice
      ? key === "label"
        ? (v.reference("scenes", choice.target) ?? t("end"))
        : v.choiceCaption(choice)
      : inner === "text"
        ? ""
        : block.text
    const neighbour = (index: number) => {
      if (isChoice && index >= 0) return scene.choices[index] && v.choiceCaption(scene.choices[index])
      const row = isChoice ? scene.blocks.at(-1) : scene.blocks[index]
      return row && v.blockCaption(row)
    }
    return {
      ...current,
      lineId: item,
      order: current.order + (isChoice ? choiceOffset : 1) + i,
      subtitle: join(
        section,
        t(isChoice ? "choices" : "line") + " " + (i + 1),
        speaker || "",
        clip(excerpt, 100),
      ),
      previous: neighbour(i - 1),
      next: neighbour(i + 1),
    }
  }
  if (area === "outline") {
    const scene = v.scenes.get(id)
    if (scene && !v.groups.has(id))
      return {
        ...base,
        title: v.reference("scenes", id)!,
        subtitle: t("outline"),
        sceneId: id,
        order: scene.index * sceneStride,
      }
    const entry = v.groups.get(id)
    return entry
      ? {
          ...base,
          title: entry.group.title,
          subtitle: join(entry.path.slice(0, -1).join(" › "), t(entry.group.kind)),
          order: entry.start * sceneStride - 0.5,
        }
      : { ...base, title: t("outline"), order: -1 }
  }
  if (p.path.length === 1) return { ...base, title: v.project.title, subtitle: t("script"), order: -2 }
  if (area === "floors" || area === "mapMarks") {
    const mark = area === "mapMarks" ? v.marks.get(id) : undefined
    const owner = mark?.locationId ?? v.floors.get(id)?.locationId
    return {
      ...base,
      title: v.reference(area, id) ?? t(collections[area]),
      subtitle: join(
        mark ? t(markKinds[mark.kind]) : t(collections[area]),
        owner && v.locations.get(owner)?.name,
        mark && (mark.floorId ? v.floors.get(mark.floorId)?.name : t("atMain")),
      ),
    }
  }
  if (area === "elements" || area === "breakdown") {
    const tag = area === "breakdown" ? v.tags.get(id) : undefined
    const element = v.elements.get(tag?.elementId ?? id)
    const current = {
      ...base,
      title: element?.name ?? t(area === "elements" ? "bdShelf" : "bdUses"),
      subtitle: join(
        t("breakdown"),
        element && categoryLabel(element.category, t),
        tag && clip(v.passage(tag.anchor)),
      ),
    }
    if (!tag) return current
    const { blockId, sceneId } = tag.anchor
    const pos = blockId ? v.blocks.get(blockId) : undefined
    const scene = v.scenes.get(pos?.scene.id ?? sceneId)
    if (!scene || (blockId && !pos)) return current
    return {
      ...current,
      sceneId: scene.scene.id,
      lineId: pos ? blockId : undefined,
      order: scene.index * sceneStride + (pos ? pos.index + 1 : 0),
    }
  }
  if (area === "facts" || area === "worldTracks") {
    const fact = area === "facts"
    const known = fact && sub === "events" ? v.knowledge.get(item) : undefined
    const event = !fact && sub === "events" ? v.trackEvents.get(item) : undefined
    const state = !fact && sub === "states" ? v.trackStates.get(item) : undefined
    const block = known?.event.blockId ?? event?.event.blockId
    const pos = block && v.blocks.get(block)
    const track = v.tracks.get(event?.owner ?? state?.owner ?? id)
    const current = {
      ...base,
      title: fact
        ? (v.facts.get(known?.owner ?? id)?.title ?? t("knFacts"))
        : (track?.title ?? t("wctTitle")),
      subtitle: fact
        ? join(t("knFact"), known && v.eventCaption(known.event))
        : join(
            t("wctTrack"),
            track && v.entries.get(track.entryId)?.name,
            state?.state.label,
            event && v.trackCaption(event.event),
          ),
    }
    if (!pos) return current
    const { scene, index } = pos
    return {
      ...current,
      sceneId: scene.id,
      lineId: scene.blocks[index].id,
      order: v.scenes.get(scene.id)!.index * sceneStride + index + 1,
      previous: index > 0 ? v.blockCaption(scene.blocks[index - 1]) : undefined,
      next: scene.blocks[index + 1] && v.blockCaption(scene.blocks[index + 1]),
    }
  }
  if (area === "objectives") {
    const goal = v.objectives.get(id)
    const stage = sub === "stages" ? v.stages.get(item) : undefined
    return {
      ...base,
      title: goal?.title ?? t("objectives"),
      subtitle: join(t("objOne"), stage?.title, stage && key !== "text" ? clip(stage.text, 100) : ""),
    }
  }
  const name = v.reference(area, id, p)
  const detail =
    collection !== area && key !== "$order"
      ? v.reference(collection, p.path[collection === "options" && area !== "lineFields" ? 5 : 3], p)
      : undefined
  const template =
    area === "entries" ? v.reference("templates", v.entries.get(id)?.templateId ?? "") : undefined
  const parent =
    collection === "options" && area !== "lineFields" ? v.reference("fields", item, p) : undefined
  const category = Object.hasOwn(collections, area) ? t(collections[area]) : t("script")
  return {
    ...base,
    title: name || category,
    subtitle: join(
      name ? category : "",
      template,
      parent,
      detail,
      whole && sub === "beats" ? t("arcBeats") : "",
    ),
  }
}

// Show where competing orders actually diverge, even in a long scene list.
function firstDifference(c: MergeConflict) {
  const lists = [c.base, c.local, c.latest].filter(Array.isArray)
  if (lists.length < 2 || !lists.some((list) => list.length > 20)) return 0
  const longest = lists.reduce((a, b) => (a.length > b.length ? a : b))
  return Math.max(
    0,
    longest.findIndex((value, i) => lists.some((list) => list[i] !== value)),
  )
}

// Each side represents a complete cut. Keep it in playback order, including
// late changes that a simple excerpt of the opening shots would hide.
function boardSummary(shots: Shot[], sides: Shot[][], sceneId: string, v: Version, t: Translate) {
  const rows: { s: number; p: number; changed: boolean }[] = []
  for (const [s, shot] of shots.entries()) {
    const peers = sides.map((other) => other[s])
    const revised = peers.some((other) => !sameShotDetails(shot, other))
    for (const [p, panel] of shot.panels.entries()) {
      const changed = (p === 0 && revised) || peers.some((other) => !samePanel(panel, other?.panels[p]))
      rows.push({ s, p, changed })
    }
  }
  const selected = rows.filter((row) => row.changed).slice(0, 12)
  if (selected.length < 12)
    selected.push(...rows.filter((row) => !row.changed).slice(0, 12 - selected.length))
  selected.sort((a, b) => a.s - b.s || a.p - b.p)
  const lines = [join(t("sbShots") + " " + shots.length, t("sbPanels") + " " + rows.length)]
  let prior = -1
  for (const { s, p, changed } of selected) {
    const shot = shots[s]
    if (s !== prior) {
      prior = s
      const cast = shot.castIds.map((id) => clip(v.cast.get(id)?.name || t("sbMissingCast"), 80))
      lines.push(
        join(
          t("seShot") + " " + (s + 1),
          shot.title,
          shot.framing && join(t("seFraming"), shot.framing),
          shot.movement && join(t("seMovement"), shot.movement),
          shot.lens && join(t("seLens"), shot.lens),
          shot.setup && join(t("seSetup"), shot.setup),
          join(t("seMinutes"), String(shot.minutes)),
          cast.length ? join(t("seCast"), cast.join(", ")) : "",
          shot.notes && join(t("seNotes"), changed ? shot.notes : clip(shot.notes)),
        ),
      )
    }
    const panel = shot.panels[p]
    const pos = panel.lineId && v.blocks.get(panel.lineId)
    const cue =
      pos && pos.scene.id === sceneId
        ? join(t("tmCue") + " " + (pos.index + 1), v.blockCaption(pos.scene.blocks[pos.index]))
        : panel.lineId
          ? t("sbMissingLine")
          : ""
    lines.push(
      join(
        t("sePanel") + " " + (p + 1),
        panel.durationMs + " ms",
        changed ? panel.action : clip(panel.action),
        panel.imageId ? (v.assets.get(panel.imageId)?.name ?? t("sbMissingImage")) : "",
        cue,
      ),
    )
  }
  if (rows.length > selected.length) lines.push("… +" + (rows.length - selected.length))
  return lines.join("\n")
}
function render(
  c: MergeConflict,
  p: Path,
  value: unknown,
  v: Version,
  t: Translate,
  focus: number,
  related: ReturnType<typeof relatedRows>,
): string {
  // The merge engine couples an issued number with its omission status. The
  // final comparison also exposes the individual properties of that pair.
  if (p.area === "scenes" && p.path.length === 3 && p.key === "$production") {
    const item = value as Pick<Scene, "productionNumber" | "omitted"> | null
    return join(item?.productionNumber || t("spUnassigned"), item?.omitted ? t("spOmitted") : "")
  }
  if (value == null && p.area === "events" && p.sub === "start") return t("unscheduled")
  if (p.area === "scenes" && p.sub === "choices" && p.path.length === 5) {
    if (p.key === "once") return t(value ? "onValue" : "offValue")
    if (p.key === "prior")
      return value ? priorLabel(value as NonNullable<Choice["prior"]>, v.prompts(), t) : t("none")
  }
  if (value == null && p.area === "objectives" && p.inner === "trigger") return t("objDraft")
  if (value == null && p.area === "responses" && p.inner === "logic") return t("none")
  if ((p.area === "facts" || p.area === "worldTracks") && p.inner === "blockId") return v.anchor(text(value))
  if (p.area === "scenes" && p.sub === "blocks" && p.inner === "dualWith")
    return value ? v.anchor(text(value)) : t("offValue")
  if (value == null && p.area === "scenes" && p.sub === "blocks" && p.inner === "timing") {
    if (p.key === "durationMs") return t("tmEstimate")
    if (p.key === "gapMs" || p.key === "offsetMs") return "0"
    return t("none")
  }
  if (value == null && p.area === "scenes") {
    if (p.path.length === 3 && p.key === "productionNumber") return t("spUnassigned")
    if (
      (p.path.length === 3 && (p.key === "omitted" || p.key === "pageBreakBefore")) ||
      (p.sub === "blocks" && p.inner === "pageBreakBefore")
    )
      return t("offValue")
  }
  if (value == null) return ""
  if (c.editable && typeof value === "string") return value
  const { area, id, item, sub, key, collection } = p
  function ref(area: string, id: string) {
    return v.reference(area, id, p) ?? t("wtUnset")
  }
  function payoffText(rule: Beat["payoff"]) {
    if (!rule) return t("none")
    return join(
      t(rule.mode === "any" ? "ctAnySet" : "ctAllSet"),
      rule.setups.map((id) => ref("beats", id)).join(", "),
      t(rule.required ? "ctRequired" : "ctOptional"),
    )
  }
  if (
    (idIsPayoff(p) || (area === "storylines" && sub === "beats" && item === "$payoffs")) &&
    Array.isArray(value)
  )
    return value.map((b) => join(ref("beats", b.id), payoffText(b.payoff))).join("\n")
  function display(value: unknown, field: string, level = 0): string {
    if (value == null) return ""
    if (area === "mapMarks") {
      if (field === "link") {
        const link = value as MapLink
        return v.linkName(link.kind, link.target)
      }
      if (field === "kind") return t(markKinds[value as MapMark["kind"]])
      if (field === "points" && Array.isArray(value)) return coordinates(value)
    }
    if (field === "$placement" && (area === "mapMarks" || area === "scenes")) {
      const place = value as MapMark | Scene
      if (!place.locationId) return t("none")
      return join(
        ref("locations", place.locationId),
        place.floorId ? ref("floors", place.floorId) : t("atMain"),
        "points" in place
          ? join(t(markKinds[place.kind]), coordinates(place.points))
          : place.pin && point(place.pin.x, place.pin.y),
      )
    }
    if (area === "worldTracks") {
      if (field === "blockId") return v.anchor(text(value))
      if (field === "assetId") return ref("assets", text(value))
      if (field === "initial" || field === "expected" || field === "next")
        return ref("trackStates", text(value))
      if (field === "$action") return v.trackAction(value as TrackEvent)
      if (field === "link") {
        const link = value as NonNullable<TrackState["link"]>
        return v.linkName(link.kind, link.target)
      }
    }
    if (area === "responses") {
      if (field === "policy")
        return t(value === "ordered" ? "rsOrdered" : value === "rotate" ? "rsRotate" : "rsShuffle")
      if (field === "cooldownMs" && typeof value === "number") return String(value / 1000)
      if (field === "lineIds" && Array.isArray(value))
        return value.map((id, i) => i + 1 + ". " + v.responseLine(id)).join("\n")
      if (field === "logic") return v.logicCaption(value as ResponseVariant["logic"])
    }
    if (field === "dualWith" && area === "scenes") return v.anchor(text(value))
    if (collection === "scenes" && field === "shots" && Array.isArray(value)) {
      const sides = [c.base, c.local, c.latest]
        .map((side) => (Array.isArray(side) ? side : (side as Scene | null)?.shots))
        .filter(Array.isArray)
      return boardSummary(value, sides, id, v, t)
    }
    if (
      area === "writingTerms" &&
      field === "kind" &&
      typeof value === "string" &&
      Object.hasOwn(writingLabels, value)
    )
      return t(writingLabels[value as WritingKind])
    if (area === "writingTerms" && field === "$order" && Array.isArray(value))
      return value.map((id) => ref("writingTerms", text(id))).join("\n")
    if (area === "glossary" || area === "writingTerms") {
      if (typeof value === "string") return value
      if (typeof value === "boolean") return t(value ? "onValue" : "offValue")
      if (Array.isArray(value)) return value.join("\n")
    }
    if (area === "elements" && typeof value === "string") {
      if (field === "category") return categoryLabel(value, t)
      if (field === "status" && Object.hasOwn(statusLabels, value))
        return t(statusLabels[value as keyof typeof statusLabels])
    }
    if (area === "breakdown" && field === "anchor" && typeof value === "object")
      return v.passage(value as TagAnchor)
    if (area === "facts") {
      if (field === "initial") {
        if (typeof value === "string") return ref("characters", value)
        if (Array.isArray(value) && !value.length) return t("knNoOne")
      }
      if (field === "kind" && typeof value === "string" && Object.hasOwn(knowledgeLabels, value))
        return t(knowledgeLabels[value as keyof typeof knowledgeLabels])
      if (typeof value === "object" && !Array.isArray(value) && "kind" in value) {
        const event = value as KnowledgeEvent
        if (field === "$action") return v.action(event)
        if (field === "events" || field === "knowledge") {
          const owner = "$fact" in value && text(value.$fact)
          return join(owner ? ref("facts", owner) : "", v.eventCaption(event))
        }
      }
    }
    if (area === "storylines" && field === "payoff" && typeof value === "object")
      return payoffText(value as Beat["payoff"])
    if (area === "objectives") {
      if ((field === "published" || field === "$published") && typeof value === "boolean")
        return t(value ? "objPublic" : "objPrivate")
      if (field === "mode" && typeof value === "string") return t(value === "all" ? "objAll" : "objAny")
      if (field === "outcome" && typeof value === "string" && Object.hasOwn(outcomeKeys, value))
        return t(outcomeKeys[value as keyof typeof outcomeKeys])
      if (field === "$objective" && typeof value === "string")
        return join(
          ref("objectives", value),
          t(v.objectives.get(value)?.published ? "objPublic" : "objPrivate"),
        )
    }
    if (typeof value === "boolean") return t(value ? "onValue" : "offValue")
    if (typeof value === "number") {
      if (area === "events" && field === "start")
        return formatStoryTime(value, v.project.calendarOrigin, t("storyDay"))
      if (area === "events" && (field === "duration" || field === "delay")) return span(value, t("storyDays"))
      if (field === "bytes") return value + " B"
      const variable = area === "variables" && field === "initial" ? v.variables.get(id) : undefined
      return variable ? valueLabel(variable, value, t) : String(value)
    }
    if (typeof value === "string") {
      if (!value) return field === "$parent" ? t("groupRoot") : ""
      if (field === "tone" && Object.hasOwn(toneKeys, value))
        return t(toneKeys[value as keyof typeof toneKeys])
      if (field === "hash") return fingerprint(value)
      if (field === "$order") return ref(collection, value)
      if (Object.hasOwn(targets, field)) return ref(targets[field], value)
      if (
        (field === "status" ||
          field === "kind" ||
          field === "mode" ||
          (field === "voice" && area === "scenes")) &&
        Object.hasOwn(enumKeys, value)
      )
        return t(enumKeys[value])
      return value
    }
    if (Array.isArray(value)) {
      const ordered =
        field === "$order" || ((area === "facts" || area === "worldTracks") && field === "events")
      const start = level === 0 ? Math.max(0, Math.min(focus - 3, value.length - 20)) : 0
      const end = Math.min(start + 20, value.length)
      const rows = value.slice(start, end).map((child, i) => {
        const caption = clip(display(child, field, level + 1), 240)
        return ordered ? start + i + 1 + ". " + caption : caption
      })
      if (start > 0) rows.unshift("… +" + start)
      if (end < value.length) rows.push("… +" + (value.length - end))
      return rows.join(ordered || rows.length > 3 ? "\n" : " · ")
    }
    if (typeof value !== "object") return ""
    const record = value as Record<string, unknown>
    if (area === "objectives" && field === "trigger") {
      const target = text(record.target)
      if (record.kind === "choice")
        return join(
          t("objOnChoice"),
          v.reference("scenes", v.choices.get(target)?.scene.id ?? ""),
          ref("choices", target),
        )
      return join(t("objOnScene"), ref("scenes", target))
    }
    if (area === "objectives" && field === "$requires") {
      const list = display(record.requires, "requires", level + 1)
      return list ? join(display(record.mode, "mode", level + 1), list) : t("none")
    }
    if (field === "$placement" && area === "storylines") {
      const placement = value as Pick<Beat, "anchor" | "sceneId">
      const a = placement.anchor
      if (a) {
        const pos = a.kind === "line" ? v.blocks.get(a.id) : v.choices.get(a.id)
        return join(
          pos?.scene.title,
          t(a.kind === "line" ? "line" : "objChoice"),
          ref(a.kind === "line" ? "blocks" : "choices", a.id),
        )
      }
      return placement.sceneId ? ref("scenes", placement.sceneId) : t("arcUnplaced")
    }
    if (field === "$placement" && (area === "relationships" || area === "characterArcs"))
      return join(
        ref(area === "characterArcs" ? "points" : "turns", text(record.id)),
        record.sceneId ? ref("scenes", text(record.sceneId)) : t("relUnplaced"),
      )
    if (field === "links" && Object.hasOwn(kinds, text(record.kind))) {
      const l = value as WorldLink
      return v.linkName(l.kind, l.target, l.label)
    }
    if (field === "fields" && area === "characters") return join(text(record.name), text(record.value))
    if (field === "values" && area === "scenes")
      return Object.entries(record)
        .map(([fieldId, raw]) => join(v.production.get(fieldId)?.name, v.cell(fieldId, raw)))
        .join("\n")
    if (field === "values")
      return Object.entries(record)
        .map(([fieldId, raw]) => join(v.entryField(id, fieldId)?.name, v.customValue(id, fieldId, raw)))
        .join("\n")
    if (field === "translations")
      return Object.entries(record)
        .map(([locale, raw]) => join(locale, display(raw, "translation", level + 1)))
        .join("\n")
    if (field === "pin" && typeof record.x === "number" && typeof record.y === "number")
      return point(record.x, record.y)
    if (field === "choices" && typeof record.id === "string") {
      const pos = v.choices.get(record.id)
      if (pos) return v.choiceCaption(pos.scene.choices[pos.index], true)
    }
    if (record.type === "scene") return ref("scenes", text(record.id))
    const rows: string[] = []
    for (const [name, raw] of Object.entries(record)) {
      if (name === "id" || name === "type" || raw == null || raw === "") continue
      // Include the complete paragraph before its metadata so whole-line
      // additions and deletions can use its original UTF-16 offsets too.
      if (field === "blocks" && name === "emphasis") continue
      if (field === "blocks" && name === "text") {
        rows.unshift(text(raw))
        continue
      }
      if (name === "blocks" || name === "choices" || name === "children") {
        if (Array.isArray(raw) && raw.length)
          rows.push(join(t(collections[name]), String(raw.length), clip(display(raw[0], name, level + 1))))
        continue
      }
      const description = display(raw, name, level + 1)
      if (!description) continue
      if (area === "worldTracks" && Object.hasOwn(trackLabels, name)) {
        rows.push(join(t(trackLabels[name]), description))
        continue
      }
      if (area === "mapMarks" && Object.hasOwn(mapFields, name)) {
        rows.push(join(t(mapFields[name]), description))
        continue
      }
      const key =
        area === "responses" && Object.hasOwn(responseLabels, name)
          ? name === "cooldownMs" && field === "variants"
            ? "rsCooldown"
            : responseLabels[name]
          : area === "characterArcs" && Object.hasOwn(arcLabels, name)
            ? arcLabels[name]
            : area === "titlePage" && Object.hasOwn(titleKeys, name)
              ? titleKeys[name as keyof typeof titleKeys]
              : name === "pageBreakBefore" && field === "blocks"
                ? "spManual"
                : Object.hasOwn(fields, name)
                  ? fields[name]
                  : Object.hasOwn(collections, name)
                    ? collections[name]
                    : undefined
      const caption =
        area === "facts" && name === "initial"
          ? "knAtStart"
          : area === "facts" && name === "events"
            ? "knEvents"
            : name === "label" && field === "relationships"
              ? "castRelation"
              : name === "voice" && area === "characters"
                ? "castVoiceDirection"
                : key
      rows.push(join(caption ? t(caption) : "", description))
    }
    return rows.join("\n")
  }
  if (area === "entries" && sub === "values" && item) return v.customValue(id, item, value)
  if (area === "objectives" && key === "$published")
    return [display(value, key), related(key, id, v)].filter(Boolean).join("\n")
  if (area === "scenes" && sub === "blocks" && p.inner === "meta" && p.detail === "values" && p.path[6])
    return v.cell(p.path[6], value)
  if (area === "lineFields" && (key === "$values" || (p.whole && collection === area))) {
    const rows = related(area, id, v)
    return [display(value, area), rows && t("usage"), rows].filter(Boolean).join("\n")
  }
  if (key === "$file") {
    const file = value as Asset
    const hash = fingerprint(text(file.hash))
    const summary = join(file.name, file.mime, file.bytes != null ? file.bytes + " B" : "", hash)
    const rows = related(key, id, v)
    return [summary, rows && t("usage"), rows].filter(Boolean).join("\n")
  }
  if (key === "$pins" || key === "$values") {
    const entry = value as Record<string, unknown>
    const image = area === "floors" ? "assetId" : "mapId"
    const content = key === "$pins" ? display(entry[image], image) : display(entry.fields, "fields")
    const rows = related(key, key === "$pins" ? area + ":" + id : id, v)
    return [content || t("wtUnset"), rows && t("usage"), rows].filter(Boolean).join("\n")
  }
  if (
    area === "scenes" &&
    sub === "choices" &&
    (p.whole || key === "logic" || key === "tests" || key === "effects")
  ) {
    const pos = v.choices.get(item)
    if (pos) {
      const choice = pos.scene.choices[pos.index]
      if (p.whole) return v.choiceCaption(choice, true)
      const { condition, effect } = choiceLabels(
        choice,
        v.variables,
        t,
        choice.prior ? v.prompts() : undefined,
      )
      return key === "tests" ? condition : key === "effects" ? effect : join(condition, effect)
    }
  }
  if (key === "$logic") {
    const { kind, initial, min, max, options } = value as Record<string, unknown>
    const rows = related(key, id, v)
    return [display({ kind, initial, min, max, options }, "variables"), rows && t("usage"), rows]
      .filter(Boolean)
      .join("\n")
  }
  const content = display(value, p.whole || key === "$references" ? collection : key)
  if (key !== "$references") return content
  if (area === "responses") return [content, related(area, id, v)].filter(Boolean).join("\n")
  const lines = area === "scenes" && collection === "scenes" ? related(area, id, v) : ""
  const nested =
    collection === "choices" ||
    collection === "stages" ||
    collection === "blocks" ||
    collection === "trackStates" ||
    collection === "trackEvents"
  const used = v.usage(nested ? collection : area, nested ? item : id)
  return [content, lines, used && t("usage"), used].filter(Boolean).join("\n")
}

function assetFor(p: Path, value: unknown, v: Version) {
  if (value == null || p.sub === "values" || p.detail === "values" || p.area === "lineFields") return
  if (p.area === "scenes" && p.sub === "shots" && Array.isArray(value)) {
    const ids = new Set((value as Shot[]).flatMap((shot) => shot.panels.map((panel) => panel.imageId)))
    ids.delete(undefined)
    if (ids.size === 1) return v.assets.get([...ids][0]!)
  }
  if (p.area === "assets" && p.id !== "$order") return v.assets.get(p.id)
  if (p.area === "worldTracks" && p.sub === "states" && p.key === "assetId") return v.assets.get(text(value))
  if (p.key === "$pins" && p.area === "locations") return v.assets.get(v.locations.get(p.id)?.mapId ?? "")
  if (p.area === "floors" && (p.key === "$pins" || p.key === "assetId" || p.key === "$references" || p.whole))
    return v.assets.get(v.floors.get(p.id)?.assetId ?? "")
  if (p.key === "assetIds" && Array.isArray(value) && value.length === 1) return v.assets.get(value[0])
  if (p.key === "mapId" || p.key === "cover" || p.key === "portrait") return v.assets.get(text(value))
}

export function mergeContext(base: Project, local: Project, latest: Project, t: Translate) {
  const original = version(base, t)
  const mine = local === base ? original : version(local, t)
  const theirs = latest === base ? original : latest === local ? mine : version(latest, t)
  const versions = [...new Set([mine, theirs, original])]
  const related = relatedRows(versions, t)
  return (c: MergeConflict): MergeDescription => {
    const p = classify(c.path)
    // A split can move a paragraph while its original scene still exists.
    const active =
      versions.find((v) => {
        if (p.area === "responses" && p.sub === "variants" && p.item && p.item !== "$order")
          return v.variants.has(p.item)
        if (p.area === "facts" && p.sub === "events" && p.item && p.item !== "$order")
          return v.knowledge.has(p.item)
        if (p.area === "worldTracks" && p.item && p.item !== "$order") {
          if (p.sub === "states") return v.trackStates.has(p.item)
          if (p.sub === "events") return v.trackEvents.has(p.item)
        }
        if (p.area === "objectives" && p.sub === "stages" && p.item && p.item !== "$order")
          return v.stages.has(p.item)
        if (p.area === "scenes" && p.item && p.item !== "$order") {
          if (p.sub === "blocks") return v.blocks.has(p.item)
          if (p.sub === "choices") return v.choices.has(p.item)
        }
        return !!p.id && !!v.reference(p.area, p.id, p)
      }) ?? mine
    let emphasis: MergeDescription["emphasis"]
    if (
      p.collection === "blocks" &&
      (p.whole || (p.path.length === 5 && (p.key === "text" || p.key === "$references")))
    ) {
      const { base, local, latest } = c as Record<
        "base" | "local" | "latest",
        Pick<Block, "text" | "emphasis"> | null
      >
      if (base?.emphasis?.length || local?.emphasis?.length || latest?.emphasis?.length)
        emphasis = { base: base?.emphasis, local: local?.emphasis, latest: latest?.emphasis }
      if (p.path.length === 5 && p.key === "text" && typeof local === "object" && local)
        return {
          ...context(p, active, t),
          field: t("text") + " · " + t("emphasis"),
          base: base?.text ?? "",
          local: local?.text ?? "",
          latest: latest?.text ?? "",
          emphasis,
        }
    }
    const focus = firstDifference(c)
    return {
      ...context(p, active, t),
      emphasis,
      base: render(c, p, c.base, original, t, focus, related),
      local: render(c, p, c.local, mine, t, focus, related),
      latest: render(c, p, c.latest, theirs, t, focus, related),
      baseAsset: assetFor(p, c.base, original),
      localAsset: assetFor(p, c.local, mine),
      latestAsset: assetFor(p, c.latest, theirs),
    }
  }
}
