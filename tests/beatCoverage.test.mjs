import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { indexBeats } from "../src/continuityModel.ts"
import {
  coverageCsv,
  coverageRows,
  coverageView,
  endingColumns,
  scriptRoute,
} from "../src/beatCoverageModel.ts"

test("ending slots survive insertions, replace deleted choices and never repeat a column", () => {
  const data = ["early", "late", "other"].map((id) => ({ id }))
  const ids = (list, picks) => endingColumns(list, picks).map((c) => c.id)
  assert.deepEqual(ids(data, []), ["early", "late"])
  assert.deepEqual(ids(data, ["other", "late"]), ["other", "late"])
  assert.deepEqual(ids(data, ["gone", "early"]), ["late", "early"])
  assert.deepEqual(ids(data, ["early", "early"]), ["early", "late"])
  assert.deepEqual(ids(data.slice(0, 1), ["gone", "gone"]), ["early"])
  assert.deepEqual(ids([], ["early", "late"]), [])
})

test("a beat on an exit belongs only to the visit that uses it", () => {
  const p = example()
  p.startSceneId = "log"
  const scene = p.scenes[2]
  scene.choices.push({ ...scene.choices[0], id: "loop", target: "log" })
  const route = ["loop", scene.choices[0].id, p.scenes[3].choices.find((c) => c.target === "dawn").id]
  const read = (path) =>
    scriptRoute(p, indexBeats(p), path, "Test", {
      sceneId: "log",
      anchor: { kind: "choice", id: scene.choices[0].id },
    })
  const result = read(route)
  assert.deepEqual(
    result.steps.map((s) => s.hit),
    [false, true, false, false],
  )
  assert.deepEqual(result.script.scenes, ["log", "log", "stairs", "dawn"])
  assert.deepEqual(result.script.route.path, route)
  assert.equal(read(route.slice(0, 2)), undefined)
  assert.equal(read(["deleted"]), undefined)
  assert.equal(read([route[2]]), undefined)
  p.startSceneId = "dawn"
  assert.deepEqual(read([]).script.scenes, ["dawn"])
})

test("filter by selected ending, count before applying the status filter and export titles safely", () => {
  const p = example()
  const a = p.storylines[0].beats[1],
    b = p.storylines[0].beats[2],
    c = p.storylines[1].beats[0]
  a.title = "=LINK"
  a.description = "Never export these notes"
  const index = indexBeats(p)
  const result = {
    complete: true,
    results: [
      { beatId: a.id, cells: ["sometimes", "always"] },
      { beatId: b.id, cells: ["sometimes", "never"] },
      { beatId: c.id, cells: ["sometimes", "never"] },
    ],
  }
  const rows = coverageRows(index, result, "", "signal")
  assert.equal(rows.length, 2)
  assert.equal(coverageRows(index, result, "THE LOGBOOK", "")[0].beat.id, c.id)
  assert.equal(coverageView(rows, 0, "never").matches.length, 0)
  const { counts, matches } = coverageView(rows, 1, "never")
  assert.equal(counts.get("always"), 1)
  assert.deepEqual(
    matches.map((r) => r.beat.id),
    [b.id],
  )
  const csv = coverageCsv(
    rows,
    [
      { id: "", title: "All" },
      { id: "dawn", title: "First Light" },
    ],
    (key) => key,
  )
  assert.ok(csv.startsWith("\ufeff"))
  assert.ok(csv.includes("First Light [dawn]"))
  assert.ok(csv.includes("'=LINK"))
  assert.ok(!csv.includes(a.description))
  assert.ok(!csv.includes(c.title))
  assert.equal(csv.trim().split("\r\n").length, 3)
})
