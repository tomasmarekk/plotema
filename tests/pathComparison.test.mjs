import { compareContinuity, filterContinuity } from "../src/pathContinuityModel.ts"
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

const snapshot = (observations = {}) => ({
  arcs: [],
  relationships: [],
  tracks: [],
  facts: [],
  ...observations,
})
const reading = (fields = {}) => ({
  characters: [{ id: "a", name: "Mira" }],
  scenes: [{ blocks: [{ id: "one" }, { id: "two" }] }],
  ...fields,
})
const localize = (key) => key

test("distinct disclosures can lead to the same knowledge, even for IDs matching inherited object keys", () => {
  const p = reading({
    characters: [{ id: "constructor", name: "Mira" }],
    facts: [
      {
        id: "station",
        title: "The station is closed",
        initial: [],
        events: [
          { characterId: "constructor", kind: "learn", blockId: "one" },
          { characterId: "constructor", kind: "learn", blockId: "two" },
        ],
      },
    ],
  })
  const seen = (event, step) => snapshot({ facts: [{ constructor: { prior: [event, step] } }] })
  const rows = compareContinuity(p, [seen(0, 2), seen(1, 3)], localize)
  assert.equal(rows[0].flags.cxDifferences, false)
  assert.equal(rows[0].flags.pvSources, true)
  assert.deepEqual(
    rows[0].cells.map((c) => c.source),
    ["line 1", "line 2"],
  )
  assert.equal(filterContinuity(rows, "mira", "pvSources").counts.pvSources, 1)
  assert.equal(compareContinuity(p, [seen(0, 2), seen(0, 5)], localize)[0].flags.pvSources, false)
  const different = compareContinuity(p, [snapshot({ facts: [{}] }), seen(1, 3)], localize)[0]
  assert.deepEqual(
    different.cells.map((c) => c.before.text),
    ["keUnaware", "keKnows"],
  )
  assert.equal(different.flags.cxDifferences, true)
})

test("examine a failed check against the earlier change on the same paragraph and compare by ID", () => {
  const p = reading({
    world: { entries: [{ id: "item", name: "Ticket" }] },
    worldTracks: [
      {
        entryId: "item",
        id: "validity",
        title: "Validity",
        initial: "open",
        states: [
          { id: "open", label: "Unmarked" },
          { id: "rail", label: "Stamped" },
          { id: "ferry", label: "Stamped" },
        ],
        events: [
          { blockId: "one", next: "rail" },
          { blockId: "one", next: "ferry" },
          { blockId: "one", expected: "open" },
        ],
      },
    ],
  })
  const pair = [0, 1].map((i) => snapshot({ tracks: [{ changes: [i], failed: [[2, i]] }] }))
  const rows = compareContinuity(p, pair, localize)
  assert.equal(rows[0].flags.cxDifferences, true)
  assert.equal(rows[0].cells[0].issues[0].actual, "Stamped")
  assert.equal(rows[0].cells[1].issues[0].expected, "Unmarked")
  assert.equal(filterContinuity(rows, "TICKET", "qrReview").counts.pvHere, 1)
  assert.equal(filterContinuity(rows, "missing", "all").counts.qrReview, 0)
})

test("a shared failed arrival remains reviewable when neither path differs", () => {
  const p = reading({
    characterArcs: [
      {
        id: "trust",
        characterId: "a",
        title: "Trust",
        initial: -2,
        points: [{ title: "Rescue", expected: 1, value: 4 }],
      },
    ],
  })
  const visit = snapshot({ arcs: [{ changes: [0], failed: [[0, null]] }] })
  const rows = compareContinuity(p, [visit, visit], localize)
  assert.equal(filterContinuity(rows, "", "cxDifferences").groups.size, 0)
  assert.equal(filterContinuity(rows, "", "qrReview").groups.get("caTitle").length, 1)
  assert.equal(rows[0].cells[0].issues[0].actual, "-2")
  assert.equal(rows[0].cells[0].changes[0].text, "+4")
})

test("relationship tone and the direction of the relationship survive comparison", () => {
  const p = reading({
    characters: [
      { id: "a", name: "Mira" },
      { id: "b", name: "Dean" },
    ],
    relationships: [
      {
        id: "link",
        from: "b",
        to: "a",
        label: "Neighbour",
        tone: "warm",
        turns: [{ label: "Neighbour", tone: "tense" }],
      },
    ],
  })
  const row = compareContinuity(
    p,
    [snapshot({ relationships: [{}] }), snapshot({ relationships: [{ prior: [0, 0] }] })],
    localize,
  )[0]
  assert.equal(row.flags.cxDifferences, true)
  assert.equal(row.name, "Dean → Mira")
  assert.equal(row.cells[1].from, 0)
  assert.equal(row.cells[1].before.text, "Neighbour · relTense")
})
