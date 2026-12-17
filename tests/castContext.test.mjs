import { test } from "node:test"
import assert from "node:assert/strict"
import { arcHere, castAppearances, castHistory, orderedCast, scenePeople } from "../src/castContext.ts"
import { arcSequence } from "../src/characterArc.ts"
import { currentTurn } from "../src/relationshipModel.ts"
import { example } from "../src/example.ts"

test("the current exchange, other speakers and silent roles precede the rest of the cast", () => {
  const cast = ["elsewhere", "silent", "listener", "third", "speaker"].map((id) => ({ id }))
  const exchange = { kind: "dialogue", speaker: "speaker", meta: { listener: "listener" } }
  const scene = {
    blocks: [{ kind: "dialogue", speaker: "third" }, exchange, exchange],
    castIds: ["silent", "speaker"],
  }
  const people = scenePeople(scene, exchange)
  assert.deepEqual(
    [...people],
    [
      ["speaker", "speakerLabel"],
      ["listener", "listener"],
      ["third", "cast"],
      ["silent", "cast"],
    ],
  )
  assert.deepEqual(
    orderedCast(cast, people).map((c) => c.id),
    ["speaker", "listener", "third", "silent", "elsewhere"],
  )
  assert.equal(scenePeople(scene, { kind: "action" }).get("speaker"), "cast")
  assert.deepEqual([...scenePeople({ blocks: [], castIds: ["silent"] })], [["silent", "cast"]])
})

test("appearance links prefer speech to listening, keep silent roles and reuse only verified visits", () => {
  const heard = { kind: "dialogue", id: "heard", meta: { listener: "a" } }
  const spoke = { kind: "dialogue", id: "spoke", speaker: "a" }
  const scenes = [
    { blocks: [heard, spoke, { ...spoke, id: "again" }] },
    { blocks: [heard, { ...heard, id: "later" }] },
    { blocks: [], castIds: ["a"] },
    { blocks: [{ ...spoke, kind: "action" }] },
  ]
  const { blocks, visits } = castAppearances(scenes, "a")
  assert.deepEqual(
    [...blocks],
    [
      [0, "spoke"],
      [1, "heard"],
      [2, undefined],
    ],
  )
  assert.deepEqual(visits, [{ index: 0 }, { index: 1 }, { index: 2 }])
  const present = [2, 1, 3, 2, 0].map((index, at) => ({ index, at }))
  const seen = castAppearances(scenes, "a", { present, through: 3 })
  assert.deepEqual(
    seen.visits.map((v) => v.at),
    [0, 1, 3],
  )
  assert.equal(seen.visits[2], present[3])
  assert.deepEqual(castAppearances(scenes, "a", { present, through: -1 }).visits, [])
})

test("the same scene has different trust and relationship arrivals depending on the path", () => {
  const p = example()
  for (const [choice, value, relationship] of [
    ["answer", 4, "Believes him"],
    ["log", -4, "Suspects a trap"],
  ]) {
    const history = castHistory(p.scenes, "stairs", {
      path: { scenes: ["watch", choice, "stairs"] },
      at: 2,
      through: 2,
    })
    const arc = arcHere(p.characterArcs[0], history)
    assert.equal(arc.before, value)
    assert.equal(arc.after, 2)
    assert.equal(arc.mismatch, choice === "log")
    assert.equal(arc.source.sceneId, choice)
    assert.equal(currentTurn(p.relationships[0], history.prior).label, relationship)
  }
})

test("unverified visits never inherit a state from outline order", () => {
  const p = example()
  const path = { scenes: ["watch", "answer", "stairs"] }
  for (const through of [-1, 0, 1])
    assert.equal(castHistory(p.scenes, "stairs", { path, at: 2, through }), undefined)
  assert.equal(castHistory(p.scenes, "log", { path, at: 1, through: 2 }), undefined)
  assert.equal(castHistory(p.scenes, "watch", { path, at: 0, through: 0 }).prior.size, 0)
})

test("inspector values agree with the full arc chart through omissions, repeats and unplaced points", () => {
  const p = example()
  p.scenes.find((s) => s.id === "log").omitted = true
  const scenes = ["answer", "stairs", "log", "stairs", "stairs", "answer", "reef"]
  for (const path of [undefined, { scenes }]) {
    for (const arc of p.characterArcs) {
      const trace = arcSequence(p, arc, path?.scenes)
      for (const row of trace.rows) {
        const through = trace.rows.length - 1
        const current = castHistory(
          p.scenes,
          row.scene.id,
          path ? { path, at: row.step, through } : undefined,
        )
        const result = arcHere(arc, current)
        for (const field of ["before", "after", "source", "point", "mismatch"])
          assert.equal(result[field], row[field])
        assert.equal(
          result.from,
          row.source ? trace.rows.slice(0, row.step).findLastIndex((r) => r.point === row.source) : -1,
        )
      }
    }
  }
  const history = castHistory(p.scenes, "stairs", { path: { scenes }, at: 4, through: 6 })
  assert.equal(history.prior.get("stairs"), 3)
  assert.equal(arcHere(p.characterArcs[0], history).from, 3)
  assert.equal(currentTurn(p.relationships[0], history.prior).sceneId, "log")
})

test("late visits keep one position per scene even on the longest allowed route", () => {
  const p = example()
  const scenes = Array.from({ length: 100001 }, (_, i) => (i % 2 ? "answer" : "watch"))
  const state = castHistory(p.scenes, "watch", { path: { scenes }, at: 100000, through: 100000 })
  assert.equal(state.prior.size, 2)
  assert.equal(arcHere(p.characterArcs[0], state).from, 99999)
})
