import assert from "node:assert/strict"
import test from "node:test"
import { makeBlock, makeProject, makeScene } from "../src/model.ts"
import { organize } from "../src/outline.ts"
import { flowScope, pageOffsets, sceneEstimate, visiblePages } from "../src/scriptFlowModel.ts"

const scene = (id, section) => ({ ...makeScene(id), id, section })
const ref = (id) => ({ type: "scene", id })
const group = (id, title, ...children) => ({ type: "group", id, title, children, kind: "act", summary: "" })

test("the outermost group controls the session even when the caret enters another chapter", () => {
  const draft = makeProject("Night train", "Arrival")
  draft.scenes = ["intro", "platform", "train", "tunnel", "station", "outro"].map((id) => scene(id))
  const project = organize(draft, [
    ref("intro"),
    group("empty", "Interlude"),
    group("act1", "Departure", ref("platform"), group("chapter", "Journey", ref("train"), ref("tunnel"))),
    group("act2", "Departure", ref("station")),
    ref("outro"),
  ])
  for (const index of [1, 2, 3]) {
    assert.deepEqual(flowScope(project, index, "group"), { start: 1, end: 4, title: "Departure" })
  }
  assert.deepEqual(flowScope(project, 4, "group"), { start: 4, end: 5, title: "Departure" })
  assert.deepEqual(flowScope(project, 0, "group"), { start: 0, end: 1 })
  assert.deepEqual(flowScope(project, 5, "group"), { start: 5, end: 6 })
  assert.deepEqual(flowScope(project, 2, "scene"), { start: 2, end: 3 })
  assert.deepEqual(flowScope(project, 2, "all"), { start: 0, end: 6 })
})

test("legacy group names match only within a contiguous run, including omitted scenes", () => {
  const scenes = [
    scene("platform", " North "),
    { ...scene("carriage", "North"), omitted: true, productionNumber: "2A" },
    scene("bridge", "South"),
    scene("yard", "North"),
    scene("outro", "  "),
    scene("credits", "North"),
  ]
  const draft = { ...makeProject("Night train", "Arrival"), scenes }
  assert.deepEqual(flowScope(draft, 1, "group"), { start: 0, end: 2, title: "North" })
  assert.deepEqual(flowScope(draft, 3, "group"), { start: 3, end: 4, title: "North" })
  assert.deepEqual(flowScope(draft, 4, "group"), { start: 4, end: 5 })
  assert.deepEqual(flowScope(draft, 5, "group"), { start: 5, end: 6, title: "North" })
})

test("estimates include cue space, wrapping, blank lines, CRLF and manual breaks", () => {
  const empty = { ...scene("platform"), blocks: [] }
  const height = (text, kind = "action", pageBreakBefore = false) =>
    sceneEstimate({ ...empty, blocks: [{ ...makeBlock(kind, text), pageBreakBefore }] })
  const base = sceneEstimate(empty)
  const line = height("Wait.")
  assert.ok(base > 0 && line > base)
  assert.ok(height("Wait.", "dialogue") > line)
  assert.ok(height("Wait.", "action", true) > line)
  assert.ok(sceneEstimate({ ...empty, pageBreakBefore: true }) > base)
  assert.ok(height("Wait.\n") > line)
  assert.ok(height("Wait.\n\nHere.") > height("Wait.\nHere."))
  assert.equal(height("Wait.\r\nHere."), height("Wait.\nHere."))
  assert.equal(height("Wait.\rHere."), height("Wait.\nHere."))
  const long = "A commuter checks the clock. ".repeat(20)
  assert.ok(height(long) > line)
  assert.ok(height(long + "\n") > height(long))
  assert.ok(height(long, "dialogue") - height("Wait.", "dialogue") > height(long) - line)
  assert.ok(sceneEstimate({ ...empty, heading: long }) > base)
})

test("offsets start at the scope and prefer only finite positive measurements by scene ID", () => {
  const scenes = ["platform", "train", "bridge", "yard", "station", "exit"].map((id) => scene(id))
  const heights = new Map([
    ["platform", 999],
    ["train", 124.5],
    ["bridge", 0],
    ["yard", -1],
    ["station", Infinity],
    ["exit", NaN],
  ])
  const estimated = sceneEstimate(scenes[2])
  const offsets = pageOffsets(scenes, 1, 6, heights)
  assert.deepEqual(offsets, [0, ...[0, 1, 2, 3, 4].map((n) => 124.5 + n * estimated)])
  assert.deepEqual(visiblePages(offsets, 124.5, 124.5 + estimated), { from: 1, to: 2 })
  assert.deepEqual(pageOffsets(scenes, 4, 4, heights), [0])
  heights.set("bridge", 362.75)
  assert.deepEqual(pageOffsets(scenes, 1, 3, heights), [0, 124.5, 487.25])
  assert.deepEqual(pageOffsets([scenes[2], scenes[1]], 0, 2, heights), [0, 362.75, 487.25])
})

test("immutable scene edits recompute the affected height without rescanning unchanged paragraphs", () => {
  let reads = 0
  const platform = [makeBlock("action", "She takes the stairs.")]
  const unchanged = {
    ...scene("platform"),
    get blocks() {
      reads++
      return platform
    },
  }
  const train = scene("train")
  const heights = new Map()
  const before = pageOffsets([unchanged, train], 0, 2, heights)
  const firstReads = reads
  const edited = { ...train, blocks: [...train.blocks, makeBlock("dialogue", "All aboard!", "guard")] }
  const after = pageOffsets([unchanged, edited], 0, 2, heights)
  assert.ok(firstReads > 0)
  assert.equal(reads, firstReads)
  assert.equal(after[1], before[1])
  assert.ok(after[2] > before[2])
  assert.deepEqual(pageOffsets([unchanged, train], 0, 2, heights), before)
})

test("exact edges exclude neighbors and overscrolled or collapsed views keep a scene", () => {
  const offsets = [0, 80, 105.5, 301]
  assert.deepEqual(visiblePages(offsets, 80, 105.5), { from: 1, to: 2 })
  assert.deepEqual(visiblePages(offsets, 79.9, 105.6), { from: 0, to: 3 })
  assert.deepEqual(visiblePages(offsets, 80, 80), { from: 1, to: 2 })
  assert.deepEqual(visiblePages(offsets, 200, 80), { from: 2, to: 3 })
  assert.deepEqual(visiblePages(offsets, -10, 0), { from: 0, to: 1 })
  assert.deepEqual(visiblePages(offsets, 301, 510), { from: 2, to: 3 })
  assert.deepEqual(visiblePages([0, 30], 300, 450), { from: 0, to: 1 })
  assert.deepEqual(visiblePages([0], 0, 90), { from: 0, to: 0 })
})

test("binary search agrees with direct intersection for every edge of a varied manuscript", () => {
  const offsets = [0]
  for (let i = 0; i < 150; i++) offsets.push(offsets.at(-1) + 10 + ((i * 17) % 303) / 4)
  for (let i = 0; i < offsets.length - 1; i++) {
    for (const top of [offsets[i] - 0.125, offsets[i], offsets[i] + 0.125]) {
      for (const bottom of [offsets[i + 1], top + 400]) {
        const from = offsets.findIndex((value) => value > top) - 1
        const to = offsets.findLastIndex((value) => value < bottom) + 1
        assert.deepEqual(visiblePages(offsets, top, bottom), {
          from: Math.max(0, from),
          to: Math.min(offsets.length - 1, to),
        })
      }
    }
  }
})
