import test from "node:test"
import assert from "node:assert/strict"
import { canSplitAfter, makeProject, makeScene, makeChoice, makeBlock, splitScene } from "../src/model.ts"
import { suggestNumber } from "../src/sceneSplit.ts"

function story() {
  const p = makeProject("Night shift", "")
  const start = makeScene("A booking")
  const end = makeScene("The last train")
  p.scenes = [start, end]
  start.blocks = [makeBlock("action", "The seat is empty."), makeBlock("action", "A bell rings.")]
  start.choices = [makeChoice(end.id, "Leave")]
  start.productionNumber = "023"
  end.productionNumber = "024"
  return p
}

function options() {
  return {
    number: "023A",
    beats: new Set(),
    freeShots: new Set(),
    shots: [],
    copyCast: false,
    copyAssets: false,
  }
}

test("an omitted scene cannot leak back into the script or reuse an issued number", () => {
  const p = story(),
    [s] = p.scenes
  s.omitted = true
  s.pageBreakBefore = true
  p.scenes.push({ ...makeScene("Postscript"), productionNumber: "023a" })
  const split = (opt) => splitScene(p, s.id, s.blocks[0].id, "Echo", opt)
  assert.equal(suggestNumber(p, s), "023B")
  for (const number of ["", "023A", "023", "024", "#23", "a".repeat(17)]) {
    assert.equal(split({ ...options(), number }), p)
  }
  const next = split()
  assert.deepEqual(
    next.scenes.map((s) => s.productionNumber),
    ["023", "023B", "024", "023a"],
  )
  assert.equal(next.scenes[1].omitted, true)
  assert.equal(next.scenes[1].pageBreakBefore, undefined)
  assert.equal(next.scenes[0].pageBreakBefore, true)
  assert.equal(next.scenes[1].choices, s.choices)
})

test("assign beats and unlinked shots independently while preserving setup time and frame identity", () => {
  const p = story(),
    [s, end] = p.scenes
  s.assetIds = ["art"]
  s.castIds = ["c"]
  s.shots = [
    { id: "free", minutes: 5, panels: [{ id: "freeFrame" }] },
    { id: "both", minutes: 20, panels: [{ id: "a" }, { id: "b" }, { id: "c" }] },
    { id: "tail", minutes: 10, panels: [{ id: "d" }] },
    { id: "first", minutes: 3, panels: [{ id: "e" }] },
  ]
  p.storylines = [
    {
      beats: [
        { id: "one", sceneId: s.id },
        { id: "two", sceneId: s.id, payoff: { setups: ["one"] } },
        { id: "three", sceneId: end.id },
      ],
    },
  ]
  const before = structuredClone(p)
  const opt = {
    ...options(),
    copyAssets: true,
    beats: new Set(["two", "three"]),
    freeShots: new Set(["free"]),
    shots: [
      { id: "free", free: true, panels: [] },
      { id: "both", free: false, panels: ["b", "c"] },
      { id: "tail", free: false, panels: ["d"] },
    ],
  }
  assert.equal(splitScene(p, s.id, s.blocks[0].id, "Echo").scenes[0].shots, s.shots)
  const next = splitScene(p, s.id, s.blocks[0].id, "Echo", opt)
  const [first, second] = next.scenes
  assert.deepEqual(p, before)
  assert.deepEqual(
    next.storylines[0].beats.map((b) => b.sceneId),
    [s.id, second.id, end.id],
  )
  assert.deepEqual(next.storylines[0].beats[1].payoff, { setups: ["one"] })
  assert.deepEqual(
    first.shots.map((s) => s.id),
    ["both", "first"],
  )
  assert.notEqual(second.shots[1].id, "both")
  assert.equal(second.shots[0], s.shots[0])
  assert.equal(second.shots[2], s.shots[2])
  assert.deepEqual(
    second.shots.map((s) => s.minutes),
    [5, 0, 10],
  )
  assert.deepEqual(
    first.shots.map((s) => s.minutes),
    [20, 3],
  )
  assert.deepEqual(first.shots[0].panels, [s.shots[1].panels[0]])
  assert.deepEqual(second.shots[1].panels, s.shots[1].panels.slice(1))
  assert.equal(second.castIds, undefined)
  assert.deepEqual(second.assetIds, ["art"])
})

test("neither column of simultaneous dialogue nor a chain of directions can be split", () => {
  const say = (speaker) => ({ ...makeBlock("dialogue", "Ready"), speaker })
  const cue = () => makeBlock("parenthetical", "(quietly)")
  const a = say("a"),
    b = say("b")
  b.dualWith = a.id
  const lines = [makeBlock(), cue(), cue(), say("a"), a, cue(), b, say("b"), makeBlock()]
  assert.deepEqual(
    lines.map((_, i) => canSplitAfter(lines, i)),
    [true, false, false, false, false, false, false, true, false],
  )
  delete b.dualWith
  assert.equal(canSplitAfter(lines, 1), false)
  assert.equal(canSplitAfter(lines, 4), true)
})
