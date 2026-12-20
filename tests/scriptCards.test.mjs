import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { cardData, moveCards, createCard, changeCards } from "../src/cardModel.ts"
import { collectCards, cardPatch, orderedCards } from "../src/scriptCardsModel.ts"
import { sceneCapacity, canAddScene } from "../src/outline.ts"
import { makeScene } from "../src/model.ts"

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
