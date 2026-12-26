import test from "node:test"
import assert from "node:assert/strict"
import { asPlace, emptySteps, leave, matchTarget, readerStep, readerVisit, reopenReader } from "../src/readerTrail.ts"

const scene = (id) => readerVisit(id, { query: "", offset: 80, index: 6 })
const actor = { page: "characters", target: { kind: "character", targetId: "eli" } }

test("reader steps retain unsupported destinations on both sides without treating them as scenes", () => {
  const steps = { past: [scene("pier"), actor], future: [scene("reef")] }
  const back = readerStep(steps, scene("boat"), false)
  assert.equal(back.place.locate, "pier")
  assert.equal(back.place.offset, 0)
  assert.deepEqual(back.steps.future, [scene("reef"), scene("boat"), actor])
  assert.deepEqual(readerStep(back.steps, scene("pier"), true).steps, steps)
  assert.equal(readerStep({ ...steps, past: [actor] }, scene("boat"), false), undefined)
  assert.deepEqual(leave(steps, scene("boat")).future, [])
})

test("distinct result queues on the same line have independent stops and caret ranges", () => {
  const cursor = { sceneId: "pier", blockId: "one", start: 5, end: 9, direction: "backward" }
  const query = { text: true, query: "tide", offset: 40, index: 11 }
  const a = readerVisit("pier", query, cursor)
  const b = readerVisit("pier", { ...query, lineFilter: { locale: "fr" } }, cursor)
  const steps = leave(leave(emptySteps, a), b)
  assert.equal(steps.past.length, 2)
  const back = readerStep(steps, scene("reef"), false)
  assert.deepEqual(back.place.lineFilter, { locale: "fr" })
  const more = readerStep(back.steps, b, false)
  assert.deepEqual(more.place.writingPlace, cursor)
  assert.equal(more.place.index, 11)
  assert.equal(more.place.offset, 40)
  assert.deepEqual(reopenReader(a).expected, { sceneId: "pier", lineId: "one" })
  assert.equal(asPlace(readerVisit("pier", query, undefined, undefined, "branch")).writingPlace, undefined)
})

test("history restores the identity of the result, regardless of its previous page", () => {
  const queue = { text: true, query: "", offset: 40, index: 0, lineFilter: { locale: "fr", translationLimits: { maxChoice: 8, maxDialogue: 10 } } }
  const choice = readerVisit("pier", queue, undefined, undefined, "sail")
  const line = readerVisit("ferry", { ...queue, query: "Fog" }, undefined, "radio")
  const back = readerStep(leave(emptySteps, choice), line, false)
  assert.deepEqual(matchTarget(back.place), { sceneId: "pier", lineId: "sail" })
  assert.equal(back.place.expected.keepQueue, true)
  const ahead = readerStep(back.steps, choice, true)
  assert.deepEqual(matchTarget(ahead.place), { sceneId: "ferry", lineId: "radio" })
  assert.deepEqual(matchTarget(reopenReader(line)), matchTarget(ahead.place))
  assert.ok(!reopenReader(line).expected.keepQueue)

  // A scene result can carry a paragraph cursor without ranking that line.
  const cursor = { sceneId: "pier", blockId: "one", start: 5, end: 9, direction: "backward" }
  const filtered = readerVisit("pier", { query: " ", offset: 0, text: true, status: "draft" }, cursor)
  assert.deepEqual(matchTarget(reopenReader(filtered)), { sceneId: "pier" })
  assert.equal(matchTarget(reopenReader(scene("pier"))), undefined)
})

test("navigation remains bounded and stores no scene content", () => {
  let steps = emptySteps
  for (let i = 0; i < 250; i++) steps = leave(steps, scene(String(i)))
  assert.equal(steps.past.length, 100)
  assert.equal(steps.past[0].sceneId, "150")
  const stop = readerVisit("pier", { query: "", offset: 0, blocks: [{ text: "original" }] })
  assert.ok(!JSON.stringify(stop).includes("original"))
})
