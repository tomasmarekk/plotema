import test from "node:test"
import assert from "node:assert/strict"
import {
  detachFactBlocks,
  eventPosition,
  factBlockUses,
  factCharacterUses,
  factPeople,
  knowledgeEventCount,
  knowledgePair,
  removeFact,
  removeFactCharacter,
  setFact,
  setKnowledgeEvent,
  validFactNotes,
} from "../src/knowledgeModel.ts"
import { asCopy, removeScene, splitScene } from "../src/model.ts"

const event = (id, characterId, blockId, kind = "learn", recipientId) => ({
  id,
  characterId,
  kind,
  ...(blockId ? { blockId } : {}),
  ...(recipientId ? { recipientId } : {}),
})
const fact = (id, events = [], initial = []) => ({ id, title: id, notes: "", initial, events })
const scene = (id, lines) => ({
  id,
  title: id,
  choices: [],
  blocks: lines.map((id) => ({ id, kind: "dialogue", text: id, speaker: "jules" })),
})
function fixture() {
  const factA = fact(
    "letter",
    [
      event("a", "mara", "l1"),
      event("b", "jules", "l2", "tell", "mara"),
      event("c", "mara", "l1", "tell", "ira"),
      event("d", "ira", "l3", "knows"),
      event("e", "ira", "l1", "forget"),
      event("f", "jules", undefined, "unaware"),
    ],
    ["mara", "jules"],
  )
  const factB = fact("ferry", [event("g", "jules", "l3")])
  return {
    id: "crossing",
    title: "Crossing",
    scenes: [scene("pier", ["l1", "l2"]), scene("ferry", ["l3"])],
    facts: [factA, factB],
  }
}

test("fact creation, replacement, copying and deletion are immutable and preserve unrelated IDs", () => {
  const p = fixture()
  const newFact = fact("arrival")
  const next = setFact(p, newFact)
  assert.equal(next.facts.length, 3)
  const update = setFact(next, { ...newFact, notes: "Only the crew saw the signal." })
  assert.equal(next.facts[2].notes, "")
  assert.equal(update.facts[2].notes, "Only the crew saw the signal.")
  assert.strictEqual(update.facts[0], p.facts[0])
  const copy = asCopy(update, "Crossing at dawn")
  assert.notEqual(copy.id, update.id)
  assert.deepEqual(copy.facts, update.facts)
  assert.deepEqual(removeFact(update, "arrival"), p)
  assert.strictEqual(removeFact(p, "absent"), p)
})

test("deleting characters removes initial membership and every affected sender or recipient", () => {
  const p = fixture()
  assert.equal(factCharacterUses(p, "mara"), 4)
  assert.equal(factCharacterUses(p, "jules"), 4)
  const next = removeFactCharacter(p, "mara")
  assert.deepEqual(next.facts[0].initial, ["jules"])
  assert.deepEqual(
    next.facts[0].events.map((e) => e.id),
    ["d", "e", "f"],
  )
  assert.equal(factCharacterUses(next, "mara"), 0)
  assert.strictEqual(next.facts[1], p.facts[1])
  assert.strictEqual(removeFactCharacter(next, "mara"), next)
  assert.equal(knowledgeEventCount(p), 7)
  assert.equal(knowledgeEventCount(next), 4)
})

test("deleting script paragraphs detaches the affected events without erasing any of their intent", () => {
  const p = fixture()
  const lines = new Set(["l1"])
  assert.equal(factBlockUses(p, lines), 3)
  const next = detachFactBlocks(p, lines)
  assert.equal(factBlockUses(next, lines), 0)
  assert.equal(knowledgeEventCount(next), knowledgeEventCount(p))
  assert.deepEqual(next.facts[0].events[2], event("c", "mara", undefined, "tell", "ira"))
  assert.strictEqual(next.facts[0].events[1], p.facts[0].events[1])
  assert.strictEqual(next.facts[1], p.facts[1])
  assert.strictEqual(detachFactBlocks(next, lines), next)
  assert.equal(factBlockUses(p, lines), 3)
})

test("splitting a scene preserves anchored events and deleting only the tail detaches only its lines", () => {
  const p = fixture()
  const split = splitScene(p, "pier", "l1", "Leaving the pier")
  assert.equal(split.scenes.length, 3)
  assert.equal(split.scenes[1].blocks[0].id, "l2")
  assert.strictEqual(split.facts, p.facts)
  const next = removeScene(split, split.scenes[1].id)
  assert.equal(factBlockUses(next, new Set(["l2"])), 0)
  assert.equal(factBlockUses(next, new Set(["l1", "l3"])), 5)
  assert.equal(knowledgeEventCount(next), 7)
  assert.equal(factBlockUses(removeScene(p, "pier"), new Set(["l1", "l2"])), 0)
  const last = removeScene(p, "ferry")
  assert.strictEqual(removeScene(last, "pier"), last)
})

test("same-paragraph ordering is one-based and preserves unrelated interleaved anchors", () => {
  const source = fixture().facts[0]
  const order = (f, line) => f.events.filter((e) => e.blockId === line).map((e) => e.id)
  assert.equal(eventPosition(source, source.events[2]), 2)
  const check = event("check", "mara", "l1", "unaware")
  assert.equal(eventPosition(source, check), 4)
  const inserted = setKnowledgeEvent(source, check, 2)
  assert.deepEqual(order(inserted, "l1"), ["a", "check", "c", "e"])
  const changed = setKnowledgeEvent(inserted, { ...check, kind: "knows" }, 2)
  assert.deepEqual(
    changed.events.map((e) => e.id),
    inserted.events.map((e) => e.id),
  )
  const moved = setKnowledgeEvent(inserted, check, 1)
  assert.deepEqual(order(moved, "l1"), ["check", "a", "c", "e"])
  const last = setKnowledgeEvent(moved, check, 99)
  assert.deepEqual(order(last, "l1"), ["a", "c", "e", "check"])
  assert.deepEqual(
    last.events.filter((e) => e.blockId !== "l1").map((e) => e.id),
    ["b", "d", "f"],
  )
  const placed = setKnowledgeEvent(last, { ...check, blockId: "l2" }, 1)
  assert.deepEqual(order(placed, "l2"), ["check", "b"])
  const detached = setKnowledgeEvent(placed, { ...check, blockId: undefined }, 1)
  assert.deepEqual(order(detached, "l2"), ["b"])
  assert.deepEqual(order(detached, undefined), ["check", "f"])
  assert.equal(placed.events.length, 7)
  assert.deepEqual(order(source, "l1"), ["a", "c", "e"])
})

test("event defaults use explicit speakers and listeners without guessing self-transfers", () => {
  const line = { speaker: "ira", meta: { listener: "mara" } }
  assert.deepEqual(knowledgePair(line), { sender: "ira", recipient: "mara" })
  assert.deepEqual(knowledgePair(line, "jules"), { sender: "jules", recipient: "mara" })
  assert.deepEqual(knowledgePair(line, "mara"), { sender: "mara", recipient: "" })
  assert.deepEqual(knowledgePair(), { sender: "", recipient: "" })
})

test("participant cap counts unique initial holders, actors and recipients together", () => {
  const p = fixture()
  const initial = Array.from({ length: 127 }, (_, i) => String(i))
  const known = fact("clock", [event("tell", "0", "l1", "tell", "ira")], initial)
  assert.equal(factPeople(known).size, 128)
  assert.equal(factPeople(known, "tell").size, 127)
  const next = setFact(p, known)
  assert.equal(next.facts.length, 3)
  assert.strictEqual(setFact(next, { ...known, initial: [...initial, "mara"] }), next)
  assert.notStrictEqual(setFact(next, { ...known, initial: [...initial, "ira"] }), next)
})

test("project limits permit replacement at capacity but reject additional facts or events", () => {
  const rows = Array.from({ length: 10000 }, (_, i) => event("event-" + i, "ira", "l1"))
  const full = { facts: Array.from({ length: 1000 }, (_, i) => fact("fact-" + i, i ? [] : rows)) }
  assert.equal(knowledgeEventCount(full), 10000)
  assert.strictEqual(setFact(full, fact("more")), full)
  assert.strictEqual(setFact(full, fact("fact-1", [event("extra", "ira", "l3")])), full)
  const updated = setFact(full, { ...full.facts[0], title: "Revised" })
  assert.equal(updated.facts[0].title, "Revised")
  assert.equal(knowledgeEventCount(updated), 10000)
})

test("fact notes respect UTF-8 bytes and multiline text without invisible controls", () => {
  assert.equal(validFactNotes("📜".repeat(16384)), true)
  assert.equal(validFactNotes("📜".repeat(16384) + "x"), false)
  assert.equal(validFactNotes("One\r\nTwo\tThree"), true)
  assert.equal(validFactNotes("One\u0000Two"), false)
  assert.equal(validFactNotes("One\u0085Two"), false)
})
