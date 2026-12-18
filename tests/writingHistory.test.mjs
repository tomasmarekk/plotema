import assert from "node:assert/strict"
import test from "node:test"
import { makeProject, makeBlock, makeScene } from "../src/model.ts"
import { begin, change, travel } from "../src/sceneDraft.ts"
import { trackChanges } from "../src/workflow.ts"
import { compactHistory, expandHistory, reopenHistory } from "../src/writingHistory.ts"

function project() {
  const p = makeProject("Harbor", "North")
  p.revision = 8
  p.scenes.push(makeScene("South"))
  p.scenes[0].blocks = [
    { ...makeBlock("dialogue", "Now?", "lead"), id: "voice",
      timing: { audioId: "take1", offsetMs: 100, durationMs: 800 },
      meta: { voice: "recorded", status: "final", translations: { it: { status: "final", text: "Ora?" } } } },
    makeBlock("action", "The door opens."),
  ]
  return p
}

function wording(p, text) {
  const scenes = p.scenes.slice()
  const blocks = scenes[0].blocks.slice()
  blocks[0] = { ...blocks[0], text }
  scenes[0] = { ...scenes[0], blocks }
  return trackChanges(p, { ...p, scenes })
}
const text = (p) => p.scenes[0].blocks[0].text
const frame = (p) => ({ scene: p.scenes[0], active: "voice" })

test("scene edit history travels in both directions and keeps current take and approval states", () => {
  const first = project()
  const second = wording(first, "Again?")
  const latest = wording(second, "Once more?")
  const stack = expandHistory(second, second.scenes[0].id, [first], [latest], 9)
  const current = structuredClone(second.scenes[0])
  current.blocks[0].timing = { audioId: "take2", offsetMs: 50 }
  const history = reopenHistory(stack, first.id, 9, current, "voice")
  const older = travel(history, false)
  assert.equal(older.frame.scene.blocks[0].text, "Now?")
  assert.deepEqual(older.frame.scene.blocks[0].timing, current.blocks[0].timing)
  assert.equal(older.frame.scene.blocks[0].meta.voice, "pickup")
  assert.equal(older.frame.scene.blocks[0].meta.status, "review")
  assert.equal(older.frame.scene.blocks[0].meta.translations.it.status, "review")
  assert.equal(travel(history, true).frame.scene.blocks[0].text, "Once more?")
  const compact = { ...second, revision: 10, scenes: [current, second.scenes[1]] }
  const returned = compactHistory(compact, { ...stack, history })
  assert.deepEqual(returned.past.map(text), ["Now?"])
  assert.deepEqual(returned.future.map(text), ["Once more?"])
  for (const p of [...returned.past, ...returned.future]) {
    assert.equal(p.revision, 10)
    assert.equal(p.scenes[1], second.scenes[1])
    assert.deepEqual(p.scenes[0].blocks[0].timing, current.blocks[0].timing)
    assert.equal(p.scenes[0].blocks[0].meta.voice, "pickup")
  }
})

test("a compound, unrelated or structural change stops history at the last safe step", () => {
  const first = project()
  const second = wording(first, "Again?")
  const third = wording(second, "Once more?")
  const fourth = wording(third, "Please?")
  const changed = structuredClone(first.scenes[0])
  changed.blocks[1].timing = { durationMs: 900 }
  for (const prior of [
    { ...first, title: "Another title" },
    { ...first, scenes: [first.scenes[0], { ...first.scenes[1], title: "Other" }] },
    { ...first, scenes: [changed, first.scenes[1]] },
    { ...first, scenes: [{ ...changed, blocks: changed.blocks.slice(0, 1) }, first.scenes[1]] },
    { ...first, scenes: [...first.scenes].reverse() },
  ]) {
    const stack = expandHistory(fourth, first.scenes[0].id, [first, prior, second, third], [], 9)
    assert.deepEqual(stack.history.past.map((f) => f.scene.blocks[0].text), ["Again?", "Once more?"])
    assert.equal(expandHistory(second, first.scenes[0].id, [prior], [], 9), undefined)
  }
  const h = change(begin(first.scenes[0]), frame(second))
  const inserted = { ...second.scenes[0], blocks: [...second.scenes[0].blocks, makeBlock("action", "End.")] }
  const stack = { id: first.id, revision: 9, history: change(h, { scene: inserted, active: "voice" }) }
  assert.equal(reopenHistory(stack, first.id, 9, inserted).past.length, 0)
  assert.deepEqual(compactHistory({ ...first, revision: 10, scenes: [inserted, first.scenes[1]] }, stack).past, [])
})

test("history needs the same project, scene, revision and wording and never replays over a peer edit", () => {
  const first = project()
  const second = wording(first, "Again?")
  const stack = { id: first.id, revision: 9, history: change(begin(first.scenes[0]), frame(second)) }
  const peer = wording(second, "Another author")
  for (const [id, rev, scene] of [
    [first.id, 10, second.scenes[0]], ["other", 9, second.scenes[0]],
    [first.id, 9, peer.scenes[0]], [first.id, 9, first.scenes[1]],
    [first.id, 9, { ...second.scenes[0], omitted: true }],
  ]) {
    assert.deepEqual(reopenHistory(stack, id, rev, scene), begin(scene))
    assert.deepEqual(compactHistory({ ...first, id, revision: rev + 1, scenes: [scene] }, stack),
      { past: [], future: [] })
  }
  assert.equal(expandHistory(second, first.scenes[0].id, [first], [], 11), undefined)
})
