import assert from "node:assert/strict"
import test from "node:test"
import {
  changeLink,
  keyFor,
  label,
  legal,
  letter,
  searchRows,
  sheetMatch,
  setup,
  value,
  visible,
} from "../src/sheetModel.ts"

const grid = {
  width: 7,
  hiddenColumns: [2],
  rows: [
    { n: 1, cells: ["Cast list"] },
    {
      n: 4,
      cells: [
        " Scene_ID ",
        "Line.ID",
        "Text",
        "Spoken Text",
        "Line",
        "Translation:pt-BR",
        "Translation:PT-br",
      ],
    },
    { n: 5, cells: ["hall", "a", "secret", "A clock ticks."] },
    { n: 12, cells: ["hall", "b", "", null] },
  ],
}

test("recognize only visible headings and keep the first assignment for a role or locale", () => {
  const draft = setup(grid, 4)
  assert.deepEqual(visible(grid), [0, 1, 3, 4, 5, 6])
  assert.deepEqual(draft.links, [
    { index: 0, role: "sceneId" },
    { index: 1, role: "lineId" },
    { index: 3, role: "text" },
    { index: 5, role: "translation", name: "pt-BR" },
  ])
  assert.equal(legal(draft), true)
  assert.equal(label(grid.rows[1], 0), "Scene_ID")
  assert.equal(label(undefined, 26), "AA")
  assert.deepEqual([25, 51, 52, 127].map(letter), ["Z", "AZ", "BA", "DX"])
})

test("a headerless import keeps row one and never guesses roles from dialogue", () => {
  const sheet = { ...grid, rows: [{ n: 1, cells: ["シーン", "話者", "", "台詞"] }] }
  assert.deepEqual(
    setup(sheet).links.map((l) => l.role),
    ["scene", "speaker", "text"],
  )
  const draft = setup(sheet, 0)
  assert.deepEqual(draft.links, [])
  assert.equal(legal(draft), false)
  assert.deepEqual(searchRows(sheet, draft, "").rows, sheet.rows)
})

test("filter by original row number or corrected text without exposing hidden cells", () => {
  const draft = setup(grid, 4)
  const find = (term) => searchRows(grid, draft, term).rows.map((r) => r.n)
  assert.deepEqual(find("  "), [5, 12])
  assert.deepEqual(find("secret"), [])
  assert.deepEqual(find("cast"), [])
  assert.deepEqual(find("12"), [12])
  assert.deepEqual(find("tickS"), [5])
  assert.equal(value(grid.rows[3], 3, draft.edits), null)
  for (const [n, index, text] of [
    [5, 3, ""],
    [12, 3, "Tomorrow"],
    [12, 5, "Demain"],
  ]) {
    draft.edits.set(keyFor(n, index), { n, index, value: text })
  }
  assert.deepEqual(find("ticks"), [])
  assert.deepEqual(find(" TOMORROW "), [12])
  assert.deepEqual(find("demain"), [12])
  assert.equal(grid.rows[3].cells[3], null)
})

test("explicit destinations switch off automatic links and require a scene key", () => {
  const start = { ...setup(grid, 4), fillDown: true, linear: true }
  const directed = changeLink(start, { index: 4, role: "target" })
  assert.equal(directed.linear, false)
  assert.equal(directed.fillDown, true)
  const flat = changeLink(directed, { index: 0, role: "ignore" })
  assert.equal(flat.fillDown, false)
  assert.equal(legal(flat), false)
  const repaired = changeLink(flat, { index: 4, role: "scene" })
  assert.equal(legal(repaired), true)
  assert.equal(repaired.linear, false)
  assert.deepEqual(
    repaired.links.map((l) => l.index),
    [1, 3, 4, 5],
  )
  assert.equal(start.linear, true)
  assert.equal(start.links[0].role, "sceneId")
})

test("sheet search visits each visible cell once and keeps a single row per source number", () => {
  const draft = setup(grid, 4)
  draft.edits.set(keyFor(5, 5), { n: 5, index: 5, value: "HALL and hall" })
  const found = searchRows(grid, draft, " HALL ")
  assert.deepEqual(
    found.rows.map((r) => r.n),
    [5, 12],
  )
  assert.deepEqual(found.matches, [
    { at: 0, column: 0 },
    { at: 0, column: 5 },
    { at: 1, column: 0 },
  ])
  assert.deepEqual(found.first, [0, 2])
  assert.deepEqual(searchRows(grid, draft, "secret").matches, [])
  draft.edits.set(keyFor(12, 4), { n: 12, index: 4, value: "Level 12" })
  const numbered = searchRows(grid, draft, "12")
  assert.deepEqual(numbered.matches, [
    { at: 0, column: -1 },
    { at: 0, column: 4 },
  ])
  assert.deepEqual(
    numbered.rows.map((r) => r.n),
    [12],
  )
  assert.deepEqual(searchRows(grid, draft, " ").matches, [])
})

test("sheet highlights retain original offsets after case expansion and supplementary characters", () => {
  const text = "İzmir ✨🌊 — Night train"
  for (const [term, match] of [
    ["i", "İ"],
    ["\u0307z", "İz"],
    ["night", "Night"],
    ["🌊", "🌊"],
    ["train", "train"],
  ]) {
    const range = sheetMatch(text, term)
    assert.equal(text.slice(range.start, range.end), match)
  }
  assert.equal(sheetMatch(text, ""), undefined)
  assert.equal(sheetMatch(text, "other"), undefined)
})
