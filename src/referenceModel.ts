import type {
  Asset,
  Beat,
  Block,
  Character,
  Choice,
  Fact,
  Floor,
  LineField,
  Location,
  Objective,
  ObjectiveStage,
  OutlineGroup,
  OutlineItem,
  Project,
  ProductionElement,
  ProductionTag,
  Relationship,
  RelationshipTurn,
  Scene,
  StoryEvent,
  Storyline,
  Variable,
  WorldEntry,
  WorldTemplate,
} from "./model"
import type { Revision } from "./historyModel"
import { address, type Target, type TargetKind } from "./navigation.ts"
import type { Key } from "./i18n"
import { outlineTree } from "./outline.ts"

export type ReferenceTab = Target & { revision?: number; title: string }
export type ReferenceState = { tabs: ReferenceTab[]; selected: string; shown: boolean }
export const emptyReferences: ReferenceState = { tabs: [], selected: "", shown: false }
export function tabKey(tab: Target & { revision?: number }) {
  return (tab.revision ?? "live") + "/" + address(tab)
}
export function openReference(state: ReferenceState, tab: ReferenceTab): ReferenceState {
  const selected = tabKey(tab)
  const tabs = state.tabs.some((x) => tabKey(x) === selected) ? state.tabs : [...state.tabs, tab]
  return { tabs, selected, shown: true }
}
export function closeReference(state: ReferenceState, key: string): ReferenceState {
  const i = state.tabs.findIndex((tab) => tabKey(tab) === key)
  if (i === -1) return state
  const tabs = state.tabs.filter((_, idx) => idx !== i)
  if (!tabs.length) return emptyReferences
  return {
    tabs,
    selected: state.selected === key ? tabKey(tabs[Math.min(i, tabs.length - 1)]) : state.selected,
    shown: state.shown,
  }
}

export const referenceNames = {
  scene: "scene",
  block: "line",
  choice: "choices",
  character: "character",
  relationship: "castRelation",
  turn: "relTurn",
  group: "outline",
  storyline: "arcOne",
  beat: "arcBeats",
  event: "chronology",
  fact: "knFact",
  element: "beElement",
  location: "location",
  entry: "worldEntry",
  asset: "assets",
  variable: "ruleVariable",
  objective: "objOne",
  stage: "objStage",
} as const satisfies Record<TargetKind, Key>
type Records = {
  scene: Scene
  block: Block
  choice: Choice
  character: Character
  relationship: Relationship
  turn: RelationshipTurn
  group: Pick<OutlineGroup, "id" | "title" | "kind" | "summary">
  storyline: Storyline
  beat: Beat
  event: StoryEvent
  fact: Fact
  element: ProductionElement
  location: Location
  entry: WorldEntry
  asset: Asset
  variable: Variable
  objective: Objective
  stage: ObjectiveStage
}
export type Heading = Target & { title: string }
export type ReferenceContext = {
  labels: Heading[]
  assets: Asset[]
  scene?: Scene
  parent?: Heading
  template?: WorldTemplate
  lineFields?: LineField[]
  tags?: ProductionTag[]
  floors?: Floor[]
  ordinal?: number
  scenePosition?: number
  calendarOrigin?: string
  truncated: boolean
}
export type ReferenceData = { context: ReferenceContext; record: Records[TargetKind] | null }
export type SavedReference = ReferenceData & { version: Revision; target: Target; head: number }
export type Details = { [K in TargetKind]: { kind: K; record: Records[K] } }[TargetKind]

// Bound excerpts by Unicode scalar count as in the saved projection. Only
// copy a short prefix, even when the record is a long script paragraph.
function excerpt(value: string, limit: number, context?: ReferenceContext) {
  const title = value.trim()
  if (title.length <= limit) return title
  const prefix = [...title.slice(0, limit * 2 + 1)]
  if (prefix.length <= limit) return title
  if (context) context.truncated = true
  return prefix.slice(0, limit - 1).join("") + "…"
}

type Named = { id: string; name?: string; title?: string; label?: string; text?: string }
function rowTitle(row: Named) {
  return row.name ?? row.title ?? row.label ?? row.text ?? ""
}
export function recordTitle(record: NonNullable<ReferenceData["record"]>) {
  return excerpt(rowTitle(record), 100)
}

// Collect only the active reference's links. Resolve requested IDs in one pass
// per relevant collection, preserving selection priority and reading order.
export function liveReference(p: Project, target: Target): ReferenceData {
  const { kind, targetId: id } = target
  const context: ReferenceContext = { labels: [], assets: [], truncated: false }
  const seen = new Set<string>()
  const pending = new Map<TargetKind, Map<string, Heading>>()
  const match = (row: { id: string }) => row.id === id
  function title(row: Named) {
    return excerpt(rowTitle(row), 256, context) || row.id
  }
  function source(kind: TargetKind, row: Named) {
    context.parent = { kind, targetId: row.id, title: title(row) }
  }
  function link(kind: TargetKind, row?: Named | string) {
    if (!row) return
    const targetId = typeof row === "string" ? row : row.id
    const key = address({ kind, targetId })
    if (seen.has(key)) return
    if (seen.size === 256) {
      context.truncated = true
      return
    }
    seen.add(key)
    const heading = { kind, targetId, title: typeof row === "string" ? "" : title(row) }
    context.labels.push(heading)
    if (typeof row === "string") {
      let waiting = pending.get(kind)
      if (!waiting) {
        waiting = new Map()
        pending.set(kind, waiting)
      }
      waiting.set(targetId, heading)
    }
  }
  function links(kind: TargetKind, ids?: string[]) {
    for (const id of ids ?? []) link(kind, id)
  }
  function resolve(kind: TargetKind, rows?: Named[]) {
    const waiting = pending.get(kind)
    if (!waiting || !rows) return
    for (const row of rows) {
      const heading = waiting.get(row.id)
      if (!heading) continue
      heading.title = title(row)
      waiting.delete(row.id)
      if (!waiting.size) {
        pending.delete(kind)
        break
      }
    }
  }
  function worldLinks() {
    for (const e of p.world?.entries ?? [])
      if (e.links.some((l) => l.kind === kind && l.target === id)) link("entry", e)
    for (const track of p.worldTracks ?? [])
      if (track.states.some((s) => s.link?.kind === kind && s.link.target === id))
        link("entry", track.entryId)
  }
  function blockLinks(block: Block) {
    link("character", block.speaker)
    link("character", block.meta?.listener)
    link("asset", block.timing?.audioId)
    for (const track of Object.values(block.meta?.voiceTracks ?? {})) link("asset", track.audioId)
  }
  function choiceLinks(choice: Choice) {
    link("scene", choice.target)
    for (const test of choice.logic?.tests ?? []) link("variable", test.variable)
    for (const effect of choice.logic?.effects ?? []) link("variable", effect.variable)
  }
  function stageLinks(stage: ObjectiveStage) {
    if (stage.trigger) link(stage.trigger.kind, stage.trigger.target)
    links("stage", stage.requires)
  }
  function locate(items: OutlineItem[], parent?: OutlineGroup): OutlineItem | undefined {
    for (const [index, item] of items.entries()) {
      if (item.type === kind && item.id === id) {
        if (parent) source("group", parent)
        if (kind === "group") context.ordinal = index + 1
        return item
      }
      if (item.type === "group") {
        const found = locate(item.children, item)
        if (found) return found
      }
    }
  }
  let record: ReferenceData["record"] = null
  switch (kind) {
    case "scene":
    case "block":
    case "choice": {
      const scene = p.scenes.find((s) =>
        kind === "scene" ? match(s) : kind === "block" ? s.blocks.some(match) : s.choices.some(match),
      )
      if (!scene) break
      context.lineFields = p.lineFields
      if (kind === "scene") {
        record = scene
        context.ordinal = p.scenes.indexOf(scene) + 1
        if (p.outline || scene.section?.trim()) locate(outlineTree(p))
      } else {
        context.scene = scene
        source("scene", scene)
        // Keep the selected cue's cast, audio and rules even in a very long scene.
        if (kind === "block") {
          context.ordinal = scene.blocks.findIndex(match) + 1
          record = scene.blocks[context.ordinal - 1]
          blockLinks(record)
        } else {
          context.ordinal = scene.choices.findIndex(match) + 1
          record = scene.choices[context.ordinal - 1]
          choiceLinks(record)
        }
      }
      link("location", scene.locationId)
      links("storyline", scene.storylineIds)
      for (const b of scene.blocks) blockLinks(b)
      for (const c of scene.choices) choiceLinks(c)
      links("character", scene.castIds)
      links("asset", scene.assetIds)
      if (scene.shots?.length) {
        const cast = new Set(p.characters.map((c) => c.id))
        const assets = new Set(p.assets?.map((a) => a.id))
        for (const shot of scene.shots) {
          for (const who of shot.castIds) if (cast.has(who)) link("character", who)
          for (const panel of shot.panels)
            if (panel.imageId && assets.has(panel.imageId)) link("asset", panel.imageId)
        }
      }
      if ((p.facts?.length || p.breakdown?.length || p.worldTracks?.length) && kind !== "choice") {
        const ids = new Set(kind === "block" ? [id] : scene.blocks.map((b) => b.id))
        for (const tag of p.breakdown ?? []) {
          const a = tag.anchor
          if (a.blockId ? ids.has(a.blockId) : kind === "scene" && a.sceneId === id)
            link("element", tag.elementId)
        }
        for (const f of p.facts ?? [])
          if (f.events.some((e) => e.blockId && ids.has(e.blockId))) link("fact", f)
        for (const track of p.worldTracks ?? [])
          if (track.events.some((e) => e.blockId && ids.has(e.blockId))) link("entry", track.entryId)
      }
      break
    }
    case "element": {
      const element = p.elements?.find(match)
      if (!element) break
      record = element
      link("entry", element.entryId)
      context.tags = []
      const attached = new Set<string>()
      const encoder = new TextEncoder()
      let remaining = 512 * 1024
      for (const tag of p.breakdown ?? []) {
        if (tag.elementId !== id) continue
        remaining -= encoder.encode(JSON.stringify(tag)).length + 1
        if (context.tags.length === 256 || remaining < 0) {
          context.truncated = true
          break
        }
        context.tags.push(tag)
        if (tag.anchor.blockId) {
          attached.add(tag.anchor.blockId)
          link("block", tag.anchor.blockId)
        } else link("scene", tag.anchor.sceneId)
      }
      if (attached.size)
        for (const scene of p.scenes) if (scene.blocks.some((b) => attached.has(b.id))) link("scene", scene)
      break
    }
    case "fact": {
      const f = p.facts?.find(match)
      if (!f) break
      record = f
      links("character", f.initial)
      for (const e of f.events) {
        link("character", e.characterId)
        link("character", e.recipientId)
        link("block", e.blockId)
      }
      break
    }
    case "character": {
      const c = p.characters.find(match)
      if (!c) break
      record = c
      link("asset", c.profile?.portrait)
      links("asset", c.profile?.assetIds)
      for (const r of p.relationships ?? [])
        if (r.from === id || r.to === id) {
          link("relationship", r)
          link("character", r.from === id ? r.to : r.from)
        }
      for (const s of p.scenes)
        if (
          s.castIds?.includes(id) ||
          s.shots?.some((shot) => shot.castIds.includes(id)) ||
          s.blocks.some((b) => b.speaker === id || b.meta?.listener === id)
        )
          link("scene", s)
      for (const e of p.events ?? []) if (e.characterIds.includes(id)) link("event", e)
      for (const o of p.objectives ?? []) if (o.characterId === id) link("objective", o)
      for (const f of p.facts ?? [])
        if (f.initial.includes(id) || f.events.some((e) => e.characterId === id || e.recipientId === id))
          link("fact", f)
      worldLinks()
      break
    }
    case "location": {
      const l = p.locations?.find(match)
      if (!l) break
      record = l
      link("asset", l.mapId)
      links("asset", l.assetIds)
      const floors = p.floors?.filter((floor) => floor.locationId === id)
      if (floors?.length) {
        context.floors = floors
        for (const floor of floors) link("asset", floor.assetId)
      }
      for (const mark of p.mapMarks ?? [])
        if (mark.locationId === id && mark.link) link(mark.link.kind, mark.link.target)
      for (const s of p.scenes) if (s.locationId === id) link("scene", s)
      for (const e of p.events ?? []) if (e.locationId === id) link("event", e)
      worldLinks()
      break
    }
    case "entry": {
      const e = p.world?.entries.find(match)
      if (!e) break
      record = e
      context.template = p.world?.templates.find((t) => t.id === e.templateId)
      link("asset", e.cover)
      links("asset", e.assetIds)
      for (const l of e.links) link(l.kind, l.target)
      for (const track of p.worldTracks ?? []) {
        if (track.entryId !== id) continue
        for (const state of track.states) {
          if (state.link) link(state.link.kind, state.link.target)
          link("asset", state.assetId)
        }
        for (const event of track.events) link("block", event.blockId)
      }
      for (const element of p.elements ?? []) if (element.entryId === id) link("element", element)
      worldLinks()
      break
    }
    case "asset": {
      record = p.assets?.find(match) ?? null
      if (!record) break
      for (const s of p.scenes)
        if (
          s.assetIds?.includes(id) ||
          s.shots?.some((shot) => shot.panels.some((panel) => panel.imageId === id)) ||
          s.blocks.some((b) => b.timing?.audioId === id || Object.values(b.meta?.voiceTracks ?? {}).some((t) => t.audioId === id))
        )
          link("scene", s)
      for (const c of p.characters)
        if (c.profile?.portrait === id || c.profile?.assetIds?.includes(id)) link("character", c)
      const places = new Set(
        p.floors?.filter((floor) => floor.assetId === id).map((floor) => floor.locationId),
      )
      for (const l of p.locations ?? [])
        if (l.mapId === id || l.assetIds?.includes(id) || places.has(l.id)) link("location", l)
      for (const e of p.world?.entries ?? []) if (e.cover === id || e.assetIds.includes(id)) link("entry", e)
      for (const track of p.worldTracks ?? [])
        if (track.states.some((s) => s.assetId === id)) link("entry", track.entryId)
      break
    }
    case "relationship":
    case "turn": {
      const r = p.relationships?.find((r) => (kind === "relationship" ? match(r) : r.turns?.some(match)))
      if (!r) break
      link("character", r.from)
      link("character", r.to)
      if (kind === "turn") {
        const turns = r.turns ?? []
        context.ordinal = turns.findIndex(match) + 1
        record = turns[context.ordinal - 1]
        source("relationship", r)
        link("scene", record.sceneId)
      } else {
        record = r
        for (const turn of r.turns ?? []) {
          link("turn", turn)
          link("scene", turn.sceneId)
        }
      }
      break
    }
    case "group": {
      const group = locate(outlineTree(p))
      if (group?.type !== "group") break
      record = group
      for (const child of group.children) link(child.type, child.type === "group" ? child : child.id)
      break
    }
    case "event": {
      const e = p.events?.find(match)
      if (!e) break
      record = e
      context.calendarOrigin = p.calendarOrigin
      link("scene", e.sceneId)
      link("location", e.locationId)
      links("character", e.characterIds)
      links("storyline", e.storylineIds)
      for (const item of e.after) link("event", item.eventId)
      break
    }
    case "storyline":
    case "beat": {
      const story = p.storylines?.find((s) => (kind === "storyline" ? match(s) : s.beats.some(match)))
      if (!story) break
      if (kind === "storyline") {
        record = story
        for (const b of story.beats) {
          link("beat", b)
          link("scene", b.sceneId)
        }
        for (const s of p.scenes) if (s.storylineIds?.includes(id)) link("scene", s)
        worldLinks()
      } else {
        context.ordinal = story.beats.findIndex(match) + 1
        record = story.beats[context.ordinal - 1]
        source("storyline", story)
        link("scene", record.sceneId)
      }
      break
    }
    case "variable": {
      record = p.variables?.find(match) ?? null
      if (!record) break
      for (const s of p.scenes)
        for (const c of s.choices)
          if (
            c.logic?.tests.some((r) => r.variable === id) ||
            c.logic?.effects.some((r) => r.variable === id)
          ) {
            link("scene", s)
            link("choice", c)
          }
      worldLinks()
      break
    }
    case "objective":
    case "stage": {
      const obj = p.objectives?.find((o) => (kind === "objective" ? match(o) : o.stages.some(match)))
      if (!obj) break
      if (kind === "objective") {
        record = obj
        link("character", obj.characterId)
        link("storyline", obj.storylineId)
        link("location", obj.locationId)
        for (const s of obj.stages) {
          link("stage", s)
          stageLinks(s)
        }
      } else {
        context.ordinal = obj.stages.findIndex(match) + 1
        record = obj.stages[context.ordinal - 1]
        source("objective", obj)
        stageLinks(record)
        resolve("stage", obj.stages)
      }
      break
    }
  }
  if (record && (kind === "character" || kind === "scene" || kind === "location" || kind === "entry")) {
    for (const mark of p.mapMarks ?? [])
      if (mark.link?.kind === kind && mark.link.target === id) link("location", mark.locationId)
  }
  resolve("character", p.characters)
  resolve("location", p.locations)
  resolve("scene", p.scenes)
  resolve("variable", p.variables)
  resolve("storyline", p.storylines)
  resolve("event", p.events)
  if (pending.has("block"))
    for (const scene of p.scenes) {
      resolve("block", scene.blocks)
      if (!pending.has("block")) break
    }
  resolve("entry", p.world?.entries)
  resolve("element", p.elements)
  if (pending.has("choice"))
    for (const scene of p.scenes) {
      resolve("choice", scene.choices)
      if (!pending.has("choice")) break
    }
  const media = pending.get("asset")
  if (media) {
    const files = new Map<string, Asset>()
    for (const asset of p.assets ?? []) {
      const heading = media.get(asset.id)
      if (!heading) continue
      heading.title = title(asset)
      files.set(asset.id, asset)
      if (files.size === media.size) break
    }
    for (const key of media.keys()) {
      const asset = files.get(key)
      if (!asset) continue
      if (context.assets.length === 64) {
        context.truncated = true
        break
      }
      context.assets.push(asset)
    }
  }
  context.labels = context.labels.filter((l) => l.title)
  return { record, context }
}
