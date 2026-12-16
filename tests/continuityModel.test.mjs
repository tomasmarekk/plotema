import test from "node:test"
import assert from "node:assert/strict"
import {
  checkIndex,
  concerns,
  indexBeats,
  exampleRoute,
  filterBeats,
  outcomes,
  firstSplit,
} from "../src/continuityModel.ts"
import { mergeContext } from "../src/mergeContext.ts"
import { resultChanges } from "../src/mergeModel.ts"
import { makeProject, makeScene, removeScene, splitScene } from "../src/model.ts"
import { withChoice } from "../src/choicePathModel.ts"
import { setupTiming, lostBeatNames } from "../src/beatAnchors.ts"

const rule = { setups: ["clue"], mode: "all", required: true }
function fixture() {
  const p = makeProject("The journal", "Prelude")
  const a = makeScene("Library")
  const b = makeScene("Ballroom")
  a.id = "a"
  b.id = "b"
  p.startSceneId = "a"
  a.choices = [
    { id: "find", label: "Look", target: "b" },
    { id: "skip", label: "Look", target: "b" },
  ]
  b.choices = [{ id: "again", label: "Return", target: "a" }]
  p.scenes.push(a, b)
  p.storylines = [
    {
      id: "past",
      title: "A memory",
      summary: "",
      color: "#ee0099",
      status: "draft",
      beats: [
        { id: "clue", title: "A torn page", description: "A red rose", status: "draft", sceneId: "a" },
        { id: "reveal", title: "A signature", description: "", status: "draft", sceneId: "b", payoff: rule },
        {
          id: "loose",
          title: "A writer",
          description: "",
          status: "draft",
          payoff: { ...rule, required: false },
        },
      ],
    },
  ]
  return p
}
const first = { storylineId: "past", beatId: "reveal", issues: [], success: 1, complete: true }
const report = {
  routes: [null, { choice: "find", parent: 0 }],
  results: [first, { ...first, beatId: "loose", complete: false, success: undefined }],
  complete: false,
}

test("filter beats across storylines and distinguish unfinished checks from success", () => {
  const index = indexBeats(fixture())
  const checks = checkIndex(report)
  assert.deepEqual(
    filterBeats(index, checks, "all", " Red Rose ").map((row) => row.beat.id),
    ["clue"],
  )
  assert.equal(filterBeats(index, checks, "rules", "ballroom").length, 1)
  assert.equal(filterBeats(index, checks, "attention", "").length, 1)
  assert.deepEqual(
    index.outgoing.get("clue").map((item) => item.beat.id),
    ["reveal", "loose"],
  )
  assert.equal(filterBeats(index, checks, "rules", "", "other").length, 0)
  assert.equal(concerns(checks.get("loose")), true)
  assert.equal(concerns(checks.get("reveal")), false)
  assert.equal(concerns(undefined), false)
})
test("separate per-rule witnesses respect the entry scene, repeated scenes, and a zero-step success", () => {
  const p = fixture(),
    index = indexBeats(p)
  const result = checkIndex(report, {
    complete: true,
    results: [{ ...first, beatId: "loose" }],
    routes: [null, { parent: 0, choice: "skip" }, { parent: 1, choice: "again" }],
  })
  const a = result.get("reveal"),
    b = result.get("loose")
  const good = outcomes(a, index.byId.get("reveal"))[0]
  assert.deepEqual(exampleRoute(p, index, a, good).path, ["find"])
  assert.deepEqual(exampleRoute(p, index, b, good).path, ["skip"])
  const loop = exampleRoute(p, index, b, { code: "skipped", sceneId: "a", witness: 2 })
  assert.deepEqual(
    loop.steps.map((step) => step.scene.id),
    ["a", "b", "a"],
  )
  const root = outcomes({ ...a, result: { ...first, success: 0 } }, index.byId.get("clue"))[0]
  assert.deepEqual(exampleRoute(p, index, b, root).path, [])
  assert.equal(exampleRoute(p, index, a, { ...good, witness: 2 }), undefined)
  assert.equal(exampleRoute(p, index, b, { ...good, sceneId: "a" }), undefined)
  const invalid = { ...b, routes: [null, { parent: 0, choice: "again" }] }
  assert.equal(exampleRoute(p, index, invalid, good), undefined)
})
test("compare choice identity rather than captions or scene titles, including prefix paths", () => {
  assert.equal(firstSplit(["find"], ["skip"]), 1)
  assert.equal(firstSplit([], []), undefined)
  assert.equal(firstSplit(["find", "again"], ["find", "again", "skip"]), 3)
  assert.equal(firstSplit(["find", "again", "find"], ["find", "again", "skip"]), 3)
})
test("merge preview groups setup requirements and identifies dependency conflicts by beat name", () => {
  const base = fixture()
  const next = structuredClone(base)
  assert.deepEqual(resultChanges(base, next), [])
  const b = next.storylines[0].beats[1]
  b.payoff.mode = "any"
  b.payoff.required = false
  const delta = resultChanges(base, next)
  assert.equal(delta.length, 1)
  assert.deepEqual(delta[0].path, ["storylines", "past", "beats", "reveal", "payoff"])
  const explain = mergeContext(base, base, next, (key) => key)
  const change = explain(delta[0])
  assert.equal(change.field, "ctTitle")
  assert.match(change.local, /ctAllSet · A torn page · ctRequired/)
  assert.match(change.latest, /ctAnySet · A torn page · ctOptional/)
  const conflict = explain({
    ...delta[0],
    path: ["storylines", "past", "beats", "$payoffs"],
    local: [{ id: "clue" }, { id: "reveal", payoff: rule }],
    base: [],
    latest: [],
  })
  assert.match(conflict.local, /A signature · ctAllSet · A torn page/)
  assert.equal(conflict.field, "ctTitle")
})

test("cross-story dependency conflicts distinguish identical beat titles by storyline", () => {
  const p = fixture()
  p.storylines.push({
    ...p.storylines[0],
    id: "later",
    title: "A dream",
    beats: [{ ...p.storylines[0].beats[0], id: "echo" }],
  })
  const payoff = { ...rule, setups: ["echo"], origins: { echo: "later" } }
  const explain = mergeContext(p, p, p, (key) => key)
  const conflict = explain({
    kind: "dependency",
    path: ["storylines", "$payoffs"],
    local: [{ id: "clue", payoff }],
    latest: [],
    base: [],
  })
  assert.equal(conflict.field, "ctTitle")
  assert.equal(conflict.title, "storylines")
  assert.match(conflict.local, /A memory · A torn page · ctAllSet · A dream · A torn page/)
  const index = indexBeats(p)
  assert.equal(index.byId.get("echo").story.title, "A dream")
})

function anchored() {
  const p = fixture()
  const a = p.scenes.find((s) => s.id === "a")
  a.blocks = [
    { id: "one", kind: "dialogue", speaker: "ash", text: "Did you see it?" },
    { id: "two", kind: "dialogue", speaker: "kit", text: "The red ink." },
  ]
  const [clue, reveal, loose] = p.storylines[0].beats
  clue.anchor = { kind: "line", id: "two" }
  reveal.sceneId = loose.sceneId = "a"
  reveal.anchor = { kind: "choice", id: "find" }
  loose.anchor = { kind: "line", id: "one" }
  return { p, a, clue, reveal, loose }
}

test("splitting a scene carries each beat with its paragraph or outgoing choice", () => {
  const { p, clue, reveal } = anchored()
  const next = splitScene(p, "a", "one", "After")
  const tail = next.scenes.find((s) => s.title === "After")
  const beats = next.storylines[0].beats
  assert.deepEqual(
    beats.map((b) => b.sceneId),
    [tail.id, tail.id, "a"],
  )
  assert.deepEqual(beats[0].anchor, clue.anchor)
  assert.deepEqual(beats[1].anchor, reveal.anchor)
  assert.equal(clue.sceneId, "a")
})

test("only deleting a referenced choice or its destination clears the placement and keeps the payoff", () => {
  const { p, a, clue, reveal } = anchored()
  const skip = withChoice(p, a, a.choices[1], null)
  assert.deepEqual(skip.storylines, p.storylines)
  assert.deepEqual(lostBeatNames(p, "b"), ["A signature · A memory"])
  for (const next of [withChoice(p, a, a.choices[0], null), removeScene(p, "b")]) {
    const [line, choice] = next.storylines[0].beats
    assert.deepEqual(line, clue)
    assert.equal(choice.sceneId, undefined)
    assert.equal(Object.hasOwn(choice, "anchor"), false)
    assert.deepEqual(choice.payoff, rule)
  }
  assert.equal(reveal.anchor.id, "find")
})

test("timing hints respect line order across stories, concurrent speech and departures", () => {
  const { a, clue, reveal, loose } = anchored()
  assert.equal(setupTiming(a, clue)(loose, false, false), undefined)
  assert.equal(setupTiming(a, loose)(clue, true, true), "peLater")
  assert.equal(setupTiming(a, clue)(reveal, true, true), "baReturn")
  assert.equal(setupTiming(a, reveal)(clue, false, false), undefined)
  assert.equal(
    setupTiming(a, reveal)({ ...reveal, anchor: { kind: "choice", id: "skip" } }, true, true),
    "baReturn",
  )
  a.blocks[1].dualWith = "one"
  assert.equal(setupTiming(a, clue)(loose, true, true), "baParallel")
  assert.equal(setupTiming(a, loose)(clue, false, false), "baParallel")
})

test("choice witnesses include their destination and search includes the anchored text", () => {
  const { p } = anchored()
  const index = indexBeats(p, (key) => key)
  const checks = checkIndex(report)
  const result = checks.get("reveal")
  const [good] = outcomes(result, index.byId.get("reveal"))
  assert.equal(good.sceneId, "b")
  assert.deepEqual(exampleRoute(p, index, result, good).path, ["find"])
  assert.deepEqual(
    filterBeats(index, checks, "all", "red ink").map((row) => row.beat.id),
    ["clue"],
  )
  assert.equal(concerns({ result: { ...first, issues: [{ code: "needsPath" }] } }), false)
})

test("merge preview describes a change of moment as one placement with readable text", () => {
  const { p, reveal } = anchored()
  const next = structuredClone(p)
  next.storylines[0].beats[0].anchor = reveal.anchor
  const delta = resultChanges(p, next)
  assert.equal(delta.length, 1)
  assert.deepEqual(delta[0].path, ["storylines", "past", "beats", "clue", "$placement"])
  const change = mergeContext(p, p, next, (key) => key)(delta[0])
  assert.equal(change.field, "baAt")
  assert.match(change.local, /Library.*red ink/)
  assert.match(change.latest, /Library.*Look/)
})
