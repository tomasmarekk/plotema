import test from "node:test"
import assert from "node:assert/strict"
import {
  cueIndexAt,
  recastLine,
  dualLayout,
  nextPair,
  pairChange,
  rowBounds,
  speechCues,
  withExtension,
} from "../src/dualDialogue.ts"
import { readingBlocks, readingCopy } from "../src/reading.ts"
import { inspectLine } from "../src/lineChanges.ts"
import { projectChanges } from "../src/projectChanges.ts"

const say = (id, speaker, dualWith) => ({ id, kind: "dialogue", speaker, text: "Yes.", dualWith })
const aside = (id) => ({ id, kind: "parenthetical", speaker: "", text: "(quietly)" })
const action = { id: "pause", kind: "action", speaker: "", text: "She waits." }
const left = say("one", "casey")
const right = say("two", "ari", "one")
const blocks = [aside("a"), say("first", "casey"), left, aside("b"), aside("c"), right, say("last", "ari")]
const scene = { id: "scene", title: "Night", blocks, choices: [] }
const project = {
  id: "p",
  revision: 1,
  scenes: [scene],
  characters: [
    { id: "casey", name: "Casey" },
    { id: "ari", name: "Ari" },
  ],
}
const t = (key) => key

test("the direction and all uninterrupted lines on each side share one speaker cue", () => {
  const plan = dualLayout(blocks)
  assert.deepEqual(plan.pairs, [{ start: 0, mid: 3, end: 7, left: 2, right: 5 }])
  assert.deepEqual(speechCues(blocks), ["casey", "casey", "casey", "ari", "ari", "ari", "ari"])
  assert.deepEqual(
    blocks.map((_, i) => cueIndexAt(blocks, plan.paired[i], i)),
    [1, -1, -1, 5, -1, -1, -1],
  )
  assert.deepEqual(
    readingBlocks(blocks).map((b) => b.cue),
    ["casey", undefined, undefined, "ari", undefined, undefined, undefined],
  )
  for (let i = 0; i < blocks.length; i++) assert.deepEqual(pairChange(plan, i), { at: 5, label: "dualSplit" })
  const flat = dualLayout([left, aside("b"), say("x", "ari")])
  assert.deepEqual(pairChange(flat, 0), { at: 2, partner: 0, label: "dualPair" })
  assert.equal(nextPair(flat, 2), 0)
})

test("an intervening speaker, a page split or a missing voice suspends a link without rebinding", () => {
  for (const rows of [
    [right],
    [left, action, right],
    [left, say("other", "pat"), right],
    [left, say("extra", "casey"), right],
    [left, { ...right, pageBreakBefore: true }],
    [left, { ...right, text: "  " }],
    [left, { ...right, speaker: "" }],
    [left, { ...right, speaker: "casey" }],
    [left, { ...right, kind: "action", speaker: "" }],
    [left, aside("p"), { ...right, pageBreakBefore: true }],
  ]) {
    const plan = dualLayout(rows)
    const last = rows.length - 1
    assert.equal(plan.pairs.length, 0)
    assert.equal(plan.paused(last), true)
    assert.deepEqual(pairChange(plan, last), { at: last, label: "dualClear" })
  }
  assert.equal(dualLayout([{ ...left, pageBreakBefore: true }, right]).pairs.length, 1)
  assert.equal(dualLayout([left, right]).pairs.length, 1)
})

test("paired neighbors are never offered twice, including inside three competing links", () => {
  const p = dualLayout([say("pre", "pat"), left, right, say("x", "kim", "two"), say("y", "jo", "x")])
  assert.equal(p.pairs.length, 2)
  assert.equal(pairChange(p, 0), undefined)
  assert.equal(p.paused(3), true)
  assert.equal(nextPair(p, 0), -1)
  assert.equal(p.paired[2].left, 1)
  assert.equal(p.paired[3].left, 3)
})

test("a virtual script window never divides a pair across chunks", () => {
  const rows = Array.from({ length: 112 }, (_, i) => ({ ...action, id: "n" + i }))
  rows.splice(11, 0, ...blocks)
  const { paired } = dualLayout(rows)
  const bounds = rowBounds(rows.length, paired, 12)
  assert.equal(bounds.at(-1), rows.length)
  assert.deepEqual(bounds.slice(0, 3), [0, 18, 30])
  assert.deepEqual(rowBounds(24, undefined, 12), [0, 12, 24])
  const huge = Array.from({ length: 8000 }, (_, i) => say("e" + i, "ari"))
  const long = dualLayout([left, right, ...huge, action])
  assert.deepEqual(rowBounds(8003, long.paired, 12), [0, 8002, 8003])
})

test("each visit in a readthrough gets independent dialogue anchors and no hidden references", () => {
  const reading = readingCopy(project, [scene, scene, { ...scene, blocks: [right] }], true)
  for (const [i, s] of reading.scenes.slice(0, 2).entries()) {
    assert.equal(s.blocks[5].dualWith, "b" + i + "-2")
    assert.equal(dualLayout(s.blocks).pairs.length, 1)
  }
  assert.equal(reading.scenes[2].blocks[0].dualWith, undefined)
  assert.doesNotMatch(JSON.stringify(reading), /"one"|"two"/)
})

test("history shows the identity of the other speaker on either side", () => {
  const before = {
    ...project,
    scenes: [{ ...scene, blocks: blocks.map((b) => ({ ...b, dualWith: undefined })) }],
  }
  for (const [id, name] of [
    ["one", "Ari"],
    ["two", "Casey"],
    ["b", "Casey"],
  ]) {
    const changes = inspectLine(before, project, id, t)
    assert.equal(changes.length, 1)
    assert.equal(changes[0].label, "dualTitle")
    assert.equal(changes[0].after, name)
  }
  assert.match(JSON.stringify(projectChanges(before, project, t)), /dualTitle/)
})

test("changing voice placement keeps both columns intact and prints a new cue after a switch", () => {
  const changed = withExtension(blocks, dualLayout(blocks).paired[5], 5, "(O.S.)")
  for (let i = 0; i < 5; i++) assert.equal(changed[i], blocks[i])
  assert.equal(changed[5].cueExtension, "(O.S.)")
  assert.equal(changed[6].cueExtension, "(O.S.)")
  assert.deepEqual(dualLayout(changed).pairs, dualLayout(blocks).pairs)
  assert.equal(readingBlocks(changed)[3].cueExtension, "(O.S.)")
  const printed = readingCopy(project, [{ ...scene, blocks: changed }])
  assert.equal(printed.scenes[0].blocks[6].cueExtension, "(O.S.)")
  const rows = [
    left,
    aside("b"),
    { ...say("three", "casey", "one"), cueExtension: "(V.O.)" },
    say("end", "casey"),
  ]
  assert.deepEqual(dualLayout(rows).pairs, [])
  assert.equal(dualLayout(rows).available[0], undefined)
  const view = readingBlocks(rows)
  assert.deepEqual(
    view.map((b) => b.cue),
    ["casey", "casey", undefined, "casey"],
  )
  assert.deepEqual(
    view.map((b) => b.cueExtension),
    [undefined, "(V.O.)", undefined, undefined],
  )
})

test("ordinary cues lead their own directions and recasting stops at another speaker", () => {
  const prior = { ...aside("a"), speaker: "pat" }
  const direction = { ...aside("b"), speaker: "casey" }
  const line = { ...left, cueExtension: "(ON RADIO)" }
  const rows = [prior, direction, aside("c"), line, action, aside("trailing")]
  const plan = dualLayout(rows)
  assert.deepEqual(rows.map((_, i) => plan.cueAt(i)), [-1, 3, -1, -1, -1, -1])
  const changed = recastLine(rows, line.id, "ari")
  assert.equal(changed[0], prior)
  assert.equal(changed[1].speaker, "ari")
  assert.equal(changed[2], rows[2])
  assert.equal(changed[3].speaker, "ari")
  assert.equal(changed[3].cueExtension, "(ON RADIO)")
  assert.equal(dualLayout(changed).cueAt(1), 3)
  assert.equal(readingBlocks(changed)[1].cue, "ari")
  assert.equal(direction.speaker, "casey")
})
