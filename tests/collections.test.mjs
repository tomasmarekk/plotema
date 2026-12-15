import assert from "node:assert/strict"
import test from "node:test"
import {
  readingOrder,
  inReading,
  nearestScene,
  updateCriteria,
  emptyCriteria,
  missingFields,
  previewText,
  relevantLine,
} from "../src/collectionModel.ts"

const scene = { synopsis: "A promise.", choices: [], blocks: [] }
const dialogue = { kind: "dialogue", speaker: "a", meta: { listener: "b" }, text: "Keep the ticket." }
const names = new Map([
  ["a", "Lee"],
  ["b", "Vera"],
])
const pair = { ...emptyCriteria({ character: "a" }), partner: "b", role: "exchange" }

test("a manual list uses the current outline order and merges context around neighboring selections", () => {
  const scenes = ["d", "a", "b", "c", "e", "f", "g"].map((id) => ({ id }))
  const ids = new Set(["c", "missing", "a", "g"])
  const r = { ids, context: false }
  assert.deepEqual(readingOrder(scenes, r), [1, 3, 6])
  assert.equal(inReading(scenes, 2, r), false)
  assert.deepEqual(readingOrder(scenes, { ...r, context: true }), [0, 1, 2, 3, 4, 5, 6])
  assert.equal(nearestScene(scenes, 2, ids), "c")
  assert.equal(nearestScene(scenes, 4, ids), "c")
  assert.equal(nearestScene(scenes, 0, ids), "a")
  assert.equal(nearestScene(scenes, 6, new Set(["missing"])), undefined)
})
test("sparse collections span a ten thousand scene script including both endpoints", () => {
  const scenes = Array.from({ length: 10000 }, (_, i) => ({ id: String(i) }))
  const r = { ids: new Set(["0", "9999"]), context: true }
  assert.deepEqual(readingOrder(scenes, r), [0, 1, 9998, 9999])
  assert.equal(nearestScene(scenes, 4999, r.ids), "0")
  assert.equal(nearestScene(scenes, 5000, r.ids), "9999")
})
test("changed or missing cast, location and story references do not broaden a stored rule", () => {
  const project = { characters: [{ id: "a" }, { id: "b" }] }
  assert.equal(missingFields(project, pair), false)
  for (const key of ["character", "partner", "location", "storyline"])
    assert.equal(missingFields(project, { ...pair, [key]: "gone" }), true)
  assert.deepEqual(updateCriteria(pair, { character: "b" }), emptyCriteria({ character: "b" }))
  assert.deepEqual(updateCriteria(pair, { character: "" }), emptyCriteria())
  assert.deepEqual(updateCriteria(pair, { partner: "" }), emptyCriteria({ character: "a" }))
  assert.equal(pair.partner, "b")
})
test("the excerpt and line highlights distinguish direct speech from another listener in the room", () => {
  const other = { ...dialogue, meta: { listener: "c" }, text: "Stay here." }
  const reversed = { ...dialogue, speaker: "b", meta: { listener: "a" } }
  assert.equal(relevantLine(other, pair), false)
  assert.equal(relevantLine(dialogue, pair), true)
  assert.equal(relevantLine(reversed, pair), true)
  assert.equal(relevantLine({ ...dialogue, text: " " }, pair), false)
  assert.equal(relevantLine(reversed, { ...pair, role: "speaks" }), false)
  assert.equal(relevantLine(reversed, { ...pair, role: "listens" }), true)
  assert.equal(relevantLine(dialogue, { ...pair, role: "silent" }), false)
  assert.equal(relevantLine(dialogue, { mode: "list", ids: ["s"] }), false)
  assert.deepEqual(previewText({ ...scene, blocks: [other, reversed] }, pair, names), {
    speaker: "Vera",
    text: dialogue.text,
  })
})
test("query excerpts include the search term in long Unicode lines and match choice labels", () => {
  const criteria = { ...emptyCriteria(), query: " TiCkEt " }
  const long = { ...dialogue, text: "😀".repeat(75) + "a" + "b".repeat(32) + "ticket" + "😀".repeat(148) }
  const sample = previewText({ ...scene, blocks: [long] }, criteria, names)
  assert.match(sample.text, /^…😀.*ticket.*…$/)
  assert.equal(sample.text.isWellFormed(), true)
  assert.equal(sample.speaker, "Lee")
  assert.equal(
    previewText({ ...scene, choices: [{ label: "No ticket" }] }, criteria, names).text,
    "No ticket",
  )
  assert.equal(previewText(scene, undefined, names).text, scene.synopsis)
})
