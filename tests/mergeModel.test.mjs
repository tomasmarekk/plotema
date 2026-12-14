import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { splitScene } from "../src/model.ts"
import {
  carryDecisions,
  nextUnresolved,
  resultChanges,
  sameComparison,
  wordChanges,
} from "../src/mergeModel.ts"

const item = (id, path, value) => ({
  id,
  kind: "value",
  path,
  editable: true,
  base: "Hello",
  local: "Hi",
  latest: value,
})

test("reopening a newer revision carries only choices for identical conflicts, regardless of record position", () => {
  const a = item("1", ["scenes", "a", "blocks", "line1", "text"], "Good morning")
  const b = item("2", ["scenes", "a", "blocks", "line2", "text"], "Hello again")
  const choice = new Map([
    ["1", { id: "1", side: "custom", text: "Welcome!" }],
    ["2", { id: "2", side: "latest" }],
  ])
  const now = [
    { ...b, id: "1", latest: "A new greeting" },
    { ...a, id: "2" },
  ]
  const retained = carryDecisions([a, b], now, choice)
  assert.deepEqual([...retained], [["2", { id: "2", side: "custom", text: "Welcome!" }]])
  assert.equal(nextUnresolved(now, retained, "2"), "1")
  assert.equal(nextUnresolved(now, choice), undefined)
  assert.equal(carryDecisions([a], [{ ...a, path: b.path }], choice).size, 0)
  assert.equal(carryDecisions([a], [{ ...a, editable: false }], choice).size, 0)
  assert.equal(carryDecisions([a], [{ ...a, base: "Different" }], choice).size, 0)
  const linked = { ...a, kind: "dependency", editable: false }
  assert.equal(carryDecisions([linked], [linked], choice).size, 0)
  assert.equal(sameComparison({ revision: 2, conflicts: [a, b] }, { revision: 2, conflicts: now }), false)
  assert.equal(sameComparison({ revision: 2, conflicts: now }, { revision: 3, conflicts: now }), false)
})

test("a result review identifies edits by field and ignores timestamps and insertion offsets", () => {
  const a = example()
  const b = structuredClone(a)
  b.revision++
  b.updatedAt++
  assert.deepEqual(resultChanges(a, b), [])
  b.scenes[0].blocks.unshift({ ...b.scenes[0].blocks[0], id: "inserted", text: "An unexpected visitor." })
  b.scenes[0].blocks[3].meta = { ...b.scenes[0].blocks[3].meta, assignee: "Lin", voice: "pickup" }
  b.characters[0].profile = { ...b.characters[0].profile, goals: "Return home" }
  const paths = resultChanges(a, b).map((c) => c.path.join("/"))
  const prefix = "scenes/" + a.scenes[0].id + "/blocks/"
  assert.deepEqual(
    paths.sort(),
    [
      prefix + "inserted",
      prefix + b.scenes[0].blocks[3].id + "/meta/assignee",
      prefix + b.scenes[0].blocks[3].id + "/meta/voice",
      "characters/" + a.characters[0].id + "/profile/goals",
    ].sort(),
  )
  const c = structuredClone(a)
  c.scenes[0].blocks.reverse()
  assert.deepEqual(
    resultChanges(a, c).map((v) => v.path),
    [["scenes", a.scenes[0].id, "blocks", "$order"]],
  )
})
test("the result identifies the move and rewrite of a line across a scene split", () => {
  const before = example()
  const scene = before.scenes[0]
  const after = structuredClone(splitScene(before, scene.id, scene.blocks[0].id, "The call"))
  const moved = after.scenes[1].blocks[1]
  moved.text = "Tell me where the light went."
  const changes = resultChanges(before, after)
  const line = changes.filter((c) => c.path.includes(moved.id))
  assert.deepEqual(
    line.map((c) => c.path.at(-1)),
    ["$scene", "text"],
  )
  assert.equal(line[0].local, scene.id)
  assert.equal(line[0].latest, after.scenes[1].id)
  assert.equal(changes.filter((c) => c.kind === "delete").length, 0)
  assert.equal(
    changes.filter((c) => c.path.at(-1) === "$scene" && c.path.includes("choices")).length,
    scene.choices.length,
  )
})
test("comparison displays changes to world fields, deletions and ordered rules", () => {
  const a = example()
  a.scenes[0].choices[0].logic = {
    mode: "all",
    tests: [],
    effects: [{ variable: "notes", op: "add", value: 1 }],
  }
  a.world = { entries: [{ id: "clock", values: { hour: 6 } }], templates: [] }
  const b = structuredClone(a)
  b.scenes[0].choices[0].logic.effects[0].value = 2
  b.world.entries[0].values.hour = 18
  b.characters.pop()
  const changes = resultChanges(a, b)
  assert.equal(changes.length, 3)
  assert.ok(changes.some((c) => c.kind === "delete" && c.path[0] === "characters"))
  assert.ok(
    changes.some(
      (c) => c.path.join("/") === "world/entries/clock/values/hour" && c.local === 6 && c.latest === 18,
    ),
  )
  assert.ok(changes.some((c) => c.path.at(-1) === "effects" && c.latest[0].value === 2))
})
test("word comparison preserves exact punctuation, spaces and multilingual input with bounded large-paste work", () => {
  for (const [a, b] of [
    ["One quiet day.", "One very quiet day!"],
    ["今夜　もう一度", "今夜　もう一回"],
    ["A\nB", "A\n\nB – 💡"],
    ["", "word"],
    ["x", ""],
    ["x ".repeat(6000), "y ".repeat(8000)],
  ])
    assert.equal(
      wordChanges(a, b)
        .map((w) => w.text)
        .join(""),
      b,
    )
  assert.equal(
    wordChanges("Stay here tonight.", "Stay there tonight.")
      .filter((c) => c.changed)
      .map((c) => c.text)
      .join(""),
    "there",
  )
  assert.equal(wordChanges("x ".repeat(6000), "y ".repeat(8000)).length, 1)
  assert.deepEqual(
    wordChanges("a soft whisper", "a clear voice")
      .filter((c) => c.changed)
      .map((c) => c.text),
    ["clear voice"],
  )
})
