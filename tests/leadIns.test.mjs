import { test } from "node:test"
import assert from "node:assert/strict"
import { excerpt, leadRows, leadPath, filterLeads, replyFork } from "../src/leadInModel.ts"
import { testIndex } from "../src/storyTests.ts"

const line = (id, speaker, text, kind = "dialogue") => ({ id, speaker, text, kind })
const go = (id, target, label = id) => ({ id, target, label })
const scene = (id, choices, blocks = []) => ({ id, title: id, heading: "", blocks, choices })
const names = new Map([
  ["lead", "Éva"],
  ["agent", "Sol"],
])
const source = scene("pier", [go("pay", "gate"), go("deny", "gate")], [line("last", "lead", "You owe me.")])
const end = scene("inn", [], [line("first", "agent", "Too late.")])
const draft = {
  startSceneId: "opening",
  scenes: [
    end,
    scene("opening", [go("board", "pier")]),
    source,
    scene("gate", [go("north", "road"), go("south", "road")]),
    scene("road", [go("enter", "inn")]),
    scene("cellar", [go("hidden", "inn", "Ring bell")]),
  ],
}
const table = testIndex(draft)
const report = {
  complete: true,
  routes: [
    null,
    { parent: 0, choice: "board" },
    { parent: 1, choice: "pay" },
    { parent: 2, choice: "north" },
    { parent: 3, choice: "enter" },
    { parent: 1, choice: "deny" },
    { parent: 5, choice: "south" },
    { parent: 6, choice: "enter" },
  ],
  examples: [
    { witness: 4, departure: 2 },
    { witness: 7, departure: 5 },
  ],
}

test("two previous questions can share a final choice without duplicating an unconfirmed edge", () => {
  const { found, missing, count } = leadRows(table, "inn", report)
  assert.deepEqual(
    found.map((x) => [x.from.choice.id, x.via.choice.id, x.distance, x.span]),
    [
      ["pay", "enter", 4, 3],
      ["deny", "enter", 4, 3],
    ],
  )
  assert.equal(found[0].cues[0].text, "You owe me.")
  assert.equal(count.get("enter"), 2)
  assert.deepEqual(
    missing.map((r) => r.via.choice.id),
    ["hidden"],
  )
  assert.equal(leadPath(draft, table, report, missing[0], "Locked"), undefined)
  const path = leadPath(draft, table, report, found[1], "Crossing")
  assert.deepEqual(path.scenes, ["opening", "pier", "gate", "road", "inn"])
  assert.deepEqual(path.route, {
    start: "opening",
    initial: [],
    initialValues: {},
    path: ["board", "deny", "south", "enter"],
  })
})

test("search matches speakers and intervening choices without matching irrelevant earlier decisions", () => {
  const { found, missing } = leadRows(table, "inn", report)
  const result = (q) => filterLeads(found, table, report, names, q).map((r) => r.from.choice.id)
  assert.deepEqual(result("EVA"), ["pay", "deny"])
  assert.deepEqual(result("owe"), ["pay", "deny"])
  assert.deepEqual(result("south"), ["deny"])
  assert.deepEqual(result("board"), [])
  assert.deepEqual(filterLeads(missing, table, report, names, "bell"), missing)
})

test("a start witness plays without choices, and a silent source has no fabricated cue", () => {
  const r = { ...report, examples: [{ witness: 0, departure: 0 }] }
  const { found } = leadRows(table, "opening", r)
  assert.deepEqual(leadPath(draft, table, r, found[0], "Start").scenes, ["opening"])
  assert.equal(found[0].span, 0)
  const first = leadRows(table, "pier", { ...r, examples: [{ witness: 1, departure: 1 }] }).found[0]
  assert.equal(first.from.scene.id, "opening")
  assert.deepEqual(first.cues, [])
})

test("both simultaneous voices, parentheticals and actions stay on the right side of the boundary", () => {
  const left = line("a", "lead", "Stay.")
  const right = { ...line("b", "agent", "Go!"), dualWith: "a" }
  const pause = line("p", "", "Whispering", "parenthetical")
  const action = line("rain", "", "It rains.", "action")
  const empty = line("blank", "agent", " \u0001\t")
  const dual = scene("collision", [], [action, pause, left, right, action, empty])
  assert.deepEqual(excerpt(dual, true), { blocks: [pause, left, right, action, empty], cues: [left, right] })
  assert.deepEqual(excerpt(dual, false), { blocks: [action, pause, left, right], cues: [left, right] })
  assert.deepEqual(excerpt(scene("quiet", [], [action, empty]), true), { blocks: [action, empty], cues: [] })
})

test("split only the common silent suffix and use the last distinct entrance on each side", () => {
  const [a, b] = leadRows(table, "inn", report).found.map((r) => leadPath(draft, table, report, r, "Test"))
  const fork = replyFork(table, b, a)
  assert.equal(fork.entry.choice.id, "south")
  assert.equal(fork.original.choice.id, "north")
  assert.deepEqual(
    fork.stages.map((r) => r.scene.id),
    ["road"],
  )
  assert.deepEqual(fork.pair, { path: b.route.path, keep: a.route.path })
  const sameRoad = { ...b, route: { ...b.route, path: ["board", "deny", "north", "enter"] } }
  const longer = replyFork(table, sameRoad, a)
  assert.equal(longer.entry.choice.id, "deny")
  assert.deepEqual(
    longer.stages.map((r) => r.scene.id),
    ["gate", "road"],
  )
  assert.equal(replyFork(table, b, b), undefined)
  assert.equal(
    replyFork(table, b, { ...a, route: { ...a.route, path: ["south", "north", "enter"] } }),
    undefined,
  )
  assert.equal(replyFork(table, b, { ...a, route: { ...a.route, path: ["hidden"] } }), undefined)
  assert.equal(replyFork(table, { ...b, scenes: ["road", ...b.scenes.slice(1)] }, a), undefined)
  const speaking = testIndex({
    ...draft,
    scenes: draft.scenes.map((s) =>
      s.id === "road" ? { ...s, blocks: [line("call", "agent", "Wait!")] } : s,
    ),
  })
  assert.equal(replyFork(speaking, b, a), undefined)
})
