import test from "node:test"
import assert from "node:assert/strict"
import { makeProject, makeBlock } from "../src/model.ts"
import { editText, updateLines } from "../src/grid.ts"
import { blankEntry, storeEntry } from "../src/worldModel.ts"
import {
  acknowledgeSave,
  confirmsSave,
  localEdit,
  reconcileSave,
  recoverReconciled,
  reviewSavedTracks,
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

test("undo reviews a dub against the last committed words, preserving the other tracks and source", () => {
  const opening = fixture()
  const original = opening.project.scenes[0].blocks[0]
  original.timing = { audioId: "source", offsetMs: 120 }
  original.meta.translations = {
    "pt-BR": { text: "Onde?", status: "final" },
    it: { text: "Dove?", status: "final" },
  }
  original.meta.voiceTracks = {
    "pt-br": { voice: "recorded", audioId: "porto" },
    it: { voice: "recorded", audioId: "roma" },
  }
  const rewrite = structuredClone(opening.project)
  rewrite.scenes[0].blocks[0].meta.translations["pt-BR"].text = "Para onde?"
  const sent = workspaceChange(opening, opening, rewrite)
  const restored = localEdit(opening.project)
  // Undo before autosave still has the same approved clip and final text.
  assert.equal(reviewSavedTracks(opening.project, restored), restored)
  const receipt = { revision: 8, updatedAt: 250 }
  const head = acknowledgeSave(sent, receipt).project
  const undo = acknowledgeSave(restored, receipt)
  const checked = reviewSavedTracks(head, undo)
  const expected = structuredClone(original)
  expected.meta.voiceTracks["pt-br"].voice = "pickup"
  assert.deepEqual(checked.project.scenes[0].blocks[0], expected)
  assert.equal(checked.project.revision, 8)
  assert.equal(original.meta.voiceTracks["pt-br"].voice, "recorded")
  assert.equal(workspaceChange(undo, checked, undo.project), undefined)
  assert.equal(reviewSavedTracks(head, checked), checked)
  assert.equal(reviewSavedTracks(checked.project, sent), sent)
})

test("undo of a saved source rewrite restores the source approval without reusing a translated take", () => {
  const opening = fixture()
  const original = opening.project.scenes[0].blocks[0]
  original.meta.translations = { it: { text: "Dove?", status: "final" } }
  original.meta.voiceTracks = { it: { voice: "recorded", audioId: "roma" } }
  const rewrite = structuredClone(opening.project)
  rewrite.scenes[0].blocks[0].text = "Where to?"
  const saved = workspaceChange(opening, opening, rewrite)
  const undo = reviewSavedTracks(saved.project, localEdit(opening.project))
  assert.deepEqual(undo.project.scenes[0].blocks[0].meta, {
    ...original.meta,
    voiceTracks: { it: { voice: "pickup", audioId: "roma" } },
  })
})

test("consecutive undo and redo frames carry each dub pickup only up to its own approval boundary", () => {
  const opening = fixture()
  const project = opening.project
  const meta = project.scenes[0].blocks[0].meta
  meta.translations = { fr: { text: "Où ?", status: "final" }, it: { text: "Dove?", status: "final" } }
  meta.voiceTracks = { fr: { voice: "recorded", audioId: "a" }, it: { voice: "recorded", audioId: "b" } }
  const rewrite = structuredClone(project)
  rewrite.scenes[0].blocks[0].text = "Where to?"
  const saved = workspaceChange(opening, opening, rewrite)
  const shared = { ...project, title: "High tide" }
  const manual = structuredClone(project)
  manual.scenes[0].blocks[0].meta.voiceTracks.fr.voice = "pickup"
  const another = structuredClone(project)
  another.scenes[0].blocks[0].meta.voiceTracks.it.audioId = "another"
  const otherText = structuredClone(project)
  otherText.scenes[0].blocks[0].meta.translations.fr.text = "Où ça ?"
  const past = [project, another, manual, shared]
  const future = [project, otherText, structuredClone(project)]
  const restored = reviewSavedTracks(saved.project, localEdit(project), past, future)
  const voices = (p) => Object.values(p.scenes[0].blocks[0].meta.voiceTracks).map((t) => t.voice)
  assert.equal(past[3].scenes[0], restored.project.scenes[0])
  assert.equal(past[3].title, shared.title)
  assert.deepEqual(voices(past[2]), ["pickup", "pickup"])
  assert.deepEqual(voices(manual), ["pickup", "recorded"])
  assert.equal(past[1], another)
  assert.equal(past[0], project)
  assert.deepEqual(voices(future[2]), ["pickup", "pickup"])
  assert.deepEqual(voices(future[1]), ["recorded", "pickup"])
  assert.deepEqual(voices(future[0]), ["recorded", "pickup"])
  assert.deepEqual(voices(project), ["recorded", "recorded"])
})

test("a replaced file keeps both pickups until the source or dub refers to a different clip", () => {
  const opening = fixture()
  const original = opening.project.scenes[0].blocks[0]
  original.timing = { audioId: "clip" }
  original.meta.translations = { it: { text: "Dove?", status: "final" } }
  original.meta.voiceTracks = { it: { voice: "recorded", audioId: "clip" } }
  opening.project.assets = [{ id: "clip", mime: "audio/wav", hash: "old" }]
  const head = { ...opening.project, assets: [{ ...opening.project.assets[0], hash: "new" }] }
  const otherSource = structuredClone(opening.project)
  otherSource.scenes[0].blocks[0].timing.audioId = "studio"
  const past = [otherSource, structuredClone(opening.project), { ...opening.project, title: "Another title" }]
  const restored = reviewSavedTracks(head, opening, past)
  assert.equal(restored.project.scenes[0].blocks[0].meta.voice, "pickup")
  for (const p of past.slice(1)) {
    assert.equal(p.scenes[0].blocks[0].meta.voice, "pickup")
    assert.equal(p.scenes[0].blocks[0].meta.voiceTracks.it.voice, "pickup")
  }
  const carried = past[0].scenes[0].blocks[0].meta
  assert.equal(carried.voice, "recorded")
  assert.equal(carried.voiceTracks.it.voice, "pickup")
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

function sharedEdit() {
  const base = fixture().project
  const [a] = base.scenes
  const other = { ...a, id: "other", title: "The ferry", blocks: [] }
  base.scenes.push(other)
  const draft = (notes) => localEdit({ ...base, scenes: [{ ...a, notes }, other] })
  const sent = draft("Wait for the fog.")
  const incoming = { ...other, notes: "The boat is missing." }
  const receipt = { id: base.id, revision: 9, updatedAt: 105, incoming: [incoming] }
  return { base, draft, sent, incoming, receipt }
}

test("incoming scenes follow undo, redo and edits made while saving without dirtying remote lines", () => {
  const { base, draft, sent, incoming, receipt } = sharedEdit()
  const current = draft("Wait for the fog to lift.")
  const earlier = { ...base, revision: 5, updatedAt: 28 }
  const stale = { ...base, characters: [] }
  const unsafe = { ...base, scenes: [base.scenes[0], { ...base.scenes[1], title: "Old title" }] }
  const next = reconcileSave(
    base,
    sent,
    current,
    receipt,
    [base, stale, earlier, base],
    [base, unsafe, sent.project],
  )
  assert.ok(next)
  assert.equal(next.past.length, 2)
  assert.equal(next.future.length, 1)
  for (const step of [next.persisted, next.view.project, ...next.past, ...next.future]) {
    assert.equal(step.scenes[1], incoming)
    assert.equal(step.revision, receipt.revision)
    assert.equal(step.updatedAt, receipt.updatedAt)
  }
  assert.equal(next.view.project.scenes[0], current.project.scenes[0])
  assert.equal(next.persisted.scenes[0], sent.project.scenes[0])
  assert.deepEqual(sceneChanges(next.persisted, next.view.project).scenes, [current.project.scenes[0]])
  assert.notEqual(next.view.identity, current.identity)
  assert.equal(workspaceChange(current, next.view, current.project), undefined)
  assert.notEqual(base.scenes[1], incoming)
})

test("a pending structural or overlapping edit keeps its original base for comparison", () => {
  const { base, sent, receipt } = sharedEdit()
  for (const fields of [
    { scenes: base.scenes.slice(1) },
    { scenes: [...base.scenes].reverse() },
    { scenes: [base.scenes[0], { ...base.scenes[1], notes: "Keep the boat." }] },
    { title: "Waiting for fog" },
  ]) {
    const current = localEdit({ ...sent.project, ...fields })
    assert.equal(reconcileSave(base, sent, current, receipt, [base], []), undefined)
  }
  for (const incoming of [
    [base.scenes[0]],
    [{ id: "elsewhere" }],
    [...receipt.incoming, ...receipt.incoming],
  ]) {
    assert.equal(reconcileSave(base, sent, sent, { ...receipt, incoming }, [base], []), undefined)
  }
})

test("recover only the exact sent scenes on a compatible head after a reconciliation receipt was lost", () => {
  const { base, sent, receipt, incoming } = sharedEdit()
  const head = structuredClone({
    ...sent.project,
    revision: 9,
    updatedAt: 105,
    scenes: [sent.project.scenes[0], incoming],
  })
  assert.deepEqual(recoverReconciled(base, sent.project, head), receipt)
  for (const fields of [
    { id: "another" },
    { revision: base.revision },
    { characters: [{ name: "New cast" }] },
    { scenes: [...head.scenes].reverse() },
    { scenes: [base.scenes[0], incoming] },
    { scenes: [...head.scenes, { ...incoming, id: "extra" }] },
  ]) {
    assert.equal(recoverReconciled(base, sent.project, { ...head, ...fields }), undefined)
  }
})
