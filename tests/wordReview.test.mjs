import assert from "node:assert/strict"
import test from "node:test"
import { addReady, findEdits, resolveEdits, sceneRange, selection } from "../src/wordReviewModel.ts"

const change = (id, state, proposed) => ({
  id,
  state,
  sceneId: "s",
  kind: "dialogue",
  speaker: "a",
  original: "The 8:15 has gone.",
  proposed,
  recheck: id === "one",
})
const rows = [
  change("one", "ready", "The first train has gone."),
  change("two", "context", "Take the bus."),
  change("three", "missing", null),
  change("four", "conflict", "Wait outside."),
  change("five", "ready", "It stops here."),
  change("six", "already", "Hold on."),
]
const report = { speakers: [["a", "Max"]], scenes: [["s", "Departure"]], rows }
const project = {
  characters: [{ id: "b", name: "Ingrid" }],
  scenes: [
    { id: "s2", title: "Ticket office", blocks: [{ id: "two", speaker: "b", text: "Take a cab." }] },
    { id: "s", title: "Old scene", omitted: true, blocks: [{ id: "three" }] },
  ],
}

test("search covers the original, returned and current wording, scene and speaker", () => {
  const view = resolveEdits(project, report)
  const find = (q) => findEdits(view, "all", q, new Set()).visible.map((r) => r.id)
  for (const q of [" Max ", "DEPARTURE", "8:15"]) assert.equal(find(q).length, 6)
  for (const q of ["take", "BUS", "Cab", "ingrid", "office"]) assert.deepEqual(find(q), ["two"])
  assert.equal(view[2].current, undefined)
  assert.deepEqual(findEdits(view, "wrConflict", "", new Set(["one"])).counts, {
    all: 6,
    wrReady: 2,
    wrConflict: 2,
    wrSkipped: 2,
    wrIncluded: 1,
  })
})
test("bulk selection is additive, scoped to the filter and never implies an override", () => {
  const view = resolveEdits(project, report)
  const manual = new Set(["four"])
  const eligible = findEdits(view, "all", "t", manual)
  const next = addReady(manual, eligible.visible)
  assert.deepEqual([...manual], ["four"])
  assert.deepEqual(selection(view, next), {
    lineIds: ["one", "four", "five"],
    overrideIds: ["four"],
    recheck: 1,
  })
  const chosen = addReady(manual, findEdits(view, "all", "first train", manual).visible)
  assert.deepEqual([...chosen], ["four", "one"])
  assert.deepEqual(
    findEdits(view, "wrIncluded", "", chosen).visible.map((r) => r.id),
    ["one", "four"],
  )
  assert.equal(findEdits(view, "wrIncluded", "office", chosen).visible.length, 0)
})
test("a missing or already applied edit cannot be submitted even if its ID is selected", () => {
  assert.deepEqual(selection(rows, new Set(["two", "three", "six", "unknown"])), {
    lineIds: ["two"],
    overrideIds: ["two"],
    recheck: 0,
  })
})
test("export ranges use one-based inclusive scene positions and reject incomplete values", () => {
  assert.deepEqual(sceneRange("all", 1, 9, "", ""), { first: 1, last: 9, valid: true })
  assert.deepEqual(sceneRange("current", 1, 9, "", ""), { first: 2, last: 2, valid: true })
  assert.deepEqual(sceneRange("range", 0, 9, "4", "9"), { first: 4, last: 9, valid: true })
  for (const [a, b] of [
    ["", "5"],
    ["2", ""],
    ["0", "3"],
    ["2", "10"],
    ["4", "3"],
    ["1.5", "3"],
  ])
    assert.equal(sceneRange("range", 0, 9, a, b).valid, false)
})
