import assert from "node:assert/strict"
import test from "node:test"
import { focusStep, impactList, replayAt, verdict } from "../src/testImpactModel.ts"

function row(testId, original, draft) {
  return {
    testId,
    name: "Ride " + testId,
    notes: "At the café",
    original: { passed: original },
    draft: { passed: draft },
  }
}

test("impact groups compare each test against its own baseline and never reorder the recordings", () => {
  const tests = [
    row("one", true, true),
    row("two", false, false),
    row("three", false, true),
    row("four", true, false),
    row("five", true, false),
  ]
  const original = structuredClone(tests)
  const result = impactList(tests, "", "navAll")
  assert.deepEqual(
    result.rows.map((x) => x.testId),
    ["four", "five", "three", "two", "one"],
  )
  assert.deepEqual(result.rows.map(verdict), ["ixNew", "ixNew", "ixFixed", "ixFail", "ixPass"])
  assert.deepEqual(impactList(tests, "CAFE", "ixFail").rows, [tests[1]])
  const narrow = impactList(tests, "ride f", "ixPass")
  assert.equal(narrow.counts.get("navAll"), 2)
  assert.equal(narrow.counts.get("ixNew"), 2)
  assert.deepEqual(narrow.rows, [])
  assert.deepEqual(tests, original)
})

test("an earlier state difference does not truncate replay on either side of a later lock", () => {
  const route = {
    start: "port",
    initial: ["pass"],
    initialValues: { trust: 4 },
    path: ["tax", "bell", "bell", "leave"],
  }
  const item = {
    route,
    name: "Round trip",
    original: { visits: [0, 1, 1, 1, 2], status: "ending" },
    draft: { first: { at: 1 }, visits: [0, 1, 1], status: "playing" },
  }
  assert.equal(focusStep(item), 1)
  assert.deepEqual(replayAt(item, "draft", 2), {
    name: item.name,
    route: { ...route, path: ["tax", "bell"] },
  })
  assert.deepEqual(replayAt(item, "original", 4), { name: item.name, route })
  for (const step of [-1, 3, Infinity, 1.5]) assert.equal(replayAt(item, "draft", step), undefined)
  assert.deepEqual(replayAt(item, "draft", 0).route, { ...route, path: [] })
  item.draft.status = "invalid"
  assert.equal(replayAt(item, "draft", 0), undefined)
  assert.deepEqual(route.path, ["tax", "bell", "bell", "leave"])
})

test("focus the repaired step or finish even after ten thousand decisions", () => {
  const item = { original: { first: { at: 0 } }, draft: {}, route: { path: Array(10000).fill("stay") } }
  assert.equal(focusStep(item), 0)
  delete item.original.first
  assert.equal(focusStep(item), 10000)
})
