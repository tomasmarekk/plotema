import assert from "node:assert/strict"
import test from "node:test"
import { makeProject, makeScene, makeChoice } from "../src/model.ts"
import { groupIndex, outlineTree } from "../src/outline.ts"
import { applyTable, propose, tableRows, stepCell } from "../src/sceneTableModel.ts"

function story(n = 6) {
  const p = makeProject("City nights", "Overture")
  p.scenes = Array.from({ length: n }, (_, i) => ({
    ...makeScene("Arrival"),
    id: "s" + i,
    synopsis: "Beat " + i,
  }))
  p.scenes[0].choices.push(makeChoice("s5", "Exit"))
  const nodes = p.scenes.map(({ id }) => ({ id, type: "scene" }))
  const group = (id, title, children) => ({
    type: "group",
    id,
    kind: "episode",
    title,
    summary: "",
    children,
  })
  p.outline = [
    group("first", "I", [nodes[0], group("bridge", "II", nodes.slice(1, 4))]),
    group("blank", "Empty", []),
    ...nodes.slice(4),
  ]
  return p
}
const scope = (p, g = "", matches) => tableRows(p, groupIndex(outlineTree(p)), g, matches)
const edit = (rows, field = "title") => ({ kind: "existing", rows, start: { id: rows[0].scene.id, field } })
const cells = (...rows) => ({
  width: rows[0].length,
  rows: rows.map((cells, i) => ({ n: i + 1, cells })).filter((r) => r.cells.some(Boolean)),
})
const check = (p, grid, destination, options = {}) =>
  propose(p, { grid, destination, skipEmpty: true, header: false, ...options })

test("table scope and keyboard steps use scene identity and script order, even across pages", () => {
  const p = story(10000)
  const rows = scope(p, "first", new Set(["s0", "s2", "s4"]))
  assert.deepEqual(
    rows.map((r) => r.group),
    ["I", "I / II"],
  )
  assert.deepEqual(scope(p, "blank"), [])
  assert.deepEqual(scope(p, "invalid"), [])
  assert.deepEqual(stepCell(rows, 0, "notes", 1), { id: "s2", field: "title" })
  assert.equal(stepCell(rows, 0, "title", -1), undefined)
  assert.deepEqual(stepCell(scope(p), 9999, "heading", -4), { id: "s9998", field: "heading" })
  assert.equal(stepCell(scope(p), 9999, "notes", 1), undefined)
})

test("blank rows retain their position in the filtered list, blanks keep content by default", () => {
  const p = story(),
    rows = scope(p, "", new Set(["s1", "s3", "s5"]))
  const report = check(
    p,
    cells(["Title", "Heading", "Summary"], ["A", "", ""], ["", "", ""], ["Closing", "EXT.", "One\r\ntwo"]),
    edit(rows),
    { header: true },
  )
  assert.deepEqual(
    report.rows.map((r) => r.id),
    ["s1", "s5"],
  )
  assert.equal(report.skipped, 1)
  const next = applyTable(p, report)
  assert.equal(next.scenes[1].title, "A")
  assert.equal(next.scenes[1].synopsis, "Beat 1")
  assert.equal(next.scenes[5].synopsis, "One\ntwo")
  assert.equal(next.scenes[3], p.scenes[3])
  assert.equal(next.scenes[5].blocks, p.scenes[5].blocks)
  assert.equal(next.scenes[0].choices[0].target, "s5")
  assert.equal(applyTable(next, report), next)
  const clear = check(p, cells(["Late", ""]), edit(rows, "heading"), { skipEmpty: false })
  assert.equal(clear.cleared, 1)
  assert.equal(applyTable(p, clear).scenes[1].synopsis, "")
})

test("out-of-range, malformed, invalid, repeated and excessive edits fail before mutation", () => {
  const p = story(),
    rows = scope(p)
  assert.deepEqual(check(p, cells(["A"], [""], ["B"]), edit(rows.slice(-2))), { error: "stRange", n: 3 })
  assert.equal(check(p, cells(["a", "b"]), edit(rows, "notes")).error, "gpWidth")
  assert.equal(check(p, cells(["A"], ["B", "C"]), edit(rows)).error, "gpWidth")
  assert.equal(check(p, cells(["ok"], ["bad\ntitle"]), edit(rows)).error, "siBadName")
  assert.equal(check(p, cells(["Arrival"]), edit(rows)).error, "stSame")
  assert.equal(check(p, cells(["", "Heading"]), edit(rows), { skipEmpty: false }).error, "siBadName")
  assert.equal(check(p, cells(["", "Heading"]), { kind: "append", group: "first" }).error, "siBadName")
  assert.equal(check(p, cells(["x"]), { kind: "append", group: "lost" }).error, "staleEdit")
  assert.equal(check(story(10000), cells(["x"]), { kind: "append", group: "" }).error, "stLimit")
})

test("append to an empty group creates independent scenes without changing existing choices or playback", () => {
  const p = story()
  const report = check(p, cells(["Pier", "EXT.", "Dawn", "note"], ["Road", "EXT.", "Noon", ""]), {
    kind: "append",
    group: "blank",
  })
  const next = applyTable(p, report)
  assert.deepEqual(
    next.scenes.map((s) => s.title),
    ["Arrival", "Arrival", "Arrival", "Arrival", "Pier", "Road", "Arrival", "Arrival"],
  )
  assert.equal(next.scenes[4].notes, "note")
  assert.equal(next.scenes[4].section, "Empty")
  assert.equal(scope(next, "blank").length, 2)
  assert.equal(scope(p, "blank").length, 0)
  assert.equal(next.scenes[0].choices, p.scenes[0].choices)
  assert.equal(next.scenes[5].choices.length, 0)
  assert.equal(new Set(next.scenes.map((s) => s.id)).size, 8)
})
