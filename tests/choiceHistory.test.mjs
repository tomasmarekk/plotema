import test from "node:test"
import assert from "node:assert/strict"
import { choiceDependents } from "../src/model.ts"
import { historyIndex, previousChoices, priorLimit, validPrior } from "../src/priorChoices.ts"
import { revisionImpact } from "../src/impact.ts"
import { inspectLine } from "../src/lineChanges.ts"
import { mergeContext } from "../src/mergeContext.ts"
import { resultChanges } from "../src/mergeModel.ts"

const prior = (...ids) => ({
  mode: "all",
  tests: ids.map((choice, i) => ({ choice, taken: i % 2 === 0 })),
})

function project() {
  const scenes = [
    {
      id: "shore",
      title: "Harbour Café",
      choices: [
        { id: "arrive", label: "Continue to shore", target: "pier" },
        { id: "back", label: "Ask about the bell", target: "pier", prior: prior("leave", "ring") },
      ],
    },
    {
      id: "pier",
      title: "East pier",
      productionNumber: "014B",
      choices: [
        { id: "ring", label: "Ring the bell", target: "pier" },
        { id: "leave", label: "Leave", target: "end", prior: prior("ring") },
        { id: "repeat", label: "", target: "pier" },
      ],
    },
    {
      id: "end",
      title: "Continue to shore",
      choices: [{ id: "shore-exit", label: "Return", target: "shore", prior: prior("ring") }],
    },
  ]
  return { scenes }
}

test("search prioritizes the source scene, omits self and existing tests, and resolves exact IDs", () => {
  const index = historyIndex(project().scenes, "pier")
  const results = (q, ignore = ["leave", "ring"]) =>
    previousChoices(index, new Set(ignore), q, "Continue").map((r) => r.choice.id)
  assert.deepEqual(results(""), ["repeat", "arrive", "back", "shore-exit"])
  assert.deepEqual(results("cafe #014B"), ["arrive", "back"])
  assert.deepEqual(results("cOntInuE"), ["repeat", "arrive", "shore-exit"])
  assert.deepEqual(results("BELL shore"), ["back"])
  assert.deepEqual(results("ring"), [])
  assert.deepEqual(results("ring", []), ["ring"])
  assert.equal(results("  back  ", [])[0], "back")
  assert.equal(results("shore-exit", [])[0], "shore-exit")
  assert.equal(index.names.get("pier"), "#014B · East pier")
})

test("tests refer to stable IDs across a move, retitle or changed label", () => {
  const p = project()
  const draft = p.scenes[1].choices[1]
  assert.equal(validPrior(draft, historyIndex(p.scenes, "pier")), true)
  const moved = p.scenes[1].choices.shift()
  moved.label = "Send the signal"
  p.scenes[0].title = "New name"
  p.scenes[0].choices.push(moved)
  const next = historyIndex(p.scenes, "pier")
  assert.equal(validPrior(draft, next), true)
  assert.equal(next.byId.get("ring").scene, p.scenes[0])
  assert.deepEqual(
    previousChoices(next, new Set(), "signal new name", "Continue").map((r) => r.choice.id),
    ["ring"],
  )
})

test("deletion checks each remaining owner once, including negative conditions, skipping removed owners", () => {
  const p = project()
  const lookup = (...ids) =>
    choiceDependents(p, new Set(ids)).map(({ scene, choice }) => [scene.id, choice.id])
  assert.deepEqual(lookup(), [])
  assert.deepEqual(lookup("arrive"), [])
  assert.deepEqual(lookup("ring"), [
    ["shore", "back"],
    ["pier", "leave"],
    ["end", "shore-exit"],
  ])
  assert.deepEqual(lookup("ring", "leave"), [
    ["shore", "back"],
    ["end", "shore-exit"],
  ])
  assert.deepEqual(lookup("ring", "leave", "back", "shore-exit"), [])
})

test("prior conditions reject missing IDs, self, duplicates, invalid booleans and out-of-range groups", () => {
  const scenes = project().scenes
  const ids = Array.from({ length: 33 }, (_, i) => "action-" + i)
  scenes[1].choices.push(...ids.map((id) => ({ id, label: id, target: "pier" })))
  const idx = historyIndex(scenes, "pier")
  const valid = (prior) => validPrior({ id: "ring", once: true, prior }, idx)
  assert.equal(valid(), true)
  assert.equal(valid(prior()), false)
  assert.equal(valid(prior("ring")), false)
  assert.equal(valid(prior("missing")), false)
  assert.equal(valid(prior("leave", "leave")), false)
  assert.equal(valid({ mode: "all", tests: [{ choice: "leave", taken: 1 }] }), false)
  assert.equal(valid({ ...prior("leave"), mode: "both" }), false)
  assert.equal(valid({ ...prior("leave", "back"), mode: "any" }), true)
  assert.equal(priorLimit, 32)
  assert.equal(valid(prior(...ids.slice(0, 32))), true)
  assert.equal(valid(prior(...ids)), false)
})

test("large projects allow lookups across every scene without changing script order", () => {
  const scenes = Array.from({ length: 10000 }, (_, i) => ({
    id: "sc" + i,
    title: "Bridge " + i,
    choices: [{ id: "gate" + i, label: "Inspect", target: "sc0" }],
  }))
  const index = historyIndex(scenes, "sc9999")
  const search = (q) => previousChoices(index, new Set(), q, "Continue")
  assert.equal(search("gate9999")[0].choice.id, "gate9999")
  assert.equal(search("sc9998 inspect")[0].scene, scenes[9998])
  assert.equal(scenes[0].id, "sc0")
  assert.equal(scenes.at(-1).id, "sc9999")
})

const t = (key) => key
function historyProject() {
  const p = project()
  p.characters = []
  for (const scene of p.scenes) {
    scene.blocks = []
    for (const c of scene.choices) Object.assign(c, { condition: "", effect: "" })
  }
  return p
}

test("revision impact identifies changed tests, modes and one-use settings without triggering a pickup", () => {
  const before = historyProject()
  for (const edit of [
    (c) => (c.once = true),
    (c) => (c.prior.mode = "any"),
    (c) => (c.prior.tests[0].taken = false),
    (c) => (c.prior.tests[0].choice = "repeat"),
    (c) => c.prior.tests.push({ choice: "repeat", taken: false }),
    (c) => delete c.prior,
  ]) {
    const after = structuredClone(before)
    edit(after.scenes[1].choices[1])
    const changes = revisionImpact(before, after, t)
    assert.deepEqual(
      changes.map((c) => c.id),
      ["leave"],
    )
    assert.equal(changes[0].voice, false)
    assert.match(changes[0].before.condition, /hcTaken.*East pier.*Ring the bell/)
  }
})

test("revision and merge comparisons ignore unordered object keys and omitted defaults", () => {
  const a = historyProject()
  const b = structuredClone(a)
  Object.assign(b.scenes[1].choices[1], {
    once: false,
    prior: { tests: [{ taken: true, choice: "ring" }], mode: "all" },
  })
  assert.deepEqual(revisionImpact(a, b, t), [])
  assert.deepEqual(inspectLine(a, b, "leave", t), [])
  assert.deepEqual(resultChanges(a, b), [])
  b.scenes[1].choices[0].label = "Ring twice"
  assert.deepEqual(
    revisionImpact(a, b, t).map((c) => c.id),
    ["ring"],
  )
})

test("inspect line and merge render a single prior group with the correct prompts for each revision", () => {
  const a = historyProject(),
    b = structuredClone(a)
  b.scenes[1].choices[0].label = "Ring twice"
  Object.assign(b.scenes[1].choices[1], {
    once: true,
    prior: {
      mode: "any",
      tests: [
        { choice: "arrive", taken: true },
        { choice: "ring", taken: false },
      ],
    },
  })
  const fields = inspectLine(a, b, "leave", t)
  assert.deepEqual(
    fields.map((f) => f.label),
    ["hcOnce", "hcPrior"],
  )
  assert.equal(fields[0].before, "offValue")
  assert.equal(fields[0].after, "onValue")
  assert.match(fields[1].before, /hcAll\nhcTaken.*Ring the bell/)
  assert.match(fields[1].after, /hcAny\nhcTaken.*Harbour Café.*Continue to shore\nhcUntaken.*Ring twice/)
  const rows = resultChanges(a, b).filter((c) => c.path[3] === "leave")
  assert.deepEqual(
    rows.map((c) => c.path.slice(4)),
    [["prior"], ["once"]],
  )
  const explain = mergeContext(a, a, b, t)
  const rule = explain(rows[0]),
    once = explain(rows[1])
  assert.equal(rule.field, "hcPrior")
  assert.equal(rule.local, fields[1].before)
  assert.equal(rule.latest, fields[1].after)
  assert.deepEqual([once.field, once.local, once.latest], ["hcOnce", "offValue", "onValue"])
})

test("choice deletion conflicts reveal both taken and untaken uses and count overflow", () => {
  const a = historyProject()
  const used = a.scenes[1].choices[0]
  for (let i = 0; i < 8; i++)
    a.scenes[2].choices.push({ id: "ref" + i, target: "pier", label: "Question " + i, prior: prior("ring") })
  const view = mergeContext(
    a,
    a,
    a,
    t,
  )({
    id: "case",
    kind: "dependency",
    path: ["scenes", "pier", "choices", "ring", "$references"],
    base: used,
    local: null,
    latest: used,
    editable: false,
  })
  assert.equal(view.local, "")
  assert.match(view.latest, /usage/)
  assert.match(view.latest, /Ask about the bell.*hcUntaken/)
  assert.match(view.latest, /East pier.*Leave.*hcTaken/)
  assert.match(view.latest, /… \+3/)
})
