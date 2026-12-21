import { test } from "node:test"
import assert from "node:assert/strict"
import { align, phase, queueRows, reading } from "../src/sceneReview.ts"
const t = (k) => k
const line = (id) => ({ id, text: "The same words", kind: "dialogue", speaker: "sam" })
const scene = {
  id: "one",
  title: "Gate",
  heading: "INT. STATION",
  synopsis: "A departure.",
  blocks: ["a", "b", "c", "d"].map(line),
  choices: [{ id: "e", target: "other", condition: "", effect: "", label: "Return" }],
}
const book = {
  characters: [{ id: "sam", name: "Sam" }],
  scenes: [scene, { ...scene, id: "other", title: "Pier", blocks: [], choices: [] }],
}
const source = reading(book, scene, t)
test("a single insertion does not mark the rest of the page as moved", () => {
  const after = reading(book, { ...scene, blocks: [line("z"), ...scene.blocks] }, t)
  assert.deepEqual(
    align(source, after)
      .filter((p) => p.changed)
      .map((p) => p.id),
    ["b:z"],
  )
  const cut = align(after, source)
  assert.deepEqual(
    cut.filter((p) => p.changed).map((p) => p.id),
    ["b:z"],
  )
  assert.equal(
    cut.findIndex((p) => p.id === "b:z"),
    cut.findIndex((p) => p.id === "b:a") - 1,
  )
  assert.ok(align(undefined, source).every((p) => !p.changed))
})
test("moving identical lines is distinct from rewriting them or changing their speaker", () => {
  const moved = reading(book, { ...scene, blocks: ["b", "a", "c", "d"].map(line) }, t)
  assert.deepEqual(
    align(source, moved)
      .filter((p) => p.moved)
      .map((p) => p.id),
    ["b:b", "b:a"],
  )
  const renamed = reading({ ...book, characters: [{ id: "sam", name: "Samuel" }] }, scene, t)
  assert.equal(align(source, renamed).filter((p) => p.changed).length, 4)
  const route = reading({ ...book, scenes: [scene, { ...book.scenes[1], title: "Farewell" }] }, scene, t)
  assert.deepEqual(
    align(source, route)
      .filter((p) => p.changed)
      .map((p) => p.id),
    ["c:e"],
  )
  const [first, ...rest] = scene.blocks
  const dual = reading(book, { ...scene, blocks: [{ ...first, dualWith: "d" }, ...rest] }, t)
  assert.equal(align(source, dual).find((p) => p.id === "b:a").changed, true)
})
test("only pending decisions for the signed in reviewer enter the personal filter", () => {
  const pending = { action: "submit", reviewer: "@MÁRA", author: "Sam", current: true }
  const q = { entries: { one: pending, other: { ...pending, action: "approve" } } }
  const personal = queueRows(book, q, "", "ma\u0301ra")
  assert.deepEqual(
    personal.rows.map((r) => r.scene.id),
    ["one"],
  )
  assert.equal(personal.counts.pending, 1)
  assert.equal(queueRows(book, q, "#2").counts.approved, 1)
  assert.equal(queueRows(book, q, "Sam").counts.all, 2)
  assert.equal(queueRows(book, q, "", "Sam").counts.all, 0)
  assert.equal(phase({ ...pending, current: false }), "changed")
  assert.equal(phase({ ...pending, action: "return", current: false }), "returned")
  const p = {
    scenes: [
      { ...scene, omitted: true },
      { ...scene, id: "constructor", status: "final" },
    ],
  }
  assert.equal(queueRows(p, q, "").counts.new, 1)
  assert.equal(queueRows(p, q, "").counts.all, 1)
})

test("paged queue results retain manuscript positions and historical destination labels", () => {
  const part = { ...scene, position: 617 }
  const queue = queueRows({ scenes: [part] }, { entries: {} }, "#617")
  assert.equal(queue.rows[0].position, 617)
  assert.equal(queue.counts.new, 1)
  const page = { characters: book.characters, scenes: [part], targets: { other: "Pier" }, priorSources: [] }
  assert.deepEqual(reading(page, part, t), source)
  assert.equal(
    align(source, reading({ ...page, targets: { other: "Dock" } }, part, t)).filter((p) => p.changed).length,
    1,
  )
})
