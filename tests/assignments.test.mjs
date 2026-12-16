import test from "node:test"
import assert from "node:assert/strict"
import { catalog } from "../src/writingTargets.ts"
import {
  assignments,
  changes,
  common,
  late,
  matches,
  summary,
  workload,
  scheduleCsv,
} from "../src/assignments.ts"

const date = "2030-06-17"
const book = catalog({
  revision: 7,
  scenes: ["opening", "turn", "end", "cut", "ready", "__proto__"].map((id, index) => ({
    id,
    title: id,
    words: 10 + index,
    lines: index,
    characters: 0,
    spoken: 0,
    choices: 0,
    omitted: index === 3,
    status: index === 4 ? "final" : "draft",
  })),
  groups: [{ key: "group:a", title: "Opening", start: 0, end: 4, depth: 0 }],
  stories: [{ key: "story:a", title: "Pier", indices: [0, 2, 3, 4] }],
})
const schedule = {
  revision: 7,
  entries: {
    opening: {
      writer: "@Alex",
      deadline: "2030-06-13",
      urgent: true,
      version: 2,
      brief: "Only the bell",
      author: "Kit",
    },
    turn: { writer: "@alex", deadline: date, urgent: false, version: 3, brief: "No traffic", author: "Kit" },
    ready: {
      writer: "@Alex",
      deadline: "2029-03-21",
      urgent: true,
      version: 4,
      brief: "Approved",
      author: "Kit",
    },
    cut: { writer: "@jay", deadline: date, urgent: false, version: 2, brief: "Removed", author: "Kit" },
  },
}
const rows = assignments(book, schedule, "project")
const ids = (xs) => xs.map((r) => r.id)

test("workload counts unfinished scenes and groups a writer's name without counting cut pages", () => {
  assert.deepEqual(ids(rows), ["opening", "turn", "end", "ready", "__proto__"])
  assert.equal(rows.at(-1).version, 0)
  assert.deepEqual(assignments(book, { ...schedule, revision: 8 }, "project"), [])
  assert.deepEqual(summary(rows), { words: 62, lines: 12, open: 4 })
  const { counts, team } = workload(rows, date, "alex")
  assert.deepEqual(counts, { all: 5, open: 4, mine: 2, late: 1, today: 1, urgent: 1, unassigned: 2 })
  assert.deepEqual(team, [{ key: "@alex", writer: "@Alex", words: 21, scenes: 2 }])
  for (const [filter, total] of Object.entries(counts)) {
    assert.equal(matches(rows, date, filter, "", "script", "alex").length, total)
  }
  assert.deepEqual(ids(matches(rows, date, "writer:@alex", "", "script")), ["opening", "turn"])
  assert.deepEqual(ids(matches(rows, date, "mine", "", "script")), [])
  assert.equal(late(rows[3], date), false)
  assert.deepEqual(ids(assignments(book, schedule, "story:a")), ["opening", "end", "ready"])
  assert.deepEqual(ids(assignments(book, schedule, "group:a")), ["opening", "turn", "end"])
})
test("deadlines sort before undated work, and a search includes brief, author label and scene number", () => {
  assert.deepEqual(ids(matches(rows, date, "all", "", "deadline")), [
    "opening",
    "turn",
    "end",
    "__proto__",
    "ready",
  ])
  assert.deepEqual(ids(matches(rows, date, "mine", "BELL", "script", "ALEX")), ["opening"])
  assert.deepEqual(ids(matches(rows, date, "all", "#5", "script")), ["ready"])
  assert.deepEqual(ids(matches(rows, date, "all", "@al", "words")), ["ready", "turn", "opening"])
  assert.deepEqual(ids(matches(rows, date, "all", "kit", "script")), [])
  assert.deepEqual(ids(matches(rows, date, "late", "", "script")), ["opening"])
})
test("a mixed selection preserves differing fields and explicitly clears only changed scenes", () => {
  assert.equal(common(rows, "writer"), undefined)
  assert.equal(common([rows[0], rows[3]], "urgent"), true)
  assert.deepEqual(changes(rows, {}), { scenes: [] })
  assert.deepEqual(changes(rows, { urgent: false }), {
    urgent: false,
    scenes: [
      { id: "opening", version: 2 },
      { id: "ready", version: 4 },
    ],
  })
  assert.deepEqual(changes(rows.slice(0, 2), { writer: "  @Alex " }), {
    writer: "@Alex",
    scenes: [{ id: "turn", version: 3 }],
  })
  assert.deepEqual(changes([rows[0]], { brief: " " }), { brief: "", scenes: [{ id: "opening", version: 2 }] })
})
test("export respects the selection, quotes cells and omits private instructions and editors", () => {
  const text = scheduleCsv([{ ...rows[0], title: '=Bell, "Tower"' }], 7)
  assert.match(text, /"'=Bell, ""Tower"""/)
  assert.match(text, /"'@Alex"/)
  assert.doesNotMatch(text, /Only the bell|Kit|traffic/)
  assert.equal(text.trim().split("\r\n").length, 2)
})
