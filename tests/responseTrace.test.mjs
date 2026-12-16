import test from "node:test"
import assert from "node:assert/strict"
import {
  gap,
  secondsLabel,
  waitMs,
  putCall,
  traceState,
  compareWinners,
  traceVariables,
} from "../src/responseTraceModel.ts"

test("editing one wait keeps later gaps exact without rounding long recordings", () => {
  for (const n of [0, 1, 5, 20, 50, 750, 999, 1000, 1001, 645329, 92640099, Number.MAX_SAFE_INTEGER])
    assert.equal(waitMs(secondsLabel(n)), n)
  for (const s of ["-1", "0.0001", "12s", "1e5", "9007199254740.992", ""]) assert.ok(Number.isNaN(waitMs(s)))
  assert.equal(waitMs("1,025"), 1025)
  const steps = [
    { key: "a", atMs: 250, values: {} },
    { key: "b", atMs: 250, values: { n: 1 } },
    { key: "c", atMs: 351, values: {} },
  ]
  const changed = putCall(steps, 1, "d", 701, { n: 2 })
  assert.deepEqual(
    changed.map((s) => s.atMs),
    [250, 951, 1052],
  )
  assert.deepEqual(steps[1], { key: "b", atMs: 250, values: { n: 1 } })
  assert.equal(gap(changed, 2), 101)
  assert.equal(putCall(steps, 3, "e", 0, {}).at(-1).atMs, 351)
  assert.equal(putCall(steps, 0, "a", Number.MAX_SAFE_INTEGER, {}), undefined)
  assert.equal(putCall(steps, 1, "a", -1, {}), undefined)
})

test("host overrides survive silence and each selected frame has its own input and output", () => {
  const variables = [
    { id: "flag", initial: 0 },
    { id: "score", initial: 1 },
    { id: "unused", initial: 0 },
  ]
  const used = traceVariables({
    variables,
    responses: [
      { variants: [{ logic: { tests: [{ variable: "flag" }], effects: [{ variable: "score" }] } }] },
    ],
  })
  assert.deepEqual(used, variables.slice(0, 2))
  const run = {
    trace: { steps: [{ values: { flag: 1 } }, { values: { score: 7 } }, { values: {} }] },
    rows: [
      { decision: { selected: null }, effects: {} },
      { decision: { selected: "A" }, effects: { score: 5 } },
      { decision: { selected: "B" }, effects: {} },
    ],
  }
  const first = traceState(used, run, 0)
  const second = traceState(used, run, 1)
  assert.equal(first.prior.flag, 0)
  assert.deepEqual(first.after, { flag: 1, score: 1 })
  assert.equal(second.prior.score, 1)
  assert.deepEqual(second.before, { flag: 1, score: 7 })
  assert.deepEqual(second.after, { flag: 1, score: 5 })
  assert.deepEqual(traceState(used, run, 2).before, second.after)
  assert.deepEqual([...compareWinners(run, ["A", "A", null])], [0, 2])
  assert.deepEqual([...compareWinners(run, [null, "A"])], [])
})
