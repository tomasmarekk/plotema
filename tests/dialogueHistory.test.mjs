import { test } from "node:test"
import assert from "node:assert/strict"
import { historyAt, recordEdit, recordRestore } from "../src/dialogueHistory.ts"

const start = historyAt(undefined, "a", 9)
const receipt = (revision) => ({ id: "a", revision, updatedAt: revision * 1000 })
const scope = { query: "new", offset: 40, omitted: true }
const saved = recordEdit(recordEdit(start, receipt(10)), receipt(11))

test("each restore adds one revision and steps through the original states", () => {
  const first = recordRestore(saved, "undo", receipt(12), scope)
  assert.equal(first.focus, "undo")
  assert.equal(first.undo.at(-1).revision, 9)
  const next = recordRestore(first, "undo", receipt(13), scope)
  assert.equal(next.focus, "redo")
  assert.deepEqual(
    next.redo.map((step) => step.revision),
    [11, 12],
  )
  const ahead = recordRestore(next, "redo", receipt(14), scope)
  assert.equal(ahead.redo.at(-1).revision, 11)
  assert.equal(ahead.undo.at(-1).revision, 13)
  assert.equal(ahead.undo.at(-1).scope, undefined)
  assert.equal(recordEdit(ahead, receipt(14)), ahead)
  assert.deepEqual(recordEdit(ahead, receipt(15)).redo, [])
  assert.equal(recordRestore(ahead, "redo", receipt(15), scope).focus, "undo")
})

test("only column edits carry the before and after layouts", () => {
  const changed = recordEdit(start, receipt(10), scope)
  const next = { ...scope, offset: 0, query: "other" }
  const back = recordRestore(changed, "undo", receipt(11), next)
  assert.equal(changed.undo[0].scope, scope)
  assert.equal(back.redo[0].scope, next)
  const ahead = recordRestore(back, "redo", receipt(12), scope)
  assert.equal(ahead.undo[0].scope, scope)
})

test("never offer a restore across another project, a new head or a reconciled change", () => {
  assert.equal(historyAt(saved, "a", 11), saved)
  assert.deepEqual(historyAt(saved, "b", 11).undo, [])
  assert.deepEqual(historyAt(saved, "a", 12).undo, [])
  for (const other of [{ ...receipt(12), id: "b" }, receipt(13), { ...receipt(12), reconciledFrom: 10 }]) {
    assert.equal(recordEdit(saved, other), undefined)
    assert.throws(() => recordRestore(saved, "undo", other, scope), { code: "conflict" })
  }
  assert.throws(() => recordRestore(saved, "redo", receipt(12), scope), { code: "conflict" })
  assert.equal(saved.undo.length, 2)
})

test("the session keeps at most forty revisions and no saved scene payloads", () => {
  let head = start
  for (let revision = 10; revision <= 100; revision++)
    head = recordEdit(head, { ...receipt(revision), scene: { name: "private draft" } })
  assert.equal(head.undo.length, 40)
  assert.equal(head.undo[0].revision, 60)
  assert.ok(!JSON.stringify(head).includes("private draft"))
})

test("recording undo moves the original decision and cannot cross a newer dialogue edit", () => {
  const link = { label: "waLink", count: 2, sessionId: "session", version: 5 }
  const status = { ...link, label: "recApply", count: 1 }
  const linked = recordEdit(saved, receipt(12), undefined, link)
  assert.equal(recordEdit(linked, receipt(12), undefined, status), linked)
  const applied = recordEdit(linked, receipt(13), undefined, status)
  const first = recordRestore(applied, "undo", receipt(14))
  assert.equal(first.undo.at(-1).recording, link)
  assert.equal(first.redo.at(-1).recording, status)
  const second = recordRestore(first, "undo", receipt(15))
  assert.equal(second.undo.at(-1).recording, undefined)
  const again = recordRestore(second, "redo", receipt(16))
  assert.equal(again.undo.at(-1).recording, link)
  assert.equal(again.redo.at(-1).recording, status)
  assert.deepEqual(historyAt(again, "a", 17).redo, [])
  const edited = recordEdit(again, receipt(17))
  assert.equal(edited.undo.at(-1).recording, undefined)
  assert.deepEqual(edited.redo, [])
})
