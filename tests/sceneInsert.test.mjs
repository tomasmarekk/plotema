import assert from "node:assert/strict"
import test from "node:test"
import { insertionPaths, insertionImpact } from "../src/sceneInsert.ts"
import { makeChoice, makeScene, makeProject } from "../src/model.ts"
import { suggestNumber } from "../src/sceneSplit.ts"

const t = (key) => key

test("find only routes to the same scene even with duplicate labels and titles", () => {
  const p = makeProject("Opening", "Estación")
  const [s] = p.scenes
  s.id = "station"
  const dest = makeScene("Landing")
  const other = makeScene("Landing")
  p.scenes.push(dest, other)
  s.choices = Array.from({ length: 10000 }, (_, i) => ({
    ...makeChoice(i % 2 ? dest.id : other.id, "Get off"),
    id: "route" + i,
  }))
  const anchor = s.choices[1]
  anchor.condition = "!closed"
  anchor.effect = "depart"
  dest.choices.push({ ...makeChoice(dest.id), id: "again" })
  const { primary, others } = insertionPaths(p, anchor, t)
  assert.equal(primary.option, 2)
  assert.equal(primary.rules, "!closed → depart")
  assert.equal(others.length, 5000)
  assert.match(others[0].search, /estacion.*station route3 get off/)
  assert.equal(others.at(-1).label, "continue")
  assert.ok(others.every((x) => x.id !== anchor.id && x.id !== "route0"))
})

test("sum repeated visits per test and count only affected final translations", () => {
  const p = makeProject("Overnight", "Platform")
  const [s] = p.scenes
  s.choices = ["a", "b", "c"].map((id) => ({
    ...makeChoice(s.id),
    id,
    translations: { en: { text: "Ride", status: "review" }, fr: { text: "Monter", status: "final" } },
  }))
  const paths = insertionPaths(p, s.choices[0], t)
  const plan = {
    stamp: "preview",
    tests: [
      { id: "x", name: "Loop", version: 1, counts: { a: 2, b: 1, c: 1 } },
      { id: "y", name: "Loop", version: 1, counts: { c: 1 } },
    ],
  }
  assert.deepEqual(insertionImpact(paths, new Set(["a", "b"]), plan), {
    translations: 2,
    tests: [{ id: "x", name: "Loop", visits: 3 }],
  })
  assert.deepEqual(insertionImpact(paths, new Set(["a"]), plan), {
    translations: 1,
    tests: [{ id: "x", name: "Loop", visits: 2 }],
  })
})

test("production numbers follow script position without consuming a number during preview", () => {
  const p = makeProject("Act two", "Return")
  const [s] = p.scenes
  s.productionNumber = "014"
  const end = { ...makeScene("Landing"), productionNumber: "015" }
  p.scenes.push(end)
  const original = structuredClone(p)
  assert.equal(suggestNumber(p, s, true), "001")
  assert.equal(suggestNumber(p, s), "014A")
  assert.equal(suggestNumber(p, end, true), "014A")
  assert.deepEqual(p, original)
})
