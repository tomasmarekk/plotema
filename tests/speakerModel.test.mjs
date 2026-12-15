import assert from "node:assert/strict"
import { test } from "node:test"
import { matchSpeakers, speakerAfter, speakerRoster } from "../src/speakerModel.ts"

const cast = new Map([
  ["extra", { id: "extra", name: "Announcer" }],
  ["a", { id: "a", name: "Eli", profile: { aliases: "Caller, Tenor" } }],
  ["b", { id: "b", name: "Ana", profile: { aliases: "Zoë Noël; Radio 2" } }],
  ["c", { id: "c", name: "Éli" }],
  ["d", { id: "d", name: "Radio" }],
  ["e", { id: "e", name: "우주" }],
])
const says = (speaker, listener) => ({ kind: "dialogue", speaker, meta: { listener } })
const aside = (speaker = "") => ({ kind: "parenthetical", speaker })

test("reply to the listener or alternate between the two recent voices, ignoring unrelated cast", () => {
  const scene = { castIds: ["extra"], blocks: [says("a"), { kind: "action" }, says("b"), says("b")] }
  assert.equal(speakerAfter(scene, 3, cast), "a")
  scene.blocks.push(says("a", "c"))
  assert.equal(speakerAfter(scene, 4, cast), "c")
  scene.blocks.push(says("a", "a"))
  assert.equal(speakerAfter(scene, 5, cast), "b")
})

test("continue a parenthetical's own cue, following dialogue or last spoken line", () => {
  const scene = { blocks: [says("a"), aside("b"), says("c"), aside()] }
  assert.equal(speakerAfter(scene, 1, cast), "b")
  scene.blocks[1] = aside()
  assert.equal(speakerAfter(scene, 1, cast), "c")
  assert.equal(speakerAfter(scene, 3, cast), "c")
})

test("use established scene cast, then later dialogue, then the roster, and allow no cast", () => {
  const blocks = [says("a"), says("b")]
  assert.equal(speakerAfter({ blocks, castIds: ["missing", "a", "c"] }, 0, cast), "c")
  assert.equal(speakerAfter({ blocks }, 0, cast), "b")
  assert.equal(speakerAfter({ blocks: [] }, -1, cast), "extra")
  assert.equal(speakerAfter({ blocks }, 0, new Map([["a", cast.get("a")]])), "a")
  assert.equal(speakerAfter({ blocks }, 1, new Map()), "")
})

test("recency is local to this cue, scene cast includes listeners, each ID occurs once", () => {
  const scene = { castIds: ["c", "a"], blocks: [says("a"), says("b"), says("a", "d"), says("e")] }
  const rows = speakerRoster(scene, 3, cast)
  assert.deepEqual(
    rows.map(({ person, group }) => [person.id, group]),
    [
      ["a", "spkRecent"],
      ["b", "spkRecent"],
      ["c", "sceneCast"],
      ["d", "sceneCast"],
      ["e", "sceneCast"],
      ["extra", "spkOther"],
    ],
  )
  assert.deepEqual(
    rows.filter((row) => row.duplicate).map((row) => row.id),
    ["a", "c"],
  )
})

test("search names, aliases and stable IDs with accents, non-Latin text and exact-match priority", () => {
  const rows = speakerRoster({ blocks: [says("b")] }, 1, cast)
  const ids = (q) => matchSpeakers(rows, q).map((row) => row.person.id)
  assert.deepEqual(ids(" zoe noel "), ["b"])
  assert.deepEqual(ids("Zoe\u0308 Noe\u0308l"), ["b"])
  assert.deepEqual(ids("TENOR"), ["a"])
  assert.deepEqual(ids("radio"), ["d", "b"])
  assert.deepEqual(ids("EXTRA"), ["extra"])
  assert.deepEqual(ids("우주"), ["e"])
  assert.deepEqual(ids("missing"), [])
  assert.equal(ids(" ").length, cast.size)
})
