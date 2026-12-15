import assert from "node:assert/strict"
import test from "node:test"
import {
  assignCue,
  byteLength,
  characterOptions,
  correctionEmphasis,
  destination,
  detectFormat,
  explicitCast,
  findInsertion,
  fromFile,
  insertion,
  place,
  prepare,
  replaceCorrection,
  sourceLimit,
} from "../src/pasteModel.ts"

const source = {
  sceneId: "stairs",
  blockId: "landing",
  position: "after",
  format: "plain",
  text: "Pilot: I can hear it.\nJune: Don't move.",
}
const pilot = { mode: "existing", characterId: "pilot-9" }
const june = { mode: "new", name: "June" }
const cue = (cue, selected) => ({
  cue,
  name: cue === 0 ? "Pilot" : "June",
  count: 1,
  candidates: [],
  selected,
})
const preview = (cast, changes = {}) => ({
  head: 7,
  mode: "blocks",
  scenes: [],
  cast,
  issues: [],
  affectedIds: [],
  canApply: true,
  ...changes,
})

test("repeated corrections remap from the incoming formatted paragraph without sending spans back", () => {
  const line = { kind: "action", text: "🌊 Signal now", emphasis: [{ start: 3, end: 9, italic: true }] }
  const first = prepare(preview([], { scenes: [{ blocks: [line] }] }), { ...source, format: "fountain" })
  const edit = { scene: 0, block: 0, kind: "action", text: "Now." }
  const next = prepare(
    preview([], { scenes: [{ blocks: [{ kind: "action", text: edit.text }] }] }),
    { ...first.request, edits: [edit] },
    first,
  )
  const original = next.original[0].blocks[0]
  assert.equal(original, line)
  assert.equal(correctionEmphasis(original, edit.text), undefined)
  assert.deepEqual(correctionEmphasis(original, "Signal now"), [{ start: 0, end: 6, italic: true }])
  assert.deepEqual(correctionEmphasis(original, line.text), line.emphasis)
  assert.deepEqual(insertion(next, 7).edits, [edit])
  assert.equal("original" in insertion(next, 7), false)
  const other = prepare(preview([], { scenes: [] }), { ...next.request, format: "plain" }, next)
  assert.deepEqual(other.original, [])
})

test("file hints preserve explicit formats and leave text files open to detection", () => {
  assert.equal(fromFile("Station.04.FdX"), "fdx")
  assert.equal(fromFile("draft.FOUNTAIN"), "fountain")
  assert.equal(fromFile("chapter.fountain.txt"), "auto")
  assert.equal(fromFile("notes"), "auto")
  assert.equal(detectFormat('\uFEFF  <?xml version="1.0"?>\r\n<FinalDraft>'), "fdx")
  assert.equal(detectFormat('   <FinalDraft DocumentType="Script">'), "fdx")
  assert.equal(detectFormat("<FinalDrafting>"), "plain")
})

test("Fountain cues include mixed-case extensions, forced uncased names and explicit action", () => {
  const examples = [
    "MÁRA (on the radio)\r\n(quietly)\r\nAre you there?",
    "Footsteps.\r\rЗОЯ\rOpen the door.",
    "@小林\nWait.",
    "@McBride\nThe gate is open.",
    "!SIGNAL\nThe light blinks.",
    ".THE CLOCK\n\nIt stops.",
    "Title: The staircase\n\nFootsteps.",
    "[[A private note]]\n\nFootsteps.",
    ">DISSOLVE",
  ]
  for (const text of examples) assert.equal(detectFormat(text), "fountain", text)
})

test("isolated headings and transitions suggest Fountain even without any character cues", () => {
  for (const text of [
    "INT. STATION - DAY #01A#\n\nA light blinks.",
    "A light blinks.\r\n\r\next. field - night #A-2#\r\n\r\nSilence.",
    "A light blinks.\n\nCUT TO:\n\nAn empty platform.",
  ]) {
    assert.equal(detectFormat(text), "fountain", text)
  }
})

test("plain text recommendations protect transcripts, numbers and uppercase action without dialogue", () => {
  for (const text of [
    "PILOT: Stand by: I see it.\nJUNE: Wait.",
    "INT. STATION - DAY\nJune Vale: Look!",
    "INT. STATION - DAY #01A#\n\nJune Vale: Look!\nPilot: Wait.",
    "EXT. FIELD - NIGHT\n\nPILOT：WAIT\nJUNE：OK",
    "An old sign.\nALARM\nIt still works.",
    "ALARM\n\nThe light blinks.",
    "23\nSomeone has crossed it out.",
    "...a long silence.",
    "A silent room.",
    "",
  ]) {
    assert.equal(detectFormat(text), "plain", text)
  }
})

test("UTF-8 byte counts work at both the excerpt and corrected paragraph boundaries", () => {
  assert.equal(sourceLimit, 1024 * 1024)
  const text = "🎬".repeat(262144)
  assert.equal(byteLength(text), sourceLimit)
  assert.equal(byteLength(text + "é"), sourceLimit + 2)
  assert.equal(byteLength("光".repeat(21845) + "!"), 65536)
  assert.equal(byteLength("e\u0301"), 3)
})

test("only paragraph-relative placements carry a block ID and a missing anchor falls back to append", () => {
  const append = { sceneId: "s", mode: "blocks", position: "append" }
  for (const position of ["before", "after"]) {
    assert.deepEqual(destination("s", "b", position), { ...append, position, blockId: "b" })
    assert.deepEqual(destination("s", "", position), append)
    assert.equal(place({ ...source, position }, preview([])), position)
  }
  assert.deepEqual(destination("s", "b", "append"), append)
  assert.deepEqual(destination("s", "b", "scenes"), { ...append, mode: "scenes" })
  assert.deepEqual(destination("s", "", "scenes"), { ...append, mode: "scenes" })
  assert.equal(place(source, preview([], { mode: "scenes" })), "scenes")
})

test("replacing or reverting a correction affects only the given scene and block", () => {
  const a = { scene: 0, block: 1, kind: "dialogue", cue: 0, text: "Can you hear it?" }
  const b = { ...a, scene: 1 }
  const c = { ...a, block: 0 }
  const first = replaceCorrection(undefined, 0, 1, a)
  const others = [...first, b, c]
  const correction = { scene: 0, block: 1, kind: "action", text: "Silence." }
  const changed = replaceCorrection(others, 0, 1, correction)
  assert.deepEqual(changed, [b, c, correction])
  assert.deepEqual(replaceCorrection(changed, 0, 1), [b, c])
  assert.deepEqual(others, [a, b, c])
})

test("changing a single cue removes the old assignment without affecting a different cue", () => {
  const before = assignCue(assignCue(source, 0, pilot), 4, june)
  const after = assignCue(before, 0, { mode: "none" })
  assert.deepEqual(after.cast, [
    { cue: 4, ...june },
    { cue: 0, mode: "none" },
  ])
  assert.deepEqual(before.cast, [
    { cue: 0, ...pilot },
    { cue: 4, ...june },
  ])
  assert.equal(source.cast, undefined)
})

test("a removed cue is excluded from insertion but keeps its custom name for undo", () => {
  const renamed = { ...june, name: "June Vale" }
  const original = prepare(preview([cue(0, pilot), cue(1, renamed)]), source)
  const change = { scene: 0, block: 1, kind: "action", text: "June stands still." }
  const corrected = prepare(preview([cue(0, pilot)]), {
    ...original.request,
    edits: replaceCorrection([], 0, 1, change),
  })
  assert.deepEqual(
    corrected.request.cast.find((row) => row.cue === 1),
    { cue: 1, ...renamed },
  )
  assert.deepEqual(insertion(corrected, 7), {
    ...source,
    mode: "blocks",
    edits: [change],
    cast: [{ cue: 0, ...pilot }],
  })
  const undo = { ...corrected.request, edits: replaceCorrection(corrected.request.edits, 0, 1) }
  const restored = prepare(preview([cue(0, pilot), cue(1, renamed)]), undo)
  assert.deepEqual(insertion(restored, 7), { ...insertion(original, 7), edits: [] })
  assert.equal(corrected.request.edits.length, 1)
})

test("an unresolved active cue overrides any previously saved selection and blocks insertion", () => {
  const old = assignCue(source, 0, pilot)
  const ambiguous = { ...cue(0, null), candidates: ["pilot-1", "pilot-9"] }
  const next = prepare(preview([ambiguous, cue(1, june)]), old)
  assert.deepEqual(next.request.cast, [{ cue: 1, ...june }])
  assert.equal(insertion(next, 7), undefined)
  assert.equal(insertion(prepare(preview([cue(0, undefined)]), source), 7), undefined)
  const unassigned = prepare(preview([cue(0, { mode: "none" })]), old)
  assert.deepEqual(insertion(unassigned, 7).cast, [{ cue: 0, mode: "none" }])
})

test("only explicit assignment fields are submitted in the order of the active preview", () => {
  assert.deepEqual(
    explicitCast([
      cue(9, { ...june, characterId: "retired" }),
      cue(4, { mode: "none", name: "Old name" }),
      cue(0, { ...pilot, name: "Old name" }),
      cue(1, null),
    ]),
    [
      { cue: 9, ...june },
      { cue: 4, mode: "none" },
      { cue: 0, ...pilot },
    ],
  )
})

test("an accepted preview needs the same head, placement mode and server permission to apply", () => {
  const checked = prepare(preview([], { mode: "scenes" }), { ...source, stripNumbers: true })
  assert.equal(place(checked.request, checked.preview), "scenes")
  assert.equal(insertion(checked, 6), undefined)
  assert.equal(insertion(checked, 8), undefined)
  assert.equal(insertion({ ...checked, request: { ...checked.request, mode: "blocks" } }, 7), undefined)
  assert.equal(insertion(prepare(preview([], { canApply: false }), source), 7), undefined)
  assert.deepEqual(insertion(checked, 7), { ...source, stripNumbers: true, mode: "scenes", cast: [] })
})

test("speaker search retains competing IDs, promotes candidates and respects non-Latin spelling", () => {
  const people = [
    { id: "third", name: "Pilot trainee" },
    { id: "pilot-9", name: "Zoë", profile: { aliases: "Pilot, Captain" } },
    { id: "other", name: "小林", profile: { aliases: "コバヤシ" } },
    { id: "pilot-1", name: "Zoe", profile: { aliases: "Pilot" } },
  ]
  const candidates = ["pilot-1", "pilot-9", "pilot-1", "deleted"]
  const search = (query) => characterOptions(people, candidates, query).map((person) => person.id)
  assert.deepEqual(search("  PILOT "), ["pilot-9", "pilot-1", "third"])
  assert.deepEqual(search("captain"), ["pilot-9"])
  assert.deepEqual(search("Zoe\u0308"), ["pilot-9", "pilot-1"])
  assert.deepEqual(search("PILOT-1"), ["pilot-1"])
  assert.deepEqual(search("コハヤシ"), [])
  assert.deepEqual(search("コバヤシ"), ["other"])
  assert.deepEqual(search("小林"), ["other"])
  assert.deepEqual(search("  "), ["pilot-9", "pilot-1", "third", "other"])
  assert.equal(people[0].id, "third")
})

const scene = (id, ...ids) => ({
  id,
  title: "Repeated title",
  blocks: ids.map((id) => ({ id, text: "Echo" })),
})
const before = { scenes: [scene("other", "x"), scene("s", "a", "b")] }

test("paragraph navigation targets the first new ID in the selected scene despite duplicate text", () => {
  const after = { scenes: [scene("other", "y", "x"), scene("s", "b", "new", "next", "a")] }
  assert.deepEqual(findInsertion(before, after, "s", "blocks"), { sceneId: "s", blockId: "new" })
  assert.deepEqual(findInsertion(before, before, "s", "blocks"), { sceneId: "s", blockId: "" })
  const empty = { scenes: [scene("s")] }
  assert.deepEqual(findInsertion(empty, after, "s", "blocks"), { sceneId: "s", blockId: "b" })
})

test("scene navigation uses the first added scene by ID, even when it has no paragraphs", () => {
  const incoming = (first) => ({ scenes: [...before.scenes, first, scene("next", "other-line")] })
  assert.deepEqual(findInsertion(before, incoming(scene("new", "first")), "s", "scenes"), {
    sceneId: "new",
    blockId: "first",
  })
  assert.deepEqual(findInsertion(before, incoming(scene("empty")), "s", "scenes"), {
    sceneId: "empty",
    blockId: "",
  })
  assert.deepEqual(findInsertion(before, before, "s", "scenes"), { sceneId: "s", blockId: "" })
})
