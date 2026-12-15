import assert from "node:assert/strict"
import test from "node:test"
import {
  compareSides,
  invalidSideField,
  matchingScenes,
  openPassage,
  resolveExcerpt,
  sideExcerpt,
  sideScenes,
  sideSummary,
  sizeOf,
  trimExcerpt,
  validLabels,
} from "../src/sidesModel.ts"

const action = (id, text) => ({ id, kind: "action", speaker: "", text })
const dialogue = (id, speaker, text) => ({ id, kind: "dialogue", speaker, text })
const hall = {
  id: "hall",
  title: "Reunion",
  heading: "INT. STATION - DAY",
  productionNumber: "007A",
  blocks: [
    action("bell", "The last bell rings."),
    dialogue("question", "jay", "Is this yours?"),
    { id: "quiet", kind: "parenthetical", speaker: "", text: "(quietly)" },
    dialogue("answer", "lee", "It was."),
    dialogue("reply", "jay", "Keep it."),
    action("space", "  "),
    dialogue("end", "lee", "Thank you."),
  ],
}
const curb = {
  id: "curb",
  title: "Departures",
  section: "Closing scene",
  blocks: [action("curb-light", "A taxi pulls away.")],
  castIds: ["lee"],
}
const project = {
  revision: 1,
  characters: [
    { id: "lee", name: "Lee" },
    { id: "jay", name: "Jay" },
    { id: "val", name: "Val" },
  ],
  scenes: [hall, curb],
}
const index = sideScenes(project, "lee")
const exchange = sideExcerpt(hall, 1, 4, "Both are within earshot.")
const plan = {
  characterId: "lee",
  title: "Departures",
  role: "Traveler",
  recipient: "",
  paper: "a4",
  highlight: true,
  includeHeadings: false,
  revealCast: false,
  excerpts: [exchange, sideExcerpt(curb)],
}
const summary = (...excerpts) => sideSummary(index, { ...plan, excerpts })
const compare = (current, patch = {}) => compareSides(project, current, { ...plan, ...patch })
const changed = (current, patch) => compare(current, patch).map((c) => c.changed)

test("scene filters distinguish speeches, listener, cast and in-frame credits while keeping script numbers", () => {
  const entries = sideScenes(
    {
      scenes: [
        hall,
        { id: "omitted", omitted: true, blocks: [dialogue("removed", "lee", "Gone.")] },
        { id: "blank", blocks: [dialogue("empty", "lee", " ")] },
        curb,
        { id: "listen", blocks: [{ ...dialogue("wait", "jay", "Wait."), meta: { listener: "lee" } }] },
        { id: "frame", blocks: [action("sun", "Sunrise.")], shots: [{ castIds: ["lee"] }] },
        { id: "other", blocks: [action("light", "Lights out."), dialogue("silent", "lee", " ")] },
      ],
    },
    "lee",
  )
  const find = (scope, text = "") => matchingScenes(entries, text, scope).map((entry) => entry.scene.id)
  assert.deepEqual(find("all"), ["hall", "curb", "listen", "frame", "other"])
  assert.deepEqual(find("cpTitle"), ["hall", "curb", "listen", "frame"])
  assert.deepEqual(find("cpSpeaker"), ["hall"])
  assert.equal(entries.get("hall").speaking, 2)
  assert.equal(entries.get("curb").number, "04")
  for (const q of [" #007a ", "REUNION", "station", "Keep IT"]) assert.deepEqual(find("cpTitle", q), ["hall"])
  assert.deepEqual(find("all", "CLOSING"), ["curb"])
  assert.deepEqual(find("cpSpeaker", "closing"), [])
})

test("inclusive boundaries allow a later excerpt first, adjacent ranges and silent reactions", () => {
  const last = sideExcerpt(hall, 5, 6)
  const silent = sideExcerpt(curb)
  const first = sideExcerpt(hall, 0, 0)
  const result = summary(last, silent, first, exchange)
  assert.equal(result.valid, true)
  assert.equal(result.paragraphs, 8)
  assert.equal(result.lines, 2)
  assert.deepEqual(
    result.ranges.map((r) => [r.source.scene.id, r.first, r.last, r.spoken]),
    [
      ["hall", 5, 6, 1],
      ["curb", 0, 0, 0],
      ["hall", 0, 0, 0],
      ["hall", 1, 4, 1],
    ],
  )
  for (const duplicate of [exchange, sideExcerpt(hall, 4, 6), sideExcerpt(hall, 2, 2), sideExcerpt(hall)]) {
    const conflicting = summary(duplicate, silent, exchange)
    assert.equal(conflicting.valid, false)
    assert.deepEqual(conflicting.overlaps, new Set([0, 2]))
  }
})

test("trimming retains direction and collapses a crossed boundary onto the chosen paragraph", () => {
  const range = resolveExcerpt(index, "lee", exchange)
  for (const [at, edge, start, end] of [
    [2, "first", 2, 4],
    [3, "last", 1, 3],
    [3, "both", 3, 3],
    [6, "first", 6, 6],
    [0, "last", 0, 0],
  ]) {
    assert.deepEqual(
      trimExcerpt(range, at, edge, exchange.direction),
      sideExcerpt(hall, start, end, exchange.direction),
    )
  }
  assert.deepEqual([range.first, range.last], [1, 4])
})

test("additional passages use the first available nonblank gap, ignoring ranges from other scenes", () => {
  const next = (...excerpts) => openPassage(index.get("hall"), summary(...excerpts).ranges)
  const first = sideExcerpt(hall, 0, 0)
  const last = sideExcerpt(hall, 6, 6)
  const missing = { ...exchange, sceneId: "lost" }
  assert.deepEqual(next(sideExcerpt(curb), missing, exchange), first)
  assert.deepEqual(next(last, first), sideExcerpt(hall, 1, 5))
  assert.deepEqual(next(exchange, first), sideExcerpt(hall, 5, 6))
  assert.equal(next(last, first, exchange), undefined)
})

test("edits outside stable boundaries leave excerpts intact while insertions inside need review", () => {
  const current = structuredClone(project)
  const { blocks } = current.scenes[0]
  blocks.unshift(action("outside", "A train arrives."))
  blocks.at(-1).text = "See you soon."
  const [offset] = compare(current)
  assert.equal(offset.changed, false)
  assert.equal(offset.after.first, offset.before.first + 1)
  blocks.splice(3, 0, dialogue("inside", "lee", "Wait."))
  const [inserted, silent] = compare(current)
  assert.equal(inserted.changed, true)
  assert.equal(silent.changed, false)
  assert.equal(inserted.after.spoken, inserted.before.spoken + 1)
  assert.equal(inserted.after.last, inserted.before.last + 2)
})

test("moving an endpoint inside another excerpt marks both for review without changing the saved order", () => {
  const saved = { ...plan, excerpts: [sideExcerpt(hall, 4, 6), sideExcerpt(hall, 0, 3)] }
  assert.equal(sideSummary(index, saved).valid, true)
  const current = structuredClone(project)
  const blocks = current.scenes[0].blocks
  blocks.splice(3, 0, ...blocks.splice(4, 1))
  const review = compareSides(project, current, saved)
  assert.deepEqual(
    review.map((item) => item.changed),
    [true, true],
  )
  const result = sideSummary(sideScenes(current, "lee"), saved)
  assert.equal(result.valid, false)
  assert.deepEqual(result.overlaps, new Set([0, 1]))
  assert.deepEqual(
    result.ranges.map((r) => [r.first, r.last]),
    [
      [3, 6],
      [0, 4],
    ],
  )
  assert.deepEqual(
    saved.excerpts.map((e) => e.firstId),
    ["reply", "bell"],
  )
})

test("reordering scenes changes automatic scene numbers while a production number stays fixed", () => {
  const current = structuredClone(project)
  current.scenes.reverse()
  assert.deepEqual(changed(current), [false, true])
  const [numbered, automatic] = compare(current)
  assert.equal(numbered.after.source.number, "#007A")
  assert.equal(automatic.before.source.number, "02")
  assert.equal(automatic.after.source.number, "01")
})

test("the same words in a different order, under a new ID, or from a new speaker require review", () => {
  const current = structuredClone(project)
  const blocks = current.scenes[0].blocks
  const assertChanged = () => assert.deepEqual(changed(current), [true, false])
  blocks.splice(2, 2, blocks[3], blocks[2])
  assertChanged()
  blocks.splice(2, 2, blocks[3], blocks[2])
  assert.deepEqual(changed(current), [false, false])
  blocks[3].id = "replacement"
  assertChanged()
  blocks[3].id = "answer"
  blocks[1].speaker = "val"
  assertChanged()
  blocks[1].speaker = "jay"
  blocks[3].speaker = "jay"
  assert.equal(compare(current)[0].after.spoken, 0)
  assertChanged()
})

test("a missing, moved or reversed endpoint and an omitted source never fall back to nearby text", () => {
  for (const change of [
    (s) => s.blocks.splice(1, 1),
    (s) => s.blocks.splice(4, 1),
    (s, other) => other.blocks.push(...s.blocks.splice(1, 4)),
    (s) => s.blocks.reverse(),
    (s) => (s.omitted = true),
  ]) {
    const current = structuredClone(project)
    change(...current.scenes)
    const [result] = compare(current)
    assert.ok(result.before)
    assert.equal(result.after, undefined)
    assert.equal(result.changed, true)
    const check = sideSummary(sideScenes(current, "lee"), plan)
    assert.equal(check.valid, false)
    assert.deepEqual(check.missing, new Set([0]))
  }
})

test("private metadata and masked names do not flag excerpts, public headings and reader names do", () => {
  const current = structuredClone(project)
  current.revision++
  current.characters[0].name = "New private name"
  current.characters[0].profile = { actor: "Internal casting" }
  Object.assign(current.scenes[0], { title: "Spoiler", notes: "Internal notes", synopsis: "Future events" })
  current.scenes[0].blocks[3].meta = { direction: "Studio only", listener: "val", notes: "Internal" }
  assert.deepEqual(changed(current, { includeHeadings: true, revealCast: true }), [false, false])
  current.characters[1].name = "New reader name"
  assert.deepEqual(changed(current), [false, false])
  assert.deepEqual(changed(current, { revealCast: true }), [true, false])
  current.scenes[0].heading = "INT. STATION - NIGHT"
  assert.deepEqual(changed(current), [false, false])
  assert.deepEqual(changed(current, { includeHeadings: true }), [true, false])
  current.scenes[0].productionNumber = "007B"
  assert.deepEqual(changed(current), [true, false])
})

test("wording, paragraph type, emphasis, pairings and manual page breaks affect the printed excerpt", () => {
  for (const patch of [
    { text: "Take it." },
    { kind: "parenthetical" },
    { emphasis: [{ start: 0, end: 4, italic: true }] },
    { dualWith: "answer" },
  ]) {
    const current = structuredClone(project)
    Object.assign(current.scenes[0].blocks[4], patch)
    assert.deepEqual(changed(current), [true, false], JSON.stringify(patch))
  }
  const paired = structuredClone(project)
  paired.scenes[0].blocks[4].dualWith = "answer"
  const current = structuredClone(paired)
  current.scenes[0].blocks[4].pageBreakBefore = false
  assert.equal(compareSides(paired, current, plan)[0].changed, false)
  current.scenes[0].blocks[4].pageBreakBefore = true
  assert.equal(compareSides(paired, current, plan)[0].changed, true)
})

test("a blank selection, an empty plan or invalid direction cannot be exported", () => {
  assert.equal(summary().valid, false)
  const empty = summary(sideExcerpt(hall, 5, 5), sideExcerpt(curb))
  assert.equal(empty.valid, false)
  assert.deepEqual(empty.missing, new Set([0]))
  const direction = "🎭".repeat(100)
  assert.equal(summary({ ...exchange, direction }).valid, true)
  for (const invalid of [direction + "!", "First\nSecond", "Line\u2028break", "NUL\0"]) {
    const result = summary(sideExcerpt(curb), { ...exchange, direction: invalid })
    assert.equal(result.valid, false)
    assert.deepEqual(result.notes, new Set([1]))
  }
})

test("public labels enforce UTF-8 bytes and single lines while leaving the recipient optional", () => {
  assert.equal(sizeOf("é東京🎭"), 12)
  assert.equal(validLabels(plan), true)
  for (const [field, bytes] of [
    ["title", 64],
    ["role", 64],
    ["recipient", 96],
  ]) {
    const exact = "🎭".repeat(bytes / 4)
    assert.equal(validLabels({ ...plan, [field]: exact }), true)
    assert.equal(validLabels({ ...plan, [field]: exact + "a" }), false)
    assert.equal(validLabels({ ...plan, [field]: "　 " }), field === "recipient")
  }
  for (const c of ["\r", "\t", "\u007f", "\u0085", "\u2029", "\ud800", "\udc00"]) {
    assert.equal(invalidSideField("A" + c + "B", 64), true)
  }
})

test("excerpt count and combined paragraph caps are inclusive and independent", () => {
  const scene = { id: "long", blocks: Array.from({ length: 20_001 }, (_, i) => action("p" + i, "Rain.")) }
  const source = sideScenes({ scenes: [scene] }, "lee")
  const check = (excerpts) => sideSummary(source, { ...plan, excerpts })
  const excerpts = Array.from({ length: 200 }, (_, i) => sideExcerpt(scene, i, i))
  assert.equal(check(excerpts).valid, true)
  const tooMany = check([...excerpts, sideExcerpt(scene, 200, 200)])
  assert.equal(tooMany.limit, true)
  assert.equal(tooMany.valid, false)
  const first = sideExcerpt(scene, 0, 9_999)
  assert.equal(check([first, sideExcerpt(scene, 10_000, 19_999)]).valid, true)
  const tooLong = check([first, sideExcerpt(scene, 10_000)])
  assert.equal(tooLong.paragraphs, 20_001)
  assert.equal(tooLong.limit, true)
  assert.equal(tooLong.valid, false)
})
