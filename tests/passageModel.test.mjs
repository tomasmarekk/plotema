import test from "node:test"
import assert from "node:assert/strict"
import { cueRange, fits, nextRange, nudge, selectRange, stationary } from "../src/passageModel.ts"

const scene = {
  id: "source",
  blocks: ["action", "parenthetical", "dialogue", "action", "dialogue", "parenthetical"].map((kind, i) => ({
    kind,
    id: String(i),
  })),
}
const { blocks } = scene

test("mouse selection pairs a direction with its dialogue but leaves an isolated direction alone", () => {
  assert.deepEqual(cueRange(blocks, 1).blockIds, ["1", "2"])
  assert.deepEqual(cueRange(blocks, 2).blockIds, ["1", "2"])
  assert.deepEqual(cueRange(blocks, 4).blockIds, ["4"])
  assert.deepEqual(cueRange(blocks, 5).blockIds, ["5"])
  assert.deepEqual(selectRange(blocks, 2).blockIds, ["2"])
})

test("all insertion points reject precisely the original span and its trailing boundary for a move", () => {
  for (let anchor = 0; anchor < blocks.length; anchor++)
    for (let cursor = 0; cursor < blocks.length; cursor++) {
      const r = selectRange(blocks, anchor, cursor)
      for (let i = 0; i <= blocks.length; i++) {
        const edit = {
          sceneId: scene.id,
          blockIds: r.blockIds,
          action: "move",
          destination: { sceneId: scene.id, beforeId: blocks[i]?.id },
        }
        assert.equal(stationary(edit, r, scene), r.start <= i && i <= r.end + 1)
        assert.equal(stationary({ ...edit, action: "duplicate" }, r, scene), false)
        assert.equal(stationary({ ...edit, destination: { sceneId: "other" } }, r, scene), false)
      }
    }
})

test("nudging every valid span moves it exactly one paragraph and restores its active end", () => {
  for (let i = 0; i < blocks.length; i++)
    for (let j = 0; j < blocks.length; j++) {
      const r = selectRange(blocks, i, j)
      for (const delta of [-1, 1]) {
        const edit = nudge(scene, r, delta)
        if (r.start + delta < 0 || r.end + delta >= blocks.length) {
          assert.equal(edit, undefined)
          continue
        }
        assert.equal(stationary(edit, r, scene), false)
        const reordered = blocks.slice()
        const lines = reordered.splice(r.start, r.blockIds.length)
        const id = edit.destination.beforeId
        const dest = id ? reordered.findIndex((b) => b.id === id) : reordered.length
        reordered.splice(dest, 0, ...lines)
        const next = nextRange({ blocks: reordered }, r, dest)
        assert.deepEqual(next.blockIds, r.blockIds)
        assert.equal(next.cursor, r.cursor + delta)
        assert.equal(next.anchor, r.anchor + delta)
        assert.equal(fits(reordered, r), false)
        assert.equal(fits(reordered, next), true)
      }
    }
})

test("a stale range cannot expand across a newly inserted or replaced interior paragraph", () => {
  const r = selectRange(blocks, 4, 0)
  assert.equal(fits(blocks, r), true)
  assert.equal(fits(blocks.toSpliced(1, 0, { id: "new" }), r), false)
  assert.equal(fits(blocks.toSpliced(2, 1, { id: "new" }), r), false)
  assert.equal(fits(blocks.slice(0, 4), r), false)
})
