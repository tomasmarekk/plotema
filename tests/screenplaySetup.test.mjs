import { test } from "node:test"
import assert from "node:assert/strict"
import { collectSetup, setupPatch } from "../src/scriptSetupModel.ts"
import {
  matchingScenes,
  numberIssues,
  planNumbers,
  saveSetup,
  setupRows,
  setupStale,
  validSceneNumber,
  validTitleDetail,
} from "../src/screenplaySetup.ts"

function fixture(numbers = ["10", "", "11"]) {
  return {
    id: "script",
    revision: 8,
    title: "Stone Bridge",
    updatedAt: 10,
    scenes: numbers.map((n, i) => ({
      id: "s" + i,
      title: "Arrival " + i,
      heading: "EXT. RIVER - NIGHT",
      section: i > 0 ? "Crossing" : "Approach",
      notes: "Weather",
      blocks: [{ id: "b" + i, kind: "action", text: "A branch snaps.", pageBreakBefore: true }],
      choices: [{ id: "c" + i, label: "Return", target: "s0" }],
      ...(n ? { productionNumber: n } : {}),
    })),
  }
}
const make = (numbers) => setupRows(fixture(numbers).scenes)
function fill(numbers, start, width) {
  const rows = make(numbers)
  const planned = planNumbers(rows, "fill", start, width)
  assert.equal(planned.error, undefined)
  assert.equal(numberIssues(planned.rows).size, 0)
  rows.forEach((row, i) => {
    if (row.number) assert.equal(row, planned.rows[i])
  })
  assert.deepEqual(planNumbers(planned.rows, "fill").rows, planned.rows)
  return planned.rows.map((r) => r.number)
}

test("filling gaps preserves issued labels, their casing and leading zeroes", () => {
  assert.deepEqual(fill(["10", "", "11"]), ["10", "10A", "11"])
  assert.deepEqual(fill(["010", "", "", "011"]), ["010", "010A", "010B", "011"])
  assert.deepEqual(fill(["", "", "003", "", "006"]), ["001", "002", "003", "004", "006"])
  assert.deepEqual(fill(["10", "", "", "", "12"]), ["10", "11", "11A", "11B", "12"])
  assert.deepEqual(fill(["", "", "1"]), ["A1", "B1", "1"])
  assert.deepEqual(fill(["", "", ""]), ["1", "2", "3"])
  assert.deepEqual(fill(["S3.B", "", "T-01"]), ["S3.B", "S3.BA", "T-01"])
  assert.deepEqual(fill(["12a", "", "13"]), ["12a", "12B", "13"])
})

test("alphabetic insertions skip reserved numbers in other sections and continue after Z", () => {
  assert.deepEqual(fill(["10", "", "11", "10a"]), ["10", "10B", "11", "10a"])
  assert.deepEqual(fill(["10A", "", "10B"]), ["10A", "10AA", "10B"])
  assert.deepEqual(fill(["10A", "", "10C"]), ["10A", "10B", "10C"])
  assert.deepEqual(fill(["10A", "", "", "10C"]), ["10A", "10B", "10BA", "10C"])
  assert.deepEqual(fill(["10Z", "", "11"]), ["10Z", "10AA", "11"])
  const numbers = fill(["10", ...Array(9988).fill(""), "11"])
  assert.equal(numbers[26], "10Z")
  assert.equal(numbers[27], "10AA")
  assert.equal(numbers[703], "10AAA")
  assert.equal(new Set(numbers).size, 9990)
})

test("manual scene numbers allow alphanumeric labels, reject invalid syntax and flag both duplicates", () => {
  for (const value of ["A", "10b.1", "aBc-D_6", "000", "1".repeat(16)]) assert.ok(validSceneNumber(value))
  for (const value of ["", "-2", "_1", ".5", " abc", "ab/c", "abc\n", "A 2", "é", "1".repeat(17)])
    assert.ok(!validSceneNumber(value))
  const rows = make(["10a", "", "10A", "C_2", "C_2", "123/4", "A", "01", "1"])
  rows[1].omitted = true
  assert.deepEqual(
    numberIssues(rows),
    new Map([
      ["s0", "spUnique"],
      ["s2", "spUnique"],
      ["s3", "spUnique"],
      ["s4", "spUnique"],
      ["s1", "spMissing"],
      ["s5", "spFormat"],
    ]),
  )
  assert.equal(planNumbers(rows, "fill").rows, rows)
  assert.equal(numberIssues(planNumbers(rows, "replace").rows).size, 0)
})

test("renumbering supports padding and exact 16-digit numbers without floating point loss", () => {
  const rows = make(["A01", "", "12a"])
  rows[0].omitted = true
  rows[1].pageBreak = true
  const padded = planNumbers(rows, "replace", "98", "4").rows
  assert.deepEqual(
    padded.map((r) => r.number),
    ["0098", "0099", "0100"],
  )
  assert.equal(padded[0].omitted, true)
  assert.equal(padded[1].pageBreak, true)
  assert.equal(rows[0].number, "A01")
  assert.deepEqual(
    planNumbers(rows, "replace", "000", "1").rows.map((r) => r.number),
    ["000", "001", "002"],
  )
  assert.deepEqual(
    planNumbers(rows, "replace", "9007199254740991").rows.map((r) => r.number),
    ["9007199254740991", "9007199254740992", "9007199254740993"],
  )
})

test("overflow or invalid numeric options never apply a partial plan", () => {
  const rows = make(["A01", "", "12a"])
  for (const [start, width] of [
    ["-1", "1"],
    ["1.5", "3"],
    [" ", "2"],
    ["0", "17"],
    ["2", "0"],
    ["", "1"],
    ["10", ""],
    ["2", "1.5"],
  ]) {
    assert.deepEqual(planNumbers(rows, "replace", start, width), { rows, error: "spRange" })
  }
  assert.deepEqual(planNumbers(rows, "replace", "9999999999999998"), { rows, error: "spOverflow" })
  const tooLong = make(["0", "", "A".repeat(16), ""])
  const result = planNumbers(tooLong, "fill")
  assert.equal(result.error, "spOverflow")
  assert.equal(result.rows, tooLong)
  assert.equal(tooLong[1].number, "")
})

test("clearing numbers preserves required omitted labels and every manual page break", () => {
  const rows = make(["08", "09", "10"])
  rows[1].omitted = true
  rows[2].pageBreak = true
  const cleared = planNumbers(rows, "clear")
  assert.deepEqual(
    cleared.rows.map((r) => r.number),
    ["", "09", ""],
  )
  assert.equal(cleared.rows[1], rows[1])
  assert.equal(cleared.rows[2].pageBreak, true)
  assert.equal(numberIssues(cleared.rows).size, 0)
})

test("omitting and restoring a scene never removes source dialogue, notes, choices or block breaks", () => {
  const p = fixture(),
    before = structuredClone(p)
  const rows = setupRows(p.scenes)
  rows[0].omitted = true
  rows[0].pageBreak = true
  const next = saveSetup(p, p, rows, {})
  assert.deepEqual(p, before)
  assert.equal(next.scenes[0].blocks, p.scenes[0].blocks)
  assert.equal(next.scenes[0].choices, p.scenes[0].choices)
  assert.equal(next.scenes[0].notes, p.scenes[0].notes)
  assert.equal(next.scenes[0].omitted, true)
  assert.equal(next.scenes[0].pageBreakBefore, true)
  assert.equal(next.scenes[1], p.scenes[1])
  const restored = saveSetup(next, next, setupRows(p.scenes), {})
  assert.deepEqual(restored, p)
})

test("title details preserve multiline text, validate Unicode scalars, and can be removed entirely", () => {
  const p = fixture(),
    rows = setupRows(p.scenes)
  const titlePage = {
    credit: "Written by",
    authors: "A\nB",
    source: "Short story",
    draftDate: "Blue draft",
    notes: "\tMargin\r\nnotes",
    contact: "🎬".repeat(512),
  }
  const next = saveSetup(p, p, rows, titlePage)
  assert.deepEqual(next.titlePage, titlePage)
  assert.equal(next.scenes, p.scenes)
  assert.equal(saveSetup(next, next, rows, titlePage), next)
  const cleared = saveSetup(next, next, rows, {})
  assert.equal(Object.hasOwn(cleared, "titlePage"), false)
  for (const value of ["🎬".repeat(513), "\u007f", "ABC\u0085", "\u000b", "\ud800"]) {
    assert.equal(validTitleDetail(value), false)
    assert.equal(saveSetup(p, p, rows, { ...titlePage, credit: value }), p)
  }
})

test("stale or reordered selections abort all changes, while an acknowledged save keeps its newer revision", () => {
  const p = fixture(),
    rows = planNumbers(setupRows(p.scenes), "fill").rows,
    details = { credit: "A script by" }
  for (const current of [
    { ...p, id: "other" },
    { ...p, titlePage: { credit: "Other" } },
    { ...p, scenes: [...p.scenes].reverse() },
  ]) {
    assert.ok(setupStale(p, current))
    assert.equal(saveSetup(p, current, rows, details), current)
  }
  const acknowledged = { ...p, revision: 9, updatedAt: 20 }
  const next = saveSetup(p, acknowledged, rows, details)
  assert.equal(next.revision, 9)
  assert.equal(next.updatedAt, 20)
  assert.equal(next.scenes[1].productionNumber, "10A")
  assert.equal(saveSetup(p, p, rows.slice(1), details), p)
  assert.equal(saveSetup(p, p, rows.toReversed(), details), p)
  rows[1].number = "11"
  assert.equal(saveSetup(p, p, rows, details), p)
  rows[1].number = ""
  rows[1].omitted = true
  assert.equal(saveSetup(p, p, rows, details), p)
})

test("search respects pending production numbers and keeps manuscript order across pages", () => {
  const p = fixture(Array(28).fill("")),
    rows = setupRows(p.scenes)
  rows[26].number = "S-28.x"
  assert.deepEqual(matchingScenes(p.scenes, rows, " s-28.X "), [26])
  assert.deepEqual(matchingScenes(p.scenes, rows, "Arrival 2"), [2, 20, 21, 22, 23, 24, 25, 26, 27])
  assert.deepEqual(matchingScenes(p.scenes, rows, "approach"), [0])
  assert.equal(matchingScenes(p.scenes, rows, "RIVER").length, 28)
  assert.deepEqual(matchingScenes(p.scenes, rows, "Weather"), [])
})

test("paged headings cannot cross revisions, stall, repeat scenes or disclose a proof contact", async () => {
  const { id, revision, title, scenes } = fixture()
  const titlePage = { authors: "Ada Field", contact: "Private" }
  const first = { id, revision, title, titlePage, offset: 0, total: 3, rows: scenes.slice(0, 2) }
  const second = { id, revision, offset: 2, total: 3, rows: scenes.slice(2) }
  const progress = []
  const read = (part = second, initial = first, proof = false) =>
    collectSetup(id, revision, proof, async (offset) => (offset ? part : initial), (n, total) => {
      progress.push([n, total])
    })
  assert.deepEqual(await read(), { id, revision, title, titlePage, scenes })
  assert.deepEqual(progress, [[2, 3], [3, 3]])
  for (const patch of [
    { id: "another" }, { revision: 9 }, { offset: 1 }, { total: 4 }, { rows: [] },
    { rows: scenes.slice(1) }, { rows: [scenes[0]] },
  ]) await assert.rejects(read({ ...second, ...patch }), (e) => ["invalid", "conflict"].includes(e.code))
  await assert.rejects(read(second, first, true), { code: "invalid" })
  const safe = { ...first, titlePage: undefined, hasContact: true }
  assert.deepEqual(await read(second, safe, true), { id, revision, title, hasContact: true, scenes })
  await assert.rejects(read({ ...second, titlePage }, safe, true), { code: "invalid" })
})

test("paged setup sends only edited scene headers and distinguishes keeping from clearing credits", () => {
  const base = { ...fixture(), titlePage: { authors: "Field", contact: "Private" } }
  const rows = setupRows(base.scenes)
  assert.deepEqual(setupPatch(base, rows), { rows: [] })
  rows[1] = { ...rows[1], number: "10A", pageBreak: true, omitted: true }
  assert.deepEqual(setupPatch(base, rows), { rows: [rows[1]] })
  assert.deepEqual(setupPatch(base, rows, {}), { rows: [rows[1]], titlePage: {} })
  assert.deepEqual(setupPatch(base, rows, { authors: "Lane" }), {
    rows: [rows[1]],
    titlePage: { authors: "Lane" },
  })
  rows[1].number = "invalid / uncommitted"
  assert.equal(setupPatch(base, rows).rows[0].number, "invalid / uncommitted")
})
