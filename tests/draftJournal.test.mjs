import test from "node:test"
import assert from "node:assert/strict"
import { draftJournal } from "../src/draftJournal.ts"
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
