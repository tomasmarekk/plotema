import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import {
  address,
  destinations,
  emptyTrail,
  fold,
  follow,
  liveVisit,
  navMatches,
  pages,
  recent,
  record,
} from "../src/navigation.ts"

const t = (key) => key
const point = (kind, targetId) => ({ kind, targetId })
const page = (page) => ({ page })
const line = (id, sceneId = "watch") => ({ page: "script", sceneId, target: point("block", id) })
const byName = (a) => ({ id: a, title: a, detail: "" })
test("each view has a single place and records with the same raw ID are distinct", () => {
  assert.equal(pages.length, 22)
  assert.equal(new Set(pages).size, 22)
  assert.ok(pages.includes("knowledge"))
  assert.ok(pages.includes("breakdown"))
  assert.ok(pages.includes("storyboard"))
  assert.ok(pages.includes("conversations"))
  assert.ok(pages.includes("localization"))
  const p = example()
  p.characters[0].id = "watch"
  const index = destinations(p, t)
  assert.equal(index.resolve(point("scene", "watch")).title, "The Night Watch")
  assert.equal(index.resolve(point("character", "watch")).title, "Mara Vale")
  assert.equal(index.resolve(point("choice", p.scenes[0].choices[0].id)).sceneId, "watch")
  const s = p.objectives[0]
  assert.equal(index.resolve(point("stage", s.stages[0].id)).parentId, s.id)
  assert.equal(index.resolve(point("turn", p.relationships[0].turns[0].id)).parentId, p.relationships[0].id)
  delete p.outline
  assert.equal(destinations(p, t).resolve(point("group", "section-0")), undefined)
})
test("a bookmark follows the ID of a moved line, becomes dormant after deletion and returns on restore", () => {
  const p = example()
  const block = p.scenes[0].blocks.pop()
  const v = line(block.id)
  assert.equal(liveVisit(v, destinations(p, t).resolve), undefined)
  block.text = "The water is rising."
  p.scenes[3].blocks.push(block)
  const index = destinations(p, t)
  assert.equal(index.resolve(v.target).title, block.text)
  assert.equal(liveVisit(v, index.resolve).sceneId, p.scenes[3].id)
  assert.equal(index.entries.get(address(v.target)).kind, "block")
})
test("a trip preserves an exact text selection and forward is discarded only for a new trip", () => {
  const start = { ...line("a"), caret: [3, 17] }
  let trail = record(emptyTrail(start), page("world"))
  trail = record(trail, { page: "world", target: point("entry", "e") })
  assert.equal(trail.past.length, 1)
  const back = follow(trail, false, (x) => x)
  assert.deepEqual(back.current, start)
  assert.deepEqual(
    follow(back, true, (x) => x),
    trail,
  )
  const edit = record(back, line("b"))
  assert.equal(edit.past.length, 0)
  assert.equal(edit.future.length, 1)
  const jumped = record(edit, line("c"), true)
  assert.deepEqual(jumped.past, [line("b")])
  assert.equal(jumped.future.length, 0)
})
test("deleted locations are skipped and the history is bounded", () => {
  let trail = emptyTrail(line("1", "1"))
  for (let i = 2; i <= 175; i++) trail = record(trail, line(String(i), String(i)))
  assert.equal(trail.past.length, 100)
  const previous = follow(trail, false, (v) => (Number(v.sceneId) % 9 === 0 ? v : undefined))
  assert.equal(previous.current.sceneId, "171")
  assert.deepEqual(previous.future, [line("175", "175")])
  assert.equal(
    follow(trail, false, () => undefined),
    undefined,
  )
  const repeated = record(record(previous, page("world")), line("171", "171"))
  assert.equal(recent(repeated)[0].page, "world")
  assert(!recent(repeated).some((v) => v.sceneId === "171"))
})
test("pickers distinguish locked production numbers from current ordinals, support non-Latin names and preserve ID priority", () => {
  const p = example()
  p.scenes[1].productionNumber = "13A"
  const options = [...destinations(p, t).entries.values()].map((d) => ({
    ...byName(d.title),
    destination: d,
  }))
  assert.equal(navMatches(options, "#13a").rows[0].destination.ordinal, 2)
  assert.equal(navMatches(options, "#03").rows[0].title, "The Logbook")
  assert.equal(navMatches(options, "#").total, 8)
  assert.equal(navMatches(options, "watch").rows[0].title, "The Night Watch")
  assert.equal(fold(" Éloïse "), "eloise")
  assert.notEqual(fold("バ"), fold("ハ"))
  const many = Array.from({ length: 10000 }, (_, i) => byName("Turn " + i))
  assert.equal(navMatches(many, "turn 9999").rows[0].title, "Turn 9999")
  assert.equal(navMatches(many, "turn").rows.length, 60)
  assert.equal(navMatches(many, "turn").total, 10000)
})
