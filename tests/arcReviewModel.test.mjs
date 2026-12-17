import assert from "node:assert/strict"
import { test } from "node:test"
import { example } from "../src/example.ts"
import { reviewRows, reviewMatches, reviewPath, reviewCsv } from "../src/arcReviewModel.ts"

function fixture() {
  const project = example()
  const [watch, answer, log] = project.scenes
  const routes = [
    null,
    ...[
      [0, watch.choices[0]],
      [0, watch.choices[1]],
      [1, answer.choices[0]],
      [2, log.choices[0]],
    ].map(([parent, choice]) => ({ parent, choice: choice.id })),
  ]
  const points = [
    { pointId: "recognition", arrivals: { "-2": 0 } },
    { pointId: "fare", arrivals: { 1: 1 } },
    { pointId: "warning", arrivals: { 1: 2 } },
    { pointId: "key", arrivals: { "-4": 4, 4: 3 } },
    { pointId: "echo", arrivals: {} },
    { pointId: "double", arrivals: {} },
  ]
  const report = { complete: true, results: [{ arcId: "faith", complete: true, points }], routes }
  return { project, report, points, routes }
}

test("conflicts sort first, even when the mismatch is positive, and route zero is valid", () => {
  const { project, report, routes } = fixture()
  project.characterArcs[0].points.find((p) => p.id === "key").expected = -4
  const rows = reviewRows(project, report)
  assert.deepEqual(
    rows.map((r) => r.status),
    ["caMismatch", "tcvMissing", "relUnplaced", "arStable", "arStable", "arStable"],
  )
  const [conflict] = rows
  assert.deepEqual(
    conflict.arrivals.map((a) => a.score),
    [4, -4],
  )
  assert.deepEqual(reviewPath(project, conflict, routes, conflict.arrivals[0]).scenes, [
    "watch",
    "answer",
    "stairs",
  ])
  assert.deepEqual(reviewPath(project, conflict, routes, conflict.arrivals[1]).scenes, [
    "watch",
    "log",
    "stairs",
  ])
  const start = rows[3]
  assert.deepEqual(reviewPath(project, start, routes, start.arrivals[0]).route.path, [])
  assert.equal(reviewPath(project, conflict, routes, { slot: 100 }), undefined)
  assert.equal(reviewPath(project, start, routes, { slot: 1 }), undefined)
  routes[4].parent = 1
  assert.equal(reviewPath(project, conflict, routes, conflict.arrivals[1]), undefined)
})

test("a partial search can prove a mismatch or variation but never stability or absence", () => {
  const { project, report } = fixture()
  report.results[0].complete = false
  report.complete = false
  let rows = reviewRows(project, report)
  assert.equal(rows[0].status, "caMismatch")
  assert.equal(rows[0].complete, false)
  assert.equal(rows.filter((r) => r.status === "cxPartial").length, 4)
  assert.equal(rows.find((r) => !r.scene).status, "relUnplaced")
  assert.equal(rows.find((r) => !r.scene).complete, true)
  delete project.characterArcs[0].points.find((p) => p.id === "key").expected
  rows = reviewRows(project, report)
  assert.equal(rows[0].status, "arVaries")
  assert.equal(
    rows.some((r) => r.status === "tcvMissing" || r.status === "arStable"),
    false,
  )
})

test("filtering by accent, ID, scene or point keeps each character arc distinct", () => {
  const { project, report } = fixture()
  const arc = structuredClone(project.characterArcs[0])
  arc.id = "duty-two"
  arc.title = "Marée"
  project.characterArcs.push(arc)
  report.results.push({ ...report.results[0], arcId: arc.id })
  const rows = reviewRows(project, report)
  assert.equal(new Set(rows.map((r) => r.key)).size, 12)
  for (const name of ["FOOTSTEPS", "Ida has heard him", "stairs"])
    assert.equal(reviewMatches(rows, name).length, 2)
  for (const name of ["maree", "duty-two"]) assert.equal(reviewMatches(rows, name).length, 6)
  assert.equal(reviewMatches(rows, "Mara Vale").length, 12)
  assert.equal(reviewMatches(rows, "  "), rows)
})

test("the report export protects spreadsheet cells and omits author notes and unrelated arcs", () => {
  const { project, report } = fixture()
  const rows = reviewRows(project, report)
  rows[0].point.title = '=A1, "example"'
  rows[0].point.motivation = "Private question"
  rows[0].complete = false
  const csv = reviewCsv([rows[0]], (key) => key)
  assert.ok(csv.startsWith("\ufeff"))
  assert.ok(csv.includes(`"'=A1, ""example"""`))
  assert.match(csv, /"caMismatch"/)
  assert.ok(csv.endsWith(`,4,"'-4 | +4",2,1\r\n`))
  assert.doesNotMatch(csv, /Private question|The bus fare|Duty to the living/)
  assert.equal(csv.trim().split("\r\n").length, 2)
})

test("single scores stay numeric and long repeated names respect the arc export budget", () => {
  const { project, report } = fixture()
  const row = reviewRows(project, report).find((r) => r.point.id === "recognition")
  assert.ok(reviewCsv([row], (k) => k).endsWith(',"",-2,1,""\r\n'))
  row.arc.title = "W".repeat(512)
  row.scene.title = "M".repeat(640)
  assert.throws(() => reviewCsv(Array(31000).fill(row), (k) => k), { code: "cpLimit" })
})
