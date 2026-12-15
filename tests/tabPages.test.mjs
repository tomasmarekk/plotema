import assert from "node:assert/strict"
import test from "node:test"
import { tabPages } from "../src/tabPages.ts"

test("sets that fit need no arrows, even at the exact width", () => {
  assert.deepEqual(tabPages(310, [101.5, 91.25, 116], 26), {
    viewport: 310,
    starts: [0],
    sizes: [102, 92, 116],
    gap: 0,
  })
  assert.deepEqual(tabPages(520, [89, 101], 26).sizes, [89, 101])
})

test("pages have whole labels and leave the final short group aligned at the left", () => {
  assert.deepEqual(tabPages(290, [99.4, 116, 112, 81, 90], 25), {
    viewport: 240,
    starts: [0, 2, 4],
    sizes: [112, 128, 135, 105, 90],
    gap: 150,
  })
  assert.deepEqual(tabPages(184, [164, 74, 136], 24), {
    viewport: 136,
    starts: [0, 1, 2],
    sizes: [136, 136, 136],
    gap: 0,
  })
})

test("resizing by a pixel preserves a reachable snap position for every view", () => {
  const widths = [
    55, 100.3, 124, 145, 182, 89.4, 99, 120, 164, 101, 186, 133, 145, 92, 142, 78, 100, 98, 124, 150, 180,
    167,
  ]
  for (let width = 132; width < 3100; width++) {
    const { viewport, sizes, starts, gap } = tabPages(width, widths, 25)
    assert.equal(sizes.length, widths.length)
    assert.equal(starts[0], 0)
    for (let i = 0; i < starts.length; i++) {
      const total = sizes.slice(starts[i], starts[i + 1]).reduce((a, b) => a + b, 0)
      if (starts.length === 1) assert.ok(total <= width)
      else assert.equal(total + (i === starts.length - 1 ? gap : 0), viewport)
    }
    for (let i = 0; i < sizes.length; i++) assert.ok(sizes[i] >= Math.min(viewport, widths[i]))
  }
})
