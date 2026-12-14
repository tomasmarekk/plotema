import assert from "node:assert/strict"
import test from "node:test"
import { groupIndex, outlineTree } from "../src/outline.ts"
import { moveEndpoint, readingBlocks, readingCopy, readingOrder, readingScope } from "../src/reading.ts"

const block = (id, kind, speaker, text) => ({ id, kind, speaker, text })
const scene = (id, line) => ({
  id,
  title: id,
  heading: "INT. " + id,
  section: "internal section",
  notes: "internal notes",
  synopsis: "internal synopsis",
  status: "final",
  blocks: [line],
  choices: [{ id: "option-" + id, label: "internal choice", target: "a", condition: "", effect: "" }],
})
const project = {
  id: "test",
  title: "Daylight",
  revision: 5,
  updatedAt: 123,
  characters: [
    { id: "l", name: "Lee", description: "internal description", color: "#000000" },
    { id: "p", name: "Pat", description: "", color: "#000000" },
  ],
  scenes: [
    scene("a", {
      ...block("a1", "dialogue", "l", "Hello."),
      meta: { direction: "internal direction", listener: "p" },
    }),
    scene("b", block("b1", "dialogue", "p", "Not on this path.")),
    scene("c", block("c1", "action", "", "The door opens.")),
  ],
}

test("the outline follows project order and a path keeps each visit, including repeats", () => {
  assert.deepEqual(
    readingOrder(project).map((s) => s.id),
    ["a", "b", "c"],
  )
  assert.deepEqual(
    readingOrder(project, ["c", "a", "c"]).map((s) => s.id),
    ["c", "a", "c"],
  )
})

test("a missing or empty playback path never falls through to the entire screenplay", () => {
  assert.deepEqual(readingOrder(project, []), [])
  assert.deepEqual(readingOrder(project, ["a", "missing", "b"]), [])
})

const group = (id, children) => ({
  type: "group",
  id,
  title: "internal " + id,
  kind: "chapter",
  summary: "internal summary",
  children,
})
const [a, b, c] = project.scenes.map(({ id }) => ({ type: "scene", id }))
const manuscript = {
  ...project,
  startSceneId: "a",
  outline: [a, group("part", [b, group("chapter", [c])]), group("future", [])],
}
const groups = groupIndex(outlineTree(manuscript))
const part = { kind: "group", id: "part" }

test("nested groups use original ordinals and include all descendants without private outline data", () => {
  const whole = readingScope(manuscript, groups, { kind: "all" })
  assert.deepEqual(whole, { order: project.scenes, start: 0, valid: true })
  const section = readingScope(manuscript, groups, part)
  assert.deepEqual(section, { order: project.scenes.slice(1), start: 1, valid: true })
  const chapter = readingScope(manuscript, groups, { kind: "group", id: "chapter" })
  assert.deepEqual(chapter, { order: project.scenes.slice(2), start: 2, valid: true })
  const exported = readingCopy(manuscript, chapter.order)
  assert.equal(exported.scenes[0].title, "c")
  assert.doesNotMatch(JSON.stringify(exported), /startSceneId|outline|internal|Hello|Not on this path/)
})

test("empty, removed and invalid groups never expand to a different script", () => {
  const empty = readingScope(manuscript, groups, { kind: "group", id: "future" })
  assert.deepEqual(empty, { order: [], start: 3, valid: true })
  const deleted = readingScope(manuscript, [], part)
  assert.deepEqual(deleted, { order: [], start: 0, valid: false })
  assert.deepEqual(readingScope({ ...project, scenes: project.scenes.slice(1) }, groups, part), deleted)
})

test("legacy sections with the same title remain individually selectable", () => {
  const source = {
    ...project,
    scenes: [project.scenes[0], { ...project.scenes[1], section: "" }, project.scenes[2]],
  }
  const legacy = groupIndex(outlineTree(source))
  assert.equal(legacy.length, 2)
  const section = readingScope(source, legacy, { kind: "group", id: legacy[1].group.id })
  assert.deepEqual(section, { order: [project.scenes[2]], start: 2, valid: true })
})

test("custom endpoints follow IDs inclusively and fail closed after deletion or reversal", () => {
  const selected = { kind: "range", from: "b", to: "c" }
  assert.deepEqual(readingScope(project, [], selected), {
    order: project.scenes.slice(1),
    start: 1,
    valid: true,
  })
  const [first, middle, last] = project.scenes
  const reordered = (scenes) => readingScope({ ...project, scenes }, [], selected)
  assert.deepEqual(reordered([middle, first, last]), { order: [middle, first, last], start: 0, valid: true })
  for (const scenes of [
    [first, last],
    [first, middle],
    [first, last, middle],
  ]) {
    assert.deepEqual(reordered(scenes), { order: [], start: 0, valid: false })
  }
})

test("crossing the opposite endpoint selects one scene at the new position", () => {
  const single = { kind: "range", from: "b", to: "b" }
  for (const [end, id, index] of [
    ["from", "c", 2],
    ["to", "a", 0],
  ]) {
    const updated = moveEndpoint(project.scenes, single, end, id)
    assert.deepEqual(updated, { kind: "range", from: id, to: id })
    assert.deepEqual(readingScope(project, [], updated), {
      order: [project.scenes[index]],
      start: index,
      valid: true,
    })
  }
})

test("playback takes precedence over any group or range and restarts numbering at one", () => {
  for (const selection of [part, { kind: "range", from: "a", to: "b" }]) {
    const trace = readingScope(manuscript, groups, selection, ["c", "a", "c"])
    assert.deepEqual(
      trace.order.map((s) => s.id),
      ["c", "a", "c"],
    )
    assert.equal(trace.start, 0)
    for (const trail of [[], ["a", "missing"]]) {
      assert.deepEqual(readingScope(manuscript, groups, selection, trail), {
        order: [],
        start: 0,
        valid: false,
      })
    }
  }
})

test("linear exports have fresh unique structural IDs without mutating source documents", () => {
  const source = structuredClone(project)
  const copy = readingCopy(source, readingOrder(source, ["c", "a", "c", "a"]))
  assert.equal(new Set(copy.scenes.map((s) => s.id)).size, 4)
  assert.equal(new Set(copy.scenes.flatMap((s) => s.blocks.map((b) => b.id))).size, 4)
  assert.deepEqual(
    copy.scenes.map((s) => s.title),
    ["c", "a", "c", "a"],
  )
  assert.deepEqual(
    copy.scenes.map((s) => s.blocks[0].text),
    ["The door opens.", "Hello.", "The door opens.", "Hello."],
  )
  assert.equal(copy.title, project.title)
  copy.scenes[0].blocks[0].text = "Changed copy."
  assert.equal(copy.scenes[2].blocks[0].text, "The door opens.")
  assert.deepEqual(source, project)
})

test("the Rust export request contains no alternate branch, private metadata or unused cast", () => {
  const copy = readingCopy(project, readingOrder(project, ["a", "c"]))
  assert.deepEqual(
    copy.characters.map((c) => c.name),
    ["Lee"],
  )
  assert.equal(copy.scenes[0].blocks[0].speaker, copy.characters[0].id)
  assert.ok(copy.scenes.every((s) => !s.choices.length && !s.notes && !s.synopsis))
  assert.doesNotMatch(JSON.stringify(copy), /internal|Not on this path|Pat|listener/)
})

test("a cue spans a direction and subsequent lines until a new speaker or action", () => {
  const rows = readingBlocks([
    block("1", "parenthetical", "", "under her breath"),
    block("2", "dialogue", "l", "Hi."),
    block("3", "parenthetical", "l", "(laughs)"),
    block("4", "dialogue", "l", "Again?"),
    block("5", "dialogue", "p", "Yes."),
    block("6", "action", "", "A pause."),
    block("7", "dialogue", "p", "Again."),
  ])
  assert.deepEqual(
    rows.map((r) => r.cue),
    ["l", undefined, undefined, undefined, "p", undefined, "p"],
  )
  assert.deepEqual(
    rows.map((r) => r.continued),
    [false, true, true, true, false, false, false],
  )
  assert.equal(rows[0].body, "(under her breath)")
  assert.equal(rows[2].body, "(laughs)")
})
