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

test("missed writes on both sides keep a selected replacement independently undoable", () => {
  const shared = "A red boat."
  const local = "A blue boat."
  const text = "The red ship."
  const ranges = [
    [0, 1, 0, 3],
    [6, 10, 8, 12],
  ]
  const steps = []
  const result = receiveWording({ local, shared }, undefined, { text, ranges }, steps)
  assert.deepEqual(result, { local: "The blue ship.", shared: text })
  assert.deepEqual(steps, ["The blue boat.", "The blue ship."])
  const history = new LocalGestures()
  history.record(shared, local, "insertReplacementText", 0)
  let selection = [2, 6],
    previous = local
  for (const after of steps) {
    history.receive(after)
    selection = shiftSelection(previous, after, ...selection)
    previous = after
  }
  assert.deepEqual(selection, [4, 8])
  assert.equal(history.travel(result.local, false), text)
  assert.equal(history.travel(text, true), result.local)
})

test("a retried offer uses its acknowledged copy and never replays the original insertion", () => {
  const state = { shared: "A boat.", local: "A blue boat." }
  const sent = { number: 3, text: "A red boat." }
  const reply = {
    text: "The red ship.",
    accepted: 3,
    ranges: [
      [0, 1, 0, 3],
      [6, 10, 8, 12],
    ],
  }
  assert.deepEqual(receiveWording(state, sent, reply), { local: "The blue ship.", shared: reply.text })
})

test("missing or mismatched gaps and genuine overlaps preserve the complete local alternative", () => {
  const shared = "A red boat."
  const local = "A blue boat."
  for (const reply of [
    { text: "The red ship." },
    {
      text: "The red ship.",
      ranges: [
        [0, 1, 0, 3],
        [7, 10, 9, 12],
      ],
    },
    {
      text: "The green boat.",
      ranges: [
        [0, 1, 0, 3],
        [2, 5, 4, 9],
      ],
    },
  ]) {
    const steps = []
    assert.deepEqual(receiveWording({ shared, local }, undefined, reply, steps), {
      local,
      shared: reply.text,
      conflict: shared,
    })
    assert.deepEqual(steps, [])
  }
})

test("a full history can be undone and replayed across changing remote prefixes, suffixes and Unicode", () => {
  const h = new LocalGestures()
  const left = ["X", "🌊", "先", "first", "z"]
  const right = ["night", "👩🏽‍🚀", "œ", "é", "e\u0301", ""]
  const middle = ["A", "Z", "ß", "abc", "😀", ""]
  const local = ["Wait.", "Go.", "🧑‍🎨", "船", "e\u0301", "Stay here.", ""]
  let l = 0,
    r = 0,
    m = 0
  const states = [["", ""]]
  const phrase = (i) =>
    left[l] + " [" + states[i][0] + "] " + middle[m] + " [" + states[i][1] + "] " + right[r]
  const remote = (i, n) => {
    l = (n + 1) % left.length
    h.receive(phrase(i))
    m = (n * 5) % middle.length
    h.receive(phrase(i))
    r = (n + 3) % right.length
    h.receive(phrase(i))
  }
  for (let i = 0; i < 80; i++) {
    const row = states[i].slice()
    row[i % 2] = local[i % local.length]
    states.push(row)
    h.record(phrase(i), phrase(i + 1), "insertReplacementText", i)
    remote(i + 1, i)
  }
  let index = 80
  for (const target of [40, 65, 0, 80]) {
    const redo = target > index
    while (index !== target) {
      remote(index, index * 3)
      const next = index + (redo ? 1 : -1)
      assert.equal(h.preview(phrase(index), redo), phrase(next))
      assert.equal(h.travel(phrase(index), redo), phrase(next))
      index = next
    }
    if (index === 0 || index === 80) assert.equal(h.preview(phrase(index), redo), undefined)
  }
})

test("an overlapping remote replacement keeps only newer independent gestures", () => {
  const h = new LocalGestures()
  h.record("A red boat", "A blue boat", "replace", 0)
  h.record("A blue boat", "A blue boat!", "insertText", 1)
  h.receive("A green boat!")
  assert.equal(h.travel("A green boat!", false), "A green boat")
  assert.equal(h.travel("A green boat", false), undefined)
  assert.equal(h.travel("A green boat", true), "A green boat!")
})

test("a peer restoring a local deletion cannot cause the same word to be inserted twice", () => {
  const h = new LocalGestures()
  h.record("A blue boat", "A boat", "deleteContentBackward", 0)
  h.receive("A blue boat")
  assert.equal(h.travel("A blue boat", false), undefined)
})

test("typing after a caret jump is a separate step even inside one burst", () => {
  const h = new LocalGestures()
  h.record("Wait", "Wait!", "insertText", 0)
  h.record("Wait!", "…Wait!", "insertText", 50)
  h.receive("…Go!")
  assert.equal(h.travel("…Go!", false), "Go!")
  assert.equal(h.travel("Go!", false), "Go")
  assert.equal(h.travel("Go", true), "Go!")
  assert.equal(h.travel("Go!", true), "…Go!")
})
test("contiguous backspaces undo together and redo preserves surrounding text", () => {
  const h = new LocalGestures()
  h.record("Ship 123.", "Ship 12.", "deleteContentBackward", 0)
  h.record("Ship 12.", "Ship 1.", "deleteContentBackward", 100)
  h.receive("Vessel 1.")
  assert.equal(h.travel("Vessel 1.", false), "Vessel 123.")
  assert.equal(h.travel("Vessel 123.", true), "Vessel 1.")
})
