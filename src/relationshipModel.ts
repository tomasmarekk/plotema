import type { Key, Translate } from "./i18n"
import {
  sceneLabel,
  type Character,
  type Project,
  type Relationship,
  type RelationshipTurn,
  type Scene,
} from "./model.ts"
import { castCell, connections, type Credits } from "./castModel.ts"

export const toneColors = { warm: "#56c49c", neutral: "#8ea9d5", tense: "#ef8979", mixed: "#d1a0ee" } as const
export const toneKeys = {
  warm: "relWarm",
  neutral: "relNeutral",
  tense: "relTense",
  mixed: "relMixed",
} as const
export type Moment = { scene: Scene; index: number; title: string }
export type SceneOrder = Map<string, Moment>
export type PathState = {
  turnId?: string
  path?: string[]
  status: "playable" | "locked" | "unknown"
  blockedAt?: number
  alternative?: string[]
}
export type RelationshipPaths = {
  variants: { relationshipId: string; states: PathState[] }[]
  truncated: boolean
}

export function sceneOrder(scenes: Scene[]): SceneOrder {
  return new Map(
    scenes.map((scene, index) => [
      scene.id,
      { scene, index, title: sceneLabel(scene, index) + " · " + scene.title },
    ]),
  )
}

// A scene is a milestone after it has been read. In playback the last visit
// wins, even when a loop returns to an earlier page of the manuscript.
export function currentTurn(link: Relationship, order: ReadonlyMap<string, number>, through = Infinity) {
  let latest = -1,
    result: RelationshipTurn | undefined
  for (const turn of link.turns ?? []) {
    if (!turn.sceneId) continue
    const index = order.get(turn.sceneId)
    if (index !== undefined && index <= through && index > latest) {
      latest = index
      result = turn
    }
  }
  return result
}
export function effective(link: Relationship, turn?: RelationshipTurn): Relationship {
  return turn ? { ...link, label: turn.label, description: turn.description, tone: turn.tone } : link
}
export function orderedTurns(link: Relationship, order: SceneOrder) {
  const pos = (turn: RelationshipTurn) => order.get(turn.sceneId ?? "")?.index ?? Infinity
  return [...(link.turns ?? [])].sort((a, b) => pos(a) - pos(b))
}
export function castPairs(project: Project, credits: Map<string, Credits>, id: string) {
  const scenes = new Set(credits.get(id)?.appearances.map((a) => a.scene.id))
  const byPeer = new Map<string, Relationship[]>()
  for (const link of connections(project, id)) {
    const peer = link.from === id ? link.to : link.from
    const links = byPeer.get(peer) ?? []
    links.push(link)
    byPeer.set(peer, links)
  }
  // Restrict the join to a single focus. Do not generate every possible pair
  // for a crowd scene or count repeated dialogue as separate appearances.
  return project.characters
    .filter((c) => c.id !== id)
    .flatMap((character) => {
      const links = byPeer.get(character.id) ?? []
      const appearances = credits.get(character.id)?.appearances.filter((a) => scenes.has(a.scene.id)) ?? []
      return appearances.length || links.length
        ? [{ character, links, appearances, shared: appearances.length }]
        : []
    })
    .sort((a, b) => Number(!!b.links.length) - Number(!!a.links.length) || b.shared - a.shared)
}
export type Pair = ReturnType<typeof castPairs>[number]
export function castNames(cast: Character[]) {
  return new Map(cast.map((c) => [c.id, c.name]))
}
export function pairName(link: Relationship, names: Map<string, string>) {
  return [names.get(link.from), names.get(link.to)].join(" → ")
}
export function linkChanges(a: Project, b: Project, t: Translate) {
  const rows: { key: Key; name: string }[] = []
  const oldNames = castNames(a.characters),
    names = castNames(b.characters)
  const before = sceneOrder(a.scenes),
    after = sceneOrder(b.scenes)
  const oldLinks = new Map(a.relationships?.map((link) => [link.id, link]))
  for (const link of b.relationships ?? []) {
    const old = oldLinks.get(link.id)
    oldLinks.delete(link.id)
    const who = pairName(link, names)
    if (
      !old ||
      old.from !== link.from ||
      old.to !== link.to ||
      old.tone !== link.tone ||
      old.label !== link.label ||
      old.description !== link.description
    ) {
      rows.push({
        key: old ? "edited" : "added",
        name: [
          t("castRelation"),
          who,
          old && old.label !== link.label ? old.label + " → " + link.label : link.label,
        ].join(" · "),
      })
    }
    const earlier = new Map(old?.turns?.map((turn) => [turn.id, turn]))
    const where = (turn: RelationshipTurn, order: SceneOrder) =>
      order.get(turn.sceneId ?? "")?.title ?? t("relUnplaced")
    for (const turn of link.turns ?? []) {
      const previous = earlier.get(turn.id)
      earlier.delete(turn.id)
      if (
        previous &&
        previous.sceneId === turn.sceneId &&
        previous.label === turn.label &&
        previous.tone === turn.tone &&
        previous.description === turn.description
      )
        continue
      const moved = previous && previous.sceneId !== turn.sceneId ? where(previous, before) + " → " : ""
      rows.push({
        key: previous ? "edited" : "added",
        name: [t("relTurn"), who, moved + where(turn, after), turn.label].join(" · "),
      })
    }
    for (const turn of earlier.values())
      rows.push({ key: "removed", name: [t("relTurn"), who, where(turn, before), turn.label].join(" · ") })
  }
  for (const link of oldLinks.values())
    rows.push({ key: "removed", name: [t("castRelation"), pairName(link, oldNames), link.label].join(" · ") })
  return rows
}
export function relationshipsCsv(project: Project, t: Translate) {
  const order = sceneOrder(project.scenes),
    names = castNames(project.characters)
  const rows = [
    [
      t("castRelation") + " ID",
      t("relFrom") + " ID",
      t("relFrom"),
      t("relTo") + " ID",
      t("relTo"),
      t("relTurn") + " ID",
      t("scene") + " ID",
      t("relOrder"),
      t("scene"),
      t("castRelation"),
      t("relTone"),
      t("description"),
    ],
  ]
  for (const link of project.relationships ?? []) {
    const pair = [link.id, link.from, names.get(link.from) ?? "", link.to, names.get(link.to) ?? ""]
    const state = (v: Relationship | RelationshipTurn) => [
      v.label,
      v.tone ? t(toneKeys[v.tone]) : "",
      v.description,
    ]
    rows.push([...pair, "", "", "", t("relInitial"), ...state(link)])
    for (const turn of orderedTurns(link, order)) {
      const at = order.get(turn.sceneId ?? "")
      rows.push([
        ...pair,
        turn.id,
        turn.sceneId ?? "",
        at ? String(at.index + 1) : "",
        at?.title ?? t("relUnplaced"),
        ...state(turn),
      ])
    }
  }
  return "\ufeff" + rows.map((row) => row.map(castCell).join(",")).join("\r\n") + "\r\n"
}
