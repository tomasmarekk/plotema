import test from "node:test"
import assert from "node:assert/strict"
import {
  visitAxis,
  pacingAxis,
  threadGaps,
  classify,
  laneMarks,
  coverage,
  atVisit,
  cellAt,
} from "../src/pacingModel.ts"

const columns = Array.from("abcde", (id, index) => ({ scene: { id }, index }))
const track = {
  appearances: new Map([
    ["b", { direct: true, beats: [] }],
    ["d", { direct: false, beats: [{}, {}] }],
  ]),
}
const cells = classify(track, columns)
test("choice anchors count on the specific departure and ignore an unverified exit", () => {
  const row = { direct: false, beats: [{ beat: { anchor: { kind: "choice", id: "turn" } } }] }
  const scoped = { appearances: new Map([["d", row]]) }
  const seq = [3, 3, 3]
  const visits = coverage(scoped, columns, seq, ["stay", "turn", "turn"])
  assert.deepEqual(
    seq.map((_, i) => cellAt(seq, visits, i)),
    [0, 2, 0],
  )
  assert.equal(atVisit(scoped, "d", "stay"), undefined)
  assert.deepEqual(atVisit(scoped, "d", "turn"), row)
  assert.deepEqual(atVisit(scoped, "d"), row)
  row.direct = true
  const explicit = coverage(scoped, columns, seq, ["turn", "stay"])
  assert.deepEqual(
    seq.map((_, i) => cellAt(seq, explicit, i)),
    [2, 1, 1],
  )
})

function report(sequence, words = [4, 1, 1, 2, 6]) {
  const scenes = words.map((n) => ({ words: n, durationMs: n * 400, visits: 0 }))
  for (const i of sequence) scenes[i].visits++
  const sum = sequence.reduce((n, i) => n + words[i], 0)
  return { sequence, scenes, total: { words: sum, durationMs: sum * 400, visits: sequence.length } }
}
test("sparse paged positions preserve visit widths, repeats and the actual exit", () => {
  const positions = [80001, 42, 80001, 12]
  const axis = visitAxis(positions, "words", 10, (at) => [3, 0, 3, 4][at])
  assert.deepEqual([...axis.occurrence], [1, 1, 2, 1])
  assert.equal(axis.locate(0.3), 2)
  assert.deepEqual(
    threadGaps(axis, positions, (at) => (at === 2 ? 2 : 0)),
    [
      { start: 3, end: 4, kind: "pcClosing", value: 4 },
      { start: 0, end: 2, kind: "pcOpening", value: 3 },
    ],
  )
})

test("gaps keep leading and closing material distinct from a break and change order with the scale", () => {
  const r = report([0, 1, 2, 2, 3, 4])
  assert.deepEqual([...cells], [0, 1, 0, 2, 0])
  const gaps = (scale) => threadGaps(pacingAxis(r, scale), r.sequence, cells)
  assert.deepEqual(gaps("words"), [
    { start: 5, end: 6, value: 6, kind: "pcClosing" },
    { start: 0, end: 1, value: 4, kind: "pcOpening" },
    { start: 2, end: 4, value: 2, kind: "pcBetween" },
  ])
  assert.equal(gaps("durationMs")[0].value, 2400)
  assert.equal(gaps("visits")[0].kind, "pcBetween")
  const axis = pacingAxis(r, "visits")
  assert.equal(axis.ratio(3), 0.5)
  assert.deepEqual([...axis.occurrence], [1, 1, 1, 2, 1, 1])
})
test("locate a visit by actual weight with a uniform fallback for an empty draft", () => {
  const r = report([0, 1, 2, 3], [8, 0, 2, 0])
  const a = pacingAxis(r, "words")
  assert.deepEqual([-1, 0, 0.79, 0.8, 0.99, 1, 2].map(a.locate), [0, 0, 0, 2, 2, 3, 3])
  assert.match(laneMarks(a, r.sequence, cells).ticks, /1599/)
  const zero = pacingAxis(report([0, 1, 2], [0, 0, 0]), "durationMs")
  assert.equal(zero.locate(0.5), 1)
  assert.equal(threadGaps(zero, [0, 1, 2], cells)[0].value, 0)
  assert.equal(pacingAxis(report([]), "visits").locate(0), -1)
})
test("no appearances, full coverage and dense loops have bounded drawing costs", () => {
  const seq = [0, 2, 4]
  assert.deepEqual(threadGaps(pacingAxis(report(seq), "visits"), seq, cells), [
    { start: 0, end: 3, kind: "pcAbsent", value: 3 },
  ])
  const all = Array(100001).fill(3)
  const a = pacingAxis(report(all), "words")
  assert.deepEqual(threadGaps(a, all, cells), [])
  const { bars, ticks } = laneMarks(a, all, cells)
  assert.equal(bars, "M0 10H1600")
  assert.ok(ticks.length < 18000)
})
