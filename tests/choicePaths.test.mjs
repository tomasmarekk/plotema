import assert from "node:assert/strict"
import test from "node:test"
import { makeProject, makeChoice, makeScene } from "../src/model.ts"
import { historyIndex } from "../src/priorChoices.ts"
import {
  chooseExamples,
  evidence,
  releaseRequirements,
  replaceExample,
  verdict,
  withChoice,
} from "../src/choicePathModel.ts"

test("a draft with a new destination follows its source group while preserving sibling choices and input", () => {
  const p = makeProject("Arrival", "Old town"),
    first = p.scenes[0]
  const final = makeScene("Postscript")
  p.scenes.push(final)
  p.outline = [
    { type: "group", id: "act", title: "Act", children: [{ type: "scene", id: first.id }] },
    { type: "scene", id: final.id },
  ]
  const a = makeChoice(final.id, "Leave"),
    b = makeChoice(final.id, "Stay")
  first.choices = [a, b]
  const original = structuredClone(p)
  const newScene = makeScene("Station"),
    variant = { ...a, label: "Walk", target: newScene.id }
  const next = withChoice(p, first, a, variant, newScene)
  assert.deepEqual(
    next.scenes.map((s) => s.id),
    [first.id, newScene.id, final.id],
  )
  assert.deepEqual(next.scenes[0].choices, [variant, b])
  assert.deepEqual(
    next.outline[0].children.map((s) => s.id),
    [first.id, newScene.id],
  )
  assert.deepEqual(withChoice(p, first, undefined, variant).scenes[0].choices, [a, b, variant])
  assert.deepEqual(withChoice(p, first, b, null).scenes[0].choices, [a])
  assert.deepEqual(p, original)
})

test("a search cutoff precludes negative claims while two examples prove a variable outcome", () => {
  assert.equal(verdict({ available: 1, locked: 2, complete: false }), "cxDepends")
  for (const [available, locked, known] of [
    [0, 0, "cxUnreachable"],
    [0, 2, "cxNever"],
    [3, 0, "cxAlways"],
  ]) {
    assert.equal(verdict({ available, locked, complete: false }), "cxPartial")
    assert.equal(verdict({ available, locked, complete: true }), known)
  }
})

test("default comparison contrasts outcomes and swapping examples keeps two different paths", () => {
  const rows = (...flags) => flags.map((allowed) => ({ allowed }))
  assert.deepEqual(chooseExamples(rows(false)), [0])
  assert.deepEqual(chooseExamples(rows(false, false, true)), [2, 0])
  assert.deepEqual(chooseExamples(rows(true, true)), [0, 1])
  assert.deepEqual(chooseExamples(rows(false, false)), [0, 1])
  assert.deepEqual(replaceExample([2, 0], 1, 2), [0, 2])
  assert.deepEqual(replaceExample([2, 0], 0, 1), [1, 0])
})

test("repeated decisions and clearing flags point at the most recent assignment in this route", () => {
  const scene = makeScene("Hall")
  const a = {
    ...makeChoice(scene.id, "Ask", "ready"),
    id: "ask",
    logic: { effects: [{ variable: "time", op: "add", value: 1 }] },
  }
  const b = { ...makeChoice(scene.id, "Wait", "!ready"), id: "wait" }
  scene.choices = [a, b]
  const history = historyIndex([scene], scene.id)
  const report = {
    routes: [null, { parent: 0, choice: "ask" }, { parent: 1, choice: "ask" }, { parent: 2, choice: "wait" }],
  }
  const result = evidence(report, { witness: 3 }, history)
  assert.equal(result.decisions.get("ask"), 1)
  assert.equal(result.flags.get("ready"), 2)
  assert.equal(result.assignments.get("time"), 1)
  assert.equal(evidence(report, { witness: 0 }, history).flags.size, 0)
})

test("a trial drops whole any groups without touching effects, one-use, translations or the editor destination", () => {
  const effects = [{ variable: "coins", op: "add", value: 1 }]
  const choice = {
    ...makeChoice("temporary", "Enter", "admitted", "!paid"),
    once: true,
    translations: { fr: { text: "Entrer" } },
    prior: {
      mode: "any",
      tests: [
        { choice: "left", taken: true },
        { choice: "right", taken: true },
      ],
    },
    logic: {
      mode: "any",
      tests: [
        { variable: "age", op: "eq", value: 2 },
        { variable: "coins", op: "gt", value: 0 },
      ],
      effects,
    },
  }
  const before = structuredClone(choice)
  const patch = releaseRequirements(choice, ["prior", "variables"])
  assert.deepEqual(patch, { prior: undefined, logic: { mode: "any", tests: [], effects } })
  const draft = { ...choice, target: "+", label: "  Enter " }
  assert.deepEqual(
    { ...draft, ...patch },
    { ...draft, prior: undefined, logic: { mode: "any", tests: [], effects } },
  )
  assert.deepEqual(releaseRequirements(choice, ["flag"]), { condition: "" })
  for (const invalid of [[], ["once"], ["flag", "flag"], ["p0"], ["t1"], ["other"], ["variables", "t0"]]) {
    assert.throws(() => releaseRequirements(choice, invalid), { code: "invalid" })
  }
  assert.deepEqual(choice, before)
})

test("removing mandatory tests uses their original indexes and clears empty groups", () => {
  const prior = [
    { choice: "a", taken: true },
    { choice: "b", taken: false },
    { choice: "c", taken: true },
  ]
  const tests = prior.map(({ choice }) => ({ variable: choice, op: "gt", value: 1 }))
  const choice = {
    ...makeChoice("end"),
    prior: { mode: "all", tests: prior },
    logic: { mode: "all", tests, effects: [] },
  }
  const patch = releaseRequirements(choice, ["p0", "p2", "t1", "t0"])
  assert.deepEqual(patch, {
    prior: { mode: "all", tests: [prior[1]] },
    logic: { mode: "all", tests: [tests[2]], effects: [] },
  })
  const last = { ...choice, ...patch }
  last.prior.mode = last.logic.mode = "any"
  assert.deepEqual(releaseRequirements(last, ["p0", "t0"]), { prior: undefined, logic: undefined })
})
