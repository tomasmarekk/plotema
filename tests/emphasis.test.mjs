import { test } from "node:test"
import assert from "node:assert/strict"
import {
  bits,
  clip,
  editSpan,
  flags,
  formatRange,
  sharedStyle,
  spliceMarks,
  readEmphasis,
  copyEmphasis,
} from "../src/emphasis.ts"
import { example } from "../src/example.ts"
import { trackChanges } from "../src/workflow.ts"
import { currentLine, restoreReason } from "../src/historyModel.ts"
import { affectedApprovals, inspectLine } from "../src/lineChanges.ts"
import { revisionImpact } from "../src/impact.ts"
import { readingBlocks, readingCopy } from "../src/reading.ts"

const mark = (start, end, style = "bold") => ({ start, end, [style]: true })

test("all nested toggles agree with a per-character model and keep sparse canonical spans", () => {
  let seed = 341
  const next = () => (seed = (seed * 16807) % 2147483647)
  const expected = Array(80).fill(0)
  let spans
  for (let turn = 0; turn < 1500; turn++) {
    const start = next() % expected.length,
      end = start + 1 + (next() % (expected.length - start))
    const key = ["bold", "italic", "underline", "clearFormatting"][next() % 4]
    const flag = flags[key] ?? 0
    const common = expected.slice(start, end).reduce((a, b) => a & b, 7)
    assert.equal(sharedStyle(spans, start, end), common)
    for (let i = start; i < end; i++)
      expected[i] = !flag ? 0 : common & flag ? expected[i] & ~flag : expected[i] | flag
    spans = formatRange(spans, start, end, key)
    const actual = Array(80).fill(0)
    for (const span of spans ?? []) {
      assert.ok(span.start < span.end && span.end <= 80 && span.start >= 0 && bits(span))
      assert.ok(!actual[span.start] && actual[span.start - 1] !== bits(span))
      actual.fill(bits(span), span.start, span.end)
    }
    assert.deepEqual(actual, expected)
  }
})

test("splice, split and paste rebase ranges across punctuation and emoji", () => {
  const original = [mark(1, 3), { ...mark(3, 5), italic: true }, mark(6, 9)]
  assert.deepEqual(clip(original, 2, 4), [mark(0, 1), { ...mark(1, 2), italic: true }])
  assert.deepEqual(spliceMarks(original, 1, 5, 1), [mark(1, 2), mark(3, 6)])
  assert.deepEqual(spliceMarks(original, 0, 6, 2), [mark(2, 5)])
  assert.deepEqual(spliceMarks(original, 3, 3, 2), [mark(1, 5), { ...mark(5, 7), italic: true }, mark(8, 11)])
  assert.deepEqual(spliceMarks(original, 0, 9, 3, [mark(1, 3, "underline")]), [mark(1, 3, "underline")])
  assert.deepEqual(editSpan("a🚢!", "a🚀!"), { start: 1, end: 3, length: 2 })
  assert.deepEqual(editSpan("a🚢!", "a🚢🚢!", 3, [1, 1]), { start: 1, end: 1, length: 2 })
  assert.deepEqual(editSpan("night night", "night", 5, [5, 11]), { start: 5, end: 11, length: 0 })
  assert.deepEqual(editSpan("abc", "aXXc", 3, [3, 3]), { start: 1, end: 2, length: 2 })
})

test("the private clipboard flavor contains no production notes and detects invalid ranges", () => {
  const data = new Map()
  const transfer = { getData: (type) => data.get(type), setData: (k, v) => data.set(k, v) }
  const source = { text: "a🚢! End", emphasis: [mark(1, 3)], meta: { direction: "note" } }
  assert.equal(copyEmphasis(transfer, source, 1, 4), true)
  assert.equal(data.get("text/plain"), "🚢!")
  const mime = [...data.keys()].find((k) => k !== "text/plain")
  assert.deepEqual(JSON.parse(data.get(mime)), { text: "🚢!", marks: [mark(0, 2)] })
  assert.deepEqual(readEmphasis(transfer), { text: "🚢!", marks: [mark(0, 2)] })
  for (const marks of [[mark(1, 2)], [mark(0, 4)], [mark(0, 2), mark(0, 3)], [mark(0, 2, "none")], [null]]) {
    data.set(mime, JSON.stringify({ text: "🚢!", marks }))
    assert.equal(readEmphasis(transfer), undefined)
  }
  data.set(mime, JSON.stringify({ text: "old", marks: [mark(0, 3)] }))
  assert.equal(readEmphasis(transfer), undefined)
})

test("a style-only history event is restorable, with no voice or translation pickup", () => {
  const project = example()
  const block = project.scenes[0].blocks[2]
  block.meta = { status: "final", voice: "recorded", translations: { fr: { text: "Oui", status: "final" } } }
  const draft = structuredClone(project)
  const edited = draft.scenes[0].blocks[2]
  edited.emphasis = [mark(0, 5)]
  const next = trackChanges(project, draft)
  assert.deepEqual(next.scenes[0].blocks[2].meta, block.meta)
  const delta = revisionImpact(project, next)
  assert.equal(delta.length, 1)
  assert.equal(delta[0].voice, false)
  assert.equal(delta[0].sourceChanged, true)
  const changes = inspectLine(project, next, block.id, (k) => k)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].label, "emphasis")
  assert.deepEqual(changes[0].afterMarks, edited.emphasis)
  const today = currentLine(next, block.id),
    before = { line: currentLine(project, block.id) }
  assert.equal(restoreReason(today, before, ""), undefined)
  assert.equal(restoreReason(today, before, "fr"), "revSame")
  assert.deepEqual(affectedApprovals(next, block.id, block.text, ""), [])
})

test("live plain editors shift the spans once and print ranges copy no private metadata", () => {
  const p = example()
  const s = p.scenes[0]
  const before = {
    ...s.blocks[0],
    text: "The last bell.",
    emphasis: [mark(4, 8)],
    meta: { direction: "internal" },
  }
  s.blocks[0] = before
  const patch = (b) =>
    trackChanges(p, { ...p, scenes: [{ ...s, blocks: [b, ...s.blocks.slice(1)] }, ...p.scenes.slice(1)] })
  const changed = patch({ ...before, text: "🚢 " + before.text })
  assert.deepEqual(changed.scenes[0].blocks[0].emphasis, [mark(7, 11)])
  assert.equal(
    patch({ ...before, text: "Bell", emphasis: undefined }).scenes[0].blocks[0].emphasis,
    undefined,
  )
  const copy = readingCopy(p, [s, s], true)
  for (const visit of copy.scenes) {
    assert.deepEqual(visit.blocks[0].emphasis, before.emphasis)
    assert.equal(visit.blocks[0].meta, undefined)
  }
  const [parenthetical] = readingBlocks([{ ...before, kind: "parenthetical" }])
  assert.deepEqual(parenthetical.emphasis, [mark(5, 9)])
})
