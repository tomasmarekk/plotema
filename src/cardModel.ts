import type { Asset, OutlineItem, Project, Scene, Storyline, Status } from "./model"
import { makeScene } from "./model.ts"
import { groupIndex, outlineTree, insertScene, locate, validTitle, canAddScene } from "./outline.ts"
import { storylineBoard, type Appearance } from "./storylineBoard.ts"

export type Order = Array<{ type: "scene"; id: string } | { type: "group"; id: string; children: Order }>
export type Slot = { id: string; parent: string; position: number; index: number; path: string[] }
export type Destination = { where: "before" | "after" | "first" | "last"; id: string }
export type PlanInfo = {
  planId: string
  name: string
  revision: number
  version: number
  owned: boolean
  shared: boolean
  author: string
}
export type Plan = PlanInfo & { order: Order }
export type Stat = { id: string; lines: number; estimated: boolean; durationMs: number; words: number }
export type SceneCard = {
  scene: Scene
  cast: string[]
  people: Set<string>
  stories: { story: Storyline; cell: Appearance }[]
  artwork?: Asset
  incoming: { source: Scene; label: string }[]
  excerpt: string
  search: string
}
export type Face = "cbSummaries" | "cbPreview" | "cbBeats"
export type CardFilter = {
  text: string
  group: string
  speaker: string
  location: string
  story: string
  status: string
  only: boolean
}
export const noFilters: CardFilter = {
  text: "",
  group: "",
  speaker: "",
  location: "",
  story: "",
  status: "",
  only: false,
}
export function orderOf(tree: OutlineItem[]): Order {
  return tree.map((n) =>
    n.type === "scene"
      ? { id: n.id, type: n.type }
      : { id: n.id, type: n.type, children: orderOf(n.children) },
  )
}
export function orderIndex(order: Order) {
  const positions: Slot[] = []
  const byId = new Map<string, Slot>()
  const parents = new Map<string, string[]>()
  function walk(nodes: Order, path: string[]) {
    const parent = path.at(-1) ?? ""
    parents.set(parent, [])
    nodes.forEach((node, position) => {
      if (node.type === "group") {
        parents.get(parent)!.push(node.id)
        walk(node.children, [...path, node.id])
      } else {
        const slot = { id: node.id, index: positions.length, position, parent, path }
        positions.push(slot)
        byId.set(node.id, slot)
      }
    })
  }
  walk(order, [])
  return { positions, byId, parents }
}
export type CardIndex = ReturnType<typeof orderIndex>
export function sameOrder(a: Order, b: Order): boolean {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((x, i) => {
        const y = b[i]
        return (
          x.type === y.type &&
          x.id === y.id &&
          (x.type === "scene" || (y.type === "group" && sameOrder(x.children, y.children)))
        )
      }))
  )
}
// A plan holds identifiers, never a copy of the script. It can survive edits
// to the wording and labels, but cannot drop new scenes or revive deleted ones.
export function compatibleOrder(current: CardIndex, stored: Order) {
  const next = orderIndex(stored)
  if (
    current.byId.size !== next.positions.length ||
    next.byId.size !== next.positions.length ||
    current.parents.size !== next.parents.size ||
    !next.positions.every((x) => current.byId.has(x.id))
  )
    return false
  for (const [id, groups] of current.parents) {
    const peers = next.parents.get(id)
    if (!peers || peers.length !== groups.length || groups.some((v, i) => peers[i] !== v)) return false
  }
  return true
}
export function differences(before: CardIndex, after: CardIndex) {
  return after.positions.flatMap((next) => {
    const prior = before.byId.get(next.id)
    return prior &&
      (next.index !== prior.index || next.parent !== prior.parent || next.position !== prior.position)
      ? [{ prior, next }]
      : []
  })
}
export function moveCards(before: Order, selected: ReadonlySet<string>, dest: Destination): Order {
  if (!selected.size || ((dest.where === "before" || dest.where === "after") && selected.has(dest.id)))
    return before
  // Remove all marked scenes first. The destination is an anchor, never an
  // offset in a filtered list. Bundle order always follows the proposed script.
  const moving: Order = []
  function take(nodes: Order): Order {
    const result: Order = []
    for (const node of nodes) {
      if (node.type === "group") result.push({ ...node, children: take(node.children) })
      else if (selected.has(node.id)) moving.push(node)
      else result.push(node)
    }
    return result
  }
  const next = take(before)
  function place(nodes: Order, parent = ""): boolean {
    if (dest.where === "first" || dest.where === "last") {
      if (parent === dest.id) {
        nodes.splice(dest.where === "first" ? 0 : nodes.length, 0, ...moving)
        return true
      }
    } else {
      const i = nodes.findIndex((n) => n.type === "scene" && n.id === dest.id)
      if (i >= 0) {
        nodes.splice(i + (dest.where === "after" ? 1 : 0), 0, ...moving)
        return true
      }
    }
    return nodes.some((n) => n.type === "group" && place(n.children, n.id))
  }
  return moving.length === selected.size && place(next) && !sameOrder(before, next) ? next : before
}

export function cardData(project: Project) {
  const tree = outlineTree(project)
  const groups = groupIndex(tree)
  const paths = new Map(groups.map((g) => [g.group.id, g.path.join(" / ")]))
  const cast = new Map(project.characters.map((c) => [c.id, c]))
  const art = new Map((project.assets ?? []).filter((a) => a.mime.startsWith("image/")).map((a) => [a.id, a]))
  const { columns, tracks } = storylineBoard(project)
  const cards = new Map<string, SceneCard>()
  for (const column of columns) {
    const scene = column.scene
    const people = new Set(scene.castIds)
    const excerpt: string[] = []
    for (const b of scene.blocks) {
      if (b.speaker) people.add(b.speaker)
      if (b.meta?.listener) people.add(b.meta.listener)
      if (b.text && excerpt.length < 3) {
        const name = cast.get(b.speaker)?.name
        excerpt.push((name ? name + " — " : "") + b.text.slice(0, 420))
      }
    }
    const imageId = scene.assetIds?.find((id) => art.has(id))
    cards.set(scene.id, {
      scene,
      cast: column.cast,
      people,
      stories: [],
      incoming: [],
      artwork: imageId ? art.get(imageId) : undefined,
      excerpt: excerpt.join("\n"),
      search: [column.search, scene.productionNumber, scene.synopsis].join("\n").toLocaleLowerCase(),
    })
  }
  for (const track of tracks)
    for (const [scene, cell] of track.appearances) {
      cards.get(scene)?.stories.push({ story: track.story, cell })
    }
  for (const scene of project.scenes)
    for (const c of scene.choices) {
      cards.get(c.target)?.incoming.push({ source: scene, label: c.label })
    }
  const order = orderOf(tree)
  return { cards, tree, groups, paths, order, index: orderIndex(order), cast }
}
export type CardData = ReturnType<typeof cardData>
export function visibleCards(
  data: CardData,
  index: CardIndex,
  filters: CardFilter,
  marked: ReadonlySet<string>,
) {
  const { group, speaker, location, story, status, only } = filters
  const q = filters.text.trim().toLocaleLowerCase()
  return index.positions.filter((row) => {
    const c = data.cards.get(row.id)!
    return (
      (!only || marked.has(row.id)) &&
      (!group || row.path.includes(group)) &&
      (!speaker || c.people.has(speaker)) &&
      (!location || c.scene.locationId === location) &&
      (!story || c.stories.some((x) => x.story.id === story)) &&
      (!status || (status === "omitted" ? c.scene.omitted : c.scene.status === status)) &&
      (!q ||
        c.search.includes(q) ||
        c.stories.some(
          (x) =>
            x.story.title.toLocaleLowerCase().includes(q) ||
            x.cell.beats.some((b) => b.beat.title.toLocaleLowerCase().includes(q)),
        ))
    )
  })
}
export function bundleRange(rows: Slot[], from: string, to: string) {
  const start = rows.findIndex((x) => x.id === from),
    end = rows.findIndex((x) => x.id === to)
  if (start < 0 || end < 0) return [to]
  return rows.slice(Math.min(start, end), Math.max(start, end) + 1).map((x) => x.id)
}
export function toggleCards(marked: ReadonlySet<string>, ids: string[], add: boolean) {
  const next = new Set(marked)
  for (const id of ids)
    if (add) next.add(id)
    else next.delete(id)
  return next
}
export function cardDuration(ms: number) {
  const sec = Math.round(ms / 1000),
    two = (n: number) => String(n).padStart(2, "0")
  return (
    (sec >= 3600 ? Math.floor(sec / 3600) + ":" : "") + two(Math.floor(sec / 60) % 60) + ":" + two(sec % 60)
  )
}

export function changeCards(project: Project, ids: ReadonlySet<string>, status: Status | "", story: string) {
  if (story && !project.storylines?.some((s) => s.id === story)) return project
  let changed = false
  const scenes = project.scenes.map((s) => {
    if (!ids.has(s.id)) return s
    const add = story && !s.storylineIds?.includes(story)
    if (!add && (!status || status === s.status)) return s
    changed = true
    return {
      ...s,
      ...(add ? { storylineIds: [...(s.storylineIds ?? []), story] } : {}),
      status: status || s.status,
    }
  })
  return changed ? { ...project, scenes } : project
}
export function createCard(
  project: Project,
  anchor: string,
  fields: Pick<Scene, "title" | "heading" | "synopsis" | "status">,
  seed?: { storyId: string; beatId: string },
) {
  const row = locate(outlineTree(project), { type: "scene", id: anchor })
  const scene = { ...makeScene(fields.title), ...fields }
  if (!row || !validTitle(fields.title) || !canAddScene(project, scene)) return
  let next = project
  if (seed) {
    const track = project.storylines?.find((t) => t.id === seed.storyId)
    if (!track?.beats.some((b) => b.id === seed.beatId && !b.sceneId)) return
    scene.storylineIds = [track.id]
    next = {
      ...project,
      storylines: project.storylines!.map((t) =>
        t !== track
          ? t
          : {
              ...t,
              beats: t.beats.map((b) => (b.id === seed.beatId ? { ...b, sceneId: scene.id } : b)),
            },
      ),
    }
  }
  const output = insertScene(next, scene, { parent: row.parent, index: row.index + 1 })
  if (output === next) return
  return { project: output, scene }
}
