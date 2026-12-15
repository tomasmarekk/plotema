import assert from "node:assert/strict"
import test from "node:test"
import { makeBlock, makeChoice, makeProject, makeScene } from "../src/model.ts"
import { segments, translate } from "../src/localization.ts"
import { memoryIndex } from "../src/translationMemory.ts"

const source = "Follow {guide}."
const wording = "Stay with {guide}."
const translations = (text = wording, status = "final", locale = "en-GB") => ({
  [locale]: { text, status },
})

function scene(
  id,
  values,
  {
    speaker = "pilgrim",
    listener = "guide",
    direction = "Call across the water",
    cue = "quietly",
    text = source,
    kind = "dialogue",
  } = {},
) {
  const scene = makeScene(id)
  scene.blocks = [
    { ...makeBlock("parenthetical", cue), id: id + "-cue" },
    { ...makeBlock(kind, text, speaker), id, meta: { direction, listener, translations: values } },
  ]
  return scene
}

function script(...scenes) {
  const project = makeProject("Footsteps", "Harbor")
  project.scenes = scenes
  project.characters = [
    { id: "guide", name: "Alex" },
    { id: "pilgrim", name: "Robin" },
  ]
  return project
}

function lines(...scenes) {
  return segments(script(...scenes), "en-gb").filter((s) => s.row.entry.kind !== "parenthetical")
}

test("exact reuse crosses scenes and locale case, writes a draft without modifying existing translations", () => {
  const p = script(scene("dock", translations()), scene("station"))
  const entries = segments(p, "en-gb")
  const lookup = memoryIndex(entries)
  const empty = entries.find((s) => s.id === "station")
  const text = lookup.suggestion(empty)
  assert.equal(text, wording)
  const result = translate(p, [{ segment: empty, text }])
  assert.notEqual(result, p)
  assert.equal(result.scenes[0], p.scenes[0])
  assert.deepEqual(result.scenes[1].blocks[1].meta.translations, translations(wording, "draft", "en-gb"))
  assert.equal(p.scenes[1].blocks[1].meta.translations, undefined)
  assert.deepEqual(
    lookup.matches(empty).map((c) => [c.segment.id, c.text, c.sameContext]),
    [["dock", wording, true]],
  )
})

test("memory excludes nonfinal, blank, wrong-language and changed-source translations", () => {
  const [target, ...others] = lines(
    scene("target"),
    scene("draft", translations(wording, "draft")),
    scene("review", translations(wording, "review")),
    scene("empty", translations("\t\u3000\n")),
    scene("locale", translations(wording, "final", "en-US")),
    ...["follow {guide}.", "Follow {Guide}.", source + " ", source + "\n", "Follow {guide}!"].map(
      (text, index) => scene("revision-" + index, translations(), { text }),
    ),
  )
  const foreign = segments(script(scene("foreign", translations(wording, "final", "en-US"))), "en-US")
  const lookup = memoryIndex([target, ...others, ...foreign])
  assert.equal(lookup.suggestion(target), undefined)
  assert.deepEqual(lookup.matches(target), [])
})

test("source-only matches are manually reusable but cannot prefill another speaker, listener, direction, cue or kind", () => {
  const [target, ...others] = lines(
    scene("empty"),
    scene("other-speaker", translations("First"), { speaker: "guide" }),
    scene("other-listener", translations("Second"), { listener: "" }),
    scene("other-direction", translations("Third"), { direction: "Call across the water " }),
    scene("other-cue", translations("Fourth"), { cue: "loudly" }),
    scene("other-kind", translations("Fifth"), { kind: "action" }),
    scene("bom", translations("Sixth"), { cue: "\uFEFFquietly" }),
  )
  const choices = memoryIndex(others)
  assert.equal(choices.suggestion(target), undefined)
  assert.deepEqual(
    choices.matches(target).map((c) => c.text),
    ["First", "Second", "Third", "Fourth", "Fifth", "Sixth"],
  )
  assert.ok(choices.matches(target).every((c) => !c.sameContext))
  const approved = lines(scene("same", translations(), { cue: "\u0085 quietly \n" }))
  const all = memoryIndex([...others, ...approved])
  assert.equal(all.suggestion(target), wording)
  assert.equal(all.matches(target)[0].segment, approved[0])
  assert.equal(all.matches(target)[0].sameContext, true)
})

test("only immediately preceding parentheticals qualify and only on dialogue", () => {
  const amended = scene("amended", translations(), { cue: "whispering" })
  amended.blocks.splice(1, 0, makeBlock("action", "Pause."))
  const [target, noCue] = lines(scene("target"), scene("none", undefined, { cue: "" }))
  const lookup = memoryIndex(lines(amended))
  assert.equal(lookup.suggestion(target), undefined)
  assert.equal(lookup.suggestion(noCue), wording)
  const [a, b] = lines(
    scene("a", translations(), { kind: "action" }),
    scene("b", undefined, { kind: "action", cue: "aside" }),
  )
  assert.equal(memoryIndex([a, b]).suggestion(b), wording)
})

test("live self is excluded but a historical translation with the same stable ID is attributed to its revision", () => {
  const [live, changed, empty] = lines(
    scene("entry", translations()),
    scene("working", translations("Pending", "draft")),
    scene("later"),
  )
  const past = lines(scene("entry", translations("Go with {guide}.")))
  const before = memoryIndex([live, changed])
  assert.deepEqual(before.matches(live), [])
  assert.equal(before.suggestion(live), undefined)
  assert.equal(before.suggestion(changed), undefined)
  assert.equal(before.matches(changed)[0].segment, live)
  const history = memoryIndex([live, changed], past, 5)
  assert.deepEqual(
    history.matches(live).map((c) => [c.text, c.revision]),
    [["Go with {guide}.", 5]],
  )
  assert.equal(history.suggestion(empty), undefined)
  assert.deepEqual(
    history.matches(empty).map((c) => c.revision),
    [undefined, 5],
  )
  const restored = lines(scene("entry"))[0]
  assert.equal(memoryIndex([restored], past, 5).suggestion(restored), "Go with {guide}.")
})

test("identical approvals collapse to one suggestion, favoring a different current row over historical copies", () => {
  const [a, b, target] = lines(scene("a", translations()), scene("b", translations()), scene("empty"))
  const lookup = memoryIndex([a, b, target], [a, b], 15)
  assert.equal(lookup.suggestion(target), wording)
  assert.deepEqual(
    lookup.matches(a).map((c) => c.segment.id),
    ["b"],
  )
  assert.deepEqual(
    lookup.matches(target).map((c) => c.segment.id),
    ["a"],
  )
})

test("choice destinations and journal parent objective IDs distinguish equal words across unit types", () => {
  const p = makeProject("Current", "Source")
  const start = p.scenes[0],
    end = makeScene("End")
  p.scenes.push(end)
  start.choices = [
    { ...makeChoice(end.id, source), translations: translations("Turn left.") },
    makeChoice(end.id, source),
    makeChoice(start.id, source),
  ]
  p.objectives = [
    {
      id: "visit",
      title: source,
      translations: translations("Explore."),
      stages: [
        { id: "enter", text: source, translations: translations("Follow the leader.") },
        { id: "follow", text: source },
      ],
    },
    { id: "find", title: source, stages: [{ id: "check", text: source }] },
  ]
  const items = segments(p, "en-GB")
  const lookup = memoryIndex(items)
  const suggested = (id) => lookup.suggestion(items.find((s) => s.id === id))
  assert.equal(suggested(start.choices[1].id), "Turn left.")
  assert.equal(suggested(start.choices[2].id), undefined)
  assert.equal(suggested("find"), "Explore.")
  assert.equal(suggested("follow"), "Follow the leader.")
  assert.equal(suggested("check"), undefined)
})

test("large repeated lines keep manual choices bounded and conflicts outside the visible page still block reuse", () => {
  const [base, empty] = lines(scene("one", translations()), scene("missing"))
  const list = Array.from({ length: 10000 }, (_, i) => ({ ...base, key: "block:" + i, id: String(i) }))
  const exact = memoryIndex(list)
  for (const entry of list) assert.equal(exact.matches(entry).length, 1)
  assert.equal(exact.suggestion(empty), wording)
  const different = memoryIndex(list.map((s) => ({ ...s, text: s.id })))
  assert.equal(different.matches(empty).length, 8)
  assert.equal(different.suggestion(empty), undefined)
  const last = memoryIndex([...list, { ...base, text: "Another wording." }])
  assert.equal(last.matches(empty).length, 2)
  assert.equal(last.suggestion(empty), undefined)
})
