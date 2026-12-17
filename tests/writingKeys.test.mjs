import test from "node:test"
import assert from "node:assert/strict"
import { makeBlock, makeScene } from "../src/model.ts"
import { identifyKeys, keyProfiles, nextParagraph, readWritingKeys } from "../src/writingKeys.ts"
import { dualLayout } from "../src/dualDialogue.ts"

const cast = new Map([
  ["a", { id: "a" }],
  ["b", { id: "b" }],
])
const scene = (...blocks) => ({ ...makeScene("Office"), blocks })
const say = (text = "Hello.") => ({
  ...makeBlock("dialogue", text, "a"),
  cueExtension: "(V.O.)",
  meta: { listener: "b", status: "final" },
})

test("old or malformed preferences recover one rule at a time without changing presets", () => {
  assert.deepEqual(readWritingKeys(null), keyProfiles.plotema)
  for (const [id, keys] of Object.entries(keyProfiles)) assert.equal(identifyKeys(readWritingKeys(keys)), id)
  const custom = readWritingKeys({
    dialogue: { enter: "same", tab: "bogus" },
    action: { enter: "cycle", tab: "direction" },
    transition: null,
    parenthetical: "old",
  })
  assert.equal(identifyKeys(custom), undefined)
  assert.deepEqual(custom, { ...keyProfiles.plotema, dialogue: { enter: "same", tab: "cycle" } })
  assert.equal(keyProfiles.plotema.dialogue.enter, "reply")
})

test("a reply follows the listener while a continuation keeps voice placement and creates a fresh line", () => {
  const line = say()
  const s = scene(line, makeBlock("dialogue", "One more.", "b"))
  const reply = nextParagraph(s, 0, cast, "reply", "enter", 6, 6)
  assert.equal(reply.active.speaker, "b")
  assert.equal(reply.active.cueExtension, undefined)
  const same = nextParagraph(s, 0, cast, "same", "enter", 6, 6)
  assert.equal(same.active.speaker, "a")
  assert.equal(same.active.cueExtension, "(V.O.)")
  assert.notEqual(same.active.id, line.id)
  assert.equal(same.active.meta, undefined)
  assert.equal(s.blocks.length, 2)
  const anonymous = makeBlock("dialogue", "Hi")
  assert.equal(nextParagraph(scene(anonymous), 0, cast, "same", "enter", 2, 2).active.speaker, "")
})

test("Tab splits only at a caret, preserves inline emphasis and keeps a dual cue paired", () => {
  const first = { ...say("The light."), emphasis: [{ start: 1, end: 8, bold: true }], pageBreakBefore: true }
  const other = { ...makeBlock("dialogue", "No.", "b"), dualWith: first.id }
  const s = scene(first, makeBlock("parenthetical", "softly"), other)
  assert.equal(dualLayout(s.blocks).pairs.length, 1)
  const split = nextParagraph(s, 0, cast, "direction", "tab", 4, 4)
  const [left, aside, right, original, second] = split.blocks
  assert.equal(aside.kind, "parenthetical")
  assert.equal(split.active, aside)
  assert.equal(left.text + right.text, first.text)
  assert.equal(left.id, first.id)
  assert.equal(left.pageBreakBefore, true)
  assert.equal(right.pageBreakBefore, undefined)
  assert.equal(right.meta, undefined)
  assert.equal(right.cueExtension, first.cueExtension)
  assert.equal(second.dualWith, right.id)
  assert.equal(dualLayout(split.blocks).pairs.length, 1)
  assert.equal(original, s.blocks[1])
  assert.equal(other.dualWith, first.id)
  assert.deepEqual(left.emphasis, [{ start: 1, end: 4, bold: true }])
  assert.deepEqual(right.emphasis, [{ start: 0, end: 4, bold: true }])
  assert.equal(nextParagraph(s, 0, cast, "direction", "tab", 3, 5), undefined)
  assert.equal(nextParagraph(s, 0, cast, "direction", "enter", 3, 3), undefined)
  assert.equal(nextParagraph(scene(say("🌉")), 0, cast, "direction", "tab", 1, 1), undefined)
})

test("a leading direction moves the page break with the cue, then Enter reuses the existing speech", () => {
  const line = { ...say(), pageBreakBefore: true }
  const edit = nextParagraph(scene(line), 0, cast, "direction", "tab", 0, 0)
  assert.equal(edit.blocks[0].pageBreakBefore, true)
  assert.equal(edit.blocks[1].pageBreakBefore, undefined)
  assert.equal(edit.blocks[1].id, line.id)
  const resume = nextParagraph(scene(...edit.blocks), 0, cast, "same", "enter", 0, 0)
  assert.equal(resume.active.id, line.id)
  assert.equal(resume.blocks.length, 2)
  const end = nextParagraph(
    scene(line, makeBlock("dialogue", "Other.", "b")),
    0,
    cast,
    "direction",
    "tab",
    6,
    6,
  )
  assert.deepEqual(
    end.blocks.map((b) => b.speaker),
    ["a", "", "a", "b"],
  )
  assert.equal(end.blocks[2].cueExtension, line.cueExtension)
})

test("typing into blank action reuses its identity only on Tab, and native navigation never edits", () => {
  const line = { ...makeBlock(), pageBreakBefore: true }
  const s = scene(line)
  const tab = nextParagraph(s, 0, cast, "speaker", "tab", 0, 0)
  assert.equal(tab.active.id, line.id)
  assert.equal(tab.active.pageBreakBefore, true)
  assert.equal(tab.active.kind, "dialogue")
  assert.equal(line.kind, "action")
  assert.equal(nextParagraph(s, 0, cast, "speaker", "enter", 0, 0).blocks.length, 2)
  assert.equal(nextParagraph(s, 0, cast, "focus", "tab", 0, 0), undefined)
  assert.equal(nextParagraph(scene(say()), 0, cast, "action", "enter", 1, 1), undefined)
})
