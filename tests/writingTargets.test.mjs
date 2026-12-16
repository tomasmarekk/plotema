import test from "node:test"
import assert from "node:assert/strict"
import {
  catalog,
  compare,
  delta,
  ranked,
  progress,
  daysLeft,
  validPlan,
  sizesCsv,
} from "../src/writingTargets.ts"

const scene = (id, words, omitted = false) => ({
  id,
  words,
  omitted,
  title: id,
  status: "draft",
  characters: 2 * words,
  spoken: 0,
  lines: 0,
  choices: 0,
})
const book = (scenes, sequence, revision) =>
  catalog({
    revision,
    scenes,
    groups: [{ title: "Act", key: "group:g", start: 0, end: 2, depth: 0 }],
    stories: [{ title: "Arc", key: "story:t", indices: sequence }],
  })
const plan = { min: 60, max: 90, days: 31, deadline: "2028-03-01" }

test("a move within the book is neutral overall and crosses scope boundaries by stable ID", () => {
  const prior = book([scene("a", 30), scene("b", 50), scene("c", 20)], [0, 2], 1)
  const now = book([scene("c", 20), scene("a", 15), scene("b", 65)], [0, 1], 2)
  const whole = compare("project", now, prior)
  assert.equal(whole.current.total.words, 100)
  assert.equal(whole.before.total.words, 100)
  assert.deepEqual(
    whole.rows.map((r) => delta(r, "words")),
    [0, -15, 15],
  )
  const chapter = compare("group:g", now, prior)
  assert.deepEqual(
    chapter.rows.map((r) => [r.id, delta(r, "words")]),
    [
      ["c", 20],
      ["a", -15],
      ["b", -50],
    ],
  )
  assert.equal(chapter.current.total.words - chapter.before.total.words, -45)
  assert.deepEqual(
    ranked(chapter.rows, "cuts", "words", false, "").map((r) => r.id),
    ["b", "a", "c"],
  )
  assert.deepEqual(
    ranked(whole.rows, "growth", "words", true, "").map((r) => r.id),
    ["b", "a"],
  )
  assert.equal(compare("story:t", now, prior).current.total.words, 35)
})

test("omitted scenes, unmatched groups and empty scopes do not fall back to the full book", () => {
  const prior = book([scene("a", 30), scene("b", 50)], [0, 1], 1)
  const now = book([scene("a", 30, true), scene("b", 50)], [0], 2)
  assert.equal(compare("missing", now, prior).current, undefined)
  assert.equal(compare("project", now, prior).current.total.words, 50)
  assert.equal(compare("scene:a", now, prior).current, undefined)
  assert.equal(compare("story:t", now, prior).current.ids.length, 0)
  assert.deepEqual(
    compare("story:t", now, prior).rows.map((r) => delta(r, "words")),
    [-30, -50],
  )
  assert.equal(compare("scene:b", now, prior).current.total.words, 50)
})

test("civil workdays include the due date and respect leap years, weekends and clock changes", () => {
  assert.equal(daysLeft("2028-02-28", "2028-03-01", 31), 3)
  assert.equal(daysLeft("2026-03-27", "2026-03-30", 31), 2)
  assert.equal(daysLeft("2026-10-25", "2026-10-25", 64), 1)
  assert.equal(daysLeft("2026-10-25", "2026-10-25", 31), 0)
  assert.equal(daysLeft("2026-10-26", "2026-10-25", 31), -1)
  assert.equal(daysLeft("2026-01-01", "2026-12-31", 127), 365)
  for (const name of ["", "2027-02-29", "2027-12-42", "199-11-01"])
    assert.equal(daysLeft("2028-02-24", name, 31), undefined)
  for (let n = 0; n < 100; n++) {
    const date = new Date(Date.UTC(2026, 1, n + 1)).toISOString().slice(0, 10)
    const days = Array.from(
      { length: n + 1 },
      (_, i) => (new Date(Date.UTC(2026, 1, i + 1)).getUTCDay() + 6) % 7,
    )
    for (const mask of [1, 6, 16, 31, 96, 125])
      assert.equal(daysLeft("2026-02-01", date, mask), days.filter((d) => mask & (1 << d)).length)
  }
})

test("goals can require additions or cuts, with no division by zero for overdue work", () => {
  const today = "2028-02-28"
  assert.equal(validPlan(plan), true)
  for (const set of [{ min: 91 }, { min: 0, max: 0 }, { min: 2.4 }, { days: 0 }, { deadline: "2100-02-29" }])
    assert.equal(validPlan({ ...plan, ...set }), false)
  assert.deepEqual(progress(plan, 50, today), { gap: 10, perDay: 4, days: 3 })
  assert.deepEqual(progress(plan, 100, today), { gap: -10, perDay: -4, days: 3 })
  assert.equal(progress(plan, 60, today).gap, 0)
  assert.equal(progress({ ...plan, min: 0 }, 20, today).gap, 0)
  assert.equal(progress({ ...plan, max: 0 }, 170, today).gap, 0)
  assert.deepEqual(progress(plan, 94, "2028-03-02"), { gap: -4, days: -1, perDay: 0 })
})

test("CSV protects scene names and retains removals and signed numeric deltas", () => {
  const earlier = book([scene("a", 41), scene("b", 15)], [0], 1)
  const current = book([{ ...scene("a", 10), title: ' =Danger, "test"' }, scene("c", 8)], [1], 2)
  const csv = sizesCsv(compare("project", current, earlier).rows, 2, 1)
  assert.ok(csv.includes(`"' =Danger, ""test"""`))
  assert.ok(csv.includes(",-31,-62,0,0,0"))
  assert.ok(csv.includes('"b","b",2,,,,,,,,1,"b",15,30,0,0,0,-15,-30,0,0,0'))
  assert.ok(!sizesCsv(compare("project", current).rows, 2).includes("baseline"))
})
