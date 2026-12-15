import test from "node:test"
import assert from "node:assert/strict"
import {
  timeBands,
  pictureTrack,
  splicePanel,
  revise,
  trim,
  roll,
  draftShots,
  withShots,
} from "../src/pictureTrack.ts"
const panel = (id, durationMs) => ({ id, durationMs, imageId: "portrait", action: id, lineId: "line" })
const scene = () => ({
  id: "night",
  blocks: [{ id: "a" }, { id: "b", speaker: "sam" }, { id: "c" }],
  shots: [
    { id: "one", minutes: 7, setup: "Dolly", panels: [panel("a", 400), panel("b", 400)] },
    { id: "two", minutes: 11, setup: "", panels: [panel("c", 100)] },
    { id: "three", minutes: 2, setup: "Dolly", panels: [panel("d", 300)] },
  ],
})
test("picture edit uses half-open ranges, holds the final still, and keeps setup order independent", () => {
  const cut = pictureTrack(scene().shots)
  assert.equal(cut.at(399).panel.id, "a")
  assert.equal(cut.at(400).panel.id, "b")
  assert.equal(cut.at(1201).panel.id, "d")
  assert.equal(pictureTrack([]).at(0), undefined)
  assert.deepEqual(
    cut.bySetup.map((f) => [f.panel.id, f.start]),
    [
      ["a", 0],
      ["b", 400],
      ["d", 900],
      ["c", 800],
    ],
  )
  assert.equal(cut.minutes, 20)
  assert.equal(cut.duration, 1200)
  assert.equal(
    pictureTrack([
      { ...scene().shots[0], panels: Array.from({ length: 3000 }, (_, i) => panel(String(i), 3600000)) },
    ]).at(10799999999).index,
    2999,
  )
})
test("splitting a panel preserves both its references and the cut length, separating it keeps the panel IDs", () => {
  const orig = scene(),
    shots = orig.shots,
    f = pictureTrack(shots).at(409)
  assert.equal(splicePanel(shots, f, 400), shots)
  const split = splicePanel(shots, f, 409)
  const cut = pictureTrack(split)
  assert.deepEqual(
    cut.frames.map((f) => f.panel.durationMs),
    [400, 9, 391, 100, 300],
  )
  assert.equal(cut.at(409).panel.imageId, "portrait")
  assert.equal(cut.byId.size, 5)
  const separated = revise(split, cut.at(409), "newShot")
  assert.equal(separated[1].panels[0].id, cut.at(409).panel.id)
  assert.equal(pictureTrack(separated).minutes, 20)
  assert.deepEqual(revise(separated, pictureTrack(separated).at(409), "join"), split)
  assert.deepEqual(orig, scene())
})
test("ripple trim and rolling cuts preserve script cue timings, reject invalid edges and handle cuts within shots", () => {
  const s = scene(),
    p = { scenes: [s] },
    shots = s.shots,
    cut = pictureTrack(shots)
  const change = roll(shots, cut, cut.at(400), 301)
  assert.deepEqual(
    change[0].panels.map((x) => x.durationMs),
    [301, 499],
  )
  assert.equal(pictureTrack(change).duration, 1200)
  assert.equal(roll(shots, cut, cut.at(800), 900), shots)
  assert.equal(roll(shots, cut, cut.at(800), 786)[1].panels[0].durationMs, 114)
  const edited = withShots(p, s, trim(shots, cut.at(400), 500))
  assert.equal(edited.scenes[0].blocks, s.blocks)
  assert.equal(pictureTrack(edited.scenes[0].shots).duration, 1300)
  for (const ms of [0, -5, 1.3, 3600001, NaN]) assert.equal(trim(shots, cut.at(400), ms), shots)
  assert.equal(withShots(p, s, []).scenes[0].shots, undefined)
  assert.deepEqual(s, scene())
})
test("move, duplicate and delete operations preserve unedited panels and reject a stale selection", () => {
  const shots = scene().shots,
    cut = pictureTrack(shots),
    f = cut.at(0)
  const copy = revise(shots, f, "clone")
  assert.equal(pictureTrack(copy).byId.size, 6)
  assert.equal(new Set(copy.map((s) => s.id)).size, 4)
  assert.equal(revise(shots, f, "panelRight")[0].panels[1], f.panel)
  assert.equal(revise(shots, f, "later")[1], f.shot)
  assert.equal(revise(shots, f, "earlier"), shots)
  assert.equal(revise(shots, cut.at(800), "removePanel"), shots)
  assert.equal(revise(shots, f, "removePanel")[0].panels.length, 1)
  assert.equal(revise(shots, f, "removeShot")[0], shots[1])
  assert.equal(revise(copy, cut.at(800), "removeShot"), copy)
})
test("drafts align to cue boundaries including gaps, coincident starts and the longest overlapping voice", () => {
  const s = scene(),
    cues = [
      { startMs: 150, endMs: 200, lineId: "a" },
      { startMs: 300, endMs: 900, lineId: "b" },
      { startMs: 300, endMs: 510, lineId: "c" },
    ]
  const draft = draftShots(s, { cues }, 0, 2)
  assert.deepEqual(
    draft.map((x) => x.panels[0].durationMs),
    [300, 300, 300],
  )
  assert.deepEqual(
    draft.map((x) => x.castIds),
    [[], ["sam"], []],
  )
  assert.equal(draftShots(s, { cues }, 2, 2)[0].panels[0].durationMs, 210)
  assert.equal(draftShots(s, { cues }, 1, 0).length, 0)
  assert.equal(draftShots({ ...s, shots: Array(1000).fill(s.shots[0]) }, { cues }, 1, 1).length, 0)
  assert.equal(draftShots(s, { cues: cues.toReversed() }, 0, 2).length, 0)
  assert.deepEqual(s, scene())
})

test("fit zoom bounds dense marks but preserves the final cue and millisecond resolution when zoomed", () => {
  const cues = Array.from({ length: 30000 }, (_, i) => ({ startMs: i * 1500, endMs: (i + 1) * 1500 }))
  const bands = timeBands(cues, 1 / 30000, 0, 1500)
  assert.ok(bands.length < 200)
  assert.equal(
    bands.reduce((n, x) => n + x.count, 0),
    cues.length,
  )
  assert.equal(bands.at(-1).end, 1500)
  const close = timeBands(cues, 1, 1, 1499)
  assert.deepEqual(close, [{ first: cues[0], start: 0, end: 1500, count: 1 }])
  const overlap = timeBands(
    [
      { start: 4, end: 10 },
      { start: 4, end: 17 },
      { start: 30, end: 31 },
    ],
    1,
    0,
    20,
  )
  assert.equal(overlap.length, 1)
  assert.equal(overlap[0].end, 17)
})
