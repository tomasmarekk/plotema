import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { cardData, moveCards, createCard, changeCards } from "../src/cardModel.ts"
import { collectCards, cardPatch, orderedCards, structureMatches } from "../src/scriptCardsModel.ts"
import { sceneCapacity, canAddScene, insertScene, metrics } from "../src/outline.ts"
import { propose, applyTable } from "../src/sceneTableModel.ts"
import { makeScene, search } from "../src/model.ts"

test("page boundaries retain stable IDs and reject stale, duplicate or incomplete card rows", async () => {
  const { scenes, ...catalog } = example()
  Object.assign(catalog, { paged: true, revision: 7 })
  const read = (offset) => ({
    id: catalog.id,
    revision: 7,
    offset,
    total: scenes.length,
    catalog: offset ? undefined : catalog,
    rows: scenes.slice(offset, offset + 3).map((scene) => ({ scene, stats: { id: scene.id } })),
  })
  const collect = (fn) => collectCards(catalog.id, 7, fn, () => {})
  const { project, metrics } = await collect(read)
  assert.deepEqual(project.scenes, scenes)
  assert.deepEqual(
    [...metrics.keys()],
    scenes.map((s) => s.id),
  )
  for (const patch of [
    { offset: 2 },
    { id: "foreign" },
    { revision: 8 },
    { rows: [] },
    { total: 77 },
    { rows: read(0).rows },
    { rows: [{ scene: scenes[4], stats: { id: "unknown" } }] },
  ]) {
    await assert.rejects(collect((n) => (n ? { ...read(n), ...patch } : read(n))))
  }
})

test("projecting a trial applies chapter titles and keeps the original playback entry", () => {
  const project = { ...example(), paged: true }
  const { order } = cardData(project)
  const moved = moveCards(order, new Set(["log", "reef"]), { where: "before", id: "watch" })
  const updated = orderedCards(project, moved)
  assert.equal(updated.startSceneId, "watch")
  assert.equal(updated.scenes[0].id, "log")
  assert.equal(updated.scenes[0].section, "The Call")
  assert.equal(project.scenes[0].id, "watch")
  assert.throws(() => orderedCards(project, [{ type: "scene", id: "unknown" }]))
})

test("only editable fields and fresh identities cross the card write boundary", () => {
  const base = { ...example(), paged: true }
  const story = base.storylines[0]
  story.beats.push({ id: "loose", title: "A delay", description: "", status: "draft" })
  const { project, scene } = createCard(
    base,
    "watch",
    { title: "Return", synopsis: "Lost", heading: "EXT", status: "review" },
    { storyId: story.id, beatId: "loose" },
  )
  const next = changeCards(project, new Set(["watch"]), "draft", "")
  const data = cardPatch(base, next)
  assert.deepEqual(data.edits[0], { id: "watch", status: "draft" })
  assert.deepEqual(data.placements, [{ storyId: story.id, beatId: "loose", sceneId: scene.id }])
  assert.equal(data.edits[1].newLineId, scene.blocks[0].id)
  assert.equal(data.edits.length, 2)
  assert.deepEqual(data.outline, next.outline)
  for (const field of ["blocks", "choices", "notes", "castIds", "translations", "timing"])
    assert.ok(!JSON.stringify(data.edits).includes('"' + field + '"'))
  const capacity = { ...base, scenes: Array(10000).fill(base.scenes[0]) }
  assert.equal(canAddScene(capacity, makeScene("Late")), true)
  assert.equal(canAddScene({ ...capacity, paged: false }, makeScene("Late")), false)
  assert.equal(sceneCapacity(capacity), 20000)
})

test("structure keeps measured counts and matches complete metadata without treating previews as the script", () => {
  const p = { ...example(), paged: true }
  const first = p.scenes[0]
  first.blocks = [{ ...first.blocks[0], text: "preview fragment" }]
  first.notes = "Storm warning"
  first.castIds = [p.characters[0].id]
  const counts = metrics(p, p.outline, new Map([["watch", { words: 121, lines: 7 }]]))
  assert.equal(counts.get("scene/watch").words, 121)
  assert.equal(counts.get("scene/watch").lines, 7)
  assert.equal(counts.get("group/call").words, 121 + counts.get("group/verify").words)
  assert.equal(search(p, "storm warning")[0].id, first.id)
  assert.equal(search(p, p.characters[0].name)[0].id, first.id)
  assert.deepEqual(search(p, "The lost ferry").map((s) => s.id), ["answer", "log"])
  assert.deepEqual(search(p, "preview fragment"), [])
})

test("a structure patch carries continuations, notes and playback without copying existing choices", () => {
  const base = { ...example(), paged: true }
  base.scenes[0].notes = "Studio"
  const first = makeScene("Arrival")
  const second = makeScene("Mist")
  const next = insertScene(base, first, { parent: "aftermath", index: 2 }, true)
  const draft = insertScene(next, second, { parent: "aftermath", index: 3 }, true)
  draft.scenes[0] = { ...draft.scenes[0], notes: "" }
  draft.scenes[9] = { ...draft.scenes[9], notes: "Dusk" }
  draft.startSceneId = second.id
  const data = cardPatch(base, draft)
  assert.deepEqual(data.notes, [
    { id: "watch", before: "Studio", after: "" },
    { id: second.id, before: "", after: "Dusk" },
  ])
  assert.equal(data.startSceneId, second.id)
  assert.deepEqual(data.continuations.map(({ source, target }) => [source, target]), [
    ["dawn", first.id],
    [first.id, second.id],
  ])
  assert.equal(data.edits.length, 2)
  assert.ok(data.edits.every((edit) => !("notes" in edit) && !("choices" in edit)))
})

test("table append respects the storage limit and preserves the existing ten thousand rows", () => {
  const base = { ...example(), paged: true }
  base.scenes = Array.from({ length: 10000 }, (_, i) => ({ ...base.scenes[0], id: "s" + i }))
  base.outline = base.scenes.map(({ id }) => ({ type: "scene", id }))
  const request = {
    grid: { width: 1, rows: [{ n: 1, cells: ["Next page"] }] },
    header: false,
    skipEmpty: true,
    destination: { kind: "append", group: "" },
  }
  const report = propose(base, request)
  const next = applyTable(base, report)
  assert.equal(next.scenes.length, 10001)
  assert.equal(next.scenes[10000].title, "Next page")
  assert.equal(next.scenes[9999].id, "s9999")
  const full = { ...base, paged: false }
  assert.equal(propose(full, request).error, "stLimit")
  assert.equal(applyTable(full, report), full)
  const large = { ...base, scenes: [...base.scenes, ...base.scenes] }
  assert.equal(propose(large, request).error, "stLimit")
  assert.equal(applyTable(large, report), large)
})

test("structure combines saved manuscript matches with current headings, groups and choices in draft order", () => {
  const p = { ...example(), paged: true, revision: 3 }
  const reply = { id: p.id, revision: 3, total: p.scenes.length, ids: ["log"] }
  const found = structureMatches(p, reply)
  const draft = structuredClone(p)
  draft.scenes[0].title = "A late cafe\u0301"
  draft.scenes[1].choices[0].label = "Café by the docks"
  draft.scenes[2].synopsis = "The café returns"
  assert.deepEqual(search(draft, "  CAFÉ ", undefined, found).map((s) => s.id), ["watch", "answer", "log"])
  draft.scenes[0].title = "Sundown"
  assert.deepEqual(search(draft, "café", undefined, found).map((s) => s.id), ["answer", "log"])
  assert.deepEqual(search(draft, "Sundown", undefined, new Set()).map((s) => s.id), ["watch"])
  for (const other of [{ id: "another" }, { revision: 4 }, { total: 1 }])
    assert.throws(() => structureMatches(p, { ...reply, ...other }), { code: "conflict" })
  for (const ids of [["log", "log"], ["unknown"], "watch", null])
    assert.throws(() => structureMatches(p, { ...reply, ids }), { code: "invalid" })
})
