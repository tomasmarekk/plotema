import test from "node:test"
import assert from "node:assert/strict"
import { catalog } from "../src/writingTargets.ts"
import { writingOrder, writingScene } from "../src/scheduleWritingModel.ts"
import {
  assignments,
  calendarAgenda,
  calendarStart,
  firstWritingDay,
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

test("calendar groups deadlines after filtering and skips empty spans in either direction", () => {
  const view = calendarStart(rows, date)
  assert.deepEqual(view, { focus: date, mode: "month" })
  const month = calendarAgenda(rows, view, date)
  assert.deepEqual(ids(month.visible), ["opening", "turn"])
  assert.equal(month.inMonth, 2)
  assert.equal(month.undated, 2)
  assert.deepEqual(month.days.get(date), { count: 1, overdue: 0 })
  assert.deepEqual(month.days.get("2030-06-13"), { count: 1, overdue: 1 })
  assert.deepEqual(month.days.get("2029-03-21"), { count: 1, overdue: 0 })
  assert.equal(month.previous, "2030-06-13")
  assert.equal(month.next, "")
  const day = calendarAgenda(rows, { focus: month.previous, mode: "day" }, date)
  assert.deepEqual(ids(day.visible), ["opening"])
  assert.equal(day.previous, "2029-03-21")
  assert.equal(day.next, date)
  const undated = matches(rows, date, "unassigned", "", "script")
  const fallback = calendarStart(undated, date)
  assert.deepEqual(fallback, { focus: date, mode: "undated" })
  assert.deepEqual(ids(calendarAgenda(undated, fallback, date).visible), ["end", "__proto__"])
  assert.equal(calendarStart(rows, "2050-02-22").focus, date)
  assert.equal(calendarAgenda([], view, date).days.size, 0)
})

test("a calendar plan starts from a selected day, the visible month or today", () => {
  const focus = "2031-01-28"
  assert.equal(firstWritingDay({ focus, mode: "undated" }, date), date)
  assert.equal(firstWritingDay({ focus, mode: "day" }, date), focus)
  assert.equal(firstWritingDay({ focus, mode: "month" }, date), "2031-01-01")
  assert.equal(firstWritingDay({ focus: "2030-06-23", mode: "month" }, date), date)
  const tasks = Array.from({ length: 10000 }, (_, i) => ({ ...rows[1], id: String(i) }))
  const { days, visible } = calendarAgenda(tasks, { mode: "day", focus: date }, date)
  assert.deepEqual(days.get(date), { count: 10000, overdue: 0 })
  assert.equal(visible.length, 10000)
})

test("writing sets use manuscript order without mutating deadline order or narrowing a selection", () => {
  const late = { id: "c", title: "海", index: 1549, version: 3 }
  const first = { id: "a", title: "A", index: 1, version: 0 }
  const early = { id: "b", title: "L'aube", index: 419, version: 2 }
  const rows = [late, first, early]
  assert.deepEqual(writingOrder(rows, []), [first, early, late])
  assert.deepEqual(rows, [late, first, early])
  assert.deepEqual(writingOrder([late, early], [early, late]), [early, late])
  const conflict = { code: "conflict" }
  for (const altered of [
    [],
    [early],
    [early, first],
    [early, early],
    [early, { ...late, index: late.index - 1 }],
    [early, { ...late, version: 4 }],
  ]) assert.throws(() => writingOrder(altered, [late, early]), conflict)
  assert.throws(() => writingOrder([late, early], [early, early]), conflict)
  assert.throws(() => writingOrder([early, { ...late, index: early.index }], []), conflict)
  assert.throws(() => writingOrder([late, { ...late, index: 0 }], []), conflict)
})

test("writing set navigation reuses a selection only on the correct revision, scene and paragraph", () => {
  const row = { id: "a", index: 27, title: "Rain", version: 3 }
  const scene = { id: "a", blocks: [{ id: "block" }] }
  const content = { scene, position: 27, revision: 15 }
  const position = { sceneId: "a", blockId: "block", start: 5, end: 9, direction: "backward" }
  assert.equal(writingScene(row, 15, content, position), position)
  assert.equal(writingScene(row, 15, content, { ...position, blockId: "gone" }), undefined)
  assert.equal(writingScene(row, 15, content, { ...position, sceneId: "b" }), undefined)
  for (const changed of [
    { ...content, revision: 16 },
    { ...content, position: 26 },
    { ...content, scene: { ...scene, id: "b" } },
    { ...content, scene: { ...scene, omitted: true } },
  ]) assert.throws(() => writingScene(row, 15, changed, position), { code: "conflict" })
})

test("writer pages and tied team totals follow the same Unicode order as the server", () => {
  const names = ["📝", "\ue000", "李", "zoe\u0308", "Zoë", "Åsa", "Ω", "Z", "alpha"]
  const tasks = names.map((writer, index) => ({ ...rows[0], index, words: 1, writer }))
  assert.deepEqual(
    matches(tasks, date, "all", "", "writer").map((r) => r.writer),
    ["alpha", "Z", "zoe\u0308", "Zoë", "Åsa", "Ω", "李", "\ue000", "📝"],
  )
  assert.deepEqual(
    workload(tasks, date).team.map((m) => m.key),
    ["zoë", "alpha", "z", "åsa", "ω", "李", "\ue000", "📝"],
  )
})
