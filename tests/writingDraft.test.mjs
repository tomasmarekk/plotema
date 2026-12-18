import { test } from "node:test"
import assert from "node:assert/strict"
import { combineWording, shiftSelection, receiveWording, LocalGestures } from "../src/writingDraft.ts"

test("two writers can edit separate words, delete and insert, and type at the same boundary", () => {
  assert.equal(combineWording("An empty pier.", "A lonely pier.", "An empty harbour."), "A lonely harbour.")
  assert.equal(combineWording("At dawn", "At dawn, go.", "dawn"), "dawn, go.")
  assert.equal(combineWording("A…", "A2…", "A1…"), "A12…")
  assert.equal(combineWording("", "Go", "Now"), "NowGo")
  assert.equal(combineWording("", "Go", "Go"), "Go")
  assert.equal(combineWording("old", "one", "two"), undefined)
  assert.equal(combineWording("abcdef", "abdef", "123f"), undefined)
  assert.equal(combineWording("abcdef", "abc!def", "af"), undefined)
})

test("a combining sequence and an emoji are each one unit for overlaps", () => {
  assert.equal(combineWording("e\u0301", "a\u0301", "e\u0300"), undefined)
  assert.equal(combineWording("👩‍💻", "👨‍💻", "👩‍🚀"), undefined)
  assert.equal(combineWording("北。", "東。", "北！"), "東！")
  assert.deepEqual(shiftSelection("red kite", "🪶 red kite", 4, 8), [7, 11])
  assert.deepEqual(shiftSelection("red kite", "red kite!", 4, 8), [4, 8])
})

test("new typing survives an accepted offer, a lost reply, and a later peer edit", () => {
  const offer = { number: 7, text: "Ready now" }
  const state = { local: "Ready now?", shared: "Ready" }
  assert.deepEqual(receiveWording(state, offer, { accepted: 7, text: "Ready now" }), {
    local: "Ready now?",
    shared: "Ready now",
  })
  assert.deepEqual(receiveWording(state, offer, { accepted: 7, text: "Almost ready now" }), {
    local: "Almost ready now?",
    shared: "Almost ready now",
  })
  assert.deepEqual(receiveWording(state, offer, { accepted: 6, text: "All Ready" }), {
    local: "All Ready now?",
    shared: "All Ready",
  })
})

test("later updates cannot erase a paused alternative even if the original was empty", () => {
  const mine = { local: "Our move", shared: "My move" }
  const a = receiveWording(mine, undefined, { text: "Your move" })
  assert.deepEqual(a, { local: "Our move", shared: "Your move", conflict: "My move" })
  assert.deepEqual(receiveWording(a, undefined, { text: "Your move!" }), { ...a, shared: "Your move!" })
  assert.deepEqual(receiveWording(a, undefined, { text: "Our move" }), {
    local: "Our move",
    shared: "Our move",
  })
})

test("undo and redo remove only local gestures even after the other participant edits again", () => {
  const h = new LocalGestures()
  h.record("red boat", "red boats", "insertText", 0)
  h.record("red boats", "red boats!", "insertText", 300)
  assert.equal(h.travel("blue boats!", false), "blue boat")
  assert.equal(h.preview("blue boat", false), undefined)
  assert.equal(h.travel("a blue boat", true), "a blue boats!")
  assert.equal(h.travel("a blue ship", false), undefined)
})
test("a history action cannot clear a peer replacement", () => {
  const h = new LocalGestures()
  h.record("Hello", "Goodbye", "insertReplacementText", 0)
  assert.equal(h.preview("Good day", false), undefined)
  assert.equal(h.travel("Goodbye", false), "Hello")
  assert.equal(h.travel("Welcome", true), undefined)
})

test("remote edits before and after a local word leave the word independently undoable", () => {
  const h = new LocalGestures()
  h.record("Are the lamps lit?", "Are all lamps lit?", "insertReplacementText", 0)
  h.receive("Are all lamps on?")
  h.receive("Eli, are all lamps on?")
  assert.equal(h.travel("Eli, are all lamps on?", false), "Eli, are the lamps on?")
  h.receive("Eli, are the lamps on now?")
  assert.equal(h.travel("Eli, are the lamps on now?", true), "Eli, are all lamps on now?")
})
