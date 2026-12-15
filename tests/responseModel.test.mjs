import assert from "node:assert/strict"
import test from "node:test"
import { makeProject } from "../src/model.ts"
import { removeVariable, storeVariable, usageIndex } from "../src/stateModel.ts"
import { mergeContext } from "../src/mergeContext.ts"
import { resultChanges } from "../src/mergeModel.ts"

const t = (key) => key
function sample() {
  const p = makeProject("Night shift", "Harbor")
  p.scenes[0].blocks = [{ id: "warning", kind: "dialogue", speaker: "a", text: "Look out." }]
  p.characters = [{ id: "a", name: "Una" }]
  p.variables = [
    { id: "trust", name: "Trust", kind: "number", min: 0, max: 5, initial: 0, description: "" },
    { id: "seen", name: "Seen", kind: "switch", initial: 0, description: "" },
  ]
  const logic = {
    mode: "all",
    tests: [{ variable: "trust", op: "ge", value: 3 }],
    effects: [
      { variable: "trust", op: "add", value: -1 },
      { variable: "seen", op: "toggle", value: 0 },
    ],
  }
  const first = { id: "warn", lineIds: ["warning"], once: false, priority: 1, cooldownMs: 0, logic }
  const second = { id: "reply", lineIds: ["offline"], once: true, priority: 2, cooldownMs: 1 }
  const event = {
    id: "a",
    key: "Fog.Ahead",
    description: "",
    policy: "ordered",
    cooldownMs: 0,
    variants: [first, second],
  }
  p.responses = [event, { ...event, id: "b", key: "Bell", variants: [] }]
  return p
}

test("response rules protect variables even when source paragraphs are unavailable", () => {
  const p = sample()
  p.scenes[0].blocks = []
  const uses = usageIndex(p)
  const trust = uses.get("trust")
  assert.equal(trust.length, 1)
  assert.equal(trust[0].event.key, "Fog.Ahead")
  assert.equal(trust[0].variant.id, "warn")
  assert.equal(trust[0].tests.length, 1)
  assert.equal(trust[0].effects.length, 1)
  assert.equal(uses.get("seen")[0].tests.length, 0)
  assert.equal(removeVariable(p, "trust"), p)
  assert.equal(removeVariable(p, "seen"), p)
  assert.equal(storeVariable(p, { ...p.variables[0], max: 2 }), p)
  assert.equal(storeVariable(p, { ...p.variables[1], kind: "number", min: 0, max: 2 }), p)
  assert.equal(storeVariable(p, { ...p.variables[0], name: "Confidence" }).variables[0].name, "Confidence")
  p.responses[0].variants.shift()
  assert.equal(removeVariable(p, "seen").variables.length, 1)
})

test("a choice and a response can use the same identifier and variable", () => {
  const p = sample()
  const variant = p.responses[0].variants[0]
  p.scenes[0].choices = [{ id: variant.id, label: "Warn", logic: variant.logic }]
  const uses = usageIndex(p).get("trust")
  assert.equal(uses.length, 2)
  assert.equal(uses[0].choice.id, variant.id)
  assert.equal(uses[1].variant.id, variant.id)
})

test("moving a response and revising its conditions produce one move and one atomic rules edit", () => {
  const p = sample()
  const q = structuredClone(p)
  const first = q.responses[0].variants.shift()
  first.logic.mode = "any"
  first.logic.tests[0].value = 2
  q.responses[1].variants.push(first)
  const changes = resultChanges(p, q)
  assert.deepEqual(
    changes.map((r) => r.path),
    [
      ["responses", "b", "variants", "warn", "$response"],
      ["responses", "b", "variants", "warn", "logic"],
    ],
  )
  const detail = mergeContext(p, p, q, t)
  assert.equal(detail(changes[0]).local, "Fog.Ahead")
  assert.equal(detail(changes[0]).latest, "Bell")
  const logic = detail(changes[1])
  assert.match(logic.local, /allTests.*Trust.*3.*Seen/)
  assert.match(logic.latest, /anyTests.*Trust.*2.*Seen/)
  const reordered = structuredClone(p)
  const before = p.responses[0].variants[0].logic
  reordered.responses[0].variants[0].logic = {
    effects: before.effects,
    mode: "all",
    tests: [{ op: "ge", value: 3, variable: "trust" }],
  }
  assert.deepEqual(resultChanges(p, reordered), [])
})

test("response comparisons label lines, missing anchors, order, policy and cooldown units", () => {
  const p = sample()
  const q = structuredClone(p)
  const event = q.responses[0]
  event.variants.reverse()
  event.variants[1].lineIds = ["offline", "warning"]
  event.variants[1].cooldownMs = 1500
  event.cooldownMs = 500
  event.policy = "shuffle"
  const describe = mergeContext(p, p, q, t)
  const changes = resultChanges(p, q)
  const rows = new Map(changes.map((row) => [describe(row).field, describe(row)]))
  assert.match(rows.get("rsSource").local, /Harbor.*Una.*Look out/)
  assert.match(rows.get("rsSource").latest, /rsGone.*offline\n2\. .*Harbor/)
  assert.match(describe(changes.find((row) => row.kind === "order")).latest, /1\. .*offline/)
  assert.equal(rows.get("rsPolicy").latest, "rsShuffle")
  assert.equal(rows.get("rsSpacing").latest, "0.5")
  assert.equal(rows.get("rsCooldown").latest, "1.5")
})

test("dependency decisions identify the actual reactive dialogue using a variable", () => {
  const p = sample()
  const q = structuredClone(p)
  q.responses[0].variants[0].logic.tests[0].value = 4
  const describe = mergeContext(p, p, q, t)
  for (const key of ["$logic", "$references"]) {
    const side = describe({
      id: "case",
      kind: "dependency",
      path: ["variables", "trust", key],
      base: p.variables[0],
      local: p.variables[0],
      latest: q.variables[0],
      editable: false,
    })
    assert.match(side.latest, /Fog\.Ahead.*Look out.*Trust.*4/)
  }
})

test("event deletion highlights a late edit in a long list of responses", () => {
  const p = sample()
  const event = p.responses[0]
  event.variants = Array.from({ length: 75 }, (_, i) => ({ ...event.variants[0], id: "v" + i }))
  const q = structuredClone(p)
  q.responses[0].variants[67].priority = 842
  const absent = structuredClone(p)
  absent.responses.shift()
  const describe = mergeContext(p, q, absent, t)
  const side = describe({
    id: "case",
    kind: "dependency",
    path: ["responses", "a", "$references"],
    base: { ...event, variants: [] },
    local: { ...event, variants: [] },
    latest: null,
    editable: false,
  })
  assert.match(side.local, /rsPriority 842.*rsVariant 68/)
  assert.equal(side.latest, "")
})
