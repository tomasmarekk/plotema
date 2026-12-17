import { test } from "node:test"
import assert from "node:assert/strict"
import { comparisonRows, counterpart, disclosure, sameKnowledge } from "../src/castKnowledgeModel.ts"
import { knowledgeIndex } from "../src/knowledgeTrace.ts"
import { example } from "../src/example.ts"

test("speaker and listener are suggestions, an explicit counterpart follows the inspected character", () => {
  const p = example()
  const { people } = knowledgeIndex(p)
  const block = p.scenes[0].blocks[4]
  assert.equal(counterpart(people, "mara", block), "eli")
  assert.equal(counterpart(people, "eli", block), "mara")
  assert.equal(counterpart(people, "mara", block, "ida"), "ida")
  assert.equal(counterpart(people, "mara", block, "mara"), "eli")
  assert.equal(counterpart(people, "mara", block, "removed"), "eli")
  assert.equal(counterpart(people, "mara", { kind: "action" }), undefined)
  assert.equal(counterpart(people, "eli", { kind: "dialogue", speaker: "eli" }), undefined)
})

test("only knowledge-relevant draft changes cause a new replay", () => {
  const p = example()
  const [s, ...rest] = p.scenes
  const [b, ...blocks] = s.blocks
  const same = (patch) => sameKnowledge(p, { ...p, scenes: [{ ...s, ...patch }, ...rest] })
  assert.ok(same({ blocks: [{ ...b, text: "Revised." }, ...blocks] }))
  for (const patch of [
    { blocks: [...blocks, b] },
    { blocks },
    { omitted: true },
    { productionNumber: "A" },
    { choices: s.choices.slice() },
  ])
    assert.ok(!same(patch))
  for (const key of ["variables", "facts", "characters"])
    assert.ok(!sameKnowledge(p, { ...p, [key]: p[key].slice() }))
})

test("separate changes on a line from the gap at each moment and suggest only a useful final disclosure", () => {
  const p = example()
  const index = knowledgeIndex(p)
  const row = {
    factId: "signal-proof",
    before: ["eli"],
    after: ["eli", "mara"],
    events: [{ eventId: "proof-shared", passed: true }],
    sources: [{ characterId: "mara", after: { eventId: "proof-shared", step: 1 } }, { characterId: "eli" }],
  }
  const read = (moment, only) => comparisonRows(index, [row], moment, "BUS FARE", only)
  assert.deepEqual(
    read("before", true)[0].people.map((x) => x.known),
    [false, true],
  )
  assert.equal(read("after", true).length, 0)
  assert.equal(read("after", false)[0].people[0].entry.anchor.block.id, p.scenes[1].blocks[1].id)
  assert.equal(disclosure(row), undefined)
  assert.deepEqual(disclosure({ ...row, after: ["eli"] }), {
    kind: "tell",
    characterId: "eli",
    recipientId: "mara",
  })
  assert.equal(disclosure({ ...row, sources: [row.sources[0]], after: ["mara"] }), undefined)
  assert.deepEqual(comparisonRows(index, [], "before", "", false), [])
})
