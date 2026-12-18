import assert from "node:assert/strict"
import test from "node:test"
import { makeProject, makeBlock, makeScene } from "../src/model.ts"
import { begin, change, travel, scenePayload } from "../src/sceneDraft.ts"
import { trackChanges } from "../src/workflow.ts"
import { afterSceneSave, compactHistory, expandHistory, rememberScene, reopenHistory, sceneHistory, undoTarget } from "../src/writingHistory.ts"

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

test("undo follows a change only when it is outside both live writing panes", () => {
  const before = project()
  const after = wording(before, "Again?")
  const [changed, current] = before.scenes
  const scene = { kind: "scene", targetId: changed.id }
  const cue = { kind: "block", targetId: changed.blocks[1].id }
  const target = { sceneId: changed.id, blockId: "voice" }
  assert.equal(undoTarget(before, after, current.id, scene), undefined)
  assert.equal(undoTarget(after, before, current.id, cue), undefined)
  assert.deepEqual(undoTarget(before, after, current.id, { ...scene, revision: 1 }), target)
  assert.deepEqual(undoTarget(after, before, current.id), target)
  assert.deepEqual(undoTarget(before, after, current.id, { kind: "character", targetId: "lead" }), target)
})

test("scene edit history travels in both directions and keeps current take and approval states", () => {
  const first = project()
  const second = wording(first, "Again?")
  const latest = wording(second, "Once more?")
  const stack = sceneHistory(expandHistory(second, [first], [latest], 9), second.scenes[0].id)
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
  const returned = compactHistory(compact, rememberScene(undefined, { ...stack, history }))
  assert.deepEqual(returned.past.map(text), ["Now?"])
  assert.deepEqual(returned.future.map(text), ["Once more?"])
  for (const p of [...returned.past, ...returned.future]) {
    assert.equal(p.revision, 10)
    assert.equal(p.scenes[1], second.scenes[1])
    assert.deepEqual(p.scenes[0].blocks[0].timing, current.blocks[0].timing)
    assert.equal(p.scenes[0].blocks[0].meta.voice, "pickup")
  }
})

test("a compound or unrelated change stops history at the last safe step", () => {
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
    const stack = sceneHistory(expandHistory(fourth, [first, prior, second, third], [], 9), first.scenes[0].id)
    assert.deepEqual(stack.history.past.map((f) => f.scene.blocks[0].text), ["Again?", "Once more?"])
    assert.equal(expandHistory(second, [prior], [], 9), undefined)
  }
  const h = change(begin(first.scenes[0]), frame(second))
  const inserted = { ...second.scenes[0], blocks: [...second.scenes[0].blocks, makeBlock("action", "End.")] }
  const stack = { id: first.id, revision: 9, history: change(h, { scene: inserted, active: "voice" }) }
  const reopened = reopenHistory(stack, first.id, 9, inserted)
  assert.deepEqual(travel(reopened, false).frame.scene, second.scenes[0])
  const returned = compactHistory({ ...first, revision: 10, scenes: [inserted, first.scenes[1]] }, rememberScene(undefined, stack))
  assert.deepEqual(returned.past.map(text), ["Now?", "Again?"])
  assert.equal(returned.past[1].scenes[0].blocks.length, 2)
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
    assert.deepEqual(compactHistory({ ...first, id, revision: rev + 1, scenes: [scene] }, rememberScene(undefined, stack)),
      { past: [], future: [] })
  }
  assert.equal(expandHistory(second, [first], [], 11), undefined)
})

test("reordering, cutting and splitting keep IDs and production metadata through both editor transitions", () => {
  const p = project()
  const original = p.scenes[0]
  const [dialogue, action] = original.blocks
  const scene = (blocks) => ({ ...original, blocks })
  const snapshot = (one) => ({ ...p, scenes: [one, p.scenes[1]] })
  const moved = scene([action, dialogue])
  const cut = scene([action])
  const extra = makeBlock("action", "opens.")
  const split = scene([{ ...action, text: "The door " }, extra])
  const stack = sceneHistory(expandHistory(snapshot(split), [p, snapshot(moved), snapshot(cut)], [], 9), original.id)
  assert.deepEqual(stack.sources.get("voice"), { revision: 8, position: 0 })
  const fresh = structuredClone(split)
  const history = reopenHistory(stack, p.id, 9, fresh)
  const undoSplit = travel(history, false)
  assert.deepEqual(undoSplit.frame.scene, cut)
  const undoCut = travel(undoSplit, false)
  assert.deepEqual(undoCut.frame.scene, moved)
  assert.equal(undoCut.frame.active, "voice")
  const undoMove = travel(undoCut, false)
  assert.deepEqual(undoMove.frame.scene, original)
  assert.deepEqual(travel(undoMove, true).frame.scene, moved)
  const returned = compactHistory({ ...snapshot(fresh), revision: 10 }, rememberScene(undefined, { ...stack, history }))
  assert.deepEqual(returned.past.map((x) => x.scenes[0]), [original, moved, cut])
  assert(returned.past.every((x) => x.scenes[1] === p.scenes[1]))
  const compact = { ...snapshot(fresh), revision: 10 }
  const trip = sceneHistory(expandHistory(compact, returned.past, [], 11, returned.origins), original.id)
  assert.deepEqual(trip.sources.get("voice"), { revision: 8, position: 0 })
  const later = { ...snapshot(cut), revision: 12 }
  const updated = sceneHistory(expandHistory(later, [{ ...snapshot(moved), revision: 11 }], [], 13, returned.origins), original.id)
  assert.deepEqual(updated.sources.get("voice"), { revision: 11, position: 0 })
})

test("repeated removals use the latest source and new paragraphs never carry author-supplied approvals", () => {
  const p = project()
  const base = p.scenes[0]
  const cut = { ...base, blocks: base.blocks.slice(1) }
  const removed = change(begin(base), { scene: cut, active: cut.blocks[0].id })
  const sources = afterSceneSave(new Map(), base, cut, { revision: 8, position: 5 }, removed)
  assert.equal(afterSceneSave(sources, cut, cut, { revision: 9, position: 0 }, begin(cut)).size, 0)
  const next = { ...base, blocks: [...base.blocks, makeBlock("transition", "CUT TO:")] }
  const edit = scenePayload(p.id, 0, 9, cut, next, sources)
  assert.deepEqual(edit.blocks[0], {
    id: "voice", text: "Now?", kind: "dialogue", speaker: "lead", insert: true, restore: { revision: 8, position: 5 },
  })
  assert.equal(edit.blocks[1].restore, undefined)
  assert.equal(edit.blocks[2].restore, undefined)
  assert(!JSON.stringify(edit).includes("take1"))
  const restored = afterSceneSave(sources, cut, base, { revision: 9, position: 0 }, travel(removed, false))
  assert.equal(restored.size, 0)
  const again = afterSceneSave(restored, base, cut, { revision: 10, position: 0 }, removed)
  assert.deepEqual(again.get("voice"), { revision: 10, position: 0 })
  assert.deepEqual(sources.get("voice"), { revision: 8, position: 5 })
})

test("interleaved scene changes return to their original order and a gap drops unrelated history", () => {
  const p = project()
  const [north, south] = p.scenes
  const a = wording(p, "Ready?")
  const b = { ...a, scenes: [a.scenes[0], { ...south, heading: "INT. STATION" }] }
  const c = wording(b, "Go.")
  const timeline = expandHistory(c, [p, a, b], [], 9)
  const one = sceneHistory(timeline, north.id)
  const two = sceneHistory(timeline, south.id)
  assert.deepEqual(one.history.past.map((f) => f.scene.blocks[0].text), ["Now?", "Ready?"])
  assert.deepEqual(two.history.past.map((f) => f.scene.heading), [south.heading])
  const reopened = reopenHistory(one, p.id, 9, structuredClone(c.scenes[0]))
  const typed = wording(c, "Quickly!")
  const changed = { id: p.id, revision: 11, history: change(reopened, frame(typed)) }
  const next = rememberScene(timeline, changed, 9)
  const compact = compactHistory({ ...typed, revision: 12 }, next)
  assert.deepEqual(compact.past.map((state) => [text(state), state.scenes[1].heading]), [
    ["Now?", south.heading], ["Ready?", south.heading], ["Ready?", "INT. STATION"], ["Go.", "INT. STATION"],
  ])
  const back = travel(reopenHistory(sceneHistory(next, south.id), p.id, 11, b.scenes[1]), false)
  const undone = rememberScene(next, { id: p.id, revision: 12, history: back }, 11)
  const joined = compactHistory({ ...typed, revision: 13, scenes: [typed.scenes[0], south] }, undone)
  assert.deepEqual(joined.past.map(text), ["Now?", "Ready?", "Go."])
  assert(joined.past.every((item) => item.scenes[1] === south))
  assert.equal(joined.future[0].scenes[1].heading, "INT. STATION")
  assert.equal(text(joined.future[0]), "Quickly!")
  for (const from of [undefined, 8, 10]) {
    const stale = rememberScene(timeline, changed, from)
    assert.equal(sceneHistory(stale, south.id), undefined)
    assert.equal(sceneHistory(stale, north.id).revision, 11)
  }
  assert.equal(sceneHistory(rememberScene(timeline, { ...changed, id: "another" }, 9), south.id), undefined)
})

test("paged sessions evict old scene heads and keep the total step count bounded", () => {
  let timeline
  const scenes = Array.from({ length: 22 }, (_, i) => makeScene("Scene " + i))
  scenes.forEach((s, i) => {
    const history = change(begin(s), { scene: { ...s, notes: "Wind." }, active: "" })
    timeline = rememberScene(timeline, { id: "harbor", revision: i + 2, history }, i + 1)
  })
  assert.equal(timeline.heads.size, 22)
  assert.equal(sceneHistory(timeline, scenes[0].id).revision, 23)
  const last = sceneHistory(timeline, scenes.at(-1).id)
  for (let i = 0; i < 79; i++)
    last.history = change(last.history, { scene: { ...scenes.at(-1), notes: "Draft " + i }, active: "" })
  const limited = rememberScene(timeline, { ...last, revision: 24 }, 23)
  assert.equal(limited.heads.size, 1)
  assert.equal(limited.past.length, 80)
  assert.equal(timeline.heads.size, 22)
  // Large scenes should not retain 80 complete manuscripts in memory.
  const text = "Scene description. ".repeat(110000)
  for (let i = 0; i < 10; i++) {
    const s = makeScene("Long " + i)
    const history = change(begin(s), { scene: { ...s, notes: text }, active: "" })
    timeline = rememberScene(timeline, { id: "harbor", revision: i + 24, history }, i + 23)
  }
  assert.equal(sceneHistory(timeline, scenes[0].id), undefined)
  assert.equal(timeline.heads.size, 8)
  assert.equal(timeline.past.at(-1).scene.title, "Long 9")
})

test("choice wording travels both ways without carrying stale approvals or changing the route", () => {
  const first = project()
  const choice = { id: "board", label: "Leave", condition: "paid", effect: "", once: true,
    target: first.scenes[1].id, translations: { it: { status: "final", text: "Partire" } } }
  first.scenes[0].choices = [choice]
  const update = (patch) => trackChanges(first, { ...first, scenes: [
    { ...first.scenes[0], choices: [{ ...choice, ...patch }] }, first.scenes[1],
  ] })
  const second = update({ label: "Leave now" })
  const id = first.scenes[0].id
  const stack = sceneHistory(expandHistory(second, [first], [], 9), id)
  const current = structuredClone(second.scenes[0])
  const history = reopenHistory(stack, first.id, 9, current)
  const older = travel(history, false)
  const expected = { ...choice, translations: { it: { status: "review", text: "Partire" } } }
  assert.deepEqual(older.frame.scene.choices[0], expected)
  assert.deepEqual(travel(older, true).frame.scene.choices[0], current.choices[0])
  const compact = { ...second, revision: 10, scenes: [current, second.scenes[1]] }
  const returned = compactHistory(compact, rememberScene(undefined, { ...stack, history }))
  assert.deepEqual(returned.past[0].scenes[0].choices[0], expected)
  for (const patch of [{ once: false }, { target: id }, { condition: "new" }])
    assert.equal(expandHistory(update({ label: "Go", ...patch }), [first], [], 9), undefined)
})
