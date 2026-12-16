import test from "node:test"
import assert from "node:assert/strict"
import { indexBeats } from "../src/continuityModel.ts"
import { anchorKey } from "../src/beatAnchors.ts"
import {
  accepts,
  atPlace,
  needsMove,
  nearbyBeats,
  placeBeat,
  preferredStory,
  sceneMarks,
} from "../src/scriptBeats.ts"

const line = { kind: "line", id: "same" }
const exit = { kind: "choice", id: "same" }
const scene = {
  id: "dock",
  title: "Docks",
  heading: "EXT.",
  blocks: [{ id: "same", text: "A flash of red.", speaker: "" }],
  choices: [{ id: "same", label: "Wait", target: "ferry" }],
}
const here = { sceneId: "dock", anchor: line }
const point = {
  id: "signal",
  title: "Flare",
  status: "review",
  description: "A red signal",
  ...here,
  payoff: { setups: ["spark"], mode: "all", required: true },
}
const story = {
  id: "lights",
  title: "Éclairage",
  color: "#e3e1ff",
  beats: [
    { id: "aboard", title: "Sound", sceneId: "ferry" },
    point,
    { id: "wait", title: "Wait", sceneId: "dock", anchor: exit },
    { id: "spark", title: "Spark" },
    { id: "meeting", title: "Flare", sceneId: "dock" },
  ],
}
const second = {
  id: "secret",
  title: "Secret",
  beats: [{ ...point, id: "echo", payoff: undefined }],
  color: "#889911",
}
const stories = [story, second]
const index = indexBeats(
  {
    storylines: stories,
    scenes: [scene, { ...scene, id: "ferry", title: "Ferry", blocks: [], choices: [] }],
    characters: [],
  },
  (key) => key,
)

test("line and choice markers distinguish equal IDs and keep same-titled beats in separate stories", () => {
  const marks = sceneMarks(stories, "dock")
  assert.deepEqual(marks.get(anchorKey(line)), {
    color: story.color,
    names: ["Flare · Éclairage", "Flare · Secret"],
  })
  assert.deepEqual(marks.get(anchorKey(exit)).names, ["Wait · Éclairage"])
  assert.equal(sceneMarks(stories, "ferry").size, 0)
  assert.ok(atPlace(point, here))
  assert.ok(!atPlace(point, { sceneId: "dock", anchor: exit }))
  assert.ok(!atPlace(point, { sceneId: "ferry", anchor: line }))
})

test("direct links refine whole scenes or place loose beats and moves require confirmation", () => {
  const [far, linked, other, loose, whole] = story.beats
  assert.deepEqual(
    story.beats.map((b) => needsMove(b, here)),
    [true, false, true, false, false],
  )
  assert.equal(needsMove(linked, { sceneId: "dock" }), true)
  const next = placeBeat(story, "signal", scene, exit)
  assert.equal(next.beats[1].anchor, exit)
  assert.equal(next.beats[1].payoff, point.payoff)
  assert.equal(next.beats[1].status, "review")
  assert.equal(point.anchor, line)
  assert.deepEqual(
    next.beats.filter((b) => b.id !== "signal"),
    [far, other, loose, whole],
  )
  assert.equal(placeBeat(story, "signal", scene, line), story)
  const broad = placeBeat(next, "signal", scene)
  assert.equal(broad.beats[1].sceneId, "dock")
  assert.equal(Object.hasOwn(broad.beats[1], "anchor"), false)
  assert.equal(placeBeat(story, "spark", scene, line).beats[3].sceneId, "dock")
})

test("invalid targets and missing beats never silently move a placement", () => {
  const elsewhere = { ...scene, id: "ferry", blocks: [] }
  assert.equal(accepts(elsewhere, line), false)
  assert.equal(placeBeat(story, "signal", elsewhere, line), story)
  assert.equal(placeBeat(story, "removed", scene, line), story)
  assert.equal(placeBeat(story, "wait", scene, { ...exit, id: "missing" }), story)
})

test("offer nearest beats first and match accent-insensitive story, scene and excerpt searches", () => {
  const ids = (rows) => rows.map((r) => r.beat.id)
  const matches = (query, track = "") => nearbyBeats(index, here, track, query)
  assert.deepEqual(ids(matches("").candidates), ["meeting", "spark", "wait", "aboard"])
  assert.deepEqual(ids(matches("eclairage").candidates), ["meeting", "spark", "wait", "aboard"])
  assert.deepEqual(ids(matches("ferry").candidates), ["aboard"])
  assert.deepEqual(ids(matches("ferry", "secret").linked), ["signal", "echo"])
  assert.deepEqual(ids(matches("", "secret").candidates), [])
  assert.deepEqual(ids(nearbyBeats(index, { sceneId: "dock", anchor: exit }, "lights", "flash").candidates), [
    "signal",
  ])
})

test("prefer the active story among those in the scene and allow an empty outline", () => {
  const none = { id: "other", beats: [] }
  assert.equal(preferredStory([none, ...stories], scene, "other"), story)
  assert.equal(preferredStory(stories, scene, "secret"), second)
  assert.equal(preferredStory([none, story], { ...scene, storylineIds: ["other"] }, "other"), none)
  assert.equal(preferredStory(stories, { ...scene, id: "yard" }, "secret"), second)
  assert.equal(preferredStory(undefined, scene), undefined)
})
