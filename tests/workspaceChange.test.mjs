import test from "node:test"
import assert from "node:assert/strict"
import { makeProject, makeBlock } from "../src/model.ts"
import { editText, updateLines } from "../src/grid.ts"
import { blankEntry, storeEntry } from "../src/worldModel.ts"
import {
  acknowledgeSave,
  confirmsSave,
  localEdit,
  sceneChanges,
  workspaceChange,
} from "../src/workspaceChange.ts"

function fixture() {
  const project = makeProject("Off season", "The pier")
  project.revision = 7
  project.updatedAt = 100
  project.world = {
    templates: [{ id: "type", name: "Object", color: "#b1adbb", fields: [] }],
    entries: [blankEntry("item", "type", "Chart")],
  }
  project.scenes[0].blocks = [
    { ...makeBlock("dialogue", "Where?"), id: "line", meta: { voice: "recorded", status: "final" } },
  ]
  return localEdit(project)
}

function attach(project) {
  const [entry] = project.world.entries
  const asset = { id: "file", name: "Pier", mime: "image/png" }
  return storeEntry({ ...project, assets: [asset] }, { ...entry, cover: asset.id, assetIds: [asset.id] })
}

test("upload completion after autosave submits the acknowledged revision and keeps the attachment", () => {
  const start = fixture()
  const base = workspaceChange(start, start, { ...start.project, title: "Winter" })
  const upload = attach(base.project)
  const saved = acknowledgeSave(base, { revision: 8, updatedAt: 200 })
  const change = workspaceChange(base, saved, upload)
  assert.deepEqual(change.project, { ...upload, revision: 8, updatedAt: 200 })
  assert.equal(change.project.world.entries[0].cover, "file")
  assert.equal(change.project.assets[0].name, "Pier")
  assert.equal(change.project.title, "Winter")
  assert.equal(upload.revision, 7)
  assert.equal(saved.project.assets, undefined)
  assert.equal(workspaceChange(base, change, upload), undefined)
})

test("two save acknowledgments during translation validation preserve newer local content", () => {
  const initial = fixture()
  const edited = workspaceChange(initial, initial, { ...initial.project, title: "High tide" })
  const translated = updateLines(edited.project, new Set(["line"]), (b) => editText(b, "Where to?", "en"))
  // The write for the previous project title returns while the title edit is dirty.
  const first = acknowledgeSave(edited, { ...initial.project, revision: 8, updatedAt: 200 })
  assert.equal(first.project.title, "High tide")
  const second = acknowledgeSave(first, { revision: 9, updatedAt: 250 })
  const result = workspaceChange(edited, second, translated)
  assert.equal(result.project.revision, 9)
  assert.equal(result.project.updatedAt, 250)
  const line = result.project.scenes[0].blocks[0]
  assert.equal(line.meta.translations.en.text, "Where to?")
  assert.equal(line.meta.voice, "recorded")
  assert.equal(line.meta.status, "final")
})

test("an intervening edit rejects stale work even before the next autosave", () => {
  const base = fixture()
  const pending = attach(base.project)
  const script = updateLines(base.project, new Set(["line"]), (b) => editText(b, "All aboard.", ""))
  const newer = workspaceChange(base, base, script)
  assert.equal(newer.project.revision, base.project.revision)
  assert.equal(workspaceChange(base, newer, pending), undefined)
  const saved = acknowledgeSave(newer, { revision: 8, updatedAt: 210 })
  assert.equal(workspaceChange(base, saved, pending), undefined)
  const line = saved.project.scenes[0].blocks[0]
  assert.equal(line.text, "All aboard.")
  assert.equal(line.meta.voice, "pickup")
  assert.equal(line.meta.status, "review")
  assert.equal(saved.project.assets, undefined)
})

test("undo, redo and reopening the same revision invalidate outstanding callbacks", () => {
  const base = fixture()
  const edit = workspaceChange(base, base, { ...base.project, title: "Another title" })
  const undo = localEdit(base.project)
  const redo = localEdit(edit.project)
  assert.equal(workspaceChange(base, undo, attach(base.project)), undefined)
  assert.equal(workspaceChange(edit, redo, attach(edit.project)), undefined)
  assert.equal(
    workspaceChange(base, localEdit(structuredClone(base.project)), attach(base.project)),
    undefined,
  )
  assert.equal(workspaceChange(undo, undo, attach(undo.project)).project.title, base.project.title)
})

test("an independent document, revision or timestamp cannot be substituted for an edit baseline", () => {
  const start = fixture()
  const draft = attach(start.project)
  for (const patch of [{ id: "another" }, { revision: 6 }, { revision: 8 }, { updatedAt: 101 }])
    assert.equal(workspaceChange(start, start, { ...draft, ...patch }), undefined)
  const independent = localEdit({ ...start.project, revision: 8, updatedAt: 200 })
  assert.equal(workspaceChange(start, independent, draft), undefined)
  const accepted = workspaceChange(start, start, draft)
  assert.equal(accepted.project.revision, 7)
})

test("scene-only saves track replacements by ID and fail closed on structural or project edits", () => {
  const p = fixture().project
  const [a] = p.scenes
  const b = { ...a, id: "next", blocks: [] }
  const base = { ...p, scenes: [a, b] }
  const edited = { ...a, notes: "At low tide." }
  const next = { ...base, scenes: [edited, b] }
  assert.deepEqual(sceneChanges(base, next), { id: p.id, revision: 7, scenes: [edited] })
  assert.equal(sceneChanges(base, { ...next, scenes: [b, edited] }), undefined)
  assert.equal(sceneChanges(base, { ...next, scenes: [edited] }), undefined)
  for (const change of [
    { id: "another" },
    { revision: 8 },
    { updatedAt: 90 },
    { facts: [] },
    { title: "Rain" },
    { characters: [] },
  ]) assert.equal(sceneChanges(base, { ...next, ...change }), undefined)
  const removed = { ...next }
  delete removed.world
  assert.equal(sceneChanges(base, removed), undefined)
  assert.equal(sceneChanges(base, base), undefined)
  assert.equal(sceneChanges({ ...base, revision: 0 }, { ...next, revision: 0 }), undefined)
})

test("a second edit during a save uses the sent snapshot even when the first edit is undone", () => {
  const p = fixture().project
  const first = { ...p.scenes[0], title: "Low water" }
  const sent = localEdit({ ...p, scenes: [first] })
  const undone = localEdit(p)
  const receipt = { revision: 8, updatedAt: 101 }
  const base = acknowledgeSave(sent, receipt).project
  const pending = acknowledgeSave(undone, receipt).project
  assert.deepEqual(sceneChanges(base, pending), { id: p.id, revision: 8, scenes: p.scenes })
})

test("a missing receipt requires the same whole draft at exactly the next revision", () => {
  const draft = attach(fixture().project)
  const head = {
    ...structuredClone(draft),
    revision: draft.revision + 1,
    updatedAt: 201,
  }
  head.scenes[0] = Object.fromEntries(Object.entries(head.scenes[0]).reverse())
  assert.equal(confirmsSave(draft, head), true)
  for (const fields of [
    { id: "another" },
    { revision: draft.revision },
    { revision: draft.revision + 2 },
    { assets: [] },
    { title: "Different" },
    { scenes: [{ ...head.scenes[0], blocks: [] }] },
  ])
    assert.equal(confirmsSave(draft, { ...head, ...fields }), false)
})
