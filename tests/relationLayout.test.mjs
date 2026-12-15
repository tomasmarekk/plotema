import test from "node:test"
import assert from "node:assert/strict"
import {
  arrange,
  captions,
  centerOn,
  clearLayout,
  endpoint,
  fitMap,
  moveNode,
  pageSize,
  zoomMap,
} from "../src/relationLayout.ts"

const desktop = { width: 850, height: 600 }

function expectSeparated(boxes) {
  boxes.forEach((card, i) => {
    for (const other of boxes.slice(0, i)) {
      assert.ok(
        Math.abs(card.x - other.x) >= (card.width + other.width) / 2 + 7 ||
          Math.abs(card.y - other.y) >= (card.height + other.height) / 2 + 7,
      )
    }
  })
}

test("all cast sizes fit on each side of the mobile and desktop breakpoints", () => {
  for (const width of [290, 390, 559, 560, 710, 850, 1440]) {
    for (const height of [240, 310, 349, 350, 460, 600, 1080]) {
      const size = { width, height }
      for (let i = 1; i <= pageSize(size); i++) {
        const nodes = arrange(size, i)
        assert.equal(nodes.length, 1 + i)
        assert.ok(clearLayout(nodes))
        const labels = captions(nodes, new Array(i).fill(true))
        expectSeparated([...nodes, ...labels.filter(Boolean)])
        const camera = fitMap(nodes, size)
        for (const node of nodes) {
          const x = camera.x + node.x * camera.zoom,
            y = camera.y + node.y * camera.zoom
          assert.ok(Math.min(x, width - x) > (node.width * camera.zoom) / 2)
          assert.ok(Math.min(y, height - y) > (node.height * camera.zoom) / 2)
        }
      }
    }
  }
})

test("captions stay on their own spokes with free space for both arrowheads", () => {
  const [focus, ...actors] = arrange(desktop, 8)
  const labels = captions([focus, ...actors], [true, true, true, true, true, true, true, false])
  assert.equal(labels.filter(Boolean).length, 7)
  assert.equal(labels[7], undefined)
  actors.forEach((actor, i) => {
    const start = endpoint(focus, actor),
      end = endpoint(actor, focus)
    assert.ok(Math.hypot(start.x - end.x, start.y - end.y) > 25)
    const label = labels[i]
    if (label) {
      const cross = (label.x - start.x) * (end.y - start.y) - (label.y - start.y) * (end.x - start.x)
      assert.ok(Math.abs(cross) < 1e-8)
      for (const tip of [start, end]) {
        assert.ok(
          Math.abs(label.x - tip.x) > label.width / 2 + 10 ||
            Math.abs(label.y - tip.y) > label.height / 2 + 10,
        )
      }
    }
  })
})

test("a narrow map falls back to in-card captions where edge labels do not fit", () => {
  const size = { width: 390, height: 270 }
  assert.equal(pageSize(size), 4)
  assert.equal(pageSize({ width: 830, height: 300 }), 6)
  assert.equal(pageSize(desktop), 8)
  const nodes = arrange(size, 4)
  assert.equal(captions(nodes, [true, true, true, true]).filter(Boolean).length, 0)
})

test("dragging keeps distant cards visible even when the new card itself fits", () => {
  const original = arrange(desktop, 2)
  const moved = moveNode(original, 1, { x: original[2].x * 2, y: original[2].y * 2 })
  assert.ok(clearLayout(moved))
  assert.ok(moved[1].x < 0)
  const free = moveNode(original, 1, { x: -291, y: 30 })
  assert.equal(free[1].x, -291)
  assert.equal(free[1].y, 30)
  assert.deepEqual(original, arrange(desktop, 2))
})

test("moving the focus and its peers cannot hide a label or card, even at large offsets", () => {
  let nodes = arrange(desktop, 8)
  for (let i = 0; i < 220; i++) {
    const target = i % 2 ? nodes[(i + 2) % nodes.length] : { x: Math.cos(i) * 680, y: Math.sin(i) * 490 }
    nodes = moveNode(nodes, i % nodes.length, target)
    assert.ok(clearLayout(nodes))
    const labels = captions(nodes, Array(8).fill(true))
    expectSeparated([...nodes, ...labels.filter(Boolean)])
  }
})

test("pointer zoom preserves the world coordinate under the cursor and can recenter", () => {
  const nodes = arrange(desktop, 5),
    view = fitMap(nodes, desktop)
  const point = { x: 170, y: 88 }
  const camera = zoomMap(view, point, 3)
  for (const key of ["x", "y"]) {
    assert.ok(
      Math.abs((point[key] - camera[key]) / camera.zoom - (point[key] - view[key]) / view.zoom) < 1e-8,
    )
  }
  assert.equal(camera.zoom, 2.5)
  assert.equal(zoomMap(camera, point, 0.001).zoom, 0.26)
  const centered = centerOn(nodes[2], desktop, camera.zoom)
  assert.equal(centered.x + nodes[2].x * centered.zoom, desktop.width / 2)
  assert.equal(centered.y + nodes[2].y * centered.zoom, desktop.height / 2)
})
