import {
  additions,
  additionsRequest,
  castIndex,
  checkCast,
  emptyQueue,
  filteredQueue,
  placement,
  queuedLines,
  suggestCast,
} from "../src/draftAdditions.ts"
import { recover, reference } from "../src/draftReview.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  book,
  decision,
  keepDecisions,
  linkScenes,
  matchRows,
  pair,
  readyRows,
  selectReady,
  validWording,
  versions,
  visible,
} from "../src/draftModel.ts"

function script() {
  return {
    characters: [{ id: "host", name: "Renée" }],
    scenes: [
      {
        id: "a",
        title: "Station",
        productionNumber: "12B",
        blocks: [{ id: "first", speaker: "host", kind: "dialogue", text: "Hello." }],
        choices: [{ id: "out", label: "Take the train", target: "b" }],
      },
      { id: "b", title: "Platform", blocks: [{ id: "last", kind: "action", text: "Rain." }], choices: [] },
    ],
  }
}
const edit = (i) => ({ incoming: i, base: i, state: "edit", method: "id" })

test("draft indexes preserve block and option order and follow moves in the current revision", () => {
  const current = script()
  const moved = current.scenes[0].blocks.pop()
  moved.text = "Welcome."
  current.scenes[1].blocks.push(moved)
  const books = { base: book(script()), incoming: book(script()), current: book(current) }
  const plan = {
    rows: [edit(0), edit(1), { incoming: null, base: 2, state: "removed" }],
    scenes: [[0, "id"]],
  }
  assert.deepEqual(books.base.groups, [[0, 1], [2]])
  assert.equal(versions(edit(0), books).current.text, "Welcome.")
  assert.equal(versions(edit(1), books).incoming.cue, "Platform")
  for (const term of ["first", "welcome", "RenEE", "Hello."])
    assert.deepEqual(matchRows(books, plan, term, "n0"), [plan.rows[0]])
  assert.deepEqual(matchRows(books, plan, "12B", ""), plan.rows.slice(0, 2))
  assert.deepEqual(matchRows(books, plan, "platform", "n0"), plan.rows.slice(0, 2))
  assert.deepEqual(matchRows(books, plan, "train", "n0"), [plan.rows[1]])
  assert.deepEqual(matchRows(books, plan, "Rain", "b1"), [plan.rows[2]])
  assert.deepEqual(matchRows(books, plan, "", "n0"), plan.rows.slice(0, 2))
})

test("manual scene matches displace both old links and discard only affected line overrides", () => {
  const p = script()
  p.scenes.push({
    id: "c",
    title: "Train",
    blocks: [{ id: "end", kind: "action", text: "Dawn." }],
    choices: [],
  })
  const books = { incoming: book(p), base: book(p) }
  const original = {
    scenes: [
      [0, 0],
      [1, 1],
      [2, 2],
    ],
    lines: [
      [0, 0],
      [1, 1],
      [2, 2],
      [3, 3],
    ],
  }
  assert.deepEqual(linkScenes(original, books, 1, 0), {
    scenes: [
      [2, 2],
      [1, 0],
    ],
    lines: [[3, 3]],
  })
  assert.deepEqual(linkScenes(original, books, 0, null), {
    scenes: [
      [1, 1],
      [2, 2],
    ],
    lines: [
      [2, 2],
      [3, 3],
    ],
  })
  assert.deepEqual(pair(original.lines, 0, 1), [
    [2, 2],
    [3, 3],
    [0, 1],
  ])
  assert.equal(original.lines.length, 4)
})

test("bulk draft selection preserves custom decisions without confirming questionable matches", () => {
  const row = { ...edit(1), state: "conflict" }
  const existing = new Map([[1, decision(row, "My own line.")]])
  const incoming = book(script())
  const rows = [edit(0), row, { ...edit(2), state: "check" }]
  const earlier = new Map([[0, "An earlier choice."]])
  assert.deepEqual(readyRows(rows, incoming, existing, earlier), [])
  const chosen = selectReady(readyRows(rows, incoming, existing), existing)
  assert.deepEqual([...chosen.keys()], [1, 0])
  assert.equal(chosen.get(1).text, "My own line.")
  assert.equal(chosen.get(1).confirm, true)
  assert.equal(chosen.get(0).confirm, false)
  assert.equal(existing.size, 1)
  assert.equal(visible(row, "selected", true), true)
  assert.equal(visible(row, "structure", false), false)
  assert.throws(() => decision({ ...row, state: "context" }))
  assert.equal(keepDecisions({ rows }, chosen).size, 2)
  assert.equal(
    keepDecisions(
      {
        rows: [
          { ...edit(0), state: "check" },
          { ...row, base: 2 },
        ],
      },
      chosen,
    ).size,
    0,
  )
})

test("incoming wording follows the service byte and control character limits", () => {
  const incoming = book(script())
  for (const invalid of [" ", "\t\n", "A\rB", "A\u0082", "\u0001", "é".repeat(32769), "a".repeat(65537)]) {
    incoming.lines[0].text = invalid
    assert.equal(validWording(invalid), false)
    assert.deepEqual(readyRows([edit(0)], incoming, new Map()), [])
  }
  for (const valid of ["First\nSecond\tEnd", "a".repeat(65536), "🌊".repeat(16384)])
    assert.equal(validWording(valid), true)
})

test("passage boundaries use the entire source and follow an anchor through a scene split", () => {
  const original = script()
  const incoming = script()
  incoming.scenes[0].blocks.unshift({ id: "enter", kind: "action", speaker: "", text: "Doors open." })
  incoming.scenes.push({ id: "empty", title: "Interlude", blocks: [], choices: [] })
  const current = script()
  current.scenes[1].blocks.push(current.scenes[0].blocks.pop())
  const books = { base: book(original), incoming: book(incoming), current: book(current) }
  const plan = {
    scenes: [[0, "id"], [1, "id"], null],
    rows: [
      { incoming: 0, base: null, state: "added" },
      { incoming: 1, base: 0, state: "same" },
      { incoming: 2, base: 1, state: "same" },
      { incoming: 3, base: 2, state: "same" },
    ],
  }
  const groups = additions(books, plan)
  assert.equal(groups.groups.length, 2)
  assert.equal(groups.byLine.get(0).end, 1)
  assert.equal(groups.byLine.has(2), false)
  assert.deepEqual(placement(books, plan, groups.groups[0]).blocks, { destination: "b", at: 1 })
  const blank = groups.groups[1]
  assert.equal(blank.whole, true)
  assert.deepEqual(placement(books, plan, blank).scene, { destination: "b", before: false })
  current.scenes[1].blocks.push(incoming.scenes[0].blocks[0])
  assert.equal(additions({ ...books, current: book(current) }, plan).byLine.has(0), false)
})

test("passage selection retains only cast assignments still used by another queued run", () => {
  const p = script()
  p.scenes[1].blocks[0].speaker = "visitor"
  const books = { incoming: book(p) }
  const a = { mode: "blocks", source: 0, start: 0, end: 1, at: 0, destination: "a" }
  const b = { mode: "scene", source: 1, destination: "a", before: false }
  const q = emptyQueue()
  q.items.set("two", b)
  q.items.set("one", a)
  q.cast.set("visitor", { source: "visitor", name: "New" })
  q.cast.set("host", { source: "host", existing: "host" })
  assert.deepEqual(additionsRequest(q).insertions, [a, b])
  assert.deepEqual([...queuedLines(q, books)].sort(), [0, 2])
  const left = filteredQueue(q, p, (id) => id === "two")
  assert.deepEqual([...left.cast.keys()], ["visitor"])
  assert.equal(q.items.size, 2)
})

test("speaker suggestions consider identity, aliases, accents and ambiguous names", () => {
  const p = script()
  p.characters[0].profile = { aliases: "Station master; May" }
  p.characters.push({ id: "porter", name: "Lee", profile: { aliases: "May、Helper" } })
  const index = castIndex(p)
  assert.equal(suggestCast({ id: "role", name: "May" }, index), undefined)
  assert.deepEqual(suggestCast({ id: "host", name: "May" }, index), { source: "host", existing: "host" })
  assert.equal(suggestCast({ id: "r", name: " RENÉE " }, index).existing, "host")
  assert.equal(suggestCast({ id: "r", name: "station   master" }, index).existing, "host")
  assert.equal(suggestCast({ id: "r", name: "Helper" }, index).existing, "porter")
  const pairs = new Map([
    ["a", { name: "May" }],
    ["b", { name: "Guest" }],
    ["c", { name: "guest" }],
  ])
  assert.deepEqual([...checkCast(["a", "b", "c", "d"], pairs, index)], ["a", "c", "d"])
})

function recoverySample() {
  const previous = script()
  previous.revision = 4
  const current = structuredClone(previous)
  current.revision = 5
  const incoming = script()
  incoming.scenes[0].blocks[0].text = "Hello again."
  incoming.scenes[1].blocks[0].text = "More rain."
  incoming.scenes.push({
    id: "c",
    title: "Concourse",
    blocks: [{ id: "new", kind: "dialogue", speaker: "host", text: "Join me." }],
    choices: [],
  })
  const plan = {
    scenes: [[0, "id"], [1, "id"], null],
    rows: [{ ...edit(0), state: "conflict" }, edit(1), edit(2), { incoming: 3, base: null, state: "added" }],
  }
  const content = {
    cursor: 3,
    earlier: [[1, "Get on board."]],
    comparison: {
      picks: [decision(plan.rows[0], "You're back!"), decision(plan.rows[2])],
      insertions: [{ mode: "scene", source: 2, destination: "b", before: false, number: "15B", path: "out" }],
      cast: [{ source: "host", existing: "host" }],
    },
  }
  const restore = () =>
    recover(
      content,
      previous,
      { base: book(script()), incoming: book(incoming), current: book(current) },
      plan,
    )
  return { restore, plan, current, content }
}
test("a saved comparison restores custom text, independent earlier wording and a shared speaker on an unchanged path", () => {
  const { current, restore } = recoverySample()
  current.title = "Opening credits"
  const state = restore()
  assert.equal(state.picks.size, 2)
  assert.equal(state.queue.items.size, 1)
  assert.equal(state.cursor, 3)
  assert.equal(state.earlier.get(0), "You're back!")
  assert.equal(state.earlier.get(1), "Get on board.")
  assert.equal(state.queue.cast.get("host").existing, "host")
  assert.deepEqual(state.revisit, [])
  assert.equal(state.dropped, 0)
  assert.deepEqual(reference({ key: "a", version: 3, name: "pass" }), { key: "a", version: 3 })
})
test("a second edit to an already confirmed conflict, recast or performance direction needs a new decision", () => {
  for (const change of [
    (s) => (s.blocks[0].text = "Hello, traveler."),
    (s) => (s.blocks[0].speaker = "another"),
    (s) => s.blocks.unshift({ id: "whisper", kind: "parenthetical", text: "quietly" }),
    (s) => (s.blocks[0].meta = { voice: "recorded" }),
    (s) => (s.blocks = []),
  ]) {
    const { restore, current } = recoverySample()
    change(current.scenes[0])
    const state = restore()
    assert.deepEqual([...state.picks.keys()], [2])
    assert.equal(state.earlier.get(0), "You're back!")
    assert.equal(state.dropped, 1)
    assert.deepEqual(state.revisit, [0])
    assert.equal(state.queue.items.size, 1)
  }
})
test("a moved anchor, occupied number or rerouted choice detaches the affected placement before review", () => {
  for (const change of [
    (p) => (p.scenes[0].choices[0].target = "a"),
    (p) => (p.scenes[0].choices[0].effect = "gate=true"),
    (p) => (p.scenes[0].productionNumber = "15b"),
    (p) => p.scenes.push({ id: "d", title: "Gate", blocks: [], choices: [] }),
    (p) => p.scenes[1].blocks.push({ id: "newEnd", kind: "action", text: "Silence." }),
  ]) {
    const { restore, current } = recoverySample()
    change(current)
    const state = restore()
    assert.equal(state.queue.items.size, 0)
    assert.equal(state.queue.cast.size, 0)
    assert.equal(state.dropped, 1)
    assert.deepEqual(state.revisit, [3])
    assert.equal(state.picks.size, 2)
  }
})
test("partial paragraph placement is restored only if the enclosing run and destination still agree", () => {
  const { content, restore, current } = recoverySample()
  content.comparison.insertions = [{ mode: "blocks", source: 2, start: 0, end: 1, destination: "b", at: 1 }]
  const result = restore()
  assert.deepEqual([...result.queue.items.values()], content.comparison.insertions)
  current.scenes[1].blocks.unshift({ id: "wind", kind: "action", text: "Wind." })
  const updated = restore()
  assert.equal(updated.queue.items.size, 0)
  assert.equal(updated.picks.size, 2)
  assert.deepEqual(updated.revisit, [3])
})
