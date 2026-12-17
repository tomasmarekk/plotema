import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { storylineBoard } from "../src/storylineBoard.ts"
import { arcGrid, arcGridCsv, filterArcGrid, storyArcs } from "../src/storylineArcGrid.ts"

function read(project, path, scope = "signal") {
  const board = storylineBoard(project)
  const active = board.byId.get(scope)
  return arcGrid(project, board.columns, active, storyArcs(project, scope), path)
}

test("story columns follow linked arcs by default and allow explicit comparisons in selection order", () => {
  const p = example()
  assert.deepEqual(
    storyArcs(p, "signal").map((a) => a.id),
    ["faith", "silence"],
  )
  assert.deepEqual(storyArcs(p, "manifest"), [])
  const picked = ["silence", "removed", "duty", "silence"]
  assert.deepEqual(
    storyArcs(p, "signal", picked).map((a) => a.id),
    ["silence", "duty"],
  )
  assert.deepEqual(storyArcs(p, "signal", []), [])
  assert.equal(p.characterArcs[1].storylineId, "fare")
})

test("a hidden turn still changes the next arrival and the previous link points to its occurrence", () => {
  const p = example()
  const grid = read(p)
  const steps = (scope, q = "") => filterArcGrid(grid, q, scope).rows.map((v) => v.step)
  assert.deepEqual(steps("scxLinked"), [0, 1, 4, 6])
  assert.deepEqual(steps("sagOutside"), [2, 3, 5, 7])
  // Script order includes both alternatives. The logbook follows the call.
  assert.deepEqual(steps("caMismatch"), [2, 3])
  assert.deepEqual(steps("all", "VERIFY THE CALLER"), [1])
  assert.deepEqual(steps("all", "Ida has heard"), [3])
  const row = grid.entries[3]
  assert.deepEqual(
    row.turns.map((v) => [v.before, v.after]),
    [
      [-4, 2],
      [-5, 0],
    ],
  )
  assert.equal(grid.lanes[0].previous[row.step], 2)
  assert.equal(grid.lanes[1].previous[row.step], -1)
  assert.equal(grid.lanes[1].previous[7], 5)
  p.scenes[2].omitted = true
  const script = read(p)
  assert.equal(script.entries.length, 7)
  assert.equal(script.entries[2].turns[0].before, 4)
  assert.equal(filterArcGrid(script, "", "caMismatch").rows.length, 0)
})

test("only verified exits contribute beats and a return keeps the earlier visit's effect", () => {
  const p = example()
  const [first, second] = p.scenes[0].choices
  p.storylines[0].beats[0].anchor = { kind: "choice", id: second.id }
  p.scenes[1].choices[0].target = "watch"
  p.scenes[2].omitted = true
  const source = {
    route: { path: [first.id, p.scenes[1].choices[0].id, second.id, p.scenes[2].choices[0].id] },
  }
  const sequence = [0, 1, 0, 2, 3]
  const grid = read(p, { source, sequence })
  assert.equal(grid.entries[0].link, undefined)
  assert.equal(grid.entries[2].link.beats[0].beat.title, "Break the silence")
  assert.equal(grid.entries[2].visit.occurrence, 2)
  assert.equal(grid.entries[2].turns[0].before, 4)
  assert.equal(grid.entries[4].turns[0].before, -4)
  assert.equal(grid.lanes[0].previous[4], 3)
  assert.deepEqual(
    filterArcGrid(grid, "Check the logbook", "all").rows.map((v) => v.step),
    [2],
  )
  const partial = read(p, { source, sequence: sequence.slice(0, 3) })
  assert.equal(partial.entries[2].link, undefined)
  assert.equal(partial.entries[2].visit.exit, undefined)
  assert.equal(partial.entries.length, 3)
})

test("the sheet export keeps the selected columns, numbers and stable keys without private notes", () => {
  const p = example()
  p.characterArcs[0].points[0].motivation = "Internal only"
  p.characterArcs[0].points[0].title = "=1+1"
  const grid = read(p)
  const { rows } = filterArcGrid(grid, "=1+1", "all")
  const csv = arcGridCsv(storylineBoard(p).tracks[0], grid, rows, "Script order", (k) => k)
  assert.equal(csv.trimEnd().split("\r\n").length, 2)
  assert.match(csv, /"signal"/)
  assert.match(csv, /"mara"/)
  assert.match(csv, /"'=1\+1",-2,"",1,0/)
  assert.match(csv, /"silence"/)
  assert.doesNotMatch(csv, /Internal only|"duty"|Footsteps Below/)
})
