import test from "node:test"
import assert from "node:assert/strict"
import { draftJournal, resumeScene } from "../src/draftJournal.ts"
import { asCopy, makeProject, makeScene } from "../src/model.ts"

const base = makeProject("Until dawn", "On the river")
base.scenes.push(makeScene("At the harbor"))
base.revision = 8
base.updatedAt = 1234

test("a recovery copy with a maximum-length UTF-8 title keeps a valid name and starts its own history", () => {
  const project = { ...base, title: "水".repeat(341) }
  const copy = asCopy(project, project.title + " – Copy")
  assert.equal(copy.title, project.title)
  assert.notEqual(copy.id, project.id)
  assert.equal(copy.revision, 0)
  assert.equal(copy.updatedAt, 0)
  assert.equal(asCopy(base, base.title + " – Copy").title, "Until dawn – Copy")
})

function edit(notes) {
  return { ...base, scenes: [{ ...base.scenes[0], notes }, base.scenes[1]] }
}

test("the local journal captures only changed scenes and switches to a whole draft for structural edits", async () => {
  const calls = []
  const journal = draftJournal(
    async (r) => calls.push(r),
    () => {},
  )
  const first = edit("New information.")
  journal.capture(base, first)
  await journal.commit()
  journal.capture(base, { ...first, title: "New light" })
  await journal.commit()
  await journal.clear()
  assert.deepEqual(
    calls.map((r) => r.kind),
    ["write", "write", "clear"],
  )
  assert.equal(new Set(calls.map((r) => r.token)).size, 1)
  assert.deepEqual(calls[0].draft, {
    id: base.id,
    title: base.title,
    updatedAt: 1234,
    revision: 8,
    change: { scenes: [first.scenes[0]] },
  })
  assert.deepEqual(calls[1].draft.change, { project: { ...first, title: "New light" } })
})

test("the newest pending edit supersedes intermediate changes on a slow disk", async () => {
  const hold = Promise.withResolvers()
  const calls = []
  const journal = draftJournal(
    async (r) => {
      calls.push(r)
      if (calls.length === 1) await hold.promise
    },
    () => {},
  )
  journal.capture(base, edit("Start"))
  const writing = journal.commit()
  for (let i = 0; i < 50; ++i) journal.capture(base, edit(String(i)))
  journal.commit()
  assert.equal(calls.length, 1)
  hold.resolve()
  await writing
  await journal.clear()
  assert.deepEqual(
    calls.map((r) => r.kind),
    ["write", "write", "clear"],
  )
  assert.equal(calls[1].draft.change.scenes[0].notes, "49")
})

test("retirement waits for an active write and cancels edits already covered by the receipt", async () => {
  const hold = Promise.withResolvers()
  const calls = []
  const journal = draftJournal(
    async (r) => {
      calls.push(r.kind)
      if (r.kind === "write") await hold.promise
    },
    () => {},
  )
  journal.capture(base, edit("Writing"))
  journal.commit()
  journal.capture(base, edit("Covered by receipt"))
  const clearing = journal.clear()
  assert.deepEqual(calls, ["write"])
  hold.resolve()
  await clearing
  assert.deepEqual(calls, ["write", "clear"])
})

test("writing continues on a fixed cadence and reports a failed checkpoint without poisoning later edits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const calls = []
  const warnings = []
  const journal = draftJournal(
    async (r) => {
      calls.push(r)
      if (calls.length === 1) throw Error("limited space")
    },
    (problem) => warnings.push(problem),
  )
  journal.capture(base, edit("a"))
  t.mock.timers.tick(100)
  journal.capture(base, edit("ab"))
  t.mock.timers.tick(50)
  assert.equal(calls[0].draft.change.scenes[0].notes, "ab")
  await journal.commit()
  journal.capture(base, edit("abc"))
  t.mock.timers.tick(150)
  await journal.commit()
  assert.deepEqual(warnings, [true, false])
  assert.equal(calls[1].draft.change.scenes[0].notes, "abc")
  await journal.clear()
})

test("paged drafts carry only editable text and order with one revision and the active ID", async () => {
  const calls = []
  const journal = draftJournal(
    async (r) => calls.push(r),
    () => {},
  )
  const scene = structuredClone(base.scenes[0])
  const meta = { voice: "recorded", translations: { fr: { text: "Private target", status: "final" } } }
  const original = { ...scene.blocks[0], text: "First", meta }
  const second = { id: "second", kind: "dialogue", speaker: "dan", text: "What now?" }
  scene.blocks = [original, second]
  const revision = { scene, revision: 8, updatedAt: 1234, speakers: { dan: "Dan" } }
  const next = {
    ...scene,
    title: "Cut",
    blocks: [
      second,
      { ...original, text: "Revised" },
      { id: "new", kind: "action", text: "The fog clears.", speaker: "" },
    ],
  }
  journal.captureScene(base.id, base.title, revision, 12000, original.id, next)
  assert.equal(await journal.keep(), true)
  assert.deepEqual(
    calls.map((c) => c.kind),
    ["write", "release"],
  )
  assert.equal(calls[1].token, calls[0].token)
  const { draft } = calls[0]
  const { script } = draft.change
  assert.equal(script.position, 12000)
  assert.equal(script.active, original.id)
  assert.equal(draft.revision, 8)
  assert.equal(draft.updatedAt, 1234)
  assert.equal(draft.title, base.title)
  assert(!JSON.stringify(script).includes("Private target"))
  assert.deepEqual(resumeScene(scene, script.scene), next)
  assert.throws(() => resumeScene({ ...scene, id: "other" }, script.scene), /Unrelated/)
  await journal.clear()
  assert.equal(calls.length, 2)
})

test("an unavailable disk cannot release a resumed draft or acknowledge newer unsaved text", async () => {
  const calls = [],
    warnings = []
  const token = crypto.randomUUID()
  let full = true
  const journal = draftJournal(
    async (r) => {
      calls.push(r)
      if (full) throw Error("Full")
    },
    (v) => warnings.push(v),
    150,
    token,
  )
  const scene = base.scenes[0]
  journal.captureScene(base.id, base.title, { ...base, scene }, 1, "", scene)
  assert.equal(await journal.keep(), false)
  assert.deepEqual(
    calls.map((r) => r.kind),
    ["write"],
  )
  assert.deepEqual(warnings, [true])
  full = false
  journal.captureScene(base.id, base.title, { ...base, scene }, 1, "", { ...scene, notes: "Last words" })
  assert.equal(await journal.keep(), true)
  assert.deepEqual(
    calls.map((r) => r.kind),
    ["write", "write", "release"],
  )
  assert.equal(calls[1].draft.change.script.scene.notes, "Last words")
  assert(calls.every((r) => r.token === token))
})

test("a failed discard keeps the resumed token available for retry", async () => {
  const token = crypto.randomUUID()
  const warnings = []
  const calls = []
  const journal = draftJournal(
    async (request) => {
      calls.push(request)
      if (calls.length === 1) throw Error("File in use")
    },
    (v) => warnings.push(v),
    150,
    token,
  )
  assert.equal(await journal.clear(), false)
  assert.equal(await journal.clear(), true)
  assert.equal(await journal.clear(), true)
  assert.deepEqual(calls, [
    { kind: "clear", token },
    { kind: "clear", token },
  ])
  assert.deepEqual(warnings, [true, false, false])
})

test("a late scene receipt cannot erase edits queued against a newer base", async () => {
  const hold = Promise.withResolvers()
  const calls = []
  const journal = draftJournal(
    async (r) => {
      calls.push(r)
      if (calls.length === 1) await hold.promise
    },
    () => {},
  )
  const scene = base.scenes[0]
  journal.captureScene(base.id, base.title, { ...base, scene }, 1, "", scene)
  const pending = journal.commit()
  void journal.clear()
  journal.captureScene(base.id, base.title, { ...base, scene, revision: 9, updatedAt: 2468 }, 1, "", {
    ...scene,
    notes: "Still writing",
  })
  hold.resolve()
  await pending
  assert.deepEqual(
    calls.map((r) => r.kind),
    ["write", "write"],
  )
  assert.equal(calls[1].draft.revision, 9)
  assert.equal(calls[1].draft.updatedAt, 2468)
  assert.equal(calls[1].draft.change.script.scene.notes, "Still writing")
  await journal.clear()
  assert.equal(calls.at(-1).kind, "clear")
})

test("a resumed cut records the returning line's location without copying production fields or other cuts", async () => {
  const calls = []
  const journal = draftJournal(async (r) => calls.push(r), () => {})
  const scene = { ...base.scenes[0], blocks: [] }
  const source = { revision: 7, position: 12000 }
  const emphasis = [{ start: 1, end: 4, bold: true }]
  const line = { id: "back", text: "Again.", kind: "action", speaker: "", timing: { audioId: "private" }, emphasis }
  journal.captureScene(base.id, base.title, { ...base, scene }, 1, line.id,
    { ...scene, blocks: [line] }, new Map([["back", source], ["absent", source]]))
  await journal.commit()
  const { script } = calls[0].draft.change
  assert.deepEqual(script.restore, { back: source })
  assert.deepEqual(resumeScene(scene, script.scene).blocks[0].emphasis, emphasis)
  assert(!JSON.stringify(script).includes("private"))
  await journal.clear()
})

test("a paged checkpoint restores separate edits using only the original paragraph's formatting", async () => {
  const calls = []
  const journal = draftJournal(async (r) => { calls.push(r) }, () => {})
  const line = {
    id: "first", kind: "action", text: "A red light", speaker: "",
    emphasis: [{ start: 2, end: 5, bold: true }], meta: { status: "review", notes: "private" },
  }
  const scene = { ...base.scenes[0], blocks: [line] }
  const next = { ...line, text: "🌊 A red light.", emphasis: [{ start: 5, end: 8, bold: true }] }
  journal.captureScene(base.id, base.title, { ...base, scene }, 1, line.id, { ...scene, blocks: [next] })
  await journal.commit()
  const draft = JSON.parse(JSON.stringify(calls[0].draft.change.script.scene))
  const row = draft.blocks[0]
  assert.deepEqual(resumeScene(scene, draft).blocks, [next])
  assert.deepEqual(row.textEdits, [[0, 0, 3], [11, 11, 1]])
  assert.equal(row.emphasis, undefined)
  assert.equal(row.meta, undefined)
  // Older drafts had only text. Ignore unusable hints as well as direct marks.
  row.emphasis = [{ start: 0, end: 2, italic: true }]
  for (const invalid of [undefined, [], { length: 1 }, [[0, 0, 1]], [[0, 0, 3]], [[-1, 0, 3]], [[0, 0, 3], [10, 12, 0]]]) {
    row.textEdits = invalid
    assert.deepEqual(resumeScene(scene, draft).blocks, [{ ...next, emphasis: undefined }])
  }
  await journal.clear()
})

test("the scene journal keeps formatting only for newly written lines", async () => {
  const calls = []
  const journal = draftJournal(async (r) => { calls.push(r) }, () => {})
  const marks = [{ start: 0, end: 3, italic: true }]
  const prior = { id: "first", kind: "action", text: "The waves.", speaker: "", emphasis: marks }
  const scene = { ...base.scenes[0], blocks: [prior] }
  const newLine = {
    id: "second", kind: "dialogue", text: "You heard?", speaker: "a", emphasis: marks, cueExtension: "(V.O.)",
  }
  const dirty = { ...scene, blocks: [prior, { ...newLine, meta: { voice: "recorded" }, timing: { durationMs: 2000 } }] }
  journal.captureScene(base.id, base.title, { ...base, scene }, 1, newLine.id, dirty)
  await journal.commit()
  const draft = calls[0].draft.change.script.scene
  assert.equal(draft.blocks[0].emphasis, undefined)
  assert.deepEqual(draft.blocks[1], newLine)
  assert.deepEqual(resumeScene(scene, draft).blocks, [prior, newLine])
  await journal.clear()
})

test("paged recovery records only changed choice IDs and labels and refuses an unrelated choice", async () => {
  const scene = { ...base.scenes[0], choices: [
    { id: "turn", label: "Turn", target: "dock", effect: "fee", condition: "paid", once: true,
      translations: { it: { status: "final", text: "Gira" } } },
    { id: "wait", label: "Wait", target: "harbor" },
  ] }
  const draft = structuredClone(scene)
  draft.choices[0].label = ""
  const calls = []
  const journal = draftJournal(async (r) => calls.push(r), () => {})
  journal.captureScene(base.id, base.title, { scene, revision: 8, updatedAt: 1234 }, 0, "", draft)
  await journal.commit()
  const local = calls[0].draft.change.script.scene
  const { id, title, heading, synopsis, notes, blocks } = scene
  assert.deepEqual(local, {
    id, title, heading, synopsis, notes,
    blocks: blocks.map(({ id, kind, speaker, text }) => ({ id, kind, speaker, text })),
    choiceLabels: [{ id: "turn", label: "" }],
  })
  assert.deepEqual(resumeScene(scene, local), draft)
  assert.deepEqual(resumeScene(scene, { ...local, choiceLabels: undefined }), scene)
  assert.throws(() => resumeScene(scene, { ...local, choiceLabels: [{ id: "gone", label: "" }] }))
  assert.throws(() => resumeScene(scene, { ...local, choiceLabels: [...local.choiceLabels, ...local.choiceLabels] }))
})
