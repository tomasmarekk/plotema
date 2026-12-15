import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import {
  canAccept,
  coverageIndex,
  coverageRows,
  customStart,
  differenceText,
  reasons,
  playableSteps,
  routeTo,
  testFilter,
  testIndex,
  versionOf,
} from "../src/storyTests.ts"

const project = example()
const index = testIndex(project)
test("the test path names prior prompts and uses the interface fallback for an unlabeled choice", () => {
  const story = example()
  const [first, second] = story.scenes[0].choices
  second.prior = { mode: "all", tests: [{ choice: first.id, taken: true }] }
  const label = testIndex(story).names.get(first.id)
  assert.equal(label, "The Night Watch · Answer the call")
  first.label = ""
  assert.equal(testIndex(story, "Go on").names.get(first.id), "The Night Watch · Go on")
})
test("journal differences resolve stage names independently of choices and outcome tokens", () => {
  const withGoals = testIndex({
    ...project,
    objectives: [
      {
        id: "sos",
        title: "Send a signal",
        stages: [{ id: "missing", title: "Found a lamp" }],
      },
      {
        id: "escape",
        title: "Escape",
        stages: [{ id: "active", title: "Find a boat" }],
      },
    ],
  })
  const label = (code, key, expected, actual, objectiveId) =>
    differenceText({ code, key, expected, actual, objectiveId }, withGoals, (k) => k)
  assert.equal(reasons.journal, "objChanged")
  assert.equal(reasons.journalOrder, "objOrderChange")
  assert.deepEqual(label("journal", "missing", "completed", "failed", "sos"), {
    subject: "Send a signal · Found a lamp",
    expected: "objCompleted",
    actual: "objFailed",
  })
  assert.deepEqual(label("journalOrder", "missing", "missing", "active", "sos"), {
    subject: "Send a signal",
    expected: "Found a lamp",
    actual: "Escape · Find a boat",
  })
  const choice = project.scenes[0].choices[0].id
  assert.deepEqual(label("journal", choice, "active", "missing", "removed"), {
    subject: `removed · ${choice}`,
    expected: "objActive",
    actual: "objMissingStep",
  })
  assert.equal(label("journal", "missing", "active", "missing", "old").subject, "old · missing")
})
const [a, b] = project.scenes[0].choices
const route = {
  start: "",
  initial: ["open"],
  initialValues: { trust: 2 },
  path: [a.id, project.scenes[1].choices[0].id],
}
const full = {
  testId: "saved",
  name: "North",
  notes: "Use the radio",
  author: "Editor",
  route,
  scenes: ["watch", "answer", "stairs"],
  version: 3,
  revision: 7,
}
const other = {
  ...full,
  testId: "second",
  name: "East",
  notes: "",
  route: { start: "dawn", initial: [], initialValues: {}, path: [] },
  scenes: ["dawn"],
}
test("inspect a shorter prefix without mutating overrides or the saved route", () => {
  assert.deepEqual(versionOf(full), { testId: "saved", version: 3 })
  assert.equal(customStart(full), true)
  assert.equal(customStart(other), true)
  assert.equal(customStart({ ...other, route: { ...other.route, start: "" } }), false)
  assert.deepEqual(routeTo(full, 1), {
    name: full.name,
    route: { ...route, path: [a.id] },
  })
  assert.deepEqual(routeTo(full, -1).route.path, [])
  assert.equal(full.route.path.length, 2)
})
test("a stopped path or missing start can never become the new baseline", () => {
  const failed = { status: "playing", passed: false, steps: 2 }
  assert.equal(canAccept(full), false)
  assert.equal(canAccept(full, failed), true)
  assert.equal(canAccept(full, { ...failed, passed: true }), false)
  assert.equal(canAccept(full, { ...failed, steps: 1 }), false)
  const gone = { ...failed, status: "invalid", steps: 0 }
  assert.equal(playableSteps(other, gone), -1)
  assert.equal(canAccept(other, gone), false)
  assert.equal(canAccept(other, { ...failed, steps: 0 }), true)
})
test("test search resolves speaker decisions and scenes by stable ID, including old records", () => {
  const results = new Map([["saved", { passed: false }]])
  for (const query of [a.id, "FOOTSTEPS", "Answer the call", "radio", "WATCH"]) {
    assert.deepEqual(testFilter([other, full], results, "all", query, index), [full])
  }
  assert.deepEqual(testFilter([other, full], results, "qaIdle", "", index), [other])
  assert.deepEqual(testFilter([other, full], results, "qaFailed", "", index), [full])
  assert.deepEqual(testFilter([other, full], results, "qaPassed", "", index), [])
  const removed = { ...other, scenes: ["old-id"] }
  assert.deepEqual(testFilter([removed], results, "all", "old-id", index), [removed])
})
test("visit, choice selection and availability count independent observations once", () => {
  const d = coverageIndex({
    scenes: ["watch", "answer", "watch"],
    taken: [a.id, a.id],
    allowed: [a.id, b.id],
    denied: [b.id],
  })
  assert.equal(d.visited.size, 2)
  assert.equal(d.taken.size, 1)
  const items = (f, query = "") => coverageRows(index, d, f, query)
  assert.equal(items("qaAllScenes").length, 8)
  assert.equal(items("qaVisited").length, 2)
  assert.equal(items("qaUnvisited").length, 6)
  assert.equal(items("qaTaken")[0].choice, a)
  assert.equal(items("qaUntaken").length, 10)
  assert.equal(items("qaAllowed").length, 2)
  assert.deepEqual(
    items("qaBoth").map((item) => item.choice),
    [b],
  )
  assert.equal(items("qaDenied", "LOGBOOK")[0].choice, b)
  assert.equal(items("choices", "the night watch").length, 2)
})
test("difference labels distinguish missing IDs, old flags, enums, numbers and targets", () => {
  const lookup = (code, key, expected, actual) =>
    differenceText({ code, key, actual, expected }, index, (k) => k)
  assert.deepEqual(lookup("variable", "trust", "2", "1"), {
    subject: "Trust",
    expected: "2",
    actual: "1",
  })
  assert.deepEqual(lookup("locked", a.id, "available", "blocked"), {
    subject: "Answer the call",
    expected: "qaAllowed",
    actual: "qaDenied",
  })
  assert.equal(lookup("flag", "fog", "true", "false").actual, "offValue")
  assert.equal(lookup("start", "", "watch", "missing").actual, "removed")
  assert.equal(lookup("choice", "old", "available", "missing").subject, "old")
  assert.equal(lookup("scene", "", "watch", "dawn").actual, "First Light")
  assert.equal(lookup("initial", "evidence", "2", "invalid").expected, "Logbook (2)")
})
