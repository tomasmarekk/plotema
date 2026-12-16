import { test } from "node:test"
import assert from "node:assert/strict"
import {
  book,
  decision,
  keepDecisions,
  linkScenes,
  matchRows,
  pair,
  readyRows,
  selectReady,
  validWording,
  versions,
  visible,
} from "../src/draftModel.ts"

function script() {
  return {
    characters: [{ id: "host", name: "Renée" }],
    scenes: [
      {
        id: "a",
        title: "Station",
        productionNumber: "12B",
        blocks: [{ id: "first", speaker: "host", kind: "dialogue", text: "Hello." }],
        choices: [{ id: "out", label: "Take the train", target: "b" }],
      },
      { id: "b", title: "Platform", blocks: [{ id: "last", kind: "action", text: "Rain." }], choices: [] },
    ],
  }
}
const edit = (i) => ({ incoming: i, base: i, state: "edit", method: "id" })

test("draft indexes preserve block and option order and follow moves in the current revision", () => {
  const current = script()
  const moved = current.scenes[0].blocks.pop()
  moved.text = "Welcome."
  current.scenes[1].blocks.push(moved)
  const books = { base: book(script()), incoming: book(script()), current: book(current) }
  const plan = {
    rows: [edit(0), edit(1), { incoming: null, base: 2, state: "removed" }],
    scenes: [[0, "id"]],
  }
  assert.deepEqual(books.base.groups, [[0, 1], [2]])
  assert.equal(versions(edit(0), books).current.text, "Welcome.")
  assert.equal(versions(edit(1), books).incoming.cue, "Platform")
  for (const term of ["first", "welcome", "RenEE", "Hello."])
    assert.deepEqual(matchRows(books, plan, term, "n0"), [plan.rows[0]])
  assert.deepEqual(matchRows(books, plan, "12B", ""), plan.rows.slice(0, 2))
  assert.deepEqual(matchRows(books, plan, "platform", "n0"), plan.rows.slice(0, 2))
  assert.deepEqual(matchRows(books, plan, "train", "n0"), [plan.rows[1]])
  assert.deepEqual(matchRows(books, plan, "Rain", "b1"), [plan.rows[2]])
  assert.deepEqual(matchRows(books, plan, "", "n0"), plan.rows.slice(0, 2))
})

test("manual scene matches displace both old links and discard only affected line overrides", () => {
  const p = script()
  p.scenes.push({
    id: "c",
    title: "Train",
    blocks: [{ id: "end", kind: "action", text: "Dawn." }],
    choices: [],
  })
  const books = { incoming: book(p), base: book(p) }
  const original = {
    scenes: [
      [0, 0],
      [1, 1],
      [2, 2],
    ],
    lines: [
      [0, 0],
      [1, 1],
      [2, 2],
      [3, 3],
    ],
  }
  assert.deepEqual(linkScenes(original, books, 1, 0), {
    scenes: [
      [2, 2],
      [1, 0],
    ],
    lines: [[3, 3]],
  })
  assert.deepEqual(linkScenes(original, books, 0, null), {
    scenes: [
      [1, 1],
      [2, 2],
    ],
    lines: [
      [2, 2],
      [3, 3],
    ],
  })
  assert.deepEqual(pair(original.lines, 0, 1), [
    [2, 2],
    [3, 3],
    [0, 1],
  ])
  assert.equal(original.lines.length, 4)
})

test("bulk draft selection preserves custom decisions without confirming questionable matches", () => {
  const row = { ...edit(1), state: "conflict" }
  const existing = new Map([[1, decision(row, "My own line.")]])
  const incoming = book(script())
  const rows = [edit(0), row, { ...edit(2), state: "check" }]
  const earlier = new Map([[0, "An earlier choice."]])
  assert.deepEqual(readyRows(rows, incoming, existing, earlier), [])
  const chosen = selectReady(readyRows(rows, incoming, existing), existing)
  assert.deepEqual([...chosen.keys()], [1, 0])
  assert.equal(chosen.get(1).text, "My own line.")
  assert.equal(chosen.get(1).confirm, true)
  assert.equal(chosen.get(0).confirm, false)
  assert.equal(existing.size, 1)
  assert.equal(visible(row, "selected", true), true)
  assert.equal(visible(row, "structure", false), false)
  assert.throws(() => decision({ ...row, state: "context" }))
  assert.equal(keepDecisions({ rows }, chosen).size, 2)
  assert.equal(
    keepDecisions(
      {
        rows: [
          { ...edit(0), state: "check" },
          { ...row, base: 2 },
        ],
      },
      chosen,
    ).size,
    0,
  )
})

test("incoming wording follows the service byte and control character limits", () => {
  const incoming = book(script())
  for (const invalid of [" ", "\t\n", "A\rB", "A\u0082", "\u0001", "é".repeat(32769), "a".repeat(65537)]) {
    incoming.lines[0].text = invalid
    assert.equal(validWording(invalid), false)
    assert.deepEqual(readyRows([edit(0)], incoming, new Map()), [])
  }
  for (const valid of ["First\nSecond\tEnd", "a".repeat(65536), "🌊".repeat(16384)])
    assert.equal(validWording(valid), true)
})
