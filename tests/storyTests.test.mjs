import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { filterRules, rulesCsv, suiteRules } from "../src/suiteContinuity.ts"
import {
  addTurns,
  maxTurnChecks,
  turnResults,
  canAccept,
  coverageIndex,
  coverageRows,
  customStart,
  differenceText,
  reasons,
  playableSteps,
  routeArrivals,
  routePoints,
  routeTo,
  turnName,
  testFilter,
  testIndex,
  versionOf,
} from "../src/storyTests.ts"

import {
  projectSelection,
  proposedRoute,
  targetsByVisit,
  testNames,
  routeScenes,
  focusRule,
} from "../src/testPlan.ts"

const project = example()
const index = testIndex(project)
test("route points share repeated visits, include speaking and silent turns and apply a zero exit", () => {
  const p = example()
  const arc = p.characterArcs[0]
  const second = p.characterArcs[1]
  const trail = ["watch", "answer", "stairs", "watch", "log", "stairs"]
  const rows = routePoints(p, trail)
  const found = rows.filter((item) => item.point.sceneId === "stairs")
  assert.equal(found.length, 3)
  assert.deepEqual(found[0].visits, [2, 5])
  assert.equal(found[0].visits, found[1].visits)
  assert.equal(found[0].visits, found[2].visits)
  assert.equal(rows[0].arc, arc)
  assert.equal(rows[1].arc, second)
  assert.ok(rows.every((v) => v.point.sceneId && trail.includes(v.point.sceneId)))
  assert.deepEqual(routeArrivals(arc, trail), [-2, 1, 4, 2, 1, -4])
  arc.points.find((v) => v.sceneId === "log").value = 0
  assert.equal(routeArrivals(arc, trail)[5], 0)
})

test("turn labels resolve IDs within their arc and never borrow another owner's words", () => {
  const turn = { characterId: "mara", arcId: "faith", pointId: "key", arrival: 4, after: 2, step: 2 }
  const d = { turn, key: "faith", code: "arcArrival", expected: "4", actual: "-4" }
  assert.deepEqual(
    differenceText(d, index, (k) => k),
    {
      subject: "Mara Vale · Trust in the caller · Ida has heard him too",
      expected: "+4",
      actual: "-4",
    },
  )
  assert.equal(turnName({ ...turn, characterId: "missing" }, index), "missing · faith · key")
  const missing = differenceText(
    { ...d, code: "arcTurn", expected: "key", actual: "missing" },
    index,
    (k) => k,
  )
  assert.equal(missing.expected, "key")
  assert.equal(missing.actual, "removed")
  const changed = { ...full, turn }
  assert.deepEqual(testFilter([changed, other], new Map(), "all", "Ida has heard him", index), [changed])
  const failed = { status: "playing", passed: false, steps: 2 }
  assert.equal(canAccept(changed, failed), false)
  assert.equal(canAccept(changed, { ...failed, turn: { arrival: 0, after: 2 } }), true)
})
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
test("batch selection keeps individual decisions, visit order and distinct owners with the same point ID", () => {
  const trail = ["watch", "log", "stairs", "watch", "answer", "stairs"]
  const rows = routePoints(project, trail)
  const turns = rows.filter((r) => r.point.sceneId === "stairs")
  const picked = addTurns([], [turns.find((r) => r.arc.id === "faith")], trail, 2)
  assert.equal(picked.length, 1)
  assert.equal(picked[0].arrival, -4)
  assert.equal(picked[0].useExpected, true)
  picked[0].useExpected = false
  const next = addTurns(picked, [...turns, ...turns], trail)
  assert.deepEqual(
    next.map((r) => [r.step, r.item.arc.id, r.arrival, r.useExpected]),
    [
      [2, "duty", 5, false],
      [2, "faith", -4, false],
      [2, "silence", -5, false],
      [5, "duty", -2, false],
      [5, "faith", 4, false],
      [5, "silence", 0, false],
    ],
  )
  assert.equal(next[1], picked[0])
  assert.equal(picked.length, 1)
  assert.deepEqual(addTurns(next, turns, trail), next)
})

test("selection does not accept a partial batch at the limit", () => {
  const trail = Array(maxTurnChecks).fill("watch")
  const rows = routePoints(project, trail)
  const next = addTurns([], [rows[0]], trail)
  assert.equal(next.length, maxTurnChecks)
  assert.equal(addTurns(next, rows, trail), undefined)
  assert.equal(next.length, maxTurnChecks)
  assert.equal(next.at(-1).arrival, 1)
})

test("all saved points can be found and only a complete set of observations can be accepted", () => {
  const turns = [
    { step: 0, arcId: "faith", pointId: "recognition", characterId: "mara", arrival: -2, after: 1 },
    { step: 2, arcId: "faith", pointId: "key", characterId: "mara", arrival: 4, after: 2 },
    { step: 2, arcId: "silence", pointId: "key", characterId: "ida", arrival: -5, after: 0 },
  ]
  const saved = { ...full, turns }
  const run = {
    status: "playing",
    passed: false,
    steps: 2,
    turns: [turns[0], null, { arrival: -3, after: 0 }],
  }
  const statuses = (r) => turnResults(saved, r).map((v) => v.status)
  assert.deepEqual(testFilter([saved, full], new Map(), "all", "Break the silence", index), [saved])
  assert.deepEqual(statuses(), ["qaIdle", "qaIdle", "qaIdle"])
  assert.deepEqual(statuses(run), ["qaPassed", "locMissing", "qaFailed"])
  assert.deepEqual(statuses({ ...run, steps: 1 }), ["qaPassed", "objUnreached", "objUnreached"])
  assert.equal(canAccept(saved, run), false)
  assert.equal(canAccept(saved, { ...run, turns: [turns[0]] }), false)
  assert.equal(canAccept(saved, { ...run, turns: [turns[0], turns[1], run.turns[2]] }), true)
})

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

function samplePlan() {
  const row = { path: ["a", "b"], hits: [1, 2], visits: [0, 1], observations: 4, bytes: 64 }
  return {
    remaining: { count: 2, steps: 4, observations: 8, bytes: 139 },
    rows: [row, { ...row, hits: [2, 3] }],
    targets: [
      { covered: true, found: true },
      { found: true },
      { found: true },
      { found: true },
      { found: true },
      { found: false },
    ],
  }
}
test("the selection counts shared outcomes once and charges only selected paths and escaped names", () => {
  const plan = samplePlan()
  const names = ['  A"猫  ', "🌒!"]
  const both = projectSelection(plan, new Set([1, 0]), names)
  assert.deepEqual(both.picks, [
    { index: 0, name: 'A"猫' },
    { index: 1, name: "🌒!" },
  ])
  assert.deepEqual(both.owners[2], [0, 1])
  assert.deepEqual(both.totals, { covered: 1, added: 3, remaining: 1, missing: 1 })
  assert.equal(both.full, false)
  for (const key of Object.keys(plan.remaining)) {
    const remaining = { ...plan.remaining, [key]: plan.remaining[key] - 1 }
    assert.equal(projectSelection({ ...plan, remaining }, new Set([0, 1]), names).full, true, key)
  }
  const partial = projectSelection(plan, new Set([1]), ["", names[1]])
  assert.equal(partial.badName, false)
  assert.deepEqual(partial.states, ["covered", "remaining", "added", "added", "remaining", "missing"])
  for (const name of [" ", "x\ty", "🌒".repeat(121)])
    assert.equal(projectSelection(plan, new Set([1]), ["", name]).badName, true)
})
test("a returning path keeps each outcome on its first proving visit, including a final locked menu", () => {
  const targets = ["denied", "allowed", "taken"].map((kind) => ({ id: "retry", kind }))
  const row = { path: ["loop", "retry"], hits: [0, 1, 2], visits: [2, 1, 1] }
  const visits = targetsByVisit({ targets }, row)
  assert.deepEqual(visits.get(1), [targets[1], targets[2]])
  assert.deepEqual(visits.get(2), [targets[0]])
  assert.equal(visits.has(0), false)
  assert.deepEqual(proposedRoute(row, 0), { start: "", initial: [], initialValues: {}, path: [] })
  assert.deepEqual(proposedRoute(row, 1).path, ["loop"])
  assert.deepEqual(proposedRoute(row).path, ["loop", "retry"])
  assert.deepEqual(targetsByVisit({ targets }, { hits: [0], visits: [0] }).get(0), [targets[0]])
})
test("suggestions name the opening scene or the last decision and avoid existing names", () => {
  const first = project.scenes[0]
  const start = first.id
  const path = [first.choices[0].id]
  const plan = { rows: [{ path: [] }, { path }, { path }] }
  const names = testNames(plan, index, start, [{ name: first.title.toUpperCase() }])
  assert.equal(names[0], first.title + " (2)")
  assert.equal(
    names[1],
    first.choices[0].label + " → " + index.scenes.get(first.choices[0].target).scene.title,
  )
  assert.equal(names[2], names[1] + " (2)")
  assert.deepEqual(
    routeScenes(index, start, plan.rows[1]).map((row) => row.scene.id),
    [start, first.choices[0].target],
  )
})

test("continuity keeps the requested test order, repeated visits and stable IDs across categories", () => {
  const p = example()
  const block = p.scenes[3].blocks[2]
  p.scenes[3].productionNumber = "12B"
  block.text = "Confidential dialogue"
  const states = [
    { id: "a", label: "=Desk" },
    { id: "b", label: "In the coat" },
  ]
  p.worldTracks = [
    {
      id: "faith",
      title: "Custody",
      entryId: "bus-fare",
      states,
      events: [
        { id: "key", blockId: block.id, expected: "b", note: "Production memo" },
        { id: "draft", expected: "a", note: "" },
      ],
    },
  ]
  const tests = [
    { testId: "case", name: "=Radio", notes: "Internal" },
    { testId: "extra", name: "Unexpected" },
    { testId: "ledger", name: "Ledger" },
  ]
  const results = [{ testId: "ledger" }, { testId: "case" }]
  const checks = [
    { kind: "track", id: "faith", eventId: "draft", expected: "a", failed: 0, passed: 0 },
    {
      kind: "track",
      id: "faith",
      eventId: "key",
      expected: "b",
      failed: 1,
      passed: 0,
      failure: { test: 1, step: 2, actual: "a" },
    },
    {
      kind: "arc",
      id: "faith",
      eventId: "key",
      expected: 4,
      failed: 2,
      passed: 1,
      failure: { test: 0, step: 2, actual: -4, origin: { step: 1, id: "warning" } },
      success: { test: 0, step: 5, actual: 4, origin: { step: 4, id: "fare" } },
    },
  ]
  const t = (k) => k
  const rows = suiteRules(p, testIndex(p), tests, results, checks, t)
  const [arc, item, draft] = rows
  assert.equal(new Set(rows.map((r) => r.key)).size, 3)
  assert.equal(arc.name, "Trust in the caller")
  assert.equal(arc.failure.test, tests[2])
  assert.equal(arc.success.test, tests[2])
  assert.equal(arc.success.origin.step, 4)
  assert.equal(arc.success.origin.scene, "answer")
  assert.equal(arc.failure.origin.scene, "log")
  assert.equal(item.failure.test, tests[0])
  assert.equal(item.at.block, block.id)
  assert.equal(item.at.position, "#12B · Footsteps Below · line 3")
  assert.equal(item.expected, "In the coat")
  assert.equal(item.failure.actual, "=Desk")
  assert.equal(draft.at.position, "relUnplaced")
  assert.deepEqual(filterRules(rows, "", "all", "qaBoth"), {
    counts: { all: 3, qrReview: 2, qaBoth: 1, qaPassed: 0, acUntested: 1 },
    rows: [arc],
  })
  assert.deepEqual(filterRules(rows, "desk", "wctTitle", "qrReview").rows, [item])
  assert.deepEqual(filterRules(rows, "LEDGER", "all", "all").rows, [arc])
  assert.deepEqual(filterRules(rows, "", "all", "acUntested").rows, [draft])
  const csv = rulesCsv(p, [item], t)
  assert.match(csv, /"'=Radio"/)
  assert.match(csv, /"'=Desk"/)
  assert.doesNotMatch(csv, /Confidential|Internal|Production memo|Ledger/)
})

test("pin the relevant rule and repeat visit without suggesting a different rule for a covered case", () => {
  const shared = { eventId: "key", kind: "arc", id: "faith", expected: 4 }
  const plan = {
    focus: "continuity",
    targets: [
      { kind: "met", rule: { ...shared, kind: "track" } },
      { kind: "met", rule: { ...shared, id: "other" } },
      { kind: "mismatch", rule: shared },
    ],
    rows: [
      { hits: [0], visits: [2] },
      { hits: [0, 2], visits: [3, 7] },
    ],
  }
  assert.deepEqual(focusRule(plan, JSON.stringify(["arc", "faith", "key"])), {
    active: 1,
    visit: 7,
    target: 2,
  })
  assert.deepEqual(focusRule(plan, JSON.stringify(["arc", "other", "key"])), { active: -1 })
  assert.deepEqual(focusRule({ ...plan, focus: "scenes" }, "unrelated"), { active: 0 })
})
