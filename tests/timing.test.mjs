import test from "node:test"
import assert from "node:assert/strict"
import {
  characterCount,
  formatClock,
  indexTimes,
  parseClock,
  patchTiming,
  retime,
  sameTiming,
  subtitleLocales,
  subtitleStats,
  unlinkAudio,
} from "../src/timing.ts"
import { revisionImpact } from "../src/impact.ts"
import { inspectLine } from "../src/lineChanges.ts"
import { changedDialogue } from "../src/dialogueView.ts"
import { splitScene } from "../src/model.ts"

test("the scene clock accepts seconds, fractional and long timestamps without wrapping", () => {
  for (const n of [0, 5, 500, 70005, 3599999, 3600000, 83900124, 1056090456, 720000000000]) {
    assert.equal(parseClock(formatClock(n)), n)
  }
  assert.equal(parseClock(" 9,5 "), 9500)
  assert.equal(parseClock("13:59.03"), 839030)
  for (const token of [
    "",
    "-2",
    "3:80",
    "5:2",
    "1:60:00",
    "03:12:60",
    "1.0001",
    "1:3:12.31",
    "2\n3",
    "5s",
    "4%",
  ]) {
    assert.equal(parseClock(token), undefined, token)
  }
})
test("cue hit testing retains an older long voice and uses half-open bounds", () => {
  const active = indexTimes([
    { startMs: 150, endMs: 999 },
    { startMs: 200, endMs: 300 },
    { startMs: 300, endMs: 400 },
    { startMs: 300, endMs: 400 },
  ])
  assert.deepEqual(active(149), [])
  assert.deepEqual(active(200), [0, 1])
  assert.deepEqual(active(300), [0, 2, 3])
  assert.deepEqual(active(350, 2), [2, 3])
  assert.deepEqual(active(401), [0])
  assert.deepEqual(active(999), [])
})
test("drag preview preserves the original, carries downstream gaps and recalculates clamped overlaps", () => {
  const scene = { blocks: [{}, { timing: { gapMs: -700 } }, { timing: { gapMs: 100 } }] }
  const plan = {
    durationMs: 2600,
    cues: [
      { lineId: "a", startMs: 0, endMs: 1000, estimated: true, clamped: false },
      { lineId: "b", startMs: 300, endMs: 1500, estimated: true, clamped: false },
      { lineId: "c", startMs: 1600, endMs: 2600, estimated: true, clamped: false },
    ],
  }
  const preview = retime(plan, scene, "a", { durationMs: 200 })
  assert.deepEqual(
    preview.cues.map((c) => [c.startMs, c.endMs, c.estimated, c.clamped]),
    [
      [0, 200, false, false],
      [0, 1200, true, true],
      [1300, 2300, true, false],
    ],
  )
  assert.equal(preview.durationMs, 2300)
  assert.equal(plan.cues[1].startMs, 300)
  assert.equal(retime(plan, scene, "b", { gapMs: 100 }).durationMs, 3400)
})
test("detaching a clip clears only its offset and keeps explicit script durations", () => {
  const first = { id: "a", timing: { audioId: "clock", durationMs: 2100, gapMs: -100, offsetMs: 50 } }
  const second = { id: "b", timing: { audioId: "other" } }
  const scene = { blocks: [first, second] }
  const after = unlinkAudio(scene, "clock")
  assert.equal(after.blocks[1], second)
  assert.deepEqual(after.blocks[0].timing, { durationMs: 2100, gapMs: -100 })
  assert.equal(unlinkAudio(after, "clock"), after)
  assert.equal(patchTiming(first, { durationMs: 2100 }), first)
  assert.equal(patchTiming(second, { audioId: undefined }).timing, undefined)
  assert.equal(sameTiming(first.timing, { ...first.timing, offsetMs: 66 }), false)
})
test("subtitle readiness counts repeated visits, locales without case sensitivity, and blank lines", () => {
  const scene = {
    blocks: [
      { kind: "action", text: "Outside." },
      { kind: "dialogue", text: "Go!", meta: { translations: { fr: { text: "Allez!", status: "review" } } } },
      { kind: "dialogue", text: "Hello.", meta: { translations: { FR: { text: "", status: "draft" } } } },
      { kind: "dialogue", text: "  " },
    ],
  }
  assert.deepEqual(subtitleLocales([scene]), ["fr"])
  assert.deepEqual(subtitleStats([scene, scene], "FR"), {
    spoken: 4,
    missing: 2,
    unapproved: 2,
    estimated: 8,
  })
  assert.equal(characterCount("a\u0301    🎭  月"), 5)
})
test("adjusting timing appears in checkpoints without marking a new take or changing words", () => {
  const scene = {
    id: "s",
    title: "Studio",
    blocks: [
      { id: "b", speaker: "actor", text: "Yes", kind: "dialogue", meta: { voice: "recorded" } },
      { id: "c", kind: "action", text: "A door closes." },
    ],
    choices: [],
  }
  const p = { scenes: [scene], characters: [] }
  const next = structuredClone(p)
  next.scenes[0].blocks[0].timing = { durationMs: 1300, gapMs: 200 }
  const delta = revisionImpact(p, next)
  assert.equal(delta.length, 1)
  assert.equal(delta[0].voice, false)
  assert.deepEqual([...changedDialogue(p, next)], ["b"])
  assert.deepEqual(
    inspectLine(p, next, "b", (k) => k).map((c) => c.label),
    ["tmSpan", "tmGap"],
  )
  next.scenes[0].blocks[1].timing = { durationMs: 999 }
  const split = splitScene(next, "s", "b", "Later")
  assert.equal(split.scenes[1].blocks[0].timing.durationMs, 999)
})
