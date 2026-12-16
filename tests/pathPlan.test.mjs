import { test } from "node:test"
import assert from "node:assert/strict"
import {
  crossedExclusions,
  startingPlan,
  stopKey,
  stopValue,
  moveStop,
  extendPlan,
  markedVisits,
} from "../src/pathPlan.ts"

const project = {
  startSceneId: "square",
  scenes: [
    { id: "end", choices: [] },
    {
      id: "square",
      choices: [
        { id: "square", target: "square" },
        { id: "leave", target: "end" },
      ],
    },
  ],
}
test("a fresh query aims at the selected scene or an ending when already at the entry", () => {
  assert.deepEqual(startingPlan(project, "end"), { stops: [{ scene: "end" }], avoid: [], ending: false })
  assert.deepEqual(startingPlan(project, "square"), startingPlan(project))
  assert.equal(startingPlan({ ...project, startSceneId: "" }, "end").ending, true)
})
test("scene and decision keys remain distinct, including repeated stops", () => {
  const stops = [{ scene: "square" }, { choice: "square" }, { scene: "square" }]
  assert.deepEqual(stops.map(stopKey).map(stopValue), stops)
  assert.equal(new Set(stops.map(stopKey)).size, 2)
  const plan = { stops, ending: true, avoid: [{ choice: "turn" }] }
  const moved = moveStop(plan, 1, -1)
  assert.deepEqual(moved.stops, [stops[1], stops[0], stops[2]])
  assert.equal(moveStop(plan, 0, -1), plan)
  assert.deepEqual(moveStop(moved, 0, 1), plan)
  assert.deepEqual(
    [...markedVisits([0, 0, 1])],
    [
      [0, [0, 1]],
      [1, [2]],
    ],
  )
})
test("extending the draft reuses its overrides, leaves the earlier path alone and keeps duplicate visits", () => {
  const prefix = {
    name: "Evening",
    scenes: ["square", "square"],
    route: { path: ["square"], start: "square", initial: ["late"], initialValues: { time: 2 } },
  }
  const original = structuredClone(prefix)
  const answer = { outcome: "found", path: ["square", "leave"], steps: [2], states: 3 }
  const next = extendPlan(project, prefix, answer, "Route")
  assert.deepEqual(prefix, original)
  assert.deepEqual(next.route, { ...prefix.route, path: ["square", "square", "leave"] })
  assert.deepEqual(next.scenes, ["square", "square", "square", "end"])
  assert.deepEqual(extendPlan(project, undefined, answer, "Route").scenes, ["square", "square", "end"])
})

test("exceptions cover only new decisions and arrivals on the working solution", () => {
  const prefix = {
    name: "Start",
    scenes: ["desk", "square"],
    route: { path: ["buy"], start: "", initial: [], initialValues: {} },
  }
  const path = extendPlan(
    project,
    prefix,
    { outcome: "found", path: ["square", "leave"], steps: [2], states: 3 },
    "Next",
  )
  const avoid = [
    { scene: "desk" },
    { choice: "buy" },
    { scene: "square" },
    { choice: "leave" },
    { choice: "other" },
  ]
  assert.deepEqual(crossedExclusions(avoid, path, prefix), [avoid[2], avoid[3]])
  assert.deepEqual(crossedExclusions(avoid, prefix, prefix), [])
  assert.deepEqual(crossedExclusions(avoid, path), avoid.slice(0, 4))
})
