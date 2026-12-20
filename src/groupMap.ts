import type { Choice, OutlineItem, Project, Scene } from "./model.ts"
import {
  bounds,
  centerView,
  detailZoom,
  fitView,
  graphSlice,
  parsePositions,
  type Box,
  type Size,
  type Point,
} from "./layout.ts"
import { groupIndex, identify, outlineTree, type GroupEntry } from "./outline.ts"

export function groupLayoutKey(project: string, scope: string) {
  return "plotema.graph.level/" + JSON.stringify([project, scope])
}

export type GroupNode = {
  item: OutlineItem
  parent?: GroupEntry
  count: number
  start: number
  links: Map<string, { source: Scene; target: Scene; choice: Choice }[]>
}

// Replace only open groups with their children. Every scene in the scope
// belongs to exactly one visible tile, even when siblings use different depths.
export function groupMap(project: Project, scope: string, expanded: ReadonlySet<string> = new Set()) {
  const tree = outlineTree(project)
  const groups = new Map(groupIndex(tree).map((entry) => [entry.group.id, entry]))
  const current = groups.get(scope)
  const slice = graphSlice(project, current)
  const nodes = new Map<string, GroupNode>()
  const owner = new Map<string, string>()
  const projected = new Map<string, Scene>()

  const opened = new Map<string, GroupEntry>()
  function projectItems(items: OutlineItem[], parent?: GroupEntry) {
    for (const item of items) {
      const id = identify(item)
      if (item.type === "group") {
        const entry = groups.get(item.id)!
        if (expanded.has(item.id) && item.children.length) {
          opened.set(item.id, entry)
          projectItems(item.children, entry)
          continue
        }
        const { start, count } = entry
        nodes.set(id, { item, parent, start, count, links: new Map() })
        for (let i = start; i < start + count; i++) owner.set(project.scenes[i].id, id)
        projected.set(id, {
          id,
          title: item.title,
          synopsis: item.summary,
          status: "draft",
          heading: "",
          notes: "",
          blocks: [],
          choices: [],
        })
      } else {
        const { scene, index } = slice.lookup.get(item.id)!
        nodes.set(id, { item, parent, start: index, count: 1, links: new Map() })
        owner.set(item.id, id)
        projected.set(id, { ...scene, id, blocks: [], choices: [] })
      }
    }
  }
  projectItems(current?.group.children ?? tree)

  // Keep the first occurrence of each destination in choice order. The
  // stable port belongs to the pair of nodes, independent of any one route.
  for (const source of slice.scenes) {
    const from = owner.get(source.id)!
    const node = nodes.get(from)!
    for (const choice of source.choices) {
      const to = owner.get(choice.target)
      if (!to || (from === to && node.item.type === "group")) continue
      const id = "link/" + from + "/" + to
      const route = { source, target: slice.lookup.get(choice.target)!.scene, choice }
      const routes = node.links.get(id)
      if (routes) routes.push(route)
      else {
        node.links.set(id, [route])
        projected.get(from)!.choices.push({
          id,
          target: to,
          label: projected.get(to)!.title,
          condition: "",
          effect: "",
        })
      }
    }
  }

  return {
    nodes,
    opened,
    scenes: [...projected.values()],
    owner,
    entry: owner.get(slice.entry),
    start: owner.get(slice.start),
  }
}

// A group can own zero scenes, so scene ranges alone cannot identify
// descendants when closing a branch. Follow the actual parent chain.
export function closeBranch(opened: Map<string, GroupEntry>, group: string) {
  const keep = new Set<string>()
  for (const [id, entry] of opened) {
    if (id !== group && (!opened.has(entry.parent) || keep.has(entry.parent))) keep.add(id)
  }
  return keep
}

// groupIndex is in manuscript order. Parents always precede their children.
export function revealScenes(
  groups: GroupEntry[],
  scope: string,
  opened: Iterable<string>,
  indices: number[],
) {
  const next = new Set(opened)
  for (const entry of groups) {
    if (entry.parent !== scope && !next.has(entry.parent)) continue
    if (indices.some((i) => i >= entry.start && i < entry.start + entry.count)) next.add(entry.group.id)
  }
  return next
}

export function readExpanded(raw: string | null): Set<string> {
  try {
    const data: unknown = raw && JSON.parse(raw)
    if (Array.isArray(data)) return new Set(data.filter((id): id is string => typeof id === "string"))
  } catch {
    // Invalid view preferences cannot prevent a project from opening.
  }
  return new Set()
}

// When there is room, frame the surrounding chapters too. Keep the top
// of a tall tile readable and avoid an empty half-screen at either end.
export function detailView(area: Box, size: Size, first: Box, second?: Box) {
  const overview = fitView(area, size)
  if (overview.zoom >= detailZoom) return centerView(area, size, Math.min(1, overview.zoom))
  const pair = second && bounds([first, second])
  const fit = pair && fitView(pair, size)
  const span =
    pair && fit && fit.zoom >= detailZoom
      ? pair
      : { ...first, height: Math.min(first.height, Math.max(64, size.height - 100)) }
  const zoom =
    span === pair && fit
      ? Math.min(1, fit.zoom)
      : Math.min(1, Math.max(detailZoom, (size.width - 12) / first.width))
  const view = centerView(span, size, zoom)
  function shift(pos: number, offset: number, length: number, viewport: number, visible: number) {
    const margin = Math.max(0, Math.min(36, (viewport - visible * zoom) / 2))
    const end = viewport - (offset + length) * zoom - margin,
      start = margin - offset * zoom
    return end > start ? (end + start) / 2 : Math.max(end, Math.min(start, pos))
  }
  view.x = shift(view.x, area.x, area.width, size.width, span.width)
  view.y = shift(view.y, area.y, area.height, size.height, span.height)
  return view
}

// Keep a single custom placement for the mixed view in this scope.
// A placement belongs to its exact set of open groups. Applying it
// after another branch opens can put new tiles under a previous one.
export function readPlacements(raw: string | null, shape?: string) {
  if (!shape) return parsePositions(raw)
  if (raw) {
    try {
      const data = JSON.parse(raw)
      if (data?.shape === shape && typeof data.positions === "string") return parsePositions(data.positions)
    } catch {
      // The automatic layout is safe when local storage is damaged.
    }
  }
  return new Map<string, Point>()
}

export function writePlacements(points: Map<string, Point>, shape?: string) {
  const positions = JSON.stringify([...points])
  return shape ? JSON.stringify({ shape, positions }) : positions
}
