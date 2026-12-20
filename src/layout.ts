import type { Choice, Project, Scene } from "./model"

export type Point = { x: number; y: number }
export type Size = { width: number; height: number }
export type View = Point & { zoom: number }
export type Box = Point & Size
export type SceneNode = Box & { scene: Scene; index: number; ports: number[]; hidden?: number }

// Below this scale, a 28-unit control would be smaller than 24 screen pixels.
export const detailZoom = 0.87
export const nodeWidth = 212
export const headerHeight = 38
export const scriptWidth = 354
export const rowHeight = (c: Choice) =>
  c.condition ||
  c.effect ||
  c.once ||
  c.prior?.tests.length ||
  c.logic?.tests.length ||
  c.logic?.effects.length
    ? 44
    : 28

// Ports are ordered in world units and already include the script panel and
// variable row heights. Keep one neighboring row at either end for partial rows.
export function choiceWindow({ scene, ports, y }: SceneNode, viewport: Box) {
  const { choices } = scene
  if (ports.length <= 64) return { choices, before: 0, after: 0 }
  function lowerBound(value: number) {
    let lo = 0,
      hi = ports.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (ports[mid] < value) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const top = viewport.y - y
  const first = Math.max(0, lowerBound(top) - 1)
  const end = Math.min(ports.length, lowerBound(top + viewport.height) + 1)
  const start = (i: number) => ports[i] - rowHeight(choices[i]) / 2
  return {
    choices: choices.slice(first, end),
    before: start(first) - start(0),
    after: end === ports.length ? 0 : ports.at(-1)! + rowHeight(choices.at(-1)!) / 2 - start(end),
  }
}

export type BoundaryLink = {
  direction: "incoming" | "outgoing"
  source: Scene
  target: Scene
  choice: Choice
}

// Keep the original scene objects and all their choices. Only the set of
// nodes passed to the layout engine changes when a group is selected.
export function graphSlice(
  project: Pick<Project, "scenes" | "startSceneId">,
  group?: { start: number; count: number },
) {
  const all = project.scenes
  const offset = group?.start ?? 0
  const scenes = group ? all.slice(offset, offset + group.count) : all
  const lookup = new Map(all.map((scene, index) => [scene.id, { scene, index }]))
  const contains = (id: string) => {
    const index = lookup.get(id)?.index
    return index !== undefined && index >= offset && index < offset + scenes.length
  }
  const links: BoundaryLink[] = []
  const incoming = new Map<string, BoundaryLink[]>()
  if (group && scenes.length) {
    for (const source of all) {
      const local = contains(source.id)
      for (const choice of source.choices) {
        const target = lookup.get(choice.target)?.scene
        if (!target || local === contains(target.id)) continue
        const link: BoundaryLink = { direction: local ? "outgoing" : "incoming", source, target, choice }
        links.push(link)
        if (!local) {
          const entries = incoming.get(target.id) ?? []
          entries.push(link)
          incoming.set(target.id, entries)
        }
      }
    }
  }
  const start = project.startSceneId || all[0]?.id
  const entry = contains(start) ? start : (scenes.find((s) => incoming.has(s.id))?.id ?? scenes[0]?.id)
  return { scenes, lookup, contains, links, incoming, offset, start, entry }
}

export function graphLayoutKey(projectId: string, scope?: string) {
  return scope ? "plotema.graph.group/" + JSON.stringify([projectId, scope]) : "plotema.graph." + projectId
}

// Reverse DFS finishing order gives a forward order after ignoring cycle edges.
// Iterative traversal also handles a screenplay with thousands of linked scenes.
function columns(scenes: Scene[], entry?: string) {
  if (!scenes.length) return []
  const lookup = new Map(scenes.map((s, i) => [s.id, i]))
  const origin = entry ? (lookup.get(entry) ?? 0) : 0
  const edges = scenes.map((s) => s.choices.map((c) => lookup.get(c.target)).filter((i) => i !== undefined))
  const visited = new Set<number>(),
    order: number[] = []
  for (let index = -1; index < scenes.length; index++) {
    const root = index < 0 ? origin : index
    if (visited.has(root)) continue
    const stack = [{ node: root, next: 0 }]
    visited.add(root)
    while (stack.length) {
      const top = stack[stack.length - 1]
      const next = edges[top.node][top.next++]
      if (next === undefined) {
        order.push(top.node)
        stack.pop()
      } else if (!visited.has(next)) {
        visited.add(next)
        stack.push({ node: next, next: 0 })
      }
    }
  }
  const depths = scenes.map(() => 0)
  visited.clear()
  for (const i of order.reverse()) {
    visited.add(i)
    for (const j of edges[i]) {
      if (!visited.has(j) && j !== origin) depths[j] = Math.max(depths[j], depths[i] + 1)
    }
  }
  return depths
}

type Expanded = { id: string; height: number }
function measure(scene: Scene, expanded?: Expanded) {
  const editor = expanded?.id === scene.id
  let height = headerHeight + (editor ? expanded.height : 0)
  const ports = scene.choices.map((choice) => {
    const row = rowHeight(choice)
    height += row
    return height - row / 2
  })
  if (!ports.length) height += 28
  return { width: editor ? scriptWidth : nodeWidth, height, ports }
}

export function layoutScenes(
  scenes: Scene[],
  expanded?: Expanded,
  entry?: string,
  external?: ReadonlyMap<string, number>,
): SceneNode[] {
  const depths = columns(scenes, entry)
  const column = expanded && depths[scenes.findIndex((s) => s.id === expanded.id)]
  const heights = new Map<number, number>()
  const nodes = scenes.map((scene, index) => {
    const depth = depths[index]
    const tile = measure(scene, expanded)
    const hidden = external?.get(scene.id)
    // An external link replaces the empty-state row on an otherwise empty tile.
    if (hidden && tile.ports.length) tile.height += 28
    const y = heights.get(depth) ?? 0
    heights.set(depth, y + tile.height + 60)
    const x =
      depth * (nodeWidth + 72) + (column !== undefined && depth > column ? scriptWidth - nodeWidth : 0)
    return { scene, index, ...tile, x, y, ...(hidden ? { hidden } : {}) }
  })
  for (const node of nodes) node.y -= ((heights.get(depths[node.index]) ?? 0) - 60) / 2
  return nodes
}

// Only the selected tile and the choices entering or leaving it are visible.
// Keep manuscript indices for numbering. A two-way neighbor belongs to the
// right column once, with its return choice still pointing to the center.
export function directLayout(
  scenes: Scene[],
  selected: string,
  expanded?: Expanded,
  directory?: ReadonlyMap<string, { position: number; choices: number }>,
  canvasWidth = 0,
): SceneNode[] {
  const active = scenes.find((s) => s.id === selected)
  if (!active) return []
  const targets = new Map<string, number>()
  for (const { target } of active.choices) if (!targets.has(target)) targets.set(target, targets.size)
  const rows: SceneNode[][] = [[], [], []]
  // Give long titles and five-digit scene numbers the spare horizontal space.
  const width = Math.min(320, Math.max(nodeWidth, Math.floor((canvasWidth - 180) / 3)))
  const next = expanded?.id === selected ? scriptWidth : width
  for (const [index, original] of scenes.entries()) {
    const main = original === active
    const dest = targets.has(original.id)
    const choices = main ? original.choices : original.choices.filter((c) => c.target === selected)
    if (!main && !dest && !choices.length) continue
    // A paged map carries only visible routes. Preserve absolute numbering
    // and distinguish an unshown menu from a real ending.
    const row = directory?.get(original.id)
    const hidden = (row?.choices ?? original.choices.length) - choices.length
    const scene = hidden ? { ...original, choices } : original
    const tile = measure(scene, expanded)
    tile.width = Math.max(width, tile.width)
    if (hidden && choices.length) tile.height += 28
    const column = main ? 1 : dest ? 2 : 0
    const x = [-tile.width - 72, 0, next + 72][column]
    rows[column].push({ ...tile, scene, index: row?.position ?? index, hidden, x, y: 0 })
  }
  // Match destination order to the outgoing ports, including return jumps.
  rows[2].sort((a, b) => targets.get(a.scene.id)! - targets.get(b.scene.id)!)
  for (const column of rows) {
    let top = -(column.reduce((sum, n) => sum + n.height + 60, 0) - 60) / 2
    for (const node of column) {
      node.y = top
      top += node.height + 60
    }
  }
  return rows.flat()
}

export function bounds(nodes: Box[]): Box {
  if (!nodes.length) return { x: 0, y: 0, width: 1, height: 1 }
  let x = Infinity,
    y = Infinity,
    right = -Infinity,
    bottom = -Infinity
  for (const node of nodes) {
    x = Math.min(x, node.x)
    y = Math.min(y, node.y)
    right = Math.max(right, node.x + node.width)
    bottom = Math.max(bottom, node.y + node.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}

export function centerView(area: Box, size: Size, zoom: number): View {
  return {
    x: size.width / 2 - (area.x + area.width / 2) * zoom,
    y: size.height / 2 - (area.y + area.height / 2) * zoom,
    zoom,
  }
}

export function fitView(area: Box, size: Size): View {
  const margin = 44
  const zoom = Math.min(
    1.2,
    Math.max(1, size.width) / (area.width + margin * 2),
    Math.max(1, size.height) / (area.height + margin * 2),
  )
  return centerView(area, size, zoom)
}

// Project the complete world into a fixed SVG coordinate system. The visible
// rectangle is clipped so that a very wide viewport still has a visible border.
export const miniSize = { width: 174, height: 104 }
export function miniProjection(area: Box) {
  const zoom = Math.min(
    (miniSize.width - 16) / Math.max(1, area.width),
    (miniSize.height - 16) / Math.max(1, area.height),
  )
  return centerView(area, miniSize, zoom)
}

export function miniViewport(map: View, view: View, size: Size): Box {
  const k = map.zoom / view.zoom
  const left = map.x - k * view.x,
    top = map.y - k * view.y
  const x = Math.max(1, Math.min(miniSize.width - 4, left))
  const y = Math.max(1, Math.min(miniSize.height - 4, top))
  return {
    x,
    y,
    width: Math.max(3, Math.min(miniSize.width - 1, left + k * size.width) - x),
    height: Math.max(3, Math.min(miniSize.height - 1, top + k * size.height) - y),
  }
}

export function miniCenter(area: Box, point: Point, size: Size, zoom: number): View {
  const map = miniProjection(area)
  const x = Math.max(area.x, Math.min(area.x + area.width, (point.x - map.x) / map.zoom))
  const y = Math.max(area.y, Math.min(area.y + area.height, (point.y - map.y) / map.zoom))
  return centerView({ x, y, width: 0, height: 0 }, size, zoom)
}

export function zoomAt(view: View, point: Point, factor: number): View {
  const zoom = Math.min(2, Math.max(Math.min(view.zoom, 0.1), view.zoom * factor))
  return {
    x: point.x - ((point.x - view.x) * zoom) / view.zoom,
    y: point.y - ((point.y - view.y) * zoom) / view.zoom,
    zoom,
  }
}

export function linkPath(from: Point, to: Point, detourY: number) {
  const bend = Math.max(32, (to.x - from.x) * 0.5)
  const { x, y } = from
  if (to.x - x >= 50 && to.x - x < nodeWidth + 72)
    return `M${x},${y} C${x + bend},${y} ${to.x - bend},${to.y} ${to.x},${to.y}`
  // Return links, self loops and jumps over an intervening column travel outside it.
  const bendX = to.x - x >= 50 ? 12 : -12
  return `M${x},${y} q24,0 24,-18 V${detourY + 12} q0,-12 ${bendX},-12 H${to.x - 24 - bendX} q${bendX},0 ${bendX},12 V${to.y - 14} q0,14 24,14`
}

// Saved arrangements are local preferences, not part of the project format.
export function parsePositions(raw: string | null): Map<string, Point> {
  const positions = new Map<string, Point>()
  if (!raw) return positions
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return positions
  }
  if (!Array.isArray(data)) return positions
  for (const entry of data) {
    if (!Array.isArray(entry)) continue
    const [id, point] = entry
    if (typeof id !== "string" || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
    if (Math.abs(point.x) <= 1e7 && Math.abs(point.y) <= 1e7) positions.set(id, { x: point.x, y: point.y })
  }
  return positions
}
