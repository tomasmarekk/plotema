import assert from "node:assert/strict"
import test from "node:test"
import {
  anchor,
  bound,
  connections,
  floorProblem,
  frame,
  geometryValid,
  home,
  magnify,
  markProblem,
  movePin,
  plane,
  pointIn,
  pointValid,
  positionVertex,
  snapped,
  sameFloor,
  storeMark,
  withoutFloor,
} from "../src/atlasModel.ts"

const point = (x, y) => ({ x, y })
const floor = (id, name, locationId = "station") => ({ id, locationId, name })
const mark = (id, fields = {}) => ({
  id,
  locationId: "station",
  kind: "spot",
  points: [point(0.35, 0.6)],
  label: "Left luggage",
  color: "#74d9bd",
  notes: "Leave the case under the counter.",
  ...fields,
})

test("snap to intersections and translate an entire footprint without distorting it at the boundary", () => {
  const points = [point(0.25, 0.125), point(0.75, 0.125), point(0.5, 0.75)]
  assert.deepEqual(snapped(point(0.241, 0.491)), point(0.25, 0.5))
  assert.deepEqual(positionVertex(points, 0, point(0.375, 0.25)), [point(0.375, 0.25), ...points.slice(1)])
  assert.deepEqual(positionVertex(points, 0, point(0.9, 1), true), [
    point(0.5, 0.375),
    point(1, 0.375),
    point(0.75, 1),
  ])
  assert.deepEqual(positionVertex(points, 1, point(0, 0), true), [
    point(0, 0),
    point(0.5, 0),
    point(0.25, 0.625),
  ])
  assert.deepEqual(points, [point(0.25, 0.125), point(0.75, 0.125), point(0.5, 0.75)])
  assert.equal(positionVertex(points, 4, point(0, 0)), points)
})

function station() {
  return {
    locations: [
      { id: "station", name: "Central station" },
      { id: "hotel", name: "Station hotel" },
    ],
    floors: [floor("hall", "Café"), floor("platform", "Platform"), floor("lobby", "Café", "hotel")],
    scenes: [
      { id: "arrival", locationId: "station", pin: point(0.54, 0.65), choices: [] },
      { id: "coffee", locationId: "station", floorId: "hall", pin: point(0.5, 0.2), choices: [] },
      { id: "wait", locationId: "station", floorId: "hall", choices: [] },
      { id: "checkout", locationId: "hotel", floorId: "lobby", pin: point(0, 0), choices: [] },
    ],
    mapMarks: [
      mark("bag", { floorId: "hall", link: { kind: "scene", target: "coffee" } }),
      mark("exit", {
        floorId: "hall",
        kind: "path",
        label: "Way out",
        points: [point(0.6, 0.25), point(1, 0)],
      }),
      mark("clock", { label: "Station clock" }),
    ],
  }
}

test("floor names compare trimmed, case-insensitive Unicode within one location, excluding the edited floor", () => {
  const project = station()
  const duplicate = " CAFE\u0301 "
  assert.equal(floorProblem(project, floor("extra", duplicate)), "atNameUsed")
  assert.equal(floorProblem(project, floor("hall", duplicate)), undefined)
  assert.equal(floorProblem(project, floor("extra", "Platform", "hotel")), undefined)
  assert.equal(floorProblem(project, floor("extra", "🚂".repeat(64))), undefined)
  for (const name of ["  ", "Gate\nB", "Gate\u2029B", "🚂".repeat(64) + "a"]) {
    assert.equal(floorProblem(project, floor("extra", name)), "atNameHint")
  }
})

test("floor limits allow renaming the last floor at local and project capacity", () => {
  const floors = Array.from({ length: 64 }, (_, i) => floor("deck" + i, "Deck " + i))
  const last = floors.at(-1)
  assert.equal(floorProblem({ floors: floors.slice(0, -1) }, last), undefined)
  assert.equal(floorProblem({ floors }, floor("extra", "Roof")), "atLimit")
  assert.equal(floorProblem({ floors }, { ...last, name: "Roof" }), undefined)
  assert.equal(floorProblem({ floors }, floor("lobby", "Roof", "hotel")), undefined)
  const all = Array.from({ length: 2000 }, (_, i) => floor("level" + i, "Level " + i, "tower" + (i % 40)))
  assert.equal(floorProblem({ floors: all }, floor("annex", "Annex")), "atLimit")
  assert.equal(floorProblem({ floors: all }, { ...all[0], name: "Skybridge" }), undefined)
})

test("moving a scene validates the destination and atomically changes location, floor and pin", () => {
  const original = station()
  const old = structuredClone(original)
  const newPin = point(1, 0)
  assert.equal(movePin(original, "missing", "hotel", "lobby", newPin), original)
  for (const [locationId, floorId, pin] of [
    ["station", "lobby", newPin],
    ["hotel", "gone", newPin],
    ["gone", undefined, newPin],
    ["hotel", "lobby", point(-0.02, 0)],
    ["hotel", "lobby", point(1, NaN)],
  ]) {
    assert.equal(movePin(original, "coffee", locationId, floorId, pin), original)
  }
  const moved = movePin(original, "coffee", "hotel", "lobby", newPin)
  assert.deepEqual(moved.scenes[1], { ...old.scenes[1], locationId: "hotel", floorId: "lobby", pin: newPin })
  assert.equal(moved.scenes[3], original.scenes[3])
  assert.equal(moved.mapMarks, original.mapMarks)
  const base = movePin(moved, "coffee", "hotel", "", point(0.31, 0.72))
  assert.equal(base.scenes[1].floorId, undefined)
  assert.deepEqual(base.scenes[1].pin, point(0.31, 0.72))
  const pending = movePin(base, "coffee", "station", "platform")
  assert.equal(pending.scenes[1].pin, undefined)
  assert.equal(pending.scenes[1].floorId, "platform")
  assert.deepEqual(original, old)
})

test("deleting a floor unpins its scenes but keeps the marks and their geometry on the main plan", () => {
  const project = station()
  const before = structuredClone(project)
  assert.equal(withoutFloor(project, ""), project)
  assert.equal(withoutFloor(project, "missing"), project)
  const next = withoutFloor(project, "hall")
  assert.deepEqual(
    next.floors.map((f) => f.id),
    ["platform", "lobby"],
  )
  for (const scene of next.scenes.slice(1, 3)) {
    assert.equal(scene.locationId, "station")
    assert.equal(scene.floorId, undefined)
    assert.equal(scene.pin, undefined)
  }
  for (const i of [0, 3]) assert.deepEqual(next.scenes[i], before.scenes[i])
  assert.deepEqual(
    next.mapMarks,
    before.mapMarks.map((m) => (m.floorId ? { ...m, floorId: undefined } : m)),
  )
  assert.deepEqual(project, before)
})

test("a path can return to its start, while zones close implicitly and require three different points", () => {
  const a = point(0, 0),
    b = point(1, 0),
    c = point(1, 1)
  assert.ok(geometryValid("spot", [a]))
  assert.ok(!geometryValid("spot", []))
  assert.ok(!geometryValid("spot", [a, b]))
  assert.ok(!geometryValid("path", [a]))
  assert.ok(!geometryValid("path", [a, b, { ...b }]))
  assert.ok(geometryValid("path", [a, b, c, { ...a }]))
  assert.ok(geometryValid("zone", [a, b, c]))
  assert.ok(!geometryValid("zone", [a, b]))
  assert.ok(!geometryValid("zone", [a, b, { ...a }, { ...b }]))
  assert.ok(!geometryValid("zone", [a, b, c, { ...a }]))
  assert.ok(!geometryValid("zone", [a, b, { ...b }, c]))
  for (const n of [-0.01, 1.01, NaN, -Infinity, Infinity, null, "0.3", false]) {
    assert.equal(pointValid(point(n, 0)), false)
    assert.equal(geometryValid("path", [a, point(0.5, n)]), false)
  }
})

test("stored numeric corrections replace a single mark in place and preserve its link and the old draft", () => {
  const project = station()
  const path = project.mapMarks[1]
  const revised = { ...path, label: "  Rail crossing  ", points: [point(0.125, 0.7501), point(1, 0)] }
  const after = storeMark(project, revised)
  assert.deepEqual(after.mapMarks, [
    project.mapMarks[0],
    { ...revised, label: "Rail crossing" },
    project.mapMarks[2],
  ])
  assert.deepEqual(anchor(after.mapMarks[1]), point(0.125, 0.7501))
  assert.deepEqual(anchor(path), point(0.6, 0.25))
  const changed = storeMark(after, { ...after.mapMarks[0], points: [point(0, 1)] })
  assert.deepEqual(anchor(changed.mapMarks[0]), point(0, 1))
  assert.deepEqual(changed.mapMarks[0].link, project.mapMarks[0].link)
  const invalid = { ...revised, points: [point(1, 0), point(1, 0)] }
  assert.equal(markProblem(after, invalid), "atInvalid")
  assert.equal(storeMark(after, invalid), after)
  const zone = mark("porch", { kind: "zone", points: [point(0, 0.25), point(0.75, 0.25), point(0.75, 1)] })
  assert.deepEqual(anchor(zone), point(0.375, 0.625))
  assert.deepEqual(storeMark(changed, zone).mapMarks, [...changed.mapMarks, zone])
  assert.deepEqual(storeMark({}, zone).mapMarks, [zone])
})

test("mark labels and notes enforce byte limits and distinguish printable text from forbidden controls", () => {
  const label = "駅".repeat(85) + "1"
  const notes = "🚆".repeat(1023) + "\n\t\r!"
  assert.equal(markProblem({}, mark("stop", { label, notes })), undefined)
  for (const bad of [label + "x", " ", "Hall\tB", "Hall\u2028B", "Hall\u2029B", "Hall\u007fB"]) {
    assert.equal(markProblem({}, mark("stop", { label: bad })), "atNameHint")
  }
  for (const bad of [notes + "x", "Door\u0000way", "East\u001b[0m", "East\u0085wing"]) {
    assert.equal(markProblem({}, mark("stop", { notes: bad })), "atNotesHint")
  }
})

test("one drawing accepts up to 128 points, including a zone that closes implicitly", () => {
  const points = Array.from({ length: 128 }, (_, i) => point(i / 128, (i % 3) / 2))
  for (const kind of ["path", "zone"]) {
    assert.ok(geometryValid(kind, points))
    assert.ok(!geometryValid(kind, [...points, point(1, 0)]))
  }
})

test("the project budgets count edits once and reject the first mark or point over the cap", () => {
  const points = [point(0, 0), point(0.2, 0.3), point(0.2, 0.4), point(0.8, 0.6), point(1, 1)]
  const route = mark("extra", { kind: "path", points })
  const rows = Array.from({ length: 20_000 }, (_, i) => ({ ...route, id: "route" + i }))
  const full = { mapMarks: rows }
  const less = { mapMarks: rows.slice(1) }
  const longer = [...points, point(0.9, 1)]
  assert.equal(markProblem(less, route), undefined)
  assert.equal(markProblem(less, { ...route, points: longer }), "atLimit")
  assert.equal(markProblem(full, { ...rows[500], label: "Return route" }), undefined)
  assert.equal(markProblem(full, { ...rows[500], points: longer }), "atLimit")
  const reduced = storeMark(full, { ...rows[500], points: points.slice(0, 2) })
  assert.equal(markProblem(reduced, mark("last")), "atLimit")
  assert.equal(markProblem(reduced, { ...rows[499], points: longer }), undefined)
})

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `Expected ${expected}, received ${actual}`)
}

test("fitting a wide or tall plan respects its aspect ratio and centers the camera within the viewport", () => {
  const view = { width: 960, height: 540 }
  for (const aspect of [0.5, 1, 16 / 9, 3]) {
    const fit = plane(view, aspect)
    near(fit.width / fit.height, aspect)
    const rect = frame(view, fit, home)
    assert.ok(rect.left > 0 && rect.top > 0)
    near(rect.left * 2 + rect.width, view.width)
    near(rect.top * 2 + rect.height, view.height)
    assert.deepEqual(pointIn(rect, view.width / 2, view.height / 2), point(0.5, 0.5))
    assert.deepEqual(pointIn(rect, -10, view.height + 1), point(0, 1))
    assert.deepEqual(pointIn(rect, view.width + 1, -1), point(1, 0))
  }
})

test("panning stops at opposite edges and zooming out returns to the centered full plan", () => {
  const view = { width: 856, height: 466 },
    fit = plane(view, 2)
  const normal = frame(view, fit, home)
  const high = bound(view, fit, { zoom: 80, x: 1e6, y: -1e6 })
  assert.equal(high.zoom, 16)
  const edge = frame(view, fit, high)
  near(edge.left, normal.left)
  near(edge.top + edge.height, view.height - normal.top)
  const opposite = frame(view, fit, { zoom: 16, x: -1e6, y: 1e6 })
  near(opposite.left + opposite.width, view.width - normal.left)
  near(opposite.top, normal.top)
  for (const reset of [bound(view, fit, { zoom: 0.2, x: 120, y: -215 }), magnify(view, fit, high, 0.001)]) {
    assert.equal(reset.zoom, 1)
    near(reset.x, 0)
    near(reset.y, 0)
    assert.deepEqual(frame(view, fit, reset), normal)
  }
})

test("wheel zoom keeps a noncentral pointer over the same map point through pan and the zoom cap", () => {
  const view = { width: 850, height: 478 },
    fit = plane(view, 16 / 9)
  const pivot = point(-67.4, 48.25)
  const atPointer = (cam) =>
    pointIn(frame(view, fit, cam), view.width / 2 + pivot.x, view.height / 2 + pivot.y)
  const initial = { zoom: 2, x: 79, y: -55 }
  const expected = atPointer(initial)
  const zoomed = magnify(view, fit, initial, 1.3, pivot)
  const max = magnify(view, fit, zoomed, 100, pivot)
  near(zoomed.zoom, 2.6)
  assert.equal(max.zoom, 16)
  for (const camera of [zoomed, max, magnify(view, fit, max, 1 / 8, pivot)]) {
    const hit = atPointer(camera)
    near(hit.x, expected.x)
    near(hit.y, expected.y)
  }
})

test("connections include off-floor arrivals and exits, use script ordinals and retain every kind of gate", () => {
  const { scenes } = station()
  const [outside, coffee, wait, hotel] = scenes
  const choice = (id, target, fields = {}) => ({ id, target, condition: "", effect: "", ...fields })
  outside.choices = [choice("enter", "coffee", { condition: "invited" }), choice("skip", "checkout")]
  coffee.choices = [
    choice("queue", "wait", {
      logic: { mode: "all", tests: [], effects: [{ variable: "time", op: "add", value: 1 }] },
    }),
    choice("order", "wait", { once: true }),
    choice("return", "arrival", { prior: { mode: "any", tests: [{ choice: "enter", taken: true }] } }),
    choice("orphaned", "deleted"),
  ]
  wait.choices = [
    choice("hurry", "checkout", {
      logic: { mode: "all", tests: [{ variable: "time", op: "lt", value: 10 }], effects: [] },
    }),
    choice("again", "wait"),
  ]
  hotel.choices = [choice("walk", "arrival")]
  const floorEdges = connections(scenes, "station", "hall")
  assert.deepEqual(
    floorEdges.map((e) => [e.choice.id, e.from, e.to, e.outside, e.conditional]),
    [
      ["enter", 0, 1, true, true],
      ["queue", 1, 2, false, false],
      ["order", 1, 2, false, true],
      ["return", 1, 0, true, true],
      ["hurry", 2, 3, true, true],
      ["again", 2, 2, false, false],
    ],
  )
  for (const edge of floorEdges) {
    assert.equal(edge.source, scenes[edge.from])
    assert.equal(edge.target, scenes[edge.to])
    assert.ok(edge.source.choices.includes(edge.choice))
  }
  assert.deepEqual(connections(scenes, "station", "platform"), [])
})

test("legacy scenes with absent or blank floor IDs share the main plan of their own location", () => {
  const main = { id: "main", locationId: "dock", choices: [{ id: "cross", target: "pier" }] }
  const pier = { id: "pier", locationId: "dock", floorId: "", choices: [{ id: "board", target: "cabin" }] }
  const cabin = { id: "cabin", locationId: "ship", choices: [{ id: "sail", target: "sea" }] }
  const sea = { id: "sea", choices: [] }
  assert.ok(sameFloor(undefined, ""))
  assert.ok(!sameFloor(undefined, "lower"))
  const links = connections([main, pier, cabin, sea], "dock", "")
  assert.deepEqual(
    links.map((e) => [e.choice.id, e.outside, e.conditional]),
    [
      ["cross", false, false],
      ["board", true, false],
    ],
  )
})
