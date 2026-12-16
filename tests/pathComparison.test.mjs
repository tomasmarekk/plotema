import test from "node:test"
import assert from "node:assert/strict"
import { compareVisits, compareArrivals } from "../src/pathComparison.ts"
import { testIndex } from "../src/storyTests.ts"

const path = (scenes, choices) => ({ scenes, route: { path: choices } })
test("find the closest shared scene after a split even if one route visits a hub twice", () => {
  const a = path(["hall", "east", "hub", "other", "hub", "end"], ["turn", "enter", "ask", "back", "exit"])
  const b = path(["hall", "west", "short", "hub", "end"], ["go", "walk", "listen", "exit"])
  const map = compareVisits([a, b])
  assert.deepEqual(map.start, [2, 3])
  assert.equal(map.fork, 0)
  assert.deepEqual(
    map.shared.map((v) => v.id),
    ["hall", "hub", "end"],
  )
  assert.deepEqual(map.shared[1].visits, [[2, 4], [3]])
  assert.deepEqual(map.last, [5, 4])
})

test("different choices can lead directly to the same scene, or to an unrelated ending", () => {
  const a = path(["hall", "hub"], ["turn"])
  const b = path(["hall", "hub"], ["enter"])
  assert.equal(compareVisits([a, b]).fork, 0)
  assert.deepEqual(compareVisits([a, b]).start, [1, 1])
  const c = path(["tunnel", "gate", "hall"], ["walk", "knock"])
  assert.deepEqual(compareVisits([a, c]).start, [0, 2])
  assert.equal(compareVisits([c, a]).fork, -1)
  const d = path(["tunnel"], [])
  assert.deepEqual(compareVisits([d, b]).shared, [])
  assert.deepEqual(compareVisits([d, b]).start, [0, 1])
  assert.deepEqual(compareVisits([a, a]).start, [1, 1])
  assert.equal(compareVisits([a, path(["hall"], [])]).fork, 0)
})

test("a frequent hub stores positions without expanding the Cartesian product", () => {
  const a = path(Array(100001).fill("a"), Array(100000).fill("b"))
  const b = path(["a", ...a.scenes.slice(1)], ["x", ...a.route.path.slice(1)])
  const map = compareVisits([a, b])
  assert.deepEqual(map.start, [1, 1])
  assert.equal(map.shared.length, 1)
  assert.equal(map.shared[0].visits[0].at(-1), 100000)
})

const choices = [
  { id: "ask", label: "Wait", target: "s", once: true },
  { id: "stay", label: "Wait", target: "s" },
]
const index = testIndex(
  {
    scenes: [{ id: "s", title: "Street", choices }],
    variables: [{ id: "trust", name: "Trust", kind: "number", initial: 0, min: 0, max: 9 }],
  },
  "Continue",
)
const detail = (visit, overrides = {}) => ({
  visit,
  values: { trust: 0 },
  available: ["ask", "stay"],
  blocked: [],
  details: { flags: {}, valueSteps: {}, journal: [] },
  ...overrides,
})
test("compare choice IDs, previous visits, flag resets and real variable origins, excluding the current choice", () => {
  const a = path(["s", "s", "s", "s"], ["ask", "stay", "stay"])
  const b = path(["s", "s"], ["ask"])
  const x = detail(2, {
    values: { trust: 9 },
    available: ["stay"],
    blocked: [{ id: "ask", consumed: true }],
    details: {
      flags: JSON.parse('{"constructor":{"on":true,"step":0},"__proto__":{"on":false,"step":1}}'),
      valueSteps: { trust: 0 },
      journal: [{ id: "intro", outcome: "active", step: 0 }],
    },
  })
  const y = detail(0)
  const rows = compareArrivals([a, b], [x, y], index, (k) => k, [3, 1])
  const row = (group, id) => rows.find((r) => r.group === group && r.id === id)
  assert.deepEqual(
    row("choices", "ask").cells.map((v) => v.mark),
    ["locked", "picked"],
  )
  assert.deepEqual(
    row("choices", "stay").cells.map((v) => v.mark),
    ["picked", "available"],
  )
  assert.equal(row("hcPrior", "stay").cells[0].text, "hcTaken")
  assert.equal(row("hcPrior", "stay").cells[0].from, 1)
  assert.equal(row("flags", "constructor").different, true)
  assert.equal(row("flags", "__proto__").different, false)
  assert.equal(row("flags", "__proto__").cells[0].from, 1)
  assert.equal(row("variables", "trust").cells[0].from, 0)
  assert.equal(row("objJournal", "intro").cells[1].text, "objUnreached")
})
test("rejected decisions are never shown as taken and changes in journal order are visible", () => {
  const a = path(["s", "s"], ["ask"])
  const entries = ["a", "b"].map((id) => ({ id, step: 0, outcome: "active" }))
  const menu = detail(0)
  menu.details.journal = entries
  const other = detail(0)
  other.details.journal = entries.toReversed()
  const rows = compareArrivals([a, a], [menu, other], index, (k) => k, [0, 1])
  assert.deepEqual(
    rows.find((r) => r.id === "ask").cells.map((c) => c.mark),
    ["available", "picked"],
  )
  assert.equal(rows.filter((r) => r.group === "objJournal" && r.different).length, 2)
  assert.equal(rows.filter((r) => r.group === "hcPrior").length, 0)
})
