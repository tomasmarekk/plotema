import test from "node:test"
import assert from "node:assert/strict"
import { routeLengths, reproduce } from "../src/issueRoutes.ts"

test("shared prefixes reconstruct independent runs and support a zero-step problem", () => {
  const report = {
    routes: [
      null,
      { parent: 0, choice: "enter" },
      { parent: 1, choice: "left" },
      { parent: 1, choice: "right" },
      { parent: 3, choice: "repeat" },
    ],
  }
  assert.deepEqual(routeLengths(report.routes), [0, 1, 2, 2, 3])
  assert.deepEqual(reproduce(report, { witness: 0 }).path, [])
  assert.deepEqual(reproduce(report, { witness: 2 }).path, ["enter", "left"])
  assert.deepEqual(reproduce(report, { witness: 4 }).path, ["enter", "right", "repeat"])
  assert.equal(reproduce(report, { code: "unreachable" }), undefined)
})

test("missing and cyclic paths are never offered for playback", () => {
  assert.equal(reproduce({}, { witness: 0 }), undefined)
  assert.deepEqual(routeLengths(undefined), [])
  const routes = [null, { parent: 0, choice: "safe" }, { parent: 2, choice: "loop" }]
  assert.deepEqual(routeLengths(routes), [0, 1])
  for (const witness of [-1, 2, 50, 1.1]) assert.equal(reproduce({ routes }, { witness }), undefined)
  assert.equal(reproduce({ routes: [null, { parent: -1, choice: "bad" }] }, { witness: 1 }), undefined)
})

test("long choice sequences unwind iteratively", () => {
  const routes = [null, ...Array.from({ length: 49999 }, (_, parent) => ({ parent, choice: "c" + parent }))]
  assert.equal(routeLengths(routes).at(-1), 49999)
  const { path } = reproduce({ routes }, { witness: 49999 })
  assert.equal(path.length, 49999)
  assert.equal(path[0], "c0")
  assert.equal(path.at(-1), "c49998")
})
