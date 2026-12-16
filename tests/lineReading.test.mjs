import test from "node:test"
import assert from "node:assert/strict"
import { routeToLine, neighboringVisits, differs } from "../src/lineReadingModel.ts"

const path = {
  name: "Return",
  scenes: ["hall", "stairs", "hall", "gate", "hall"],
  route: {
    start: "hall",
    initial: ["open"],
    initialValues: { price: 7 },
    path: ["up", "back", "exit", "again"],
  },
}

test("a paragraph replay stops at its visit, preserves overrides and cannot cross a broken link", () => {
  assert.deepEqual(routeToLine(path, "hall", 0, 2), { ...path.route, path: [] })
  assert.deepEqual(routeToLine(path, "hall", 2, 2), { ...path.route, path: ["up", "back"] })
  assert.equal(routeToLine(path, "hall", 4, 2), undefined)
  assert.equal(routeToLine(path, "hall", 0, -1), undefined)
  assert.equal(routeToLine(path, "stairs", 2, 4), undefined)
  assert.equal(routeToLine({ ...path, route: { ...path.route, path: [] } }, "hall", 2, 4), undefined)
  assert.deepEqual(path.route.path, ["up", "back", "exit", "again"])
  assert.deepEqual(neighboringVisits(path, 0), { previous: -1, next: 2 })
  assert.deepEqual(neighboringVisits(path, 2), { previous: 0, next: 4 })
  assert.deepEqual(neighboringVisits(path, 4), { previous: 2, next: -1 })
  assert.deepEqual(neighboringVisits(path, 1), { previous: -1, next: -1 })
})

test("compare holders, sources and failed assertions even when the final state is identical", () => {
  const base = {
    factId: "test",
    before: ["a"],
    after: ["b"],
    origin: { eventId: "heard", step: 3 },
    events: [{ eventId: "warn", passed: true }],
  }
  assert.equal(differs(base, undefined), false)
  assert.equal(differs(base, { ...base, origin: { ...base.origin, step: 5 } }), false)
  for (const d of [
    { before: ["c"] },
    { after: [] },
    { origin: undefined },
    { origin: { eventId: "told", step: 3 } },
    { events: [] },
    { events: [{ eventId: "warn", passed: false }] },
  ])
    assert.equal(differs(base, { ...base, ...d }), true)
  const track = {
    trackId: "coat",
    before: "wet",
    after: "dry",
    events: [{ eventId: "take", before: "wet", after: "dry", passed: true }],
  }
  assert.equal(differs(track, structuredClone(track)), false)
  assert.equal(differs(track, { ...track, events: [{ ...track.events[0], before: "gone" }] }), true)
})
