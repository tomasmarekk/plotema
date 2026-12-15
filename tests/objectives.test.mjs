import { test } from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { removeScene, splitScene } from "../src/model.ts"
import { withoutTarget } from "../src/worldModel.ts"
import { deliveryIndex, issueContext, blocking, releaseDefaults } from "../src/deliveryModel.ts"
import { runtimeLocales } from "../src/runtimeText.ts"
import {
  translateObjective,
  objectiveText,
  detachObjectiveTarget,
  stageIssues,
  objectiveMatches,
  describes,
  objectiveIndex,
  moveStage,
  copyObjective,
  objectiveCsv,
  triggerInfo,
} from "../src/objectiveModel.ts"

test("deletion detaches incoming and outgoing triggers without erasing any editorial content", () => {
  const p = example()
  const [o, privateGoal] = p.objectives
  const linked = withoutTarget(p, "character", "mara")
  assert.equal(linked.objectives[0].characterId, undefined)
  assert.equal(linked.objectives[1], privateGoal)
  assert.equal(withoutTarget(p, "location", "north-point").objectives[0].locationId, undefined)
  assert.equal(withoutTarget(p, "storyline", "signal").objectives[0].storylineId, undefined)
  const choice = detachObjectiveTarget(p, "choice", p.scenes[0].choices[0].id)
  assert.deepEqual(choice.objectives[0].stages[1], { ...o.stages[1], trigger: undefined })
  assert.equal(choice.objectives[0].stages[2], o.stages[2])
  const gone = removeScene(p, "watch")
  assert.deepEqual(
    gone.objectives[0].stages.map((s) => s.trigger?.target),
    [undefined, undefined, undefined, "stairs", "dark", "dawn"],
  )
  assert.equal(removeScene(p, "log").objectives[0].stages[2].trigger, undefined)
  assert.equal(!!o.stages[2].trigger, true)
})

test("split scenes keep decision events attached to their new source while scene events stay at the entry", () => {
  const p = example(),
    o = p.objectives[0]
  const split = splitScene(p, "watch", p.scenes[0].blocks[1].id, "Signals")
  const index = objectiveIndex(split)
  assert.equal(triggerInfo(index, o.stages[1].trigger).node.scene.title, "Signals")
  assert.equal(triggerInfo(index, o.stages[0].trigger).node.scene.id, "watch")
  assert.ok(describes(index, o, { kind: "scene", id: split.scenes[1].id }))
  assert.ok(objectiveMatches(index, o, "SIGNALS"))
  assert.ok(objectiveMatches(index, o, "Mara Vale"))
  assert.ok(!objectiveMatches(index, o, "a different book"))
})

test("moving or copying a plan preserves prerequisite order and distinct identities", () => {
  const o = example().objectives[0]
  assert.equal(moveStage(o, 3, -1), o)
  assert.equal(moveStage(o, 0, 1), o)
  assert.equal(moveStage(o, 0, -1), o)
  const next = moveStage(o, 2, -1)
  assert.equal(next.stages[1], o.stages[2])
  o.published = true
  o.translations = { fr: { text: "test", status: "final" } }
  const copy = copyObjective(o, "Copy")
  assert.equal(copy.published, false)
  assert.equal(copy.translations.fr.status, "review")
  assert.equal(o.translations.fr.status, "final")
  assert.equal(new Set([o.id, copy.id, ...[...o.stages, ...copy.stages].map((s) => s.id)]).size, 14)
  assert.deepEqual(copy.stages[3].requires, [copy.stages[1].id, copy.stages[2].id])
  assert.deepEqual(copy.stages[1].trigger, o.stages[1].trigger)
})

test("translation tags keep source casing and never overwrite choice text, even with overlapping IDs", () => {
  const p = example(),
    o = p.objectives[0],
    s = o.stages[1]
  s.id = p.scenes[0].choices[0].id
  const a = translateObjective(p, o.id, undefined, "de", "Titel", "review")
  const b = translateObjective(a, o.id, s.id, "FR", "Line", "final")
  const c = translateObjective(b, o.id, s.id, "fr", "Updated line", "review")
  assert.equal(c.scenes, p.scenes)
  assert.equal(objectiveText(c.objectives[0].stages[1], "fr").translation.text, "Updated line")
  assert.deepEqual(Object.keys(c.objectives[0].stages[1].translations), ["FR"])
  assert.deepEqual(
    runtimeLocales(c).filter((tag) => ["de", "FR"].includes(tag)),
    ["de", "FR"],
  )
  assert.equal(
    translateObjective(c, o.id, s.id, "fr", "", "draft").objectives[0].stages[1].translations,
    undefined,
  )
})

test("editor diagnoses terminal requirements and can open a delivery problem without an associated scene", () => {
  const p = example(),
    o = p.objectives[0]
  o.published = true
  o.stages[1].outcome = "failed"
  o.stages[3].text = " "
  const index = objectiveIndex(p)
  assert.deepEqual(stageIssues(index, o).get("key-arrives"), ["objNoText"])
  o.stages[3].mode = "all"
  assert.deepEqual(stageIssues(index, o).get("key-arrives"), ["objNoText", "objPremature"])
  delete o.stages[0].trigger
  const issue = { code: "objectiveTrigger", sceneId: "", objectiveId: o.id, stageId: o.stages[0].id }
  assert.equal(blocking(issue, { ...releaseDefaults, allowFallback: true }), true)
  assert.deepEqual(issueContext(deliveryIndex(p), issue), {
    text: o.stages[0].text,
    speaker: o.stages[0].title,
  })
})

test("objective CSV protects spreadsheet users, preserving quotes, line breaks and stable keys", () => {
  const p = example(),
    o = p.objectives[0]
  o.notes = "  =1+1"
  o.stages[0].text = 'a "quote"\nand a break'
  const csv = objectiveCsv(p, (k) => k)
  assert.ok(csv.startsWith("\ufeff"))
  assert.ok(csv.includes('"\'  =1+1"'))
  assert.ok(csv.includes('"a ""quote""\nand a break"'))
  assert.ok(csv.includes("any call-answered manifest-found"))
  assert.ok(csv.includes(p.scenes[0].choices[0].id))
})
