import assert from "node:assert/strict"
import test from "node:test"
import { makeBlock, makeProject, makeScene } from "../src/model.ts"
import { storylineBoard } from "../src/storylineBoard.ts"
import {
  applyLinks,
  compareStorylines,
  comparisonCsv,
  compareVisits,
  uniqueScenes,
  planLinks,
} from "../src/storylineComparison.ts"

const track = (id) => ({ id, title: id, status: "draft", color: "#a4baff", summary: "", beats: [] })
const beat = (id, sceneId) => ({ id, sceneId, title: id, description: "", status: "draft" })
function fixture() {
  const project = makeProject("The crossing", "")
  project.scenes = ["Pier", "A cabin", "Under the bridge", "Ticket", "Archive"].map((title, i) => ({
    ...makeScene(title),
    id: "s" + i,
  }))
  const [a, b, c, d, e] = project.scenes
  a.synopsis = "Lost after dark"
  a.storylineIds = ["cargo", "river", "clock"]
  b.storylineIds = ["river"]
  c.storylineIds = ["clock"]
  d.storylineIds = ["cargo"]
  e.productionNumber = "14A"
  e.omitted = true
  project.characters = [{ id: "engineer", name: "Stefan" }]
  b.blocks[0].meta = { listener: "engineer" }
  project.storylines = ["river", "cargo", "clock"].map(track)
  project.storylines[0].beats = [
    { ...beat("First", a.id), anchor: { kind: "line", id: a.blocks[0].id } },
    beat("Loose"),
    beat("Warning", a.id),
    beat("Late", e.id),
  ]
  project.storylines[1].beats = [beat("Key", b.id), beat("Final", e.id)]
  return project
}
function report(project, term = "", omitted = false) {
  const { tracks, columns } = storylineBoard(project)
  const pair = tracks.slice(0, 2)
  return { ...compareStorylines(columns, pair, term, omitted), pair }
}
test("intersections use unique scenes and remain relative to the selected pair", () => {
  const project = fixture()
  const { counts, rows } = report(project)
  assert.deepEqual(counts, { all: 4, a: 0, b: 1, both: 2, neither: 1 })
  assert.deepEqual(
    rows.map((r) => r.scope),
    ["both", "both", "neither", "b"],
  )
  assert.deepEqual(
    rows[0].cells[0].beats.map((x) => x.order),
    [1, 3],
  )
  for (const [term, id] of [
    ["Loose", undefined],
    ["warnING ", "s0"],
    ["DARK", "s0"],
    ["Stefan", "s1"],
    ["14A", undefined],
  ]) {
    assert.deepEqual(
      report(project, term).rows.map((r) => r.scene.id),
      id ? [id] : [],
    )
  }
  assert.equal(report(project, "#14a", true).counts.both, 1)
  const { tracks, columns } = storylineBoard(project)
  assert.deepEqual(compareStorylines(columns, [tracks[0]], "", true).counts, {
    all: 5,
    both: 0,
    a: 3,
    b: 0,
    neither: 2,
  })
})
test("preview and apply distinguish direct and beat-only links and skip unaffected scenes", () => {
  const project = fixture()
  const before = structuredClone(project)
  const { rows, pair } = report(project)
  assert.equal(applyLinks(project, planLinks(rows, pair, ["keep", "keep"])), project)
  const plan = planLinks(rows.slice(0, 3), pair, ["remove", "add"])
  assert.deepEqual(
    plan.map((item) => item.changes.map((x) => [x.id, x.add, x.hasBeat])),
    [
      [["river", false, true]],
      [
        ["river", false, false],
        ["cargo", true, true],
      ],
      [["cargo", true, false]],
    ],
  )
  const next = applyLinks(project, plan)
  assert.deepEqual(
    next.scenes.slice(0, 3).map((s) => s.storylineIds),
    [["cargo", "clock"], ["cargo"], ["clock", "cargo"]],
  )
  assert.equal(next.storylines, project.storylines)
  assert.equal(next.scenes[0].blocks, project.scenes[0].blocks)
  assert.equal(next.scenes[3], project.scenes[3])
  assert.equal(next.scenes[4], project.scenes[4])
  assert.deepEqual(report(next).counts, { all: 4, both: 1, a: 0, b: 3, neither: 0 })
  const after = report(next)
  assert.deepEqual(planLinks(after.rows, after.pair, ["remove", "add"]), [])
  assert.deepEqual(project, before)
})
test("CSV preserves script positions, multiple beat names and separate explicit link flags", () => {
  const project = fixture()
  project.scenes[0].title = '=A1,"clock"'
  project.storylines[1].title = " @River"
  project.storylines[0].beats[0].title = "+Forecast"
  const { rows, pair } = report(project, "Warning")
  const data = comparisonCsv(rows, pair, (key) => key)
  assert.ok(data.startsWith("\ufeff"))
  assert.ok(data.includes(`"s0","1","","'=A1,""clock"""`))
  assert.ok(data.includes(`"river","river","1","'+Forecast\nWarning","First\nWarning"`))
  assert.ok(data.includes(`"cargo","' @River","1","",""`))
  assert.ok(!data.includes("s1"))
  assert.ok(data.endsWith("\r\n"))
})
test("ten thousand scenes and a hundred thousand paragraphs keep sparse track membership", () => {
  const project = makeProject("Series", "")
  const blocks = Array.from({ length: 10 }, () => makeBlock("action", "Listen."))
  project.scenes = Array.from({ length: 10000 }, (_, i) => ({
    ...makeScene("Scene " + i),
    id: "s" + i,
    blocks: blocks.map((block, j) => ({ ...block, id: "line" + i + "_" + j })),
    storylineIds: i % 2 === 0 ? ["A"] : [],
  }))
  project.storylines = [track("A"), track("B")]
  project.storylines[1].beats = project.scenes
    .filter((_, i) => i % 4 === 0)
    .map((s) => beat("beat" + s.id, s.id))
  const { rows, counts, pair } = report(project)
  assert.deepEqual(counts, { all: 10000, both: 2500, a: 2500, b: 0, neither: 5000 })
  const plan = planLinks(rows, pair, ["keep", "add"])
  assert.equal(plan.length, 10000)
  const next = applyLinks(project, plan)
  assert.equal(next.scenes[9999].blocks, project.scenes[9999].blocks)
  assert.deepEqual(report(next).counts, { all: 10000, both: 5000, a: 0, b: 5000, neither: 0 })
})

function returns() {
  const project = fixture()
  const scene = project.scenes[0]
  scene.storylineIds = ["clock"]
  scene.choices = [
    { id: "again", label: "Keep looking", target: scene.id },
    { id: "stay", label: "@Wait", target: scene.id },
  ]
  const pair = project.storylines.slice(0, 2)
  pair.forEach((track, i) => {
    track.beats = [{ ...beat("turn" + i, scene.id), anchor: { kind: "choice", id: scene.choices[i].id } }]
  })
  const path = { name: "=Loop", route: { path: ["again", "stay", "again"] }, scenes: Array(4).fill(scene.id) }
  const board = storylineBoard(project)
  return { project, columns: board.columns, tracks: board.tracks.slice(0, 2), path }
}
test("one scene can alternate between both threads without an overlapping visit", () => {
  const { project, columns, tracks, path } = returns()
  const rows = compareVisits(columns, tracks, path, [0, 0, 0, 0])
  assert.equal(compareStorylines(columns, tracks, "", false).rows[0].scope, "both")
  assert.deepEqual(
    rows.map((row) => row.scope),
    ["a", "b", "a", "neither"],
  )
  assert.deepEqual(
    rows.map((row) => row.visit.occurrence),
    [1, 2, 3, 4],
  )
  assert.equal(rows[0].cells, rows[2].cells)
  assert.deepEqual(rows.at(-1).visit.visits, { total: 4, withBeat: [2, 1] })
  const matches = compareStorylines(columns, tracks, "@wait", false, rows)
  assert.deepEqual(matches.rows, [rows[1]])
  assert.equal(compareStorylines(columns, tracks, "turn0", false, rows).counts.a, 2)
  const csv = comparisonCsv(matches.rows, tracks, (k) => k, path)
  assert.ok(csv.includes(`"'=Loop","2","2","stay","'@Wait","s0","Pier"`))
  assert.ok(!csv.includes("turn0"))
  assert.equal(uniqueScenes(rows).length, 1)
  const plan = planLinks(rows, tracks, ["add", "add"])
  assert.equal(plan.length, 1)
  assert.deepEqual(
    plan[0].changes.map((c) => c.after),
    [4, 4],
  )
  const next = applyLinks(project, plan)
  assert.deepEqual(next.scenes[0].storylineIds, ["clock", "river", "cargo"])
  const updated = storylineBoard(next)
  const revised = updated.tracks.slice(0, 2)
  const all = compareVisits(updated.columns, revised, path, [0, 0, 0, 0])
  assert.ok(all.every((r) => r.scope === "both"))
  const remove = planLinks([all[1]], revised, ["remove", "remove"])
  assert.deepEqual(
    remove[0].changes.map((c) => c.after),
    [2, 1],
  )
  assert.deepEqual(applyLinks(next, remove), project)
})

test("a changed exit is not counted, searched or exported at the end of a verified prefix", () => {
  const { columns, tracks, path } = returns()
  const rows = compareVisits(columns, tracks, path, [0, 0])
  assert.equal(rows[1].visit.exit, undefined)
  assert.equal(rows[1].visit.destination, undefined)
  assert.equal(rows[1].scope, "neither")
  assert.equal(compareStorylines(columns, tracks, "@wait", false, rows).counts.all, 0)
  assert.deepEqual(compareVisits(columns, tracks, path, []), [])
})
test("a long loop shares beat evidence and bounds repeated text in CSV", () => {
  const { columns, tracks, path } = returns()
  const count = 100000
  const loop = { ...path, route: { path: Array(count - 1).fill("again") }, scenes: Array(count).fill("s0") }
  const rows = compareVisits(columns, tracks, loop, Array(count).fill(0))
  assert.equal(rows[0].cells, rows[count - 2].cells)
  assert.equal(rows[0].visit.visits.total, count)
  assert.equal(compareStorylines(columns, tracks, "turn0", false, rows).counts.a, count - 1)
  assert.equal(uniqueScenes(rows).length, 1)
  columns[0].scene.title = "A".repeat(1000)
  assert.throws(() => comparisonCsv(rows, tracks, (k) => k, loop), { code: "cpLimit" })
})
