import test from "node:test"
import assert from "node:assert/strict"
import { revisionImpact } from "../src/impact.ts"
import { makeScene, makeProject, makeBlock, makeChoice } from "../src/model.ts"

function versions() {
  const before = makeProject("Night train", "Platform")
  const [scene] = before.scenes
  const arrival = makeScene("Arrival")
  arrival.blocks = [{ ...makeBlock("dialogue", "Yes.", "a"), id: "reply" }]
  before.scenes.push(arrival)
  before.characters = [
    { id: "a", name: "Alex", description: "", color: "#aaaaaa" },
    { id: "b", name: "Alex", description: "", color: "#bbbbbb" },
  ]
  scene.blocks = [
    { ...makeBlock("action", "It rains."), id: "rain" },
    { ...makeBlock("dialogue", "Yes.", "a"), id: "yes" },
  ]
  scene.choices = [{ ...makeChoice(arrival.id, "Board"), id: "train" }]
  const after = structuredClone(before)
  after.revision++
  return { before, after, scene: after.scenes[0] }
}

test("saved metadata, scene and character renames do not send every line back to production", () => {
  const { before, after, scene } = versions()
  after.title = "Evening train"
  after.characters[0].name = "Ola"
  after.scenes[1].title = "Station"
  scene.title = "Departures"
  scene.status = "final"
  assert.deepEqual(revisionImpact(before, after), [])
})

test("reassigning a speaker needs VO review even for the same words and display name", () => {
  const { before, after, scene } = versions()
  scene.blocks[1].speaker = "b"
  const changes = revisionImpact(before, after)
  assert.equal(changes.length, 1)
  const [change] = changes
  assert.equal(change.id, "yes")
  assert.equal(change.status, "edited")
  assert.equal(change.voice, true)
  assert.equal(change.before.speakerId, "a")
  assert.equal(change.after.speakerId, "b")
  assert.equal(change.after.position, 2)
})

test("stable IDs distinguish identical dialogue, even after additions and removals", () => {
  const { before, after, scene } = versions()
  scene.blocks.unshift({ ...makeBlock("dialogue", "Yes.", "a"), id: "intro" })
  scene.blocks[1].text = "The rain stops."
  after.scenes[1].blocks.pop()
  assert.deepEqual(
    revisionImpact(before, after).map((c) => [c.id, c.status, c.voice]),
    [
      ["intro", "added", true],
      ["rain", "edited", false],
      ["reply", "removed", true],
    ],
  )
})

test("a change to the cue affects its following dialogue without changing the words", () => {
  const { before, after, scene } = versions()
  scene.blocks.splice(1, 0, makeBlock("parenthetical", "whispering"))
  const voices = revisionImpact(before, after).filter((c) => c.voice)
  assert.equal(voices.length, 1)
  assert.equal(voices[0].id, "yes")
  assert.equal(voices[0].after.direction, "whispering")
  scene.blocks[1].text = "   "
  assert.equal(
    revisionImpact(before, after).some((c) => c.voice),
    false,
  )
})

test("changing a paragraph into or out of dialogue or editing the words affects VO", () => {
  for (const patch of [{ kind: "action", speaker: "" }, { text: "Not yet." }, { speaker: "" }]) {
    const { before, after, scene } = versions()
    Object.assign(scene.blocks[1], patch)
    for (const [a, b] of [
      [before, after],
      [after, before],
    ]) {
      const [change] = revisionImpact(a, b)
      assert.equal(change.id, "yes")
      assert.equal(change.voice, true)
      assert.equal(change.before.text, a.scenes[0].blocks[1].text)
      assert.equal(change.after.text, b.scenes[0].blocks[1].text)
    }
  }
})

test("choices include label, destination, condition and effect edits independently", () => {
  for (const key of ["label", "target", "condition", "effect"]) {
    const { before, after, scene } = versions()
    scene.choices[0][key] = key === "target" ? scene.id : "ticket"
    const changes = revisionImpact(before, after)
    assert.equal(changes.length, 1)
    const [change] = changes
    assert.equal(change.id, "train")
    assert.equal(change.voice, false)
    assert.equal(change.before.destination, "Arrival")
    assert.equal(change.after.destination, key === "target" ? "Platform" : "Arrival")
  }
})

function ruleVersions() {
  const { before } = versions()
  before.variables = [
    { id: "coins", name: "Coins", description: "", kind: "number", min: 0, max: 10, initial: 1 },
    { id: "pass", name: "Pass", description: "", kind: "switch", initial: 0 },
    { id: "seat", name: "Seat", description: "", kind: "enum", options: ["Window", "Aisle"], initial: 0 },
  ]
  const original = before.scenes[0].choices[0]
  original.condition = "ready"
  original.effect = "!waiting"
  original.logic = {
    mode: "all",
    tests: [
      { variable: "coins", op: "ge", value: 3 },
      { variable: "pass", op: "eq", value: 1 },
    ],
    effects: [
      { variable: "coins", op: "add", value: -3 },
      { variable: "seat", op: "set", value: 1 },
    ],
  }
  const after = structuredClone(before)
  after.revision++
  return { before, after, choice: after.scenes[0].choices[0] }
}

test("typed choice rules use each revision's labels alongside legacy flags", () => {
  const { before, after, choice } = ruleVersions()
  after.variables[0].name = "Credits"
  choice.logic.mode = "any"
  choice.logic.tests[0].value = 4
  choice.logic.effects[1] = { variable: "pass", op: "toggle", value: 0 }
  const t = (key) => ({ onValue: "Enabled", toggleValue: "Invert" })[key]
  const changes = revisionImpact(before, after, t)
  assert.equal(changes.length, 1)
  const [change] = changes
  assert.equal(change.id, "train")
  assert.equal(change.before.condition, "ready ∧ (Coins ≥ 3 ∧ Pass = Enabled)")
  assert.equal(change.after.condition, "ready ∧ (Credits ≥ 4 ∨ Pass = Enabled)")
  assert.equal(change.before.effect, "!waiting · Coins − 3 · Seat ← Aisle")
  assert.equal(change.after.effect, "!waiting · Credits − 3 · Invert Pass")
  assert.equal(change.voice, false)
  assert.deepEqual(change.translations, [])
})

test("each change of operator, operand, test mode, effect or legacy flag affects the existing choice", () => {
  for (const edit of [
    (c) => (c.logic.tests[0].op = "gt"),
    (c) => (c.logic.tests[0].value = 4),
    (c) => (c.logic.mode = "any"),
    (c) => (c.logic.effects[1].value = 0),
    (c) => (c.logic.effects[0] = { variable: "coins", op: "set", value: 3 }),
    (c) => c.logic.tests.pop(),
    (c) => c.logic.effects.pop(),
    (c) => (c.effect = "waiting"),
    (c) => (c.condition = "!ready"),
    (c) => delete c.logic,
  ]) {
    const { before, after, choice } = ruleVersions()
    edit(choice)
    for (const [a, b] of [
      [before, after],
      [after, before],
    ]) {
      const changes = revisionImpact(a, b)
      assert.deepEqual(
        changes.map((c) => [c.id, c.status, c.sourceChanged, c.voice]),
        [["train", "edited", true, false]],
      )
    }
  }
})

test("replacing a variable with a namesake remains visible for conditions and effects separately", () => {
  for (const [key, index, field] of [
    ["pass", 1, "tests"],
    ["seat", 2, "effects"],
  ]) {
    const { before, after, choice } = ruleVersions()
    after.variables[index].id = "replacement"
    choice.logic[field][1].variable = "replacement"
    const [change] = revisionImpact(before, after)
    assert.equal(change.id, "train")
    assert.equal(change.before.condition, change.after.condition)
    assert.equal(change.before.effect, change.after.effect)
    assert.equal(change.before.choice.logic[field][1].variable, key)
    assert.equal(change.after.choice.logic[field][1].variable, "replacement")
  }
})

test("variable metadata and serialized key order alone do not mark referencing choices as edited", () => {
  const { before, after, choice } = ruleVersions()
  after.variables[0].name = "Credits"
  after.variables[2].options[1] = "Middle"
  after.variables[2].initial = 1
  choice.logic.tests[0] = { value: 3, variable: "coins", op: "ge" }
  choice.logic.effects[1] = { op: "set", value: 1, variable: "seat" }
  assert.deepEqual(revisionImpact(before, after), [])
})

test("single-test mode and list index changes survive identical condition and effect text", () => {
  const { before, after, choice } = ruleVersions()
  before.scenes[0].choices[0].logic.tests.pop()
  choice.logic.tests.pop()
  choice.logic.mode = "any"
  const [mode] = revisionImpact(before, after)
  assert.equal(mode.before.condition, mode.after.condition)
  assert.equal(mode.after.choice.logic.mode, "any")
  choice.logic.mode = "all"
  after.variables[2].options.reverse()
  choice.logic.effects[1].value = 0
  const [value] = revisionImpact(before, after)
  assert.equal(value.before.effect, value.after.effect)
  assert.equal(value.before.choice.logic.effects[1].value, 1)
  assert.equal(value.after.choice.logic.effects[1].value, 0)
})

test("replacing a choice with identical content but a new ID records removal and addition", () => {
  const { before, after, scene } = versions()
  scene.choices[0].id = "platform"
  assert.deepEqual(
    revisionImpact(before, after).map((c) => [c.id, c.status]),
    [
      ["platform", "added"],
      ["train", "removed"],
    ],
  )
})

test("reordering or moving between scenes carries both locations without new VO work", () => {
  const { before, after, scene } = versions()
  scene.blocks.reverse()
  assert.deepEqual(
    revisionImpact(before, after).map((c) => [c.id, c.voice]),
    [
      ["yes", false],
      ["rain", false],
    ],
  )
  after.scenes[1].blocks.push(scene.blocks.shift())
  const changes = revisionImpact(before, after)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].before.scene, "Platform")
  assert.equal(changes[0].after.scene, "Arrival")
  assert.equal(changes[0].voice, false)
})

test("a translated text or approval change only reports the affected locales and leaves VO alone", () => {
  const { before, after, scene } = versions()
  const original = {
    cs: { text: "Ano.", status: "draft" },
    de: { text: "Ja.", status: "review" },
    ja: { text: "はい。", status: "final" },
  }
  before.scenes[0].blocks[1].meta = { translations: original }
  const edited = structuredClone(original)
  edited.cs.status = "final"
  edited.de.text = "Ja!"
  scene.blocks[1].meta = { translations: edited }
  const changes = revisionImpact(before, after)
  assert.equal(changes.length, 1)
  const [change] = changes
  assert.equal(change.status, "edited")
  assert.equal(change.voice, false)
  assert.equal(change.sourceChanged, false)
  assert.deepEqual(change.translations, [
    { locale: "cs", before: original.cs, after: edited.cs },
    { locale: "de", before: original.de, after: edited.de },
  ])
})

test("locale tags match case-insensitively and use the newer spelling for display", () => {
  const { before, after, scene } = versions()
  before.scenes[0].blocks[1].meta = { translations: { "pt-br": { text: "Sim.", status: "final" } } }
  scene.blocks[1].meta = { translations: { "pt-BR": { text: "Sim.", status: "final" } } }
  assert.deepEqual(revisionImpact(before, after), [])
  scene.blocks[1].meta.translations["pt-BR"].status = "review"
  scene.blocks[1].text = "Yes!"
  const [change] = revisionImpact(before, after)
  assert.equal(change.voice, true)
  assert.deepEqual(change.translations, [
    { locale: "pt-BR", before: { text: "Sim.", status: "final" }, after: { text: "Sim.", status: "review" } },
  ])
})

test("translation additions and removals also survive deletion of the entire line", () => {
  const { before, after, scene } = versions()
  const target = { text: "Oui.", status: "final" }
  before.scenes[0].blocks[1].meta = { translations: { fr: target } }
  for (const removed of [false, true]) {
    if (removed) scene.blocks.pop()
    const [deletion] = revisionImpact(before, after)
    assert.equal(deletion.voice, removed)
    assert.equal(deletion.translations.length, 1)
    assert.equal(deletion.translations[0].before, target)
    assert.equal(deletion.translations[0].after, undefined)
    const [addition] = revisionImpact(after, before)
    assert.equal(addition.voice, removed)
    assert.equal(addition.translations.length, 1)
    assert.equal(addition.translations[0].before, undefined)
    assert.equal(addition.translations[0].after, target)
  }
})

test("listener changes expose the old and new names and IDs, including homonyms and clearing", () => {
  const { before, after, scene } = versions()
  before.scenes[0].blocks[1].meta = { listener: "a" }
  scene.blocks[1].meta = { listener: "b" }
  const [change] = revisionImpact(before, after)
  assert.equal(change.voice, true)
  assert.equal(change.before.listener, "a")
  assert.equal(change.before.listenerName, "Alex")
  assert.equal(change.after.listener, "b")
  assert.equal(change.after.listenerName, "Alex")
  scene.blocks[1].meta.listener = ""
  const [cleared] = revisionImpact(before, after)
  assert.equal(cleared.voice, true)
  assert.equal(cleared.after.listener, undefined)
  delete before.scenes[0].blocks[1].meta.listener
  assert.deepEqual(revisionImpact(before, after), [])
})
