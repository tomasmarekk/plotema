import test from "node:test"
import assert from "node:assert/strict"
import { makeChoice, makeProject, makeScene, search } from "../src/model.ts"
import { lookup, replaceMatches } from "../src/workflow.ts"
import { rowHeight } from "../src/layout.ts"
import {
  choiceLabels,
  choiceNames,
  removeVariable,
  storeVariable,
  unmetPrior,
  usageIndex,
  validLogic,
  validValue,
  variableIndex,
  variableProblem,
} from "../src/stateModel.ts"

const score = { kind: "number", id: "score", name: "Rapport", min: -5, max: 5, initial: 0, description: "" }
const light = { kind: "switch", id: "lit", name: "Beacon", initial: 1, description: "" }
const clue = {
  kind: "enum",
  id: "clue",
  name: "Evidence",
  initial: 0,
  description: "",
  options: ["None", "Letter", "Tape"],
}
const vars = [score, light, clue]
const tests = [
  { variable: "score", op: "ge", value: 2 },
  { variable: "clue", op: "eq", value: 2 },
]
const effects = [
  { variable: "score", op: "add", value: -3 },
  { variable: "lit", op: "toggle", value: 0 },
]
const logic = { mode: "any", tests, effects }

function story() {
  const p = makeProject("Starlight", "The library")
  p.variables = vars
  const scene = makeScene("Recording room")
  p.scenes.push(scene)
  p.scenes[0].choices = [{ ...makeChoice(scene.id, "Listen", "played", "key"), logic }]
  return p
}
test("finite integer, list and switch domains reject out-of-range values", () => {
  for (const [v, good, bad] of [
    [score, [-5, 0, 5], [-6, 6]],
    [clue, [0, 1, 2], [-1, 3]],
    [light, [0, 1], [-1, 2]],
  ]) {
    for (const n of good) assert.ok(validValue(v, n))
    for (const n of [...bad, NaN, Infinity, 0.5, "1", null]) assert.equal(validValue(v, n), false)
  }
  assert.equal(variableProblem([], { ...score, max: 1_000_001 }, []), "varBounds")
  assert.equal(variableProblem([], { ...score, max: score.min }, []), "varBounds")
  assert.equal(variableProblem([], { ...clue, options: ["First", " first "] }, []), "varUniqueItems")
  assert.equal(variableProblem([], { ...clue, options: ["Only"] }, []), "varUniqueItems")
})
test("rules enforce operator types, unique writes, bounded increments and contextual references", () => {
  assert.equal(validLogic(vars, logic), true)
  assert.equal(validLogic(vars), true)
  for (const patch of [
    { mode: "and" },
    { tests: [{ ...tests[0], value: 6 }] },
    { tests: [{ ...tests[0], variable: "clue" }] },
    { tests: [{ ...tests[0], variable: "missing" }] },
    { tests: Array(33).fill(tests[1]) },
    { effects: [...effects, effects[0]] },
    { effects: [{ ...effects[1], value: 1 }] },
    { effects: [{ ...effects[0], value: 1_000_001 }] },
    { effects: [{ ...effects[0], variable: "lit" }] },
    { effects: [{ variable: "lit", op: "set", value: -1 }] },
  ])
    assert.equal(validLogic(vars, { ...logic, ...patch }), false)
  assert.equal(
    validLogic(vars, {
      ...logic,
      tests: Array(32).fill(tests[1]),
      effects: [{ ...effects[0], value: -1_000_000 }],
    }),
    true,
  )
})
test("editing a used declaration preserves every reference and refuses invalid narrowing", () => {
  const project = story()
  const ref = usageIndex(project).get("score")
  assert.equal(ref.length, 1)
  assert.equal(ref[0].scene, project.scenes[0])
  assert.deepEqual(ref[0].tests, [tests[0]])
  assert.deepEqual(ref[0].effects, [effects[0]])
  for (const v of [
    { ...score, max: 1 },
    { ...light, id: score.id, name: score.name },
    { ...clue, options: ["None", "Letter"] },
    { ...light, name: "  rApporT " },
  ])
    assert.equal(storeVariable(project, v), project)
  assert.equal(removeVariable(project, "lit"), project)
  const updated = storeVariable(project, { ...score, name: "  Familiarity ", description: " Reaction. " })
  assert.equal(updated.variables[0].description, "Reaction.")
  assert.equal(updated.scenes, project.scenes)
  assert.equal(updated.variables[0].name, "Familiarity")
  assert.equal(project.variables[0].name, "Rapport")
  assert.equal(usageIndex(updated).get("score")[0].choice, project.scenes[0].choices[0])
})
test("unused variables can be added, repurposed and removed without altering existing scenes", () => {
  const project = makeProject("Winter", "Reception")
  const next = storeVariable(project, clue)
  assert.equal(project.variables, undefined)
  const updated = storeVariable(next, { ...clue, ...light, id: "clue" })
  assert.deepEqual(updated.variables, [{ ...light, id: "clue" }])
  assert.deepEqual(removeVariable(updated, "clue"), { ...project, variables: [] })
  assert.equal(removeVariable(updated, "other"), updated)
})
test("global and outline search resolve typed labels and never replace them as prose", () => {
  const project = story()
  const c = project.scenes[0].choices[0]
  assert.deepEqual(choiceLabels(c, variableIndex(vars)), {
    condition: "key ∧ (Rapport ≥ 2 ∨ Evidence = Tape)",
    effect: "played · Rapport − 3 · Toggle Beacon",
  })
  for (const query of ["rapport", "Tape", "Beacon"]) {
    assert.deepEqual(search(project, query), [project.scenes[0]])
    const matches = lookup(project, query, false, "deleted")
    assert.equal(matches.length, 1)
    assert.equal(matches[0].field, "choices")
    assert.equal(matches[0].replaceable, false)
    assert.deepEqual(replaceMatches(project, matches), project)
  }
  assert.equal(rowHeight(makeChoice("room")), 28)
  assert.equal(rowHeight({ ...makeChoice("room"), logic }), 44)
  assert.deepEqual(choiceLabels(makeChoice("room", "", "heard", "key"), new Map()), {
    condition: "key",
    effect: "heard",
  })
})

test("one-time and earlier decisions compose with flags and independent typed conditions", () => {
  const c = {
    ...makeChoice("reply", "Ask again", "heard", "key"),
    logic,
    once: true,
    prior: {
      mode: "any",
      tests: [
        { choice: "blue", taken: true },
        { choice: "red", taken: false },
      ],
    },
  }
  assert.deepEqual(choiceLabels(c, variableIndex(vars)), {
    condition:
      "key ∧ (Rapport ≥ 2 ∨ Evidence = Tape) ∧ Once per playthrough ∧ (Taken blue ∨ Not yet taken red)",
    effect: "heard · Rapport − 3 · Toggle Beacon",
  })
  const names = new Map([["red", "Platform · Inspect the letter"]])
  const t = (key) => ({ hpOnce: "Once", hcTaken: "Chosen", hcUntaken: "Skipped" })[key]
  assert.equal(
    choiceLabels({ ...c, condition: "", logic: undefined }, new Map(), t, names).condition,
    "Once ∧ (Chosen blue ∨ Skipped “Platform · Inspect the letter”)",
  )
  assert.deepEqual(unmetPrior(c, new Set(["red"])), [0, 1])
  assert.deepEqual(unmetPrior(c, new Set()), [])
  assert.deepEqual(unmetPrior(c, new Set(["blue", "red"])), [])
  const both = { ...c, prior: { ...c.prior, mode: "all" } }
  assert.deepEqual(unmetPrior(both, new Set(["blue", "red"])), [1])
  assert.deepEqual(unmetPrior(both, new Set(["blue"])), [])
  assert.deepEqual(unmetPrior(both, new Set()), [0])
})

test("choice names follow their source scene, disambiguate duplicate prompts and bound long Unicode", () => {
  const project = story()
  const [hub, reply] = project.scenes
  const a = makeChoice(reply.id)
  const b = makeChoice(reply.id)
  const c = makeChoice(reply.id, "Where?\n" + "🌊".repeat(90))
  hub.choices = [a, b, c]
  const names = choiceNames(project)
  assert.equal(names.get(a.id), "The library · Continue (1)")
  assert.equal(names.get(b.id), "The library · Continue (2)")
  const long = names.get(c.id)
  assert.match(long, /^The library · Where\? 🌊+…$/u)
  assert.ok(Array.from(long).length < 105)
  hub.choices = [a, c]
  reply.choices = [b]
  const moved = choiceNames(project, () => "Next")
  assert.equal(moved.get(b.id), "Recording room · Next")
  assert.equal(moved.get(a.id), "The library · Next")
})
