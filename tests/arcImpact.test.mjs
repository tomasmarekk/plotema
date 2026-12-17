import test from "node:test"
import assert from "node:assert/strict"
import { arcImpact, filterImpact } from "../src/arcImpactModel.ts"

const turn = { id: "leave", sceneId: "door", value: 3, title: "Leave the key" }
const arc = { id: "trust", characterId: "ren", initial: 0, points: [turn] }
const site = { characterId: "ren", pointId: "leave", sceneId: "door", title: "Outside" }
function trace(visits = [0, 1, 0, 1], arrival = 0) {
  return {
    revision: 2,
    scenes: ["pier", "door", "gate"],
    sites: [site],
    tests: [
      {
        testId: "test",
        version: 1,
        name: "Return",
        visits,
        checks: [
          { step: 1, site: 0, arrival, after: 3 },
          { step: 3, site: 0, arrival: 3, after: 3 },
        ],
      },
    ],
  }
}

test("an unchecked new point changes entrances on each return without changing the saved route", () => {
  const data = trace()
  const original = structuredClone(data)
  const impact = arcImpact(data, arc, { kind: "point", point: { id: "first", sceneId: "pier", value: -2 } })
  assert.equal(impact.broken, 2)
  assert.equal(impact.changed.length, 2)
  assert.deepEqual(
    impact.rows.map((r) => r.before.arrival),
    [0, 3],
  )
  assert.deepEqual(
    impact.rows.map((r) => r.proposed.arrival),
    [-2, -2],
  )
  assert.deepEqual(
    impact.rows.map((r) => r.proposed.source),
    [0, 2],
  )
  assert.deepEqual(data, original)
  assert.deepEqual(filterImpact(impact.rows, "4"), [impact.rows[1]])
  for (const query of [" OUTSIDE ", "leave the key", "ReTuRn"])
    assert.equal(filterImpact(impact.rows, query).length, 2)
})

test("changing an exit changes the next arrival while relabeling author intent never rewrites a recorded check", () => {
  const changed = arcImpact(trace(), arc, { kind: "point", point: { ...turn, value: -5 } })
  assert.equal(changed.rows[0].proposed.after, -5)
  assert.equal(changed.rows[1].proposed.arrival, -5)
  assert.equal(changed.rows[1].proposed.after, -5)
  const unchanged = arcImpact(trace(), arc, {
    kind: "point",
    point: { ...turn, expected: 4, title: "Keep the key" },
  })
  assert.deepEqual(unchanged.changed, [])
  assert.equal(unchanged.rows[0].effect, "ixPass")
})

test("initial values can repair one preexisting failure and leave the next visit intact", () => {
  const fixed = arcImpact(trace(undefined, -1), arc, { kind: "arc", initial: -1, characterId: "ren" })
  assert.equal(fixed.fixed, 1)
  assert.equal(fixed.broken, 0)
  assert.equal(fixed.rows[1].effect, "ixPass")
  const failing = arcImpact(trace(undefined, -1), arc, { kind: "arc", initial: 4, characterId: "ren" })
  assert.equal(failing.fixed + failing.broken, 0)
  assert.equal(failing.changed.length, 1)
  assert.equal(failing.rows[0].effect, "ixFail")
})

test("detachment, replacement, deletion and owner transfer keep the exact checkpoint identity", () => {
  for (const change of [
    { kind: "removePoint", pointId: "leave" },
    { kind: "removeArc" },
    { kind: "arc", initial: 0, characterId: "another" },
    { kind: "point", point: { ...turn, sceneId: undefined } },
    { kind: "point", point: { ...turn, sceneId: "pier" } },
  ]) {
    const result = arcImpact(trace(), arc, change)
    assert.equal(result.broken, 2)
    assert.ok(result.rows.every((row) => !row.proposed))
  }
  const missing = arcImpact(
    trace(),
    { ...arc, points: [] },
    { kind: "point", point: { ...turn, id: "different" } },
  )
  assert.equal(missing.fixed, 0)
  assert.equal(missing.rows[0].effect, "ixFail")
})

test("an interrupted or redirected replay is never counted as damage caused by an edit", () => {
  const changed = arcImpact(trace([0, 2]), arc, { kind: "removeArc" })
  assert.deepEqual(
    changed.rows.map((row) => row.effect),
    ["qaMoved", "ixMiss"],
  )
  assert.equal(changed.broken, 0)
  assert.equal(changed.missed, 2)
  assert.equal(changed.changed.length, 0)
})

test("removing an unchecked point can both fix and break a different test with a custom start", () => {
  const data = trace([0, 1], -2)
  data.tests[0].checks.length = 1
  data.tests.push({
    ...data.tests[0],
    testId: "elsewhere",
    visits: [2, 0, 1],
    checks: [{ step: 2, site: 0, arrival: 0, after: 3 }],
  })
  const result = arcImpact(
    data,
    { ...arc, points: [turn, { id: "early", sceneId: "pier", value: -2 }] },
    { kind: "removePoint", pointId: "early" },
  )
  assert.equal(result.fixed, 1)
  assert.equal(result.broken, 1)
  assert.equal(result.rows[0].before.source, 0)
  assert.equal(result.rows[1].before.source, 1)
  assert.deepEqual(
    result.rows.map((r) => r.effect),
    ["ixNew", "ixFixed"],
  )
})
