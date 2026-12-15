// Map geometry is in logical pixels, independent of the pan and zoom transform.
// Positions are centers so projecting a link and zooming around a point stay symmetric.
export type Point = { x: number; y: number }
export type Size = { width: number; height: number }
export type Box = Point & Size
export type Camera = Point & { zoom: number }

const clamp = (lo: number, x: number, hi: number) => Math.max(lo, Math.min(hi, x))
const origin = { x: 0, y: 0 }
const person = { width: 168, height: 66 }
const hub: Box = { ...origin, width: 158, height: 116 }

// Keep the portraits legible on a phone. Each page is an independent star.
export function pageSize({ width, height }: Size) {
  if (width < 560) return 4
  if (height < 350) return 6
  return 8
}

export function arrange(size: Size, count: number): Box[] {
  if (!count) return [hub]
  const narrow = pageSize(size) === 4
  const rx = narrow ? clamp(99, size.width * 0.26, 132) : clamp(224, (size.width - 236) / 2, 392)
  const ry = clamp(narrow ? 116 : 128, (size.height - 138) / 2, 252)
  const offsets = (() => {
    if (count === 1) return narrow ? [[0, 1.5]] : [[1.45, 0]]
    const side = Math.min(1, Math.max(0.84, 158 / ry))
    if (count === 2)
      return narrow
        ? [
            [0, -1],
            [0, 1],
          ]
        : [
            [-0.9, -side],
            [0.9, side],
          ]
    if (count === 3)
      return [
        [0, -1],
        [1, side],
        [-1, side],
      ]
    return [
      [-1, -side],
      ...(count > 4 ? [[0, -1]] : []),
      [1, -side],
      ...(count > 6 ? [[1.06, 0]] : []),
      [1, side],
      ...(count > 5 ? [[0, 1]] : []),
      [-1, side],
      ...(count > 7 ? [[-1.06, 0]] : []),
    ]
  })()
  return [hub, ...offsets.map(([x, y]) => ({ x: rx * x, y: ry * y, ...person }))]
}

function overlaps(a: Box, b: Box, padding: number) {
  return (
    Math.abs(a.x - b.x) < (a.width + b.width) / 2 + padding &&
    Math.abs(a.y - b.y) < (a.height + b.height) / 2 + padding
  )
}

// Clip a line segment to a padded rectangle. Intersect both axes before deciding
// whether a connection would be hidden behind another portrait or caption.
function crosses(a: Point, b: Point, box: Box, padding: number) {
  let lo = 0,
    hi = 1
  for (const axis of ["x", "y"] as const) {
    const half = (axis === "x" ? box.width : box.height) / 2 + padding
    const d = b[axis] - a[axis]
    const center = box[axis] - a[axis]
    if (!d) {
      if (Math.abs(center) > half) return false
      continue
    }
    const start = center / d,
      radius = half / Math.abs(d)
    lo = Math.max(lo, start - radius)
    hi = Math.min(hi, start + radius)
    if (lo > hi) return false
  }
  return true
}

export function clearLayout(nodes: Box[]) {
  return nodes.every((node, i) =>
    nodes.every(
      (other, j) =>
        i === j ||
        (!overlaps(node, other, i && j ? 14 : 22) && (!i || !j || !crosses(nodes[0], node, other, 8))),
    ),
  )
}

// Use the last safe position if the pointer would put one card on another.
// Checking the destination first allows lifting a portrait across a spoke.
export function moveNode(nodes: Box[], index: number, target: Point) {
  const current = nodes[index]
  const at = (fraction: number) => {
    const next = nodes.slice()
    next[index] = {
      ...current,
      x: current.x + (target.x - current.x) * fraction,
      y: current.y + (target.y - current.y) * fraction,
    }
    return next
  }
  const goal = at(1)
  if (clearLayout(goal)) return goal
  let low = 0,
    high = 1
  for (let i = 0; i < 10; i++) {
    const mid = (low + high) / 2
    if (clearLayout(at(mid))) low = mid
    else high = mid
  }
  return low ? at(low) : nodes
}

// Leave space for arrowheads. When space runs out the label docks in the peer card.
export function captions(nodes: Box[], linked: boolean[]): (Box | undefined)[] {
  const result: (Box | undefined)[] = []
  const center = nodes[0]
  const peers = nodes.slice(1)
  for (const [i, node] of peers.entries()) {
    let caption: Box | undefined
    if (linked[i]) {
      search: for (const width of [144, 120, 96]) {
        for (const part of [0.54, 0.6, 0.48, 0.66, 0.42]) {
          const box = {
            width,
            height: 26,
            x: center.x + (node.x - center.x) * part,
            y: center.y + (node.y - center.y) * part,
          }
          if (nodes.some((n) => overlaps(box, n, 16))) continue
          if (result.some((other) => other && overlaps(box, other, 8))) continue
          if (peers.some((peer, j) => i !== j && crosses(center, peer, box, 5))) continue
          caption = box
          break search
        }
      }
    }
    result.push(caption)
  }
  return result
}

export function endpoint(from: Box, to: Box) {
  const dx = to.x - from.x,
    dy = to.y - from.y
  const distance = Math.min(from.width / (2 * Math.abs(dx)), from.height / (2 * Math.abs(dy)))
  const ratio = distance + 4 / Math.hypot(dx, dy)
  return { x: from.x + dx * ratio, y: from.y + dy * ratio }
}

export function centerOn(node: Point, size: Size, zoom: number): Camera {
  return {
    x: size.width / 2 - node.x * zoom,
    y: size.height / 2 - node.y * zoom,
    zoom,
  }
}

export function fitMap(nodes: Box[], size: Size) {
  const left = Math.min(...nodes.map((n) => n.x - n.width / 2))
  const right = Math.max(...nodes.map((n) => n.x + n.width / 2))
  const top = Math.min(...nodes.map((n) => n.y - n.height / 2))
  const bottom = Math.max(...nodes.map((n) => n.y + n.height / 2))
  const zoom = Math.min(1.16, size.width / (right - left + 36), size.height / (bottom - top + 36))
  return centerOn({ x: (left + right) / 2, y: (top + bottom) / 2 }, size, zoom)
}

export function zoomMap(view: Camera, point: Point, factor: number) {
  const zoom = clamp(0.26, view.zoom * factor, 2.5)
  return {
    zoom,
    x: point.x - ((point.x - view.x) * zoom) / view.zoom,
    y: point.y - ((point.y - view.y) * zoom) / view.zoom,
  }
}
