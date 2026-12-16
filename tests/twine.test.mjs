import assert from "node:assert/strict"
import { test } from "node:test"
import { analyze, positions, reconcile, updateSource, validName } from "../src/twineModel.ts"
import { parsePositions } from "../src/layout.ts"

const passage = (...links) => ({
  links: links.map((to) => (typeof to === "number" ? { to } : { to: null, target: to })),
})
const story = { passages: [passage(1, 1, "Lost"), passage(0, "Lost", "Final"), passage(2)], excluded: [] }

test("connectivity follows the selected opening, handles cycles and separates blank scenes from unresolved links", () => {
  const report = analyze(story, 0, new Map())
  assert.equal(report.choices, 7)
  assert.deepEqual([...report.detached], [2])
  assert.deepEqual([...report.incoming[1]], [0])
  assert.equal(report.missing.get("Lost"), 2)
  assert.deepEqual([...report.pending], [0, 1])
  const fixes = new Map([
    ["Lost", 2],
    ["Final", null],
  ])
  const resolved = analyze(story, 1, fixes)
  assert.equal(resolved.detached.size, 0)
  assert.equal(resolved.pending.size, 0)
  assert.equal(resolved.blanks, 1)
  assert.deepEqual([...resolved.incoming[2]], [0, 1, 2])
  assert.deepEqual([...analyze(story, 2, fixes).detached], [0, 1])
  assert.equal(analyze(story, null, fixes).detached.size, 0)
})

test("editing a passage removes obsolete mappings without dropping the rest of the import", () => {
  const original = { text: ":: Start\nOld", format: "twee" }
  const first = updateSource(original, 0, "First")
  const second = updateSource(first, 0, "Second")
  assert.deepEqual(first.edits, [{ passage: 0, body: "First" }])
  assert.deepEqual(second.edits, [{ passage: 0, body: "Second" }])
  assert.deepEqual(updateSource(second, 0).edits, [])
  const draft = {
    fixes: new Map([
      ["Lost", 0],
      ["Removed", null],
    ]),
    cast: new Map([
      ["Lee", "L."],
      ["toString", "Label"],
    ]),
  }
  const next = reconcile(draft, { ...story, cues: { Lee: 1 } })
  assert.deepEqual([...next.fixes], [["Lost", 0]])
  assert.deepEqual([...next.cast], [["Lee", "L."]])
  assert.equal(validName("a\nb"), false)
  assert.equal(validName("ab".repeat(512)), true)
  assert.equal(validName("ab".repeat(513)), false)
})

test("Twine positions keep direction and leave clearance for tall nodes, shared origins and new destinations", () => {
  const scenes = Array.from("abcdef", (id) => ({ id, choices: Array(id === "a" ? 500 : 1).fill({}) }))
  const passages = [[5, 10], [10, 2], [5, 10], [5, 11], null].map((position) => ({ position }))
  const layout = positions({ passages }, { scenes })
  assert.deepEqual(parsePositions(JSON.stringify([...layout])), layout)
  assert.equal(layout.size, 6)
  assert.ok(layout.get("b").x > layout.get("a").x)
  assert.ok(layout.get("b").y < layout.get("a").y)
  assert.ok(layout.get("c").y > layout.get("a").y + 500 * 28 + 38)
  for (const [a, b] of ["cd", "de", "ef"]) assert.ok(layout.get(b).y > layout.get(a).y + 66)
})

test("reachable analysis can visit ten thousand passages without recursive calls", () => {
  const passages = Array.from({ length: 10_000 }, (_, i) => passage((i + 1) % 10_000))
  const result = analyze({ ...story, passages }, 0, new Map())
  assert.equal(result.detached.size, 0)
  assert.equal(result.choices, 10_000)
})
