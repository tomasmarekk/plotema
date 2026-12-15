import test from "node:test"
import assert from "node:assert/strict"
import {
  bindPerson,
  cutExcerpt,
  defaultTitle,
  filterCuts,
  insertionPoint,
  origin,
  span,
  validDetails,
} from "../src/cutModel.ts"

const scene = { id: "a", blocks: [{ id: "start" }, { id: "end" }] }
const cut = { summary: { sceneId: "a", index: 1 }, blocks: [{ id: "first" }, { id: "second" }] }

test("passage excerpts clip formatting and never split an emoji at the label boundary", () => {
  const block = { text: "A 🌊 signal.", emphasis: [{ start: 2, end: 11, underline: true }] }
  assert.deepEqual(cutExcerpt(block, 3), { text: "A ", emphasis: undefined })
  assert.deepEqual(cutExcerpt(block, 6), {
    text: "A 🌊 s",
    emphasis: [{ start: 2, end: 6, underline: true }],
  })
  assert.deepEqual(cutExcerpt(block, 160), block)
})

test("source navigation follows surviving identities across moves and falls back to the cut position", () => {
  const secondary = { id: "b", blocks: [{ id: "second" }] }
  assert.deepEqual(origin({ scenes: [scene, secondary] }, cut), { id: "b", block: "second" })
  assert.deepEqual(origin({ scenes: [scene] }, cut), { id: "a", block: "end" })
  assert.deepEqual(origin({ scenes: [{ ...scene, blocks: [] }] }, cut), { id: "a", block: "" })
  assert.equal(origin({ scenes: [] }, cut), undefined)
})

test("archive status and sharing are independent filters", () => {
  const first = { sceneId: "a", remove: false, owned: true, shared: true, archived: false }
  const other = { sceneId: "b", remove: true, owned: false, shared: true, archived: false }
  const hidden = { ...first, archived: true }
  const rows = [other, first, hidden]
  assert.deepEqual(filterCuts(rows, "shared", "a"), [other, first])
  assert.deepEqual(filterCuts(rows, "scene", "a"), [first])
  assert.deepEqual(filterCuts(rows, "mine", "b"), [first])
  assert.deepEqual(filterCuts(rows, "removed", "a"), [other])
  assert.deepEqual(filterCuts(rows, "archive", "a"), [hidden])
})

test("default names keep paragraph numbers within the server limit even with supplementary Unicode", () => {
  const title = defaultTitle("🌊".repeat(150), 97, 8)
  assert.equal(Array.from(title).length, 120)
  assert.ok(title.endsWith("98–105"))
  assert.equal(span(9, 1), "10")
  assert.equal(validDetails({ title, note: "💭".repeat(2048) }), true)
  assert.equal(validDetails({ title: title + "!", note: "" }), false)
  assert.equal(validDetails({ title: "  ", note: "" }), false)
  assert.equal(validDetails({ title, note: "!".repeat(2049) }), false)
})

test("insertion follows the active paragraph and treats the end as an explicit boundary", () => {
  assert.deepEqual(insertionPoint(scene, "start"), { sceneId: "a", beforeId: "end" })
  assert.equal(insertionPoint(scene, "end").beforeId, undefined)
  assert.equal(insertionPoint({ ...scene, blocks: [] }, "").beforeId, undefined)
})

test("explicit unassignment differs from an unresolved character and rebinding replaces the choice", () => {
  const original = { bindings: [] }
  const blank = bindPerson(original, "x", "")
  assert.deepEqual(blank.bindings, [{ sourceId: "x", targetId: "" }])
  assert.deepEqual(bindPerson(blank, "x", undefined), original)
  const next = bindPerson(blank, "x", "a")
  assert.deepEqual(next.bindings, [{ sourceId: "x", targetId: "a" }])
  assert.equal(original.bindings.length, 0)
})
