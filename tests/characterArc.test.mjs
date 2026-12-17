import assert from "node:assert/strict"
import test from "node:test"
import {
  arcChanges,
  arcCsv,
  arcIssue,
  arcSequence,
  deleteArc,
  level,
  sceneName,
  updateArc,
} from "../src/characterArc.ts"
import { makeProject, makeScene, removeScene } from "../src/model.ts"
import { removeStoryline } from "../src/storylineBoard.ts"
import { mergeContext } from "../src/mergeContext.ts"
import { projectChanges } from "../src/projectChanges.ts"

const t = (key) => key

function fixture() {
  const character = {
    id: "captain-id",
    name: "Rae Corwin",
    description: "PRIVATE history",
    color: "#808080",
    profile: { actor: "PRIVATE voice actor" },
  }
  const storyline = {
    id: "crossing-id",
    title: "Winter crossing",
    summary: "PRIVATE outline",
    color: "#809070",
    status: "draft",
    beats: [],
  }
  const scenes = [
    { ...makeScene("Departure"), id: "pier", productionNumber: "05A" },
    { ...makeScene("Lost key"), id: "locked", omitted: true },
    { ...makeScene("Sounding the bell"), id: "bell" },
    { ...makeScene("At the bridge"), id: "bridge" },
  ]
  const point = {
    id: "offer-id",
    sceneId: "pier",
    title: "Offer the helm",
    motivation: "The crew must learn.",
    action: "She lets Jin steer.",
    outcome: "The crew takes charge.",
    expected: -2,
    value: 0,
  }
  const pause = { ...point, id: "pause-id", title: "Back away", sceneId: "locked", expected: 0, value: -3 }
  const decision = {
    ...point,
    id: "decision-id",
    title: "Name a successor",
    sceneId: "bridge",
    expected: 0,
    value: 4,
  }
  const draft = {
    ...point,
    id: "draft-id",
    title: "An apology",
    sceneId: undefined,
    expected: undefined,
    value: -1,
  }
  const arc = {
    id: "leadership-id",
    characterId: character.id,
    storylineId: storyline.id,
    title: "Delegation",
    description: "PRIVATE editorial brief",
    initial: -2,
    low: "Micromanages",
    high: "Delegates",
    points: [decision, draft, point, pause],
  }
  const project = {
    ...makeProject("The ferry", "Departure"),
    scenes,
    characters: [character],
    storylines: [storyline],
    characterArcs: [arc],
  }
  return { project, arc, point, pause, decision, draft, scenes, character, storyline }
}

test("script order carries zero through silent scenes and keeps drafts and omitted turns outside", () => {
  const { project, arc, point, decision, draft, pause } = fixture()
  const original = structuredClone(project)
  const trace = arcSequence(project, arc)
  assert.deepEqual(
    trace.rows.map((r) => [r.scene.id, r.index, r.step, r.before, r.after]),
    [
      ["pier", 0, 0, -2, 0],
      ["bell", 2, 1, 0, 0],
      ["bridge", 3, 2, 0, 4],
    ],
  )
  assert.deepEqual(
    trace.rows.map((r) => r.point),
    [point, undefined, decision],
  )
  assert.deepEqual(
    trace.rows.map((r) => r.source),
    [undefined, point, point],
  )
  assert.deepEqual(trace.changes, [0, 2])
  assert.deepEqual(trace.issues, [])
  assert.deepEqual(trace.outside, [draft, pause])
  assert.equal(sceneName(trace.rows[0].scene, 0), "#05A · Departure")
  assert.equal(sceneName(trace.rows.at(-1).scene, 3), "04 · At the bridge")
  assert.deepEqual(project, original)
})

test("script order follows scene moves, including omitted scenes only when requested", () => {
  const {
    project,
    arc,
    draft,
    scenes: [pier, locked, bell, bridge],
  } = fixture()
  const trace = arcSequence(project, arc, undefined, true)
  assert.deepEqual(trace.outside, [draft])
  assert.deepEqual(
    trace.rows.map((r) => r.before),
    [-2, 0, -3, -3],
  )
  assert.deepEqual(trace.issues, [3])
  const moved = arcSequence({ ...project, scenes: [bridge, bell, pier, locked] }, arc)
  assert.deepEqual(
    moved.rows.map((r) => r.scene.id),
    ["bridge", "bell", "pier"],
  )
  assert.deepEqual(moved.issues, [0, 2])
  assert.equal(moved.rows[2].source.id, "decision-id")
})

test("replay includes every visit, applies an absolute exit level, and checks each arrival separately", () => {
  const { project, arc, draft, pause, point, decision } = fixture()
  const route = ["pier", "bridge", "bell", "bridge", "pier", "bridge"]
  const { rows, issues, changes, outside } = arcSequence(project, arc, route)
  assert.deepEqual(
    rows.map((r) => r.scene.id),
    route,
  )
  assert.deepEqual(
    rows.map((r) => r.step),
    [0, 1, 2, 3, 4, 5],
  )
  assert.deepEqual(
    rows.map((r) => r.visit),
    [1, 1, 1, 2, 2, 3],
  )
  assert.deepEqual(
    rows.map((r) => [r.before, r.after]),
    [
      [-2, 0],
      [0, 4],
      [4, 4],
      [4, 4],
      [4, 0],
      [0, 4],
    ],
  )
  assert.deepEqual(
    rows.map((r) => r.source),
    [undefined, point, decision, decision, decision, point],
  )
  assert.deepEqual(changes, [0, 1, 3, 4, 5])
  assert.deepEqual(issues, [3, 4])
  assert.deepEqual(outside, [draft, pause])
})

test("a route uses its actual scenes, including an omitted visit or a prefix with no visits", () => {
  const { project, arc, decision, point, draft, pause } = fixture()
  const trace = arcSequence(project, arc, ["locked", "bell", "bridge"])
  assert.equal(trace.rows[0].point, pause)
  assert.deepEqual(trace.issues, [0, 2])
  assert.deepEqual(trace.outside, [draft, point])
  assert.deepEqual(arcSequence(project, arc, []), { rows: [], changes: [], issues: [], outside: arc.points })
  const unchecked = { ...decision, expected: undefined }
  const open = arcSequence(project, { ...arc, points: [unchecked] }, ["gone", "bridge"])
  assert.equal(open.rows.length, 1)
  assert.equal(open.rows[0].mismatch, false)
  assert.equal(open.rows[0].step, 0)
  assert.deepEqual(arcSequence(project, arc, ["bridge"]).issues, [0])
})

test("only whole levels in the signed scale are valid, including explicit zero expectations", () => {
  const { project, arc, point } = fixture()
  assert.deepEqual([-5, 0, 5].map(level), ["-5", "0", "+5"])
  for (const n of [-5, 0, 5]) {
    assert.equal(arcIssue(project, { ...arc, initial: n }), undefined)
    assert.equal(arcIssue(project, arc, { ...point, value: n, expected: n }), undefined)
  }
  for (const n of [-6, 6, 2.1, NaN, Infinity, "0", null]) {
    assert.equal(arcIssue(project, { ...arc, initial: n }), "caValidation")
    assert.equal(arcIssue(project, arc, { ...point, value: n }), "caValidation")
    assert.equal(arcIssue(project, arc, { ...point, expected: n }), "caValidation")
  }
})

test("arc and turn labels use UTF-8 byte limits with single-line, nonblank titles", () => {
  const { project, arc, point } = fixture()
  for (const title of ["航".repeat(170) + "é", "🌊".repeat(128)]) {
    assert.equal(arcIssue(project, { ...arc, title }), undefined)
    assert.equal(arcIssue(project, arc, { ...point, title }), undefined)
  }
  for (const title of [
    "",
    "\uFEFF \t",
    " \u00a0",
    "two\tparts",
    "visible\nbreak",
    "x\u2028y",
    "x\u2029y",
    "lone\ud800",
    "🌊".repeat(128) + "a",
  ]) {
    assert.equal(arcIssue(project, { ...arc, title }), "caValidation")
    assert.equal(arcIssue(project, arc, { ...point, title }), "caValidation")
  }
  for (const field of ["low", "high"]) {
    assert.equal(arcIssue(project, { ...arc, [field]: "é".repeat(64) }), undefined)
    assert.equal(arcIssue(project, { ...arc, [field]: "é".repeat(64) + "a" }), "caValidation")
    assert.equal(arcIssue(project, { ...arc, [field]: "a\rb" }), "caValidation")
  }
})

test("descriptions and writer prompts allow line breaks and enforce their individual byte budgets", () => {
  const { project, arc, point } = fixture()
  const notes = "航海\r\n\t" + "a".repeat(16384 - 9)
  assert.equal(arcIssue(project, { ...arc, description: notes }), undefined)
  assert.equal(arcIssue(project, { ...arc, description: notes + "!" }), "caValidation")
  for (const field of ["motivation", "action", "outcome"]) {
    const prose = "航海\r\n\t" + "a".repeat(4096 - 9)
    assert.equal(arcIssue(project, arc, { ...point, [field]: prose }), undefined)
    for (const text of [prose + "!", "line\u0000", "line\u0085", "\udc00"])
      assert.equal(arcIssue(project, arc, { ...point, [field]: text }), "caValidation")
  }
})

test("rejects stale targets and competing placements but allows multiple drafts or another arc in the same scene", () => {
  const { project, arc, point, draft } = fixture()
  assert.equal(arcIssue(project, { ...arc, characterId: "lost" }), "conflict")
  assert.equal(arcIssue(project, { ...arc, storylineId: "lost" }), "conflict")
  assert.equal(arcIssue(project, { ...arc, storylineId: undefined }), undefined)
  assert.equal(arcIssue(project, arc, { ...point, sceneId: "lost" }), "conflict")
  assert.equal(arcIssue(project, arc, { ...point, title: "A revised turn" }), undefined)
  assert.equal(arcIssue(project, arc, { ...draft, sceneId: point.sceneId }), "caConflict")
  for (const sceneId of [undefined, ""])
    assert.equal(arcIssue(project, arc, { ...draft, id: "another", sceneId }), undefined)
  assert.equal(arcIssue(project, { ...arc, id: "second", points: [] }, point), undefined)
})

test("capacity guards allow edits at the arc, per-arc point and project-wide limits", () => {
  const { project, arc, draft } = fixture()
  const arcs = Array.from({ length: 2000 }, (_, i) => ({ ...arc, id: "track-" + i, points: [] }))
  const full = { ...project, characterArcs: arcs }
  assert.equal(arcIssue(full, arc), "caFull")
  assert.equal(arcIssue(full, { ...arcs[25], title: "Changed" }), undefined)
  const points = Array.from({ length: 10000 }, (_, i) => ({ ...draft, id: "turn-" + i }))
  const rows = arcs.slice(0, 5).map((a) => ({ ...a, points }))
  const single = { ...project, characterArcs: [rows[0]] }
  assert.equal(arcIssue(single, rows[0], draft), "caFull")
  assert.equal(arcIssue(single, rows[0], { ...points[0], value: 5 }), undefined)
  const empty = arcs[5]
  const all = { ...project, characterArcs: [...rows, empty] }
  assert.equal(arcIssue(all, empty, draft), "caFull")
  assert.equal(arcIssue(all, rows[4], { ...points.at(-1), value: 5 }), undefined)
  const room = deleteArc(all, rows[4], points.at(-1))
  assert.equal(arcIssue(room, empty, draft), undefined)
})

test("editing one arc preserves sibling points with identical local IDs and deleting the last arc clears the collection", () => {
  const { project, arc, point } = fixture()
  const before = structuredClone(project)
  const other = {
    ...arc,
    id: "confidence-id",
    title: "Confidence",
    points: [{ ...point, title: "Accept responsibility" }],
  }
  const two = updateArc(project, other)
  const changed = updateArc(two, arc, { ...point, value: 3 })
  assert.equal(changed.characterArcs[0].points.find((p) => p.id === point.id).value, 3)
  assert.deepEqual(changed.characterArcs[1], other)
  const extra = { ...point, id: "bell-id", sceneId: "bell", value: 1 }
  const added = updateArc(changed, changed.characterArcs[0], extra)
  assert.equal(added.characterArcs[0].points.length, arc.points.length + 1)
  const removed = deleteArc(added, added.characterArcs[0], extra)
  assert.deepEqual(removed, changed)
  const last = deleteArc(removed, removed.characterArcs[0])
  assert.deepEqual(last.characterArcs, [other])
  assert.equal(deleteArc(last, other).characterArcs, undefined)
  assert.deepEqual(project, before)
})

test("deleting a scene or storyline detaches its links while preserving authored turns and scores", () => {
  const { project, arc, point, storyline } = fixture()
  const cut = removeScene(project, point.sceneId)
  const edited = cut.characterArcs[0]
  const unplaced = edited.points.find((p) => p.id === point.id)
  assert.deepEqual(unplaced, { ...point, sceneId: undefined })
  const trace = arcSequence(cut, edited)
  assert.ok(trace.outside.includes(unplaced))
  assert.deepEqual(trace.issues, [1])
  const unlinked = removeStoryline(cut, storyline.id)
  assert.deepEqual(unlinked.characterArcs, [{ ...edited, storylineId: undefined }])
  assert.equal(arcIssue(unlinked, unlinked.characterArcs[0]), undefined)
  assert.equal(arc.storylineId, storyline.id)
  assert.equal(point.sceneId, "pier")
})

test("arc exports preserve visit order, identifiers, signed numeric values, and the distinction between unvisited and unplaced", () => {
  const { project, arc } = fixture()
  const trace = arcSequence(project, arc, ["pier", "bell", "bridge", "bridge"])
  const csv = arcCsv(project, arc, trace, "Night run", t)
  assert.ok(csv.startsWith('\ufeff"Arc ID",'))
  assert.ok(csv.endsWith("\r\n"))
  const [header, first, second, third, fourth, draft, skipped, end] = csv.split("\r\n")
  assert.equal(end, "")
  assert.match(header, /"caArrival","caExpected","caAfter","caMismatch"/)
  assert.ok(header.endsWith('"Storyline ID","caPurpose"'))
  assert.ok(first.endsWith('"crossing-id","PRIVATE editorial brief"'))
  assert.ok(second.endsWith('"crossing-id",""'))
  assert.ok(
    first.includes(
      '"leadership-id","Delegation","captain-id","Rae Corwin","Winter crossing","Night run","Micromanages","Delegates",-2,1,"pier","#05A · Departure","offer-id","Offer the helm",-2,-2,0,""',
    ),
  )
  assert.ok(second.includes(',2,"bell","03 · Sounding the bell","","",0,"",0,""'))
  assert.ok(third.includes(',3,"bridge","04 · At the bridge","decision-id","Name a successor",0,0,4,""'))
  assert.ok(
    fourth.includes(',4,"bridge","04 · At the bridge","decision-id","Name a successor",4,0,4,"caMismatch"'),
  )
  assert.ok(draft.includes('"caOff","","relUnplaced","draft-id","An apology","","",-1'))
  assert.ok(skipped.includes('"caOff","locked","02 · Lost key","pause-id","Back away","",0,-3'))
  assert.doesNotMatch(csv.replace(arc.description, ""), /PRIVATE/)
})

test("an arc without points or visits exports a metadata row without inventing a scene or turn", () => {
  const { project, arc } = fixture()
  const blank = { ...arc, points: [] }
  const [header, metadata, end] = arcCsv(project, blank, arcSequence(project, blank, []), "Empty", t).split(
    "\r\n",
  )
  assert.equal(end, "")
  const cells = metadata.split(",")
  assert.equal(cells.length, header.split(",").length)
  assert.equal(cells[0], '"leadership-id"')
  assert.equal(cells[8], "-2")
  assert.deepEqual(cells.slice(9, -2), Array(12).fill('""'))
  assert.deepEqual(cells.slice(-2), ['"crossing-id"', '"PRIVATE editorial brief"'])
})

test("CSV counts encoded bytes across repeated visits before joining an oversized report", () => {
  const { project, arc, point } = fixture()
  const text = "海".repeat(1365)
  const repeated = { ...point, motivation: text, action: text, outcome: text }
  const route = Array(2800).fill(point.sceneId)
  const expanded = { ...arc, points: [repeated] }
  assert.equal(arcIssue(project, expanded, repeated), undefined)
  // Under 12 million code units, but over 32 MiB of UTF-8 before CSV escaping.
  assert.throws(() => arcCsv(project, expanded, arcSequence(project, expanded, route), "Loop", t), {
    code: "cpLimit",
  })
})

test("CSV escapes formulas, quotes and multiline prompts without adding private profile or dialogue data", () => {
  const { project, arc, point, character, storyline } = fixture()
  const source = {
    ...project,
    characters: [{ ...character, name: "=2+2" }],
    storylines: [{ ...storyline, id: "-story", title: "  @SUM(A1)" }],
  }
  source.scenes[0].blocks[0].text = "PRIVATE line"
  const edited = {
    ...arc,
    id: "-arc",
    storylineId: "-story",
    description: "=SUM(1,2)",
    title: 'Trust, "again"',
    low: "+3",
    high: "\u200B＝3",
    points: [
      { ...point, id: "-point", motivation: "\tcmd", action: 'He says "go",\r\nand waits.', outcome: "-2+2" },
    ],
  }
  const csv = arcCsv(source, edited, arcSequence(source, edited, ["pier"]), "@trial", t)
  for (const raw of ["-arc", "=2+2", "  @SUM(A1)", "@trial", "+3", "\u200B＝3", "-point", "\tcmd", "-2+2"])
    assert.ok(csv.includes("\"'" + raw + '"'), raw)
  assert.ok(csv.includes('"Trust, ""again"""'))
  assert.ok(csv.includes('"He says ""go"",\r\nand waits."'))
  assert.ok(csv.endsWith('"\'-story","\'=SUM(1,2)"\r\n'))
  assert.doesNotMatch(csv, /PRIVATE/)
})

test("history describes a changed point once, including zero and signed levels, without leaking the writer's prompts", () => {
  const { project, arc, point, draft } = fixture()
  const empty = { ...project, characterArcs: undefined }
  assert.deepEqual(arcChanges(project, structuredClone(project), t), [])
  assert.deepEqual(
    arcChanges(empty, project, t).map((row) => row.key),
    ["added"],
  )
  const deleted = arcChanges(project, { ...empty, characters: [] }, t)
  assert.equal(deleted[0].key, "removed")
  assert.match(deleted[0].name, /Rae Corwin.*Delegation/)
  const edited = updateArc(project, arc, { ...point, value: 3, action: "PRIVATE action" })
  const rows = projectChanges(project, edited, t)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].key, "edited")
  assert.match(rows[0].name, /Rae Corwin.*Delegation.*Offer the helm.*0 → \+3/)
  assert.doesNotMatch(rows[0].name, /PRIVATE/)
  for (const patch of [
    { expected: 0 },
    { expected: undefined },
    { sceneId: "bell" },
    { motivation: "PRIVATE" },
    { outcome: "PRIVATE" },
  ]) {
    const notes = arcChanges(project, updateArc(project, arc, { ...point, ...patch }), t)
    assert.equal(notes.length, 1)
    assert.equal(notes[0].key, "edited")
    assert.match(notes[0].name, /Offer the helm/)
    assert.doesNotMatch(notes[0].name, /PRIVATE/)
  }
  const less = deleteArc(project, arc, draft)
  assert.deepEqual(
    arcChanges(project, less, t).map((r) => r.key),
    ["removed"],
  )
  assert.deepEqual(
    arcChanges(less, project, t).map((r) => r.key),
    ["added"],
  )
  assert.deepEqual(
    arcChanges(project, updateArc(project, { ...arc, low: "Withdraws" }), t).map((r) => r.key),
    ["edited"],
  )
})

test("merge details resolve arc, character, storyline, turn and scene labels with their local IDs", () => {
  const { project, arc, point } = fixture()
  const other = {
    ...arc,
    id: "second-arc",
    title: "Confidence",
    points: [{ ...point, title: "A different turn" }],
  }
  const base = updateArc(project, other)
  const local = updateArc(base, arc, { ...point, value: -3 })
  const latest = updateArc(base, arc, { ...point, value: 3 })
  const present = mergeContext(base, local, latest, t)
  const show = (tail, original, mine = original, theirs = original) =>
    present({
      id: "x",
      kind: "value",
      path: ["characterArcs", arc.id, ...tail],
      base: original,
      local: mine,
      latest: theirs,
      editable: false,
    })
  const scores = show(["points", point.id, "value"], 0, -3, 3)
  assert.equal(scores.field, "caEnd")
  assert.deepEqual([scores.base, scores.local, scores.latest], ["0", "-3", "3"])
  assert.match(scores.title, /Rae Corwin.*Delegation/)
  assert.match(scores.subtitle, /Offer the helm/)
  assert.equal(show(["storylineId"], arc.storylineId).base, "Winter crossing")
  for (const [field, key] of [
    ["initial", "caStart"],
    ["low", "caLow"],
    ["high", "caHigh"],
  ])
    assert.equal(show([field], arc[field]).field, key)
  for (const [field, key] of [
    ["expected", "caExpected"],
    ["motivation", "caWhy"],
    ["action", "caDoes"],
    ["outcome", "caResult"],
  ])
    assert.equal(show(["points", point.id, field], point[field]).field, key)
  const summary = show(["points", point.id], point, null, point)
  assert.match(summary.base, /#05A.*Departure/)
  assert.match(summary.base, /caExpected.*-2/)
  assert.match(summary.base, /caEnd.*0/)
  assert.equal(summary.local, "")
  assert.doesNotMatch(summary.title + summary.subtitle + summary.base, /A different turn|-id/)
})

test("competing orders, scene placements and deletion conflicts identify the turns involved", () => {
  const { project, arc, point, draft, scenes } = fixture()
  const local = updateArc(project, arc, { ...point, sceneId: "bell" })
  const latest = updateArc(project, arc, { ...draft, sceneId: "bell" })
  const present = mergeContext(project, local, latest, t)
  const describe = (end, base, mine, theirs) =>
    present({
      id: "order",
      kind: end === "$order" ? "order" : "dependency",
      path: ["characterArcs", arc.id, "points", end],
      base,
      local: mine,
      latest: theirs,
      editable: false,
    })
  const base = [{ id: point.id, sceneId: point.sceneId }, { id: draft.id }]
  const placements = describe(
    "$placement",
    base,
    [{ id: point.id, sceneId: "bell" }, base[1]],
    [base[0], { id: draft.id, sceneId: "bell" }],
  )
  assert.match(placements.base, /Offer the helm.*Departure.*An apology.*relUnplaced/s)
  assert.match(placements.local, /Offer the helm.*Sounding the bell.*An apology.*relUnplaced/s)
  assert.match(placements.latest, /Offer the helm.*Departure.*An apology.*Sounding the bell/s)
  const order = describe("$order", [point.id, draft.id], [draft.id, point.id], [point.id, draft.id])
  assert.match(order.local, /An apology.*Offer the helm/s)
  assert.doesNotMatch(order.local + placements.latest, /-id/)
  const refs = present({
    id: "refs",
    kind: "dependency",
    path: ["scenes", "pier", "$references"],
    base: scenes[0],
    local: null,
    latest: scenes[0],
    editable: false,
  })
  assert.match(refs.latest, /Delegation.*Offer the helm/)
})

test("a character sheet uses project-wide limits while still allowing edits at capacity", () => {
  const { project, arc, point } = fixture()
  const sheet = { ...project, arcCount: 2000, pointCount: 50000 }
  assert.equal(arcIssue(sheet, arc), undefined)
  assert.equal(arcIssue(sheet, arc, point), undefined)
  assert.equal(arcIssue(sheet, { ...arc, id: "new" }), "caFull")
  assert.equal(arcIssue(sheet, arc, { ...point, id: "new", sceneId: "bell" }), "caFull")
})
