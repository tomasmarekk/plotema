import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { checksByFact, concerns, eventState, factMatches, knowledgeIndex } from "../src/knowledgeTrace.ts"
import { followWitness } from "../src/continuityModel.ts"

test("index follows script order, preserves local ordering, sorts unplaced last and includes listeners", () => {
  const p = example()
  const f = p.facts[0]
  f.events = [
    { id: "unplaced", kind: "learn", characterId: "ida" },
    f.events[1],
    f.events[0],
    { ...f.events[0], id: "second" },
  ]
  const row = knowledgeIndex(p).facts[0]
  assert.deepEqual(
    row.entries.map((e) => [e.event.id, e.anchor?.scene.id, e.position]),
    [
      ["proof-shared", "answer", 1],
      ["second", "answer", 2],
      ["proof-check", "dawn", 1],
      ["unplaced", undefined, 1],
    ],
  )
  assert.ok(factMatches(row, "mARA VALE", "eli"))
  assert.ok(factMatches(row, "bus fare", "mara"))
  assert.ok(factMatches(row, " logbook ", "ida"))
  assert.ok(!factMatches(row, "", "missing"))
  assert.deepEqual(
    f.events.map((e) => e.id),
    ["unplaced", "proof-check", "proof-shared", "second"],
  )
})

test("focused analysis owns its path table, and a zero-step path is valid", () => {
  const p = example(),
    index = knowledgeIndex(p)
  const first = p.scenes[0].choices
  const result = { eventId: "read", factId: "a", sceneId: "answer", complete: false, success: 1 }
  const all = {
    routes: [null, { parent: 0, choice: first[0].id }],
    results: [result, { ...result, factId: "b" }],
  }
  const one = {
    routes: [null, { parent: 0, choice: first[1].id }],
    results: [{ ...result, sceneId: "log", complete: true }],
  }
  const data = checksByFact(all, one)
  const a = data.get("a").get("read"),
    b = data.get("b").get("read")
  assert.equal(concerns(a), false)
  assert.equal(concerns(b), true)
  assert.deepEqual(followWitness(p, index.scenes, a.routes, 1, "log").path, [first[1].id])
  assert.deepEqual(followWitness(p, index.scenes, b.routes, 1, "answer").path, [first[0].id])
  assert.equal(followWitness(p, index.scenes, b.routes, 1, "log"), undefined)
  assert.deepEqual(followWitness(p, index.scenes, b.routes, 0, "watch").path, [])
  assert.equal(followWitness(p, index.scenes, b.routes, undefined, "watch"), undefined)
})

test("event readings use the most recent visit and skip failed transfers on the same line", () => {
  const f = {
    id: "f",
    initial: [],
    events: [
      { id: "blocked", kind: "tell", characterId: "ida", recipientId: "mara" },
      { id: "forget", kind: "forget", characterId: "eli" },
      { id: "learn", kind: "learn", characterId: "ida" },
      { id: "tell", kind: "tell", characterId: "ida", recipientId: "mara" },
      { id: "earlier", kind: "learn", characterId: "eli" },
    ],
  }
  const row = {
    factId: "f",
    before: ["eli"],
    after: ["ida", "mara"],
    events: f.events.slice(0, 4).map((e) => ({ eventId: e.id, passed: e.id !== "blocked" })),
  }
  assert.deepEqual(eventState(f, "blocked", row), { before: ["eli"], after: ["eli"], passed: false })
  assert.deepEqual(eventState(f, "forget", row).after, [])
  assert.deepEqual(eventState(f, "tell", row), { before: ["ida"], after: row.after, passed: true })
  assert.equal(eventState(f, "earlier", row), undefined)
  assert.equal(eventState(f, "tell", { ...row, factId: "other" }), undefined)
  assert.deepEqual(row.before, ["eli"])
})
