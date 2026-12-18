import assert from "node:assert/strict"
import test from "node:test"
import { caretOffset, decodePlace, parsePlace, rememberScene, scriptPlaceKey, startWriting } from "../src/scriptPlace.ts"

const story = {
  id: "p",
  scenes: [
    { id: "s1", blocks: [{ id: "line" }] },
    { id: "s2", blocks: [{ id: "elsewhere" }] },
  ],
}
const caret = { sceneId: "s1", blockId: "line", start: 4, end: 9, direction: "backward" }
const position = (patch) => parsePlace(JSON.stringify({ ...caret, ...patch }), story)

test("places are local to the account and project, independent of tab sets", () => {
  const keys = [
    scriptPlaceKey("p"),
    scriptPlaceKey("p", "local"),
    scriptPlaceKey("p", "Sam"),
    scriptPlaceKey("p", "sam"),
    scriptPlaceKey("other", "sam"),
  ]
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(scriptPlaceKey("p", undefined), scriptPlaceKey("p"))
})

test("a paged resume hint contains only validated identifiers and selection offsets", () => {
  assert.deepEqual(decodePlace(JSON.stringify({ ...caret, text: "private", notes: ["extra"] })), caret)
  for (const patch of [
    { sceneId: "outside/path" }, { blockId: "#input" }, { sceneId: "x".repeat(129) },
    { blockId: "a".repeat(129) }, { direction: null }, { end: 1.5 },
  ]) assert.equal(decodePlace(JSON.stringify({ ...caret, ...patch })), undefined)
})

test("paragraph IDs survive a move, with a scene-only fallback after deletion", () => {
  assert.deepEqual(position({ text: "untrusted", private: 42 }), { sceneId: "s1", place: caret })
  const moved = { ...caret, sceneId: "s2", blockId: "elsewhere" }
  assert.deepEqual(position({ sceneId: "gone", blockId: "elsewhere" }), { sceneId: "s2", place: moved })
  assert.deepEqual(position({ blockId: "gone" }), { sceneId: "s1" })
  assert.equal(position({ sceneId: "gone", blockId: "missing" }), undefined)
  assert.deepEqual(position({ blockId: "" }), { sceneId: "s1", place: { ...caret, blockId: "" } })
  assert.equal(position({ sceneId: "gone", blockId: "" }), undefined)
})

test("corrupt local data cannot focus a different control", () => {
  for (const raw of [null, "", "{", "null", "[]", "[]".repeat(900)])
    assert.equal(parsePlace(raw, story), undefined)
  for (const patch of [
    { blockId: null },
    { sceneId: 1 },
    { start: -1 },
    { start: 10, end: 2 },
    { start: 2.5 },
    { direction: "up" },
    { start: "5" },
    { end: Number.MAX_SAFE_INTEGER + 1 },
    { sceneId: "" },
  ])
    assert.equal(position(patch), undefined)
})

test("offsets stay within a shortened textarea without splitting a surrogate pair", () => {
  assert.equal(caretOffset("A🌊B", 0), 0)
  assert.equal(caretOffset("A🌊B", 2), 1)
  assert.equal(caretOffset("A🌊B", 3), 3)
  assert.equal(caretOffset("A🌊B", 100), 4)
  assert.equal(caretOffset("", 100), 0)
})

test("opt-in is required and missing browser storage remains harmless", () => {
  const original = ["localStorage", "sessionStorage"].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ])
  try {
    const values = new Map()
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: { setItem: (k, v) => values.set(k, v), getItem: (k) => values.get(k) ?? null },
    })
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: (k) => (k === scriptPlaceKey("p", "Alex") ? JSON.stringify(caret) : null) },
    })
    rememberScene("p", "s2")
    assert.equal(startWriting(story, "Alex", false).sceneId, "s2")
    assert.equal(startWriting(story, "Alex", true).sceneId, "s1")
    assert.equal(startWriting(story, "Other", true).sceneId, "s2")
    for (const [key] of original)
      Object.defineProperty(globalThis, key, {
        configurable: true,
        get() {
          throw new Error("blocked")
        },
      })
    rememberScene("p", "s1")
    assert.equal(startWriting(story, "Alex", true).sceneId, null)
  } finally {
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})
