import assert from "node:assert/strict"
import test from "node:test"
import { makeBlock, makeProject, removeScene, splitScene } from "../src/model.ts"
import { blankEntry, removeEntry, withoutTarget, withoutWorldAsset } from "../src/worldModel.ts"
import { worldHistory } from "../src/worldHistory.ts"
import { resultChanges } from "../src/mergeModel.ts"
import { mergeContext } from "../src/mergeContext.ts"
import { liveReference } from "../src/referenceModel.ts"
import {
  detachTrackBlocks,
  entryTrackCount,
  moveTrackEvent,
  removeTrack,
  removeTrackEvent,
  setTrack,
  setTrackEvent,
  trackAssetUses,
  trackBlockUses,
  trackEventCount,
  trackEventPosition,
  trackProblem,
  trackStateCount,
  trackStateUses,
  trackTargetUses,
} from "../src/worldTrackModel.ts"

const t = (key) => key
function story() {
  const project = makeProject("Night train", "The platform")
  project.scenes[0].blocks = [
    { ...makeBlock("action", "Lia opens the safe."), id: "open" },
    { ...makeBlock("action", "She pockets the key."), id: "take" },
    { ...makeBlock("action", "The porter searches the empty safe."), id: "check" },
  ]
  project.world = {
    templates: [{ id: "prop", name: "Props", fields: [], color: "#123456" }],
    entries: [blankEntry("key", "prop", "Key"), blankEntry("safe", "prop", "Safe")],
  }
  project.characters = [{ id: "lia", name: "Lia", color: "#567123", description: "" }]
  project.locations = [{ id: "platform", name: "Platform", description: "" }]
  project.assets = [
    { id: "pic", name: "Safe drawing", mime: "image/png" },
    { id: "audio", name: "Lock clicks", mime: "audio/wav" },
  ]
  project.worldTracks = [
    {
      id: "custody",
      entryId: "key",
      title: "Where is the key?",
      notes: "Director only",
      initial: "inside",
      states: [
        { id: "inside", label: "Locked up", link: { kind: "entry", target: "safe" }, assetId: "pic" },
        { id: "pocket", label: "In hand", link: { kind: "character", target: "lia" } },
        { id: "lost", label: "Lost", link: { kind: "location", target: "platform" } },
      ],
      events: [
        { id: "see", blockId: "open", expected: "inside", note: "" },
        { id: "hold", blockId: "take", expected: "inside", next: "pocket", note: "Keep it out of sight." },
        { id: "search", blockId: "check", expected: "pocket", note: "" },
        { id: "close", blockId: "take", next: "lost", note: "" },
        { id: "later", expected: "lost", note: "Find a place." },
      ],
    },
  ]
  return project
}

test("several tracks may share an entry and title, with independent project-wide ID namespaces", () => {
  const p = story()
  const [first] = p.worldTracks
  const track = {
    ...first,
    id: "condition",
    states: [{ id: "see", label: "New" }],
    initial: "see",
    events: [{ id: "inside", next: "see", note: "" }],
  }
  const added = setTrack(p, track)
  assert.equal(entryTrackCount(added, "key"), 2)
  assert.equal(trackEventCount(added), 6)
  assert.equal(trackStateCount(added), 4)
  const renamed = setTrack(added, { ...track, title: "Damage" })
  assert.deepEqual(
    renamed.worldTracks.map((v) => v.title),
    [first.title, "Damage"],
  )
  assert.equal(added.worldTracks[1].title, first.title)
  assert.strictEqual(setTrack(added, { ...track, id: "copy", events: [] }), added)
  assert.strictEqual(setTrack(added, { ...track, events: [first.events[0]] }), added)
  assert.strictEqual(removeTrack(added, "missing"), added)
  assert.deepEqual(removeTrack(renamed, track.id), p)
  assert.equal(p.worldTracks.length, 1)
})

test("checks and assignments are independent, with strict state, anchor, label and note checks", () => {
  const p = story()
  const [track] = p.worldTracks
  const problem = (patch) => trackProblem(p, { ...track, ...patch })
  assert.equal(problem({}), undefined)
  assert.equal(problem({ title: "😀".repeat(256), notes: "á".repeat(32768) }), undefined)
  assert.equal(problem({ title: "😀".repeat(257) }), "wctInvalidTitle")
  assert.equal(problem({ title: "A\nB" }), "wctInvalidTitle")
  assert.equal(problem({ notes: "á".repeat(32769) }), "wctInvalidNotes")
  assert.equal(problem({ notes: "Take 1\r\n\tTake 2" }), undefined)
  assert.equal(problem({ initial: "unknown" }), "wctInvalidInitial")
  assert.equal(problem({ states: [] }), "wctInvalidLabels")
  assert.equal(problem({ states: [...track.states, { id: "dup", label: " in Hand " }] }), "wctInvalidLabels")
  assert.equal(problem({ states: [...track.states, { id: "dup", label: "   " }] }), "wctInvalidLabels")
  assert.equal(
    problem({ states: [...track.states, { id: "dup", label: "😀".repeat(257) }] }),
    "wctInvalidLabels",
  )
  assert.equal(problem({ states: track.states.slice(0, 2) }), "wctUsed")
  const event = (patch) => problem({ events: [{ id: "e", note: "", ...patch }] })
  assert.equal(event({}), "wctInvalidEvent")
  assert.equal(event({ expected: "lost", next: "" }), "wctUsed")
  assert.equal(event({ next: "lost", blockId: "gone" }), "wctInvalidLink")
  assert.equal(event({ next: "lost", note: "\u007f" }), "wctInvalidNotes")
  assert.equal(event({ expected: "inside", next: "inside" }), undefined)
  assert.equal(trackStateUses(track, "inside"), 3)
  assert.equal(trackStateUses(track, "lost"), 2)
})

test("only existing typed links and image IDs may be assigned, with no self-reference", () => {
  const p = story()
  const [track] = p.worldTracks
  const patch = (change) => ({
    ...track,
    states: [{ ...track.states[0], ...change }, ...track.states.slice(1)],
  })
  for (const change of [
    { assetId: "audio" },
    { assetId: "" },
    { assetId: "missing" },
    { link: { kind: "entry", target: "key" } },
    { link: { kind: "location", target: "lia" } },
    { link: { kind: "scene", target: p.scenes[0].id } },
  ]) {
    assert.equal(trackProblem(p, patch(change)), "wctInvalidLink")
    assert.strictEqual(setTrack(p, patch(change)), p)
  }
  assert.equal(trackProblem(p, { ...track, entryId: "missing" }), "wctInvalidLink")
  assert.equal(trackAssetUses(p, "pic"), 1)
  assert.equal(trackTargetUses(p, "character", "lia"), 1)
  assert.equal(trackTargetUses(p, "location", "lia"), 0)
})

test("a paragraph has zero-based authored order independent of script order and interleaving", () => {
  const [track] = story().worldTracks
  const atTake = (v) => v.events.filter((e) => e.blockId === "take").map((e) => e.id)
  assert.equal(trackEventPosition(track, track.events[3]), 1)
  const edit = setTrackEvent(track, { ...track.events[1], note: "Cover the key." })
  assert.deepEqual(
    edit.events.map((e) => e.id),
    track.events.map((e) => e.id),
  )
  assert.equal(edit.events[1].note, "Cover the key.")
  const insert = setTrackEvent(edit, { id: "check-key", blockId: "take", expected: "pocket", note: "" }, 1)
  assert.deepEqual(atTake(insert), ["hold", "check-key", "close"])
  const moved = moveTrackEvent(insert, "close", -1)
  assert.deepEqual(atTake(moved), ["hold", "close", "check-key"])
  assert.deepEqual(atTake(moveTrackEvent(moved, "hold", 2)), ["close", "check-key", "hold"])
  assert.strictEqual(moveTrackEvent(moved, "hold", -1), moved)
  assert.strictEqual(moveTrackEvent(moved, "later", 1), moved)
  assert.deepEqual(
    moved.events.filter((e) => e.blockId !== "take"),
    track.events.filter((e) => e.blockId !== "take"),
  )
  assert.deepEqual(atTake(removeTrackEvent(moved, "check-key")), atTake(track))
  const rebound = setTrackEvent(track, { ...track.events.at(-1), blockId: "take" })
  assert.deepEqual(atTake(rebound), ["hold", "close", "later"])
  assert.deepEqual(atTake(track), ["hold", "close"])
})

test("a split retains paragraph identity and deleting the tail detaches only its actions, with or without facts", () => {
  for (const facts of [undefined, [{ id: "f", events: [{ id: "read", blockId: "take" }] }]]) {
    const p = { ...story(), facts }
    const split = splitScene(p, p.scenes[0].id, "open", "The carriage")
    assert.equal(trackProblem(split, split.worldTracks[0]), undefined)
    assert.strictEqual(split.worldTracks, p.worldTracks)
    assert.equal(trackBlockUses(split, new Set(["take", "check"])), 3)
    assert.strictEqual(detachTrackBlocks(split, new Set(["other"])), split)
    const removed = removeScene(split, split.scenes[1].id)
    const [track] = removed.worldTracks
    assert.equal(trackProblem(removed, track), undefined)
    assert.deepEqual(
      track.events.filter((e) => e.blockId).map((e) => e.id),
      ["see"],
    )
    assert.deepEqual(track.events[1], {
      id: "hold",
      expected: "inside",
      next: "pocket",
      note: "Keep it out of sight.",
    })
    assert.equal(removed.facts?.[0].events[0].blockId, undefined)
    assert.equal(p.worldTracks[0].events[1].blockId, "take")
  }
})

test("entry deletion requires explicit track removal, while secondary records and images detach independently", () => {
  const p = story()
  assert.strictEqual(removeEntry(p, "key"), p)
  const cleared = removeEntry(removeTrack(p, "custody"), "key")
  assert.deepEqual(
    cleared.world.entries.map((entry) => entry.id),
    ["safe"],
  )
  const unlinked = removeEntry(p, "safe")
  assert.deepEqual(unlinked.worldTracks[0].states[0], { id: "inside", label: "Locked up", assetId: "pic" })
  const next = withoutWorldAsset(
    withoutTarget(withoutTarget(unlinked, "character", "lia"), "location", "platform"),
    "pic",
  )
  assert.deepEqual(
    next.worldTracks[0].states,
    p.worldTracks[0].states.map(({ id, label }) => ({ id, label })),
  )
  assert.strictEqual(next.worldTracks[0].events, p.worldTracks[0].events)
  assert.equal(trackProblem(next, next.worldTracks[0]), undefined)
  assert.equal(p.worldTracks[0].states[0].link.target, "safe")
})

test("at project limits, replacing in place remains legal but one extra track, state or event is rejected", () => {
  const p = story()
  p.worldTracks = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i),
    entryId: "key",
    title: "Key",
    notes: "",
    initial: i + "_0",
    states: Array.from({ length: 10 }, (_, j) => ({ id: i + "_" + j, label: String(j) })),
    events: Array.from({ length: 10 }, (_, j) => ({ id: i + "_" + j, expected: i + "_0", note: "" })),
  }))
  const [track] = p.worldTracks
  assert.equal(trackStateCount(p), 10000)
  assert.equal(trackEventCount(p), 10000)
  assert.equal(trackProblem(p, { ...track, notes: "The updated version" }), undefined)
  for (const change of [
    { id: "extra" },
    { states: [...track.states, { id: "extra", label: "Extra" }] },
    { events: [...track.events, { id: "extra", expected: track.initial, note: "" }] },
  ])
    assert.equal(trackProblem(p, { ...track, ...change }), "worldLimit")
  const states = Array.from({ length: 64 }, (_, i) => ({ id: "0_" + i, label: String(i) }))
  const reduced = { ...p, worldTracks: [] }
  assert.equal(trackProblem(reduced, { ...track, states }), undefined)
  assert.equal(
    trackProblem(reduced, { ...track, states: [...states, { id: "one", label: "One" }] }),
    "worldLimit",
  )
})

test("reference links resolve in both directions and deduplicate repeated paragraph events", () => {
  const p = story()
  const labels = (kind, targetId) => liveReference(p, { kind, targetId }).context.labels.map((e) => e.title)
  const from = labels("entry", "key")
  for (const title of ["Lia", "Platform", "Safe", "Safe drawing", "She pockets the key."])
    assert.ok(from.includes(title))
  assert.equal(from.filter((s) => s === "She pockets the key.").length, 1)
  for (const [kind, id] of [
    ["character", "lia"],
    ["entry", "safe"],
    ["location", "platform"],
    ["asset", "pic"],
    ["block", "take"],
    ["scene", p.scenes[0].id],
  ]) {
    assert.ok(labels(kind, id).includes("Key"))
  }
})

test("history recognizes ordered events, links and edits without exposing private notes", () => {
  const p = story()
  const [track] = p.worldTracks
  assert.deepEqual(worldHistory(p, structuredClone(p), t), [])
  const changes = worldHistory(p, setTrack(p, moveTrackEvent(track, "hold", 1)), t)
  assert.equal(changes[0].key, "edited")
  assert.match(changes[0].name, /Key.*Where is the key.*wctEvents/)
  assert.doesNotMatch(changes[0].name, /Director only|out of sight/)
  assert.match(worldHistory(p, withoutTarget(p, "character", "lia"), t)[0].name, /In hand.*worldLinks/)
  const removed = removeTrack(p, track.id)
  assert.equal(worldHistory(p, removed, t)[0].key, "removed")
  assert.equal(worldHistory(removed, p, t)[0].key, "added")
})

test("merge keeps a check and assignment atomic, identifies links and images and follows moved paragraphs", () => {
  const p = story()
  const edited = structuredClone(p)
  const [track] = edited.worldTracks
  track.states[0].link = { kind: "character", target: "lia" }
  delete track.states[0].assetId
  track.events[1].expected = "lost"
  track.events[1].next = "inside"
  track.events[1].note = "Check both pockets."
  const changes = resultChanges(p, edited)
  assert.deepEqual(changes.map((c) => c.path.at(-1)).sort(), ["$action", "assetId", "link", "note"])
  const describe = mergeContext(p, p, edited, t)
  const row = (key) => describe(changes.find((c) => c.path.at(-1) === key))
  assert.match(row("$action").latest, /wctExpected Lost.*wctNext Locked up/)
  assert.equal(row("$action").lineId, "take")
  assert.match(row("link").latest, /character.*Lia/)
  assert.equal(row("assetId").localAsset.name, "Safe drawing")
  const split = splitScene(edited, edited.scenes[0].id, "open", "Sleeper")
  const moved = mergeContext(p, split, p, t)(changes.find((c) => c.path.at(-1) === "$action"))
  assert.equal(moved.sceneId, split.scenes[1].id)
})

test("state dependencies, event order and deletions use the right track even with repeated IDs in other collections", () => {
  const p = story()
  p.events = [
    {
      id: "hold",
      title: "Unrelated chronology event",
      description: "",
      color: "#557799",
      status: "draft",
      duration: 0,
      characterIds: [],
      storylineIds: [],
      branch: "",
      after: [],
    },
  ]
  const changed = setTrack(p, moveTrackEvent(p.worldTracks[0], "hold", 1))
  const describe = mergeContext(p, p, changed, t)
  const order = resultChanges(p, changed).find((c) => c.kind === "order")
  const row = describe(order)
  assert.match(row.latest, /wctNext Lost/)
  assert.doesNotMatch(row.latest, /Unrelated chronology event/)
  const state = p.worldTracks[0].states[1]
  const view = describe({
    path: ["worldTracks", "custody", "states", "pocket", "$references"],
    kind: "dependency",
    base: state,
    local: null,
    latest: state,
  })
  assert.match(view.latest, /usage.*\n.*Where is the key.*In hand/)
  const deleted = resultChanges(p, removeTrack(p, "custody"))
  assert.equal(deleted.length, 9)
  assert.ok(deleted.every((c) => c.kind === "delete"))
})
