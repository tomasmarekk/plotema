import test from "node:test"
import assert from "node:assert/strict"
import {
  arrangeTracks,
  closest,
  patchAt,
  rulerTicks,
  trackScale,
  trackExtent,
  windowPieces,
} from "../src/timingLanes.ts"

function tracks(rows) {
  const scene = {
    blocks: rows.map(([, , speaker, kind = "dialogue"], i) => ({ id: "l" + i, speaker, kind })),
  }
  const cues = rows.map(([startMs, endMs], i) => ({ lineId: "l" + i, startMs, endMs }))
  const actors = [
    { id: "a", name: "Ari" },
    { id: "b", name: "Bea" },
  ]
  return { ...arrangeTracks(scene, actors, { cues }), cues }
}

test("actions stay first, speakers retain first appearance and unnamed speech has a separate lane", () => {
  const result = tracks([
    [0, 1500, "b"],
    [100, 200, "a", "action"],
    [100, 500, "a"],
    [250, 500, "", "transition"],
    [300, 600, ""],
    [400, 900, "b", "parenthetical"],
    [1600, 2000, "a"],
  ])
  assert.equal(result.count, 4)
  assert.deepEqual(result.rowOf, [1, 0, 3, 0, 4, 2, 3])
  assert.equal(result.indices.get("l5"), 5)
  assert.equal(result.tracks[0].lane.count, 2)
  assert.equal(result.tracks[2].lane.actor.name, "Bea")
  assert.equal(result.tracks[2].level, 1)
  assert.equal(result.tracks[4].lane.kind, "dialogue")
  assert.equal(result.tracks[4].lane.actor, undefined)
})

test("simultaneous lines for one actor never obscure each other, even with nested overlaps", () => {
  const rows = [
    [0, 1800, "a"],
    [200, 500, "a"],
    [200, 400, "a"],
    [400, 500, "a"],
    [500, 1400, "a"],
    [1500, 1700, "a"],
  ]
  const result = tracks(rows)
  assert.equal(result.tracks.length, 3)
  assert.equal(result.rowOf[2], result.rowOf[3])
  for (const row of result.tracks) {
    for (let i = 1; i < row.pieces.length; i++)
      assert.ok(row.pieces[i - 1].cue.endMs <= row.pieces[i].cue.startMs)
  }
  assert.equal(tracks(Array.from({ length: 5000 }, () => [0, 100, "b"])).tracks.length, 5000)
})

test("seek by row handles silence, ties and the end of the last clip", () => {
  const row = tracks([
    [100, 300, "a"],
    [500, 1000, "a"],
    [1200, 3000, "a"],
  ]).tracks[0]
  assert.deepEqual(
    [0, 200, 301, 399, 400, 701, 1010, 1200, 4000].map((t) => closest(row, t)),
    [0, 0, 0, 0, 1, 1, 1, 2, 2],
  )
})

test("nudging uses the audible start, respects script order and never produces an unintended write", () => {
  const { cues } = tracks([
    [500, 1700, "a"],
    [1000, 1300, "b"],
    [1000, 1600, "a"],
  ])
  assert.deepEqual(patchAt(cues, 0, "gapMs", -1000), { gapMs: 0 })
  assert.deepEqual(patchAt(cues, 1, "gapMs", -5000), { gapMs: -1200 })
  assert.deepEqual(patchAt(cues, 1, "gapMs", 1.58), { gapMs: -698 })
  assert.deepEqual(patchAt(cues, 2, "gapMs", 100), { gapMs: -200 })
  assert.equal(patchAt(cues, 2, "gapMs", -1), undefined)
  assert.equal(patchAt(cues, 0, "durationMs", 0.1), undefined)
  assert.equal(patchAt(cues, 0, "durationMs", NaN), undefined)
  assert.equal(patchAt(cues, -1, "gapMs", 100), undefined)
  assert.deepEqual(patchAt(cues, 2, "durationMs", -1500), { durationMs: 100 })
  for (const field of ["durationMs", "gapMs"])
    assert.deepEqual(patchAt(cues, 1, field, 9e9), { [field]: 3600000 })
})

test("visible clips intersect the viewport, including an hour-long clip entering from the left", () => {
  const row = tracks([
    [0, 3600000, "a"],
    [3600000, 3600100, "a"],
    [3600100, 3600500, "a"],
  ]).tracks[0]
  const visible = (left, width) => windowPieces(row, left, width, 1, -1).map((p) => p.index)
  assert.deepEqual(visible(1200000, 900), [0])
  assert.deepEqual(visible(3599990, 110), [0, 1])
  assert.deepEqual(visible(3600000, 100), [1])
  assert.deepEqual(visible(3600500, 800), [])
})

test("fitted scenes bound DOM density while retaining a selected cue that shares a pixel", () => {
  const row = tracks(Array.from({ length: 20000 }, (_, i) => [i * 100, i * 100 + 100, "a"])).tracks[0]
  const visible = windowPieces(row, 0, 400, trackScale(400, 2000000, "fit"), 1272)
  assert.ok(visible.length <= 801)
  assert.ok(visible.some((p) => p.index === 1272))
})

test("ruler spans fractional seconds through indefinite hours and limits work to the visible window", () => {
  const ticks = rulerTicks(200, 640, 1, 1350)
  assert.ok(ticks.some((t) => t.x === 0 && t.label === "00:00.200"))
  assert.ok(ticks.some((t) => t.x === 100 && t.label === "00:00.300"))
  const left = 4000 * 3600000
  const huge = rulerTicks(left, 380, 1, left + 1000)
  assert.ok(huge.some((t) => t.label === "4000:00:00.000" && t.x === 0))
  assert.ok(huge.length < 30)
  const { range, nativeRange, ratio } = trackExtent(380, left, 1)
  assert.ok(nativeRange <= 4000000)
  assert.ok(Math.abs(nativeRange * ratio - range) < 0.01)
  assert.equal(range + 380, left)
  assert.equal(trackExtent(380, left, trackScale(380, left, "fit")).range, 0)
  assert.deepEqual(trackExtent(380, 0, trackScale(380, 0, "auto")), { range: 0, nativeRange: 0, ratio: 1 })
})
