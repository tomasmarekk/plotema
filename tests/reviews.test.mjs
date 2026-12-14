import test from "node:test"
import assert from "node:assert/strict"
import { makeProject, makeBlock, makeChoice, makeScene } from "../src/model.ts"
import {
  displayOffset,
  sourceOffset,
  validReviewText,
  matchingNotes,
  defaultReviewFilter,
  reviewIndex,
  anchorInput,
  quote,
  snapshot,
  sceneAnchor,
} from "../src/reviewModel.ts"

const target = { kind: "block", targetId: "b", sceneId: "first", start: 3, end: 9 }
function fixture() {
  const p = makeProject("Opening", "Entrance")
  p.characters = [{ id: "s", name: "Jules" }]
  p.scenes = [
    {
      ...makeScene("Entrance"),
      id: "first",
      blocks: [{ ...makeBlock("dialogue", "🎥 Camera one", "s"), id: "b" }],
      choices: [{ ...makeChoice("next", "Move"), id: "b" }],
    },
    { ...makeScene("Leave"), id: "next" },
  ]
  p.revision = 7
  const anchor = snapshot(p, target)
  const discussion = {
    anchor,
    id: 1,
    version: 1,
    assignee: "@lia",
    priority: "high",
    resolved: false,
    events: [{ author: "Max", authorId: "max22", action: "create", body: "Reverse angle" }],
  }
  return { p, anchor, discussion }
}
test("a selected quote and author-supplied target serialize independently of script metadata", () => {
  const { p, anchor } = fixture()
  assert.equal(quote(anchor), "Camera")
  assert.equal(anchor.speaker, "Jules")
  assert.deepEqual(anchorInput(anchor), { ...target, revision: 7 })
  assert.deepEqual(anchorInput(snapshot(p, sceneAnchor("first"))), {
    kind: "scene",
    sceneId: "first",
    targetId: "first",
    revision: 7,
  })
  assert.equal(snapshot(p, { ...target, sceneId: "next" }), undefined)
})
test("raw UTF-16 offsets round trip across CRLF, emoji, bare CR and multiline JSON", () => {
  const raw = "📽️\r\nFirst\r\nLine\rLast",
    display = raw.replace(/\r\n?/g, "\n")
  for (let i = 0; i <= display.length; i++) {
    const source = sourceOffset(raw, i)
    assert.equal(displayOffset(raw, source), i)
    assert.equal(raw.slice(0, source).replace(/\r\n?/g, "\n"), display.slice(0, i))
  }
})
test("a moved line keeps its discussion and original range even after a scene split", () => {
  const { p, discussion } = fixture()
  p.scenes[1].blocks.push(p.scenes[0].blocks.pop())
  const [item] = reviewIndex(p, [discussion])
  assert.equal(item.changed, false)
  assert.equal(item.moved, true)
  assert.equal(item.current.sceneTitle, "Leave")
  assert.deepEqual(item.jump, { ...target, sceneId: "next" })
  assert.equal(item.thread.anchor.sceneTitle, "Entrance")
  assert.equal(matchingNotes([item], { ...defaultReviewFilter, scope: "noteHere" }, "next", "").length, 1)
})
test("deleting an anchor keeps the original text, ignores duplicate text and IDs in other kinds", () => {
  const { p, discussion, anchor } = fixture()
  const choice = {
    ...discussion,
    id: 2,
    anchor: snapshot(p, { kind: "choice", sceneId: "first", targetId: "b" }),
  }
  const prev = p.scenes[0].blocks.pop()
  p.scenes[1].blocks.push({ ...prev, id: "copy" })
  const items = reviewIndex(p, [discussion, choice])
  assert.equal(items[0].jump, undefined)
  assert.equal(items[0].thread.anchor, anchor)
  assert.equal(items[1].current.text, "Move")
  assert.equal(matchingNotes(items, { ...defaultReviewFilter, scope: "removed" }, "first", "").length, 1)
  p.scenes[0].blocks.push(prev)
  assert.equal(reviewIndex(p, [discussion])[0].current.text, anchor.text)
})
test("a unique quote follows surrounding edits on the same line, ambiguous matches do not jump", () => {
  const { p, discussion } = fixture()
  const line = p.scenes[0].blocks[0]
  line.text = "New. Camera two"
  let [row] = reviewIndex(p, [discussion])
  assert.equal(row.changed, true)
  assert.equal(row.jump.start, 5)
  assert.equal(row.jump.end, 11)
  for (const text of ["Camera Camera", "Camera two; Camera", "No lens"]) {
    line.text = text
    row = reviewIndex(p, [discussion])[0]
    assert.equal(row.jump.start, undefined)
    assert.equal(row.jump.targetId, "b")
  }
})
test("a speaker edit is flagged even if the spoken words are identical", () => {
  const { p, discussion } = fixture()
  p.characters[0].name = "Vera"
  const [item] = reviewIndex(p, [discussion])
  assert.equal(item.changed, true)
  assert.equal(item.current.speaker, "Vera")
  assert.equal(item.thread.anchor.speaker, "Jules")
})
test("status, assignment, target, priority and case-insensitive activity filters compose", () => {
  const { p, discussion } = fixture()
  const finished = {
    ...discussion,
    id: 2,
    assignee: "",
    resolved: true,
    priority: "normal",
    events: [...discussion.events, { action: "reply", author: "Mira", body: "Lens updated" }],
  }
  const items = reviewIndex(p, [discussion, finished])
  const find = (patch) =>
    matchingNotes(items, { ...defaultReviewFilter, ...patch }, "first", "Lia", "LIA").map((r) => r.thread.id)
  assert.deepEqual(find({}), [1])
  assert.deepEqual(find({ status: "all", scope: "noteMine", query: "CAMERA" }), [1])
  assert.deepEqual(find({ status: "all", scope: "notePriority", query: "max22" }), [1])
  assert.deepEqual(find({ status: "noteResolved", scope: "noteUnassigned", query: "mIrA" }), [2])
  assert.deepEqual(find({ status: "all", query: "Lens" }), [2])
  assert.deepEqual(find({ query: "#2" }), [])
  assert.deepEqual(find({ scope: "edited" }), [])
})
test("display names and notes enforce the server's UTF-8 limits", () => {
  assert.ok(validReviewText("あ".repeat(42) + "AB", true))
  assert.ok(!validReviewText("あ".repeat(43), true))
  assert.ok(validReviewText("🌜".repeat(4096)))
  assert.ok(!validReviewText("🌜".repeat(4096) + "!"))
  assert.ok(!validReviewText("x\ny", true))
  assert.ok(!validReviewText("bad\x00body"))
  assert.ok(validReviewText("x\ny"))
  assert.ok(!validReviewText("  "))
})
