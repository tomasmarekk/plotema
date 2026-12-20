import type { OutlineGroup, OutlineItem, Project, Scene } from "./model"

export const maxGroupDepth = 12
export const groupLimit = 10000
export const sceneLimit = 10000
export const sceneCapacity = (project: Pick<Project, "paged">) => project.paged ? 20000 : sceneLimit
const encoder = new TextEncoder()
export function validTitle(value: string) {
  return !!value.trim() && !/\p{Cc}/u.test(value) && encoder.encode(value).length <= 1024
}
export function canAddScene(project: Project, scene: Scene) {
  return (
    project.scenes.length < sceneCapacity(project) &&
    validTitle(scene.title) &&
    !project.scenes.some((s) => s.id === scene.id)
  )
}
export type Reference = Pick<OutlineItem, "type" | "id">
export type Position = { parent: string; index: number }
export type GroupEntry = { group: OutlineGroup; path: string[]; parent: string; start: number; count: number }

export function outlineTree(project: Project): OutlineItem[] {
  if (project.outline) return project.outline
  // Older files stored consecutive sections. Separate runs can have identical titles.
  const items: OutlineItem[] = []
  let current: OutlineGroup | undefined
  for (const [index, scene] of project.scenes.entries()) {
    const title = scene.section?.trim()
    const node: OutlineItem = { type: "scene", id: scene.id }
    if (!title) {
      current = undefined
      items.push(node)
      continue
    }
    if (title !== current?.title) {
      current = { type: "group", id: "section-" + index, title, kind: "chapter", summary: "", children: [] }
      items.push(current)
    }
    current.children.push(node)
  }
  return items
}

export function groupIndex(items: OutlineItem[]): GroupEntry[] {
  const result: GroupEntry[] = []
  let cursor = 0
  function walk(nodes: OutlineItem[], parent: string, path: string[]) {
    for (const node of nodes) {
      if (node.type === "scene") {
        cursor++
        continue
      }
      const entry = { group: node, path: [...path, node.title], parent, start: cursor, count: 0 }
      result.push(entry)
      walk(node.children, node.id, entry.path)
      entry.count = cursor - entry.start
    }
  }
  walk(items, "", [])
  return result
}

export function pathToScene(tree: OutlineItem[], id: string): OutlineGroup[] {
  const path: OutlineGroup[] = []
  function visit(nodes: OutlineItem[]): boolean {
    for (const item of nodes) {
      if (item.type === "scene") {
        if (item.id === id) return true
      } else {
        path.push(item)
        if (visit(item.children)) return true
        path.pop()
      }
    }
    return false
  }
  visit(tree)
  return path
}

export function sceneStart(project: Project): string {
  return project.startSceneId ?? project.scenes[0].id
}
export function identify(node: Reference) {
  return node.type + "/" + node.id
}
export function locate(items: OutlineItem[], node: Reference, parent = ""): Position | undefined {
  for (const [index, entry] of items.entries()) {
    if (entry.id === node.id && entry.type === node.type) return { parent, index }
    if (entry.type === "group") {
      const found = locate(entry.children, node, entry.id)
      if (found) return found
    }
  }
  return undefined
}

export function siblings(tree: OutlineItem[], parent: string) {
  return parent ? groupIndex(tree).find((e) => e.group.id === parent)?.group.children : tree
}
export function groupHeight(item: OutlineItem): number {
  if (item.type === "scene") return 0
  return 1 + item.children.reduce((height, child) => Math.max(height, groupHeight(child)), 0)
}

// Moving a group changes editorial order. The playback entry and choice IDs remain independent.
// A structural command is committed in one change, so undo cannot expose a half-moved subtree.
export function organize(project: Project, outline: OutlineItem[]): Project {
  const available = new Map(project.scenes.map((s) => [s.id, s]))
  const scenes: Scene[] = []
  const ids = new Set<string>()
  function collect(items: OutlineItem[], section?: string, depth = 0): boolean {
    if (depth > maxGroupDepth) return false
    for (const node of items) {
      if (node.type === "group") {
        if (
          !validTitle(node.title) ||
          !/^[a-zA-Z0-9._-]{1,128}$/.test(node.id) ||
          ids.has(node.id) ||
          ids.size >= groupLimit
        )
          return false
        ids.add(node.id)
        if (!collect(node.children, node.title, depth + 1)) return false
      } else {
        const s = available.get(node.id)
        if (!s) return false
        available.delete(node.id)
        scenes.push(s.section === section ? s : { ...s, section })
      }
    }
    return true
  }
  if (!collect(outline) || available.size || !scenes.length) return project
  const start = sceneStart(project)
  return {
    ...project,
    outline,
    scenes,
    startSceneId: project.startSceneId ?? (scenes[0].id === start ? undefined : start),
  }
}

// Copy the structure only. Scene text, media and line metadata do not participate in this copy.
function copy(items: OutlineItem[]): OutlineItem[] {
  return items.map((node) => (node.type === "scene" ? node : { ...node, children: copy(node.children) }))
}
export function destinations(items: OutlineItem[], node: OutlineItem) {
  const excluded = new Set<string>()
  if (node.type === "group") for (const e of groupIndex([node])) excluded.add(e.group.id)
  const max = maxGroupDepth - groupHeight(node)
  return groupIndex(items).filter((e) => e.path.length <= max && !excluded.has(e.group.id))
}

// Positions are gaps in the original list, so the end of a list is always index = length.
export function relocate(project: Project, ref: Reference, to: Position): Project {
  const tree = copy(outlineTree(project))
  const from = locate(tree, ref)
  if (!from || to.index < 0 || !Number.isInteger(to.index)) return project
  const source = siblings(tree, from.parent)!,
    target = siblings(tree, to.parent)
  if (!target || to.index > target.length) return project
  const at = to.index - (target === source && from.index < to.index ? 1 : 0)
  if (target === source && at === from.index) return project
  const item = source[from.index]
  if (to.parent && !destinations(tree, item).some((e) => e.group.id === to.parent)) return project
  source.splice(from.index, 1)
  target.splice(at, 0, item)
  return organize(project, tree)
}
export function nudgeScene(project: Project, id: string, delta: -1 | 1) {
  const idx = project.scenes.findIndex((s) => s.id === id)
  const anchor = project.scenes[idx + delta]
  if (idx < 0 || !anchor) return project
  const to = locate(outlineTree(project), { type: "scene", id: anchor.id })!
  return relocate(project, { type: "scene", id }, { ...to, index: to.index + (delta > 0 ? 1 : 0) })
}

export function putGroup(
  project: Project,
  group: OutlineGroup,
  parent: string,
  range?: [number, number],
): Project {
  const tree = copy(outlineTree(project))
  const target = siblings(tree, parent)
  if (!target) return project
  const current = locate(tree, group)
  if (current) {
    const peers = siblings(tree, current.parent)!
    const node = peers[current.index] as OutlineGroup
    if (target !== peers) return project
    peers[current.index] = { ...group, children: node.children }
  } else if (range) {
    const [start, end] = range
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end >= target.length
    )
      return project
    const children = target.splice(start, end - start + 1)
    target.splice(start, 0, { ...group, children })
  } else target.push({ ...group, children: [] })
  return organize(project, tree)
}
export function ungroup(project: Project, id: string): Project {
  const tree = copy(outlineTree(project))
  const from = locate(tree, { type: "group", id })
  if (!from) return project
  const list = siblings(tree, from.parent)!
  const group = list[from.index] as OutlineGroup
  list.splice(from.index, 1, ...group.children)
  return organize(project, tree)
}
export function insertScene(project: Project, scene: Scene, target: Position, link = false): Project {
  if (!canAddScene(project, scene)) return project
  const tree = copy(outlineTree(project))
  const list = siblings(tree, target.parent)
  if (!list || !Number.isInteger(target.index) || target.index < 0 || target.index > list.length)
    return project
  list.splice(target.index, 0, { type: "scene", id: scene.id })
  const expanded = { ...project, scenes: [...project.scenes, scene] }
  const next = organize(expanded, tree)
  if (next === expanded) return project
  if (!link) return next
  const index = next.scenes.findIndex((s) => s.id === scene.id)
  const previous = next.scenes[index - 1]
  if (!previous || previous.choices.length) return next
  next.scenes[index - 1] = {
    ...previous,
    choices: [{ id: crypto.randomUUID(), target: scene.id, label: "", condition: "", effect: "" }],
  }
  return next
}
export function insertAfter(tree: OutlineItem[], id: string, newId: string) {
  const next = copy(tree)
  const at = locate(next, { type: "scene", id })!
  siblings(next, at.parent)!.splice(at.index + 1, 0, { type: "scene", id: newId })
  return next
}
export function excludeScene(items: OutlineItem[], id: string): OutlineItem[] {
  return items
    .filter((n) => n.type !== "scene" || n.id !== id)
    .map((n) => (n.type === "scene" ? n : { ...n, children: excludeScene(n.children, id) }))
}
export type OutlineRow = {
  node: OutlineItem
  key: string
  parent: string
  position: number
  depth: number
  index: number
  count: number
  title: string
  scene?: Scene
  matches: boolean
}
export function flattenOutline(
  project: Project,
  tree: OutlineItem[],
  closed: Set<string>,
  matches?: Set<string>,
  query = "",
): OutlineRow[] {
  const rows: OutlineRow[] = []
  const q = query.toLocaleLowerCase().trim()
  let index = 0
  function visit(nodes: OutlineItem[], parent: string, depth: number, hidden: boolean) {
    let any = false
    nodes.forEach((node, position) => {
      const key = identify(node)
      if (node.type === "scene") {
        const scene = project.scenes[index++]
        if (matches && !matches.has(scene.id)) return
        if (!hidden)
          rows.push({
            node,
            key,
            parent,
            position,
            depth,
            index: index - 1,
            count: 1,
            title: scene.title,
            scene,
            matches: true,
          })
        any = true
      } else {
        const hit = !!q && [node.title, node.summary].some((v) => v.toLocaleLowerCase().includes(q))
        const row: OutlineRow = {
          node,
          key,
          parent,
          position,
          depth,
          index,
          count: 0,
          title: node.title,
          matches: hit,
        }
        const before = rows.length
        if (!hidden) rows.push(row)
        const found = visit(node.children, node.id, depth + 1, hidden || (!matches && closed.has(node.id)))
        row.count = index - row.index
        if (matches && !found && !hit) rows.length = before
        else any = true
      }
    })
    return any
  }
  visit(tree, "", 0, false)
  return rows
}

export type Counts = { words: number; lines: number; choices: number; approved: number }
export function metrics(
  project: Project,
  tree: OutlineItem[],
  measured?: ReadonlyMap<string, Pick<Counts, "words" | "lines">>,
) {
  const map = new Map<string, Counts>()
  const empty = () => ({ words: 0, lines: 0, choices: 0, approved: 0 })
  let index = 0
  function visit(items: OutlineItem[]): Counts {
    const sum = empty()
    for (const node of items) {
      let value: Counts
      if (node.type === "group") value = visit(node.children)
      else {
        const s = project.scenes[index++]
        value = { ...empty(), choices: s.choices.length, approved: Number(s.status === "final") }
        const exact = measured?.get(s.id)
        if (exact) {
          value.words = exact.words
          value.lines = exact.lines
        } else {
          for (const b of s.blocks) {
            value.words += b.text.match(/\S+/gu)?.length ?? 0
            if (b.kind === "dialogue") value.lines++
          }
        }
      }
      map.set(identify(node), value)
      sum.words += value.words
      sum.lines += value.lines
      sum.choices += value.choices
      sum.approved += value.approved
    }
    return sum
  }
  map.set("", visit(tree))
  return map
}

// Match complete fields only. An excerpt cannot answer a manuscript text query.
export function structureSearch(project: Project, query: string) {
  const pattern = query.trim().toLocaleLowerCase()
  if (!pattern) return project.scenes
  const match = (text?: string) => text?.toLocaleLowerCase().includes(pattern)
  const cast = new Set(project.characters.filter((c) => match(c.name)).map((c) => c.id))
  const places = new Set(project.locations?.filter((p) => match(p.name)).map((p) => p.id))
  const inGroup = new Set<string>()
  for (const { group, start, count } of groupIndex(outlineTree(project))) {
    if (match(group.title) || match(group.summary))
      for (let i = start; i < start + count; i++) inGroup.add(project.scenes[i].id)
  }
  return project.scenes.filter(
    (s) =>
      inGroup.has(s.id) ||
      s.castIds?.some((id) => cast.has(id)) ||
      (s.locationId && places.has(s.locationId)) ||
      [s.title, s.heading, s.synopsis, s.notes, s.id, s.section, s.productionNumber].some(match) ||
      (s.productionNumber && match("#" + s.productionNumber)),
  )
}
