import { test } from "node:test"
import assert from "node:assert/strict"
import { compareUses, filterChanges, indexChanges, initial, startingPair } from "../src/breakdownDelta.ts"

const t = (key) => (key === "beWardrobe" ? "Costumes" : key)
const history = [
  { revision: 8 },
  { revision: 7 },
  { revision: 6, checkpoint: { name: "Read" } },
  { revision: 5 },
  { revision: 4 },
]
test("compare against the nearest earlier checkpoint or the preceding save", () => {
  assert.deepEqual(startingPair(history), { fromRevision: 6, toRevision: 8 })
  assert.deepEqual(startingPair(history, 6), { fromRevision: 5, toRevision: 6 })
  assert.deepEqual(startingPair(history, 5), { fromRevision: 4, toRevision: 5 })
})
const scene = { title: "Island", heading: "Beach", location: "North", floor: "", order: 1 }
const item = { name: "Cloth", owner: "Mara", category: "Props", entry: "Mast", status: "ready" }
const req = { review: 0, peak: 1, tags: [{ id: "a" }, { id: "b" }] }
const data = {
  before: { scenes: { isle: scene }, elements: { cloth: item, hat: { ...item, name: "Hat", owner: "" } } },
  after: {
    scenes: { isle: { ...scene, productionNumber: "2A", title: "Port" } },
    elements: { cloth: { ...item, name: "Scarf", owner: "Eli", category: "Wardrobe" } },
  },
  rows: [
    {
      kind: "changed",
      sceneId: "isle",
      elementId: "cloth",
      before: req,
      after: { ...req, review: 1, tags: [{ id: "b" }, { id: "c" }] },
      fields: ["name", "category", "owner"],
    },
    {
      kind: "removed",
      sceneId: "isle",
      elementId: "hat",
      before: { ...req, review: 1 },
      after: null,
      fields: [],
    },
  ],
}
const { rows, owners } = indexChanges(data, t)
const view = (filter) => filterChanges(rows, { ...initial, ...filter }, t)
test("either owner can find the handoff but owner and category must coexist in a revision", () => {
  for (const filter of [
    { category: "=props", owner: "=mara" },
    { owner: "=eli" },
    { query: "costumes" },
    { query: "Scarf" },
    { query: "#2a" },
  ]) {
    assert.deepEqual(
      view(filter).visible.map((r) => r.index),
      [0],
    )
  }
  assert.equal(view({ category: "=props", owner: "=eli" }).visible.length, 0)
  assert.equal(view({ query: "island" }).visible.length, 2)
  assert.equal(owners.length, 3)
  assert.equal(view({ owner: "=" }).visible[0].display.item.name, "Hat")
})
test("review counts follow active requirements, and stable tag IDs align removed and added passages", () => {
  const { visible, counts } = view({ kind: "review" })
  assert.deepEqual(counts, { all: 2, review: 1, added: 0, changed: 1, removed: 1 })
  assert.equal(visible.length, 1)
  assert.deepEqual(
    compareUses(visible[0]).map(({ before, after }) => [before?.id, after?.id]),
    [
      ["b", "b"],
      [undefined, "c"],
      ["a", undefined],
    ],
  )
  assert.equal(compareUses(rows[1]).length, 2)
})
