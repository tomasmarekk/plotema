import assert from "node:assert/strict"
import test from "node:test"
import {
  addReady,
  findEdits,
  manuscriptSummary,
  resolveEdits,
  reviewChapters,
  sceneRange,
  selection,
} from "../src/wordReviewModel.ts"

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

test("an excerpt counts only written scenes and keeps the enclosing chapter across nested groups", () => {
  const scenes = ["One", "Two", "Quiet", " ", "Five", "Six"].map((text, i) => ({
    id: "s" + i,
    blocks: [{ text }],
    omitted: i === 2,
  }))
  scenes[1].blocks.push({ text: "After dark." })
  const leaf = (i) => ({ type: "scene", id: scenes[i].id })
  const group = (id, ...children) => ({
    type: "group",
    kind: "chapter",
    id,
    title: id,
    children,
  })
  const novel = {
    scenes,
    outline: [
      group("A", leaf(0), group("nested", leaf(1), leaf(2))),
      group("empty"),
      group("B", leaf(3)),
      leaf(4),
      group("C", leaf(5)),
    ],
  }
  const chapters = reviewChapters(novel)
  assert.deepEqual(
    chapters.map((c) => c.group.id),
    ["A", "B", "C"],
  )
  assert.deepEqual(sceneRange("chapter", 1, 6, "", "", chapters[0]), {
    first: 1,
    last: 3,
    valid: true,
  })
  assert.equal(sceneRange("chapter", 1, 6, "", "").valid, false)
  assert.deepEqual(manuscriptSummary(novel, chapters, 2, 6), {
    headings: [
      { id: "A", title: "A", first: 2, last: 2 },
      { id: "C", title: "C", first: 6, last: 6 },
    ],
    scenes: 3,
    paragraphs: 4,
  })
  assert.deepEqual(manuscriptSummary(novel, chapters, 3, 4), {
    headings: [],
    scenes: 0,
    paragraphs: 0,
  })
})

test("a repeated legacy chapter title starts a new run after an ungrouped scene", () => {
  const novel = {
    scenes: [" Dawn ", "Dawn", "", "Dawn"].map((section, i) => ({
      id: String(i),
      section,
      blocks: [{ text: "Words" }],
    })),
  }
  const chapters = reviewChapters(novel)
  const { headings } = manuscriptSummary(novel, chapters, 1, 4)
  assert.deepEqual(
    headings.map((h) => [h.title, h.first, h.last]),
    [
      ["Dawn", 1, 2],
      ["Dawn", 4, 4],
    ],
  )
  assert.deepEqual(chapters.map((c) => c.path), [["1–2 · Dawn"], ["4 · Dawn"]])
  assert.notEqual(headings[0].id, headings[1].id)
})
