import assert from "node:assert/strict"
import test from "node:test"
import { arrangeLabels, fitDrawing, gridSquare, projectPoint } from "../src/planGeometry.ts"

const frame = Object.freeze({ x: 44, y: 104, width: 776, height: 682 })
const point = (x, y) => ({ x, y })

function near(a, b) {
  assert.ok(Math.abs(a - b) < 1e-8, `Expected ${b}, received ${a}`)
}

function checkBadges(anchors, box = frame) {
  const original = structuredClone(anchors)
  const badges = arrangeLabels(anchors, box)
  assert.deepEqual(anchors, original, "The original targets must remain available for the leader lines")
  assert.equal(badges.length, anchors.length)
  assert.deepEqual(arrangeLabels(original, box), badges, "Preview and export must agree")
  for (const [i, { x, y }] of badges.entries()) {
    assert.ok(x - 18 >= box.x && x + 18 <= box.x + box.width, `Badge ${i} crosses a vertical edge`)
    assert.ok(y - 13 >= box.y && y + 13 <= box.y + box.height, `Badge ${i} crosses a horizontal edge`)
    for (let j = 0; j < i; j++) {
      assert.ok(
        Math.abs(x - badges[j].x) >= 38 || Math.abs(y - badges[j].y) >= 28,
        `Badges ${i} and ${j} overlap`,
      )
    }
  }
  return badges
}

test("the printed grid runs A1 to H6 with inclusive right and bottom boundaries", () => {
  assert.equal(gridSquare(point(0, 0)), "A1")
  assert.equal(gridSquare(point(1, 0)), "H1")
  assert.equal(gridSquare(point(0, 1)), "A6")
  assert.equal(gridSquare(point(1, 1)), "H6")
  assert.equal(gridSquare(point(0.5 - Number.EPSILON, 0.5 - Number.EPSILON)), "D3")
  assert.equal(gridSquare(point(0.5, 0.5)), "E4")
  for (const [column, letter] of [..."ABCDEFGH"].entries()) {
    for (let row = 0; row < 6; row++) {
      const expected = letter + (row + 1)
      assert.equal(gridSquare(point(column / 8, row / 6)), expected)
      assert.equal(gridSquare(point((column + 0.5) / 8, (row + 0.5) / 6)), expected)
    }
  }
})

test("portrait, square, and panoramic artwork stay centered with room for corner badges", () => {
  for (const ratio of [0.2, 0.75, 1, 16 / 9, 5]) {
    const drawing = fitDrawing(frame, ratio)
    assert.ok(drawing.width > 0 && drawing.height > 0)
    near(drawing.width / drawing.height, ratio)
    assert.ok(drawing.width <= frame.width - 36 && drawing.height <= frame.height - 26)
    const center = projectPoint(drawing, point(0.5, 0.5))
    near(center.x, frame.x + frame.width / 2)
    near(center.y, frame.y + frame.height / 2)
    const corners = [point(0, 0), point(1, 0), point(1, 1), point(0, 1)].map((p) => projectPoint(drawing, p))
    assert.deepEqual(corners[0], point(drawing.x, drawing.y))
    near(corners[1].x - corners[0].x, drawing.width)
    near(corners[2].y - corners[1].y, drawing.height)
    const offset = projectPoint(drawing, point(0.125, 0.75))
    near(offset.x, drawing.x + drawing.width / 8)
    near(offset.y, drawing.y + drawing.height * 0.75)
    assert.deepEqual(checkBadges(corners), corners)
  }
})

test("empty, individual and sparse labels stay on their original anchors in any input order", () => {
  assert.deepEqual(checkBadges([]), [])
  const points = [point(801, 120), point(172.25, 382.75), point(341, 309), point(104, 638), point(712.5, 425)]
  assert.deepEqual(checkBadges([points[1]]), [points[1]])
  for (const order of [points, points.toReversed(), [points[4], ...points.slice(0, 4)]]) {
    assert.deepEqual(checkBadges(order), order)
  }
})

test("temporary fallback cells cannot push apart two already readable labels", () => {
  const left = point(109, 200),
    right = point(159, 200)
  for (const pair of [
    [left, right],
    [right, left],
  ]) {
    assert.deepEqual(checkBadges(pair), pair)
  }
})

test("absolute page edges clamp inward while keeping each label by its own corner", () => {
  const corners = [point(820, 786), point(44, 104), point(44, 786), point(820, 104)]
  const badges = checkBadges(corners)
  for (const [i, original] of corners.entries()) {
    assert.ok(Math.abs(original.x - badges[i].x) <= 20)
    assert.ok(Math.abs(original.y - badges[i].y) <= 15)
  }
})

test("coincident and nearly coincident groups retain their leaders and nearby isolated labels", () => {
  const left = point(108, 210),
    right = point(734, 674)
  const center = point(442.5, 435.25)
  const anchors = [left, right, center, { ...right }, point(110, 208), point(730, 676), { ...left }]
  for (const order of [anchors, anchors.toReversed()]) {
    const badges = checkBadges(order)
    for (const [index, target] of order.entries()) {
      const badge = badges[index]
      if (target === center) assert.deepEqual(badge, center)
      else assert.ok(Math.hypot(badge.x - target.x, badge.y - target.y) < 85, "Swapped cluster or leader")
    }
  }
})

test("a full packet separates 250 coincident marks even at the edge and preserves the source grid reference", () => {
  for (const target of [point(0, 0), point(0.5, 0.5), point(1, 1)]) {
    const square = gridSquare(target)
    const origin = projectPoint(frame, target)
    const anchors = Array.from({ length: 250 }, () => Object.freeze({ ...origin }))
    const badges = checkBadges(Object.freeze(anchors))
    assert.ok(badges.some((b) => Math.abs(b.x - origin.x) > frame.width / 8))
    for (const anchor of anchors) {
      const original = point((anchor.x - frame.x) / frame.width, (anchor.y - frame.y) / frame.height)
      assert.equal(gridSquare(original), square)
    }
  }
})

test("a frame too small for its contents reports overflow instead of silently dropping a badge", () => {
  const tiny = { x: 12, y: 30, width: 40, height: 30 }
  const center = point(32, 45)
  assert.deepEqual(checkBadges([center], tiny), [center])
  assert.throws(() => arrangeLabels([center, center], tiny), { code: "lpBig" })
})
