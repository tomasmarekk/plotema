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
  combineSuggestions,
  pendingPassages,
  anchorInput,
  quote,
  proposedText,
  suggestionProblem,
  revisedAnchor,
  samePassage,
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
test("only proposals follow the same character through a rename and check the type and destination", () => {
  const { p, discussion } = fixture()
  const suggestion = { status: "pending", text: "Cut" }
  const edit = { ...discussion, suggestion }
  const choice = {
    ...discussion,
    suggestion,
    anchor: snapshot(p, { kind: "choice", sceneId: "first", targetId: "b" }),
  }
  const changed = () => reviewIndex(p, [edit, choice, discussion]).map((item) => item.changed)
  assert.deepEqual(changed(), [false, false, false])
  p.characters[0].name = "Vera"
  assert.deepEqual(changed(), [false, false, true])
  p.characters.push({ id: "other", name: "Jules" })
  p.scenes[0].blocks[0].speaker = "other"
  p.scenes[0].choices[0].target = "first"
  assert.deepEqual(changed(), [true, true, false])
  p.scenes[0].blocks[0].speaker = "s"
  p.scenes[0].blocks[0].kind = "action"
  assert.deepEqual(changed(), [true, true, true])
  const legacy = { ...edit, anchor: { ...edit.anchor, speakerId: undefined, blockKind: undefined } }
  assert.equal(reviewIndex(p, [legacy])[0].changed, true)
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

test("suggestions replace only the chosen UTF-16 range and preserve every authored space", () => {
  const { anchor } = fixture()
  const second = { ...anchor, text: "📽️ Camera\r\n🎥 Camera", start: 15, end: 21 }
  assert.equal(quote(second), "Camera")
  assert.equal(proposedText(second, "  🪐\n水  "), "📽️ Camera\r\n🎥   🪐\n水  ")
  assert.equal(suggestionProblem(second, "  🪐\n水  "), undefined)
  assert.equal(suggestionProblem(second, ""), undefined)
  assert.equal(proposedText(second, ""), "📽️ Camera\r\n🎥 ")
  assert.equal(proposedText(second, "\t"), "📽️ Camera\r\n🎥 \t")
  assert.equal(suggestionProblem(second, "Camera"), "sgInvalid")
  const lastWord = { ...anchor, text: "   Camera \r\n" }
  for (const text of ["", "  ", "\n\t"]) assert.equal(suggestionProblem(lastWord, text), "sgInvalid")
})

test("whole paragraphs and choice labels require changed, nonblank text within byte limits", () => {
  const { p, anchor } = fixture()
  const scene = snapshot(p, sceneAnchor("first"))
  assert.equal(suggestionProblem(scene, "Another entrance"), "sgInvalid")
  for (const kind of ["block", "choice"]) {
    const whole = snapshot(p, { kind, targetId: "b", sceneId: "first" })
    assert.equal(proposedText(whole, "Start again"), "Start again")
    for (const text of [whole.text, "", " \r\n", "a\x00b", "bad\uD800", "\uDC00"]) {
      assert.equal(suggestionProblem(whole, text), "sgInvalid")
    }
    const max = "🌒".repeat(16384)
    assert.equal(suggestionProblem(whole, max), undefined)
    assert.equal(suggestionProblem(whole, max + "!"), "sgLong")
  }
  const full = { ...anchor, text: "é".repeat(131072), start: 0, end: 1 }
  assert.equal(suggestionProblem(full, "λ"), undefined)
  assert.equal(suggestionProblem(full, "水"), "sgLong")
})

test("a stale suggestion can be proposed again only on its unique quote in the current paragraph", () => {
  const { p, discussion, anchor } = fixture()
  const pending = { ...discussion, suggestion: { text: "Lens", status: "pending" } }
  const line = p.scenes[0].blocks.pop()
  p.scenes[1].blocks.push(line)
  p.revision++
  const item = () => reviewIndex(p, [pending])[0]
  assert.equal(samePassage(anchor, item().current), true)
  assert.equal(item().moved, true)
  line.text = "📽️ 🎥 Camera one"
  assert.equal(samePassage(anchor, item().current), false)
  const revised = revisedAnchor(item())
  assert.deepEqual(anchorInput(revised), { ...target, sceneId: "next", start: 7, end: 13, revision: 8 })
  assert.equal(quote(revised), "Camera")
  assert.equal(proposedText(revised, "Lens"), "📽️ 🎥 Lens one")
  assert.equal(quote(anchor), "Camera")
  for (const text of ["Camera or Camera?", "The lens"]) {
    line.text = text
    assert.equal(revisedAnchor(item()), undefined)
  }
  p.scenes[1].blocks = []
  assert.equal(revisedAnchor(item()), undefined)
})

test("an accepted quote follows its replacement, while an undo or a new speaker counts as changed", () => {
  const { p, discussion, anchor } = fixture()
  const accepted = {
    ...discussion,
    resolved: true,
    suggestion: { text: "🌕", status: "accepted", revision: 8 },
  }
  const item = () => reviewIndex(p, [accepted])[0]
  p.revision = 8
  p.scenes[0].blocks[0].text = "🎥 🌕 one"
  assert.equal(item().changed, false)
  assert.deepEqual(item().jump, { ...target, end: 5 })
  p.characters[0].name = "Vera"
  assert.equal(item().changed, false)
  p.characters.push({ id: "replacement", name: "Jules" })
  p.scenes[0].blocks[0].speaker = "replacement"
  assert.equal(item().changed, true)
  p.scenes[0].blocks[0].speaker = "s"
  p.characters[0].name = "Jules"
  p.revision = 9
  p.scenes[0].blocks[0].text = anchor.text
  const reverted = item()
  assert.equal(reverted.changed, true)
  assert.equal(reverted.thread.resolved, true)
  assert.equal(reverted.thread.suggestion.revision, 8)
  assert.equal(
    matchingNotes([reverted], { status: "noteResolved", scope: "edited", query: "" }, "", "").length,
    1,
  )
})

test("an accepted deletion can jump to the cut without suggesting a whole-line edit", () => {
  const { p, discussion } = fixture()
  p.revision = 8
  p.scenes[0].blocks[0].text = "🎥  one"
  const [cut] = reviewIndex(p, [
    { ...discussion, resolved: true, suggestion: { text: "", status: "accepted", revision: 8 } },
  ])
  assert.equal(cut.changed, false)
  assert.deepEqual(cut.jump, { ...target, end: target.start })
  assert.equal(revisedAnchor(cut), undefined)
})

test("proposal search includes replacement text and combines suggestion scope with decision status", () => {
  const { p, discussion } = fixture()
  p.revision = 9
  const items = reviewIndex(p, [
    discussion,
    { ...discussion, id: 2, suggestion: { text: "Wide angle", status: "pending" } },
    { ...discussion, id: 3, suggestion: { text: "", status: "pending" } },
    { ...discussion, id: 4, resolved: true, suggestion: { text: "Telephoto", status: "declined" } },
    {
      ...discussion,
      id: 5,
      resolved: true,
      suggestion: { text: "Fish-eye", status: "accepted", revision: 8 },
    },
  ])
  const find = (status, query = "", scope = "sgSuggestions") =>
    matchingNotes(items, { status, scope, query }, "first", "").map((i) => i.thread.id)
  assert.deepEqual(find("noteOpen"), [2, 3])
  assert.deepEqual(find("noteResolved"), [4, 5])
  assert.deepEqual(find("all", " wIdE ANgLe "), [2])
  assert.deepEqual(find("noteResolved", "tELEpHoTo", "all"), [4])
  assert.deepEqual(find("all", "fish", "edited"), [5])
  assert.deepEqual(find("all", "", "edited"), [5])
})
test("combined decisions keep individual selection offsets and carets through later moves", () => {
  const { p, anchor, discussion } = fixture()
  const edit = (id, start, end, text, revision = 8) => ({
    ...discussion,
    id,
    resolved: true,
    anchor: { ...anchor, start, end },
    suggestion: { status: "accepted", revision, text },
  })
  const changes = [
    edit(3, 10, 13, "two"),
    edit(1, 0, 3, ""),
    edit(2, 3, 9, "Take 🎬"),
    edit(4, 3, 9, "Look", 10),
  ]
  p.scenes[1].blocks = [p.scenes[0].blocks.pop()]
  p.scenes[1].blocks[0].text = "Take 🎬 two"
  const rows = reviewIndex(p, changes)
  assert.deepEqual(
    rows.map(({ changed }) => changed),
    [false, false, false, true],
  )
  assert.deepEqual(
    rows.slice(0, 3).map(({ jump }) => [jump.sceneId, jump.start, jump.end]),
    [
      ["next", 8, 11],
      ["next", 0, 0],
      ["next", 0, 7],
    ],
  )
  assert.equal(quote(changes[2].anchor), "Camera")
  assert.equal(combineSuggestions(changes), undefined)
  p.scenes[1].blocks[0].text = "Now take two"
  assert.equal(reviewIndex(p, changes)[0].jump.start, 9)
})

test("selection distinguishes alternatives, adjacent ranges, stale proposals and choice IDs", () => {
  const { p, anchor, discussion } = fixture()
  const edit = (id, start, end, text) => ({
    ...discussion,
    id,
    anchor: { ...anchor, start, end },
    suggestion: { status: "pending", text },
  })
  const choice = {
    ...edit(8, undefined, undefined, "Leave"),
    anchor: snapshot(p, { kind: "choice", sceneId: "first", targetId: "b" }),
  }
  const missing = { ...edit(9, 0, 2, "Photo"), anchor: { ...anchor, targetId: "gone" } }
  const stale = edit(7, 10, 13, "third")
  stale.anchor.text = "Other"
  const changes = [
    choice,
    missing,
    edit(4, 10, 13, "two"),
    edit(1, 0, 9, "Take"),
    edit(3, 3, 9, "Scene"),
    edit(2, 0, 2, "📸"),
    stale,
    discussion,
  ]
  const groups = pendingPassages(p, reviewIndex(p, changes))
  assert.deepEqual(
    groups.map((g) => g.key),
    ["block:b", "choice:b", "block:gone"],
  )
  assert.deepEqual([...groups[0].alternatives].sort(), [1, 2, 3])
  assert.equal(groups[0].rows.length, 5)
  assert.equal(combineSuggestions([changes[2], changes[3]]).text, "Take two")
  assert.equal(combineSuggestions([changes[4], changes[3]]), undefined)
})
