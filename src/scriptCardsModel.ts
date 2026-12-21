import type { OutlineItem, Project, Scene } from "./model.ts"
import type { Order, Stat } from "./cardModel.ts"
import { groupIndex, organize, outlineTree } from "./outline.ts"

export type CardPage = {
  id: string
  revision: number
  total: number
  offset: number
  catalog?: Omit<Project, "scenes">
  rows: { scene: Scene; stats: Stat }[]
}

export type StructureHits = Pick<CardPage, "id" | "revision" | "total"> & { ids: string[] }

export function structureMatches(source: Project, hits: StructureHits) {
  if (hits.id !== source.id || hits.revision !== source.revision || hits.total !== source.scenes.length)
    throw { code: "conflict" }
  if (!Array.isArray(hits.ids) || hits.ids.length > hits.total) throw { code: "invalid" }
  const ids = new Set(hits.ids)
  if (ids.size !== hits.ids.length || source.scenes.filter((s) => ids.has(s.id)).length !== ids.size)
    throw { code: "invalid" }
  return ids
}

export async function collectCards(
  id: string,
  revision: number,
  read: (offset: number) => Promise<CardPage>,
  progress: (count: number, total: number) => void,
) {
  const scenes: Scene[] = []
  const metrics = new Map<string, Stat>()
  let total: number | undefined
  let catalog: CardPage["catalog"]
  do {
    const page = await read(scenes.length)
    total ??= page.total
    if (!scenes.length) catalog = page.catalog
    if (
      !catalog?.paged ||
      catalog.id !== id ||
      catalog.revision !== revision ||
      page.id !== id ||
      page.revision !== revision ||
      page.offset !== scenes.length ||
      page.total !== total ||
      !Number.isSafeInteger(total) ||
      total < 1 ||
      page.rows.length === 0 ||
      scenes.length + page.rows.length > total
    )
      throw { code: "conflict" }
    for (const { scene, stats } of page.rows) {
      if (!scene.id || scene.id !== stats.id || metrics.has(scene.id)) throw { code: "invalid" }
      metrics.set(scene.id, stats)
      scenes.push(scene)
    }
    progress(scenes.length, total)
  } while (scenes.length < total)
  return { project: { ...catalog, scenes }, metrics }
}

type Edit = Pick<Scene, "id"> &
  Partial<Pick<Scene, "title" | "heading" | "synopsis" | "status" | "assetIds" | "storylineIds">> & {
    newLineId?: string
  }
type Placement = { storyId: string; beatId: string; sceneId: string }
export type CardWrite =
  | { order: Order }
  | ReturnType<typeof cardPatch>

// Cards carry excerpts and a union of cast and listeners. Those display
// fields cannot be written back as scene contents or explicit cast credits.
export function cardPatch(base: Project, draft: Project) {
  const before = new Map(base.scenes.map((s) => [s.id, s]))
  const edits: Edit[] = []
  const notes: { id: string; before: string; after: string }[] = []
  const continuations: { source: string; id: string; target: string }[] = []
  const added = new Set<string>()
  const existingFiles = new Set(base.assets?.map((a) => a.id))
  for (const s of draft.scenes) {
    const was = before.get(s.id)
    if (s === was) continue
    const edit: Edit = { id: s.id }
    if (!was) {
      added.add(s.id)
      edit.newLineId = s.blocks[0].id
    }
    if (s.notes !== undefined && (was?.notes ?? "") !== s.notes)
      notes.push({ id: s.id, before: was?.notes ?? "", after: s.notes })
    if (!was?.choices.length && s.choices.length === 1) {
      const { id, target } = s.choices[0]
      continuations.push({ source: s.id, id, target })
    }
    if (was?.title !== s.title) edit.title = s.title
    if (was?.heading !== s.heading) edit.heading = s.heading
    if (was?.synopsis !== s.synopsis) edit.synopsis = s.synopsis
    if (was?.status !== s.status) edit.status = s.status
    if (was?.storylineIds !== s.storylineIds) edit.storylineIds = s.storylineIds ?? []
    if (was?.assetIds !== s.assetIds) edit.assetIds = s.assetIds ?? []
    if (Object.keys(edit).length > 1) edits.push(edit)
  }
  const placements: Placement[] = []
  for (const story of draft.storylines ?? []) {
    for (const beat of story.beats)
      if (beat.sceneId && added.has(beat.sceneId))
        placements.push({ storyId: story.id, beatId: beat.id, sceneId: beat.sceneId })
  }
  const assets = (draft.assets ?? []).filter((file) => !existingFiles.has(file.id))
  return {
    edits,
    assets,
    placements,
    notes,
    continuations,
    startSceneId: draft.startSceneId !== base.startSceneId ? draft.startSceneId : undefined,
    outline: draft.outline !== base.outline ? draft.outline : undefined,
  }
}

export function orderedCards(project: Project, order: Order) {
  const groups = new Map(groupIndex(outlineTree(project)).map(({ group }) => [group.id, group]))
  function fill(nodes: Order): OutlineItem[] {
    return nodes.map((item) => {
      if (item.type === "scene") return item
      const group = groups.get(item.id)
      if (!group) throw { code: "conflict" }
      return { ...group, children: fill(item.children) }
    })
  }
  const next = organize(project, fill(order))
  if (next === project) throw { code: "invalid" }
  return next
}
