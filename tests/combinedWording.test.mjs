import test from "node:test"
import assert from "node:assert/strict"
import { alternatives, carryChoices, combineWording, wordingInput } from "../src/combinedWording.ts"

test("only raw editable text diverging on both sides can be combined", () => {
  const text = { base: "turn", local: "  ", latest: "turn\r\n" }
  const field = { kind: "value", editable: true, ...text }
  assert.deepEqual(wordingInput(field), text)
  assert.deepEqual(wordingInput({ ...field, base: null }), { ...text, base: "" })
  assert.deepEqual(wordingInput({ ...field, local: { text: "  ", emphasis: [] } }), text)
  for (const invalid of [
    { editable: false },
    { kind: "order" },
    { kind: "dependency" },
    { latest: { id: "a" } },
    { local: null },
    { base: 42 },
    { local: { text: "turn" } },
    { latest: "  " },
  ]) {
    assert.equal(wordingInput({ ...field, ...invalid }), undefined)
  }
})

test("a proposed line stays unavailable until every overlap has a decision", () => {
  const local = { base: "a", local: "A", latest: "a" }
  const latest = { base: "b", local: "b", latest: "B" }
  const shared = { base: "wait", local: "go", latest: "go" }
  const overlap = { base: "", local: "👩🏽‍🚀", latest: "Eli" }
  const deletion = { base: "gone", local: "", latest: "away" }
  const comparison = {
    coarse: false,
    parts: [local, "\t", latest, " ", shared, "\r\n", overlap, " ", deletion, "!"],
  }
  const initial = combineWording(comparison, new Map())
  assert.deepEqual(initial.open, [3, 4])
  assert.equal(initial.result, undefined)
  assert.deepEqual(
    initial.changes.map((c) => c.side),
    ["local", "latest", "local", undefined, undefined],
  )
  assert.deepEqual(alternatives(local), ["local", "base"])
  assert.deepEqual(alternatives(latest), ["latest", "base"])
  assert.deepEqual(alternatives(shared), ["local", "base"])
  assert.deepEqual(alternatives(deletion), ["local", "latest", "base"])
  const choices = new Map([[4, "local"]])
  assert.deepEqual(combineWording(comparison, choices).open, [3])
  choices.set(3, "latest")
  assert.equal(combineWording(comparison, choices).result, "A\tB go\r\nEli !")
  choices.set(3, "base")
  choices.set(1, "base")
  assert.equal(combineWording(comparison, choices).result, "A\tb go\r\n !")
  assert.equal(combineWording({ coarse: true, parts: [deletion] }, new Map([[0, "local"]])).result, "")
})

test("refresh retains explicit choices only at identical original offsets with the same alternatives", () => {
  const word = { base: "red", local: "blue", latest: "pink" }
  const first = { coarse: false, parts: ["Go ", word, " or ", word, "."] }
  const prefix = { base: "Go", local: "Go", latest: "Turn" }
  const next = { coarse: false, parts: [prefix, " ", word, " or ", { ...word, latest: "rose" }, "."] }
  const choices = new Map([
    [0, "local"],
    [1, "latest"],
  ])
  assert.deepEqual([...carryChoices(first, choices, next)], [[1, "local"]])
  const replaced = { coarse: false, parts: ["Go red or ", word, "."] }
  assert.deepEqual([...carryChoices(first, choices, replaced)], [[0, "latest"]])
  assert.equal(carryChoices(first, choices, { ...next, coarse: true }).size, 0)
})
