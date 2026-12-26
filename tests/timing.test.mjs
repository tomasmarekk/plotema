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
  timingSource,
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
test("removing a translated clip leaves the source clock and other languages in place", () => {
  const block = {
    id: "line", kind: "dialogue", text: "Wait", speaker: "a",
    timing: { audioId: "source", offsetMs: 200, durationMs: 1500 },
    meta: {
      voice: "recorded",
      voiceTracks: { cs: { voice: "recorded", audioId: "czech" }, fr: { voice: "recorded", audioId: "french" } },
    },
  }
  const scene = { id: "s", blocks: [block], choices: [] }
  const after = unlinkAudio(scene, "czech")
  assert.equal(after.blocks[0].timing, block.timing)
  assert.equal(after.blocks[0].meta.voice, "recorded")
  assert.equal(after.blocks[0].meta.voiceTracks.fr, block.meta.voiceTracks.fr)
  assert.deepEqual(after.blocks[0].meta.voiceTracks.cs, { voice: "pickup" })
  const snapshot = (s) => ({ scenes: [s], characters: [], assets: [{ id: "czech", name: "Čekej" }] })
  const changes = inspectLine(snapshot(scene), snapshot(after), "line", (key) => key)
  assert.deepEqual(changes.map(({key, before, after}) => [key, before, after]), [
    ["voice-cs", "recorded", "pickup"], ["tmClip-cs", "Čekej", undefined],
  ])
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

test("repeat visits share one clock input without leaking unused notes, languages or files", () => {
  const cue = {
    id: "cue", kind: "dialogue", speaker: "speaker", text: "Board now.",
    timing: { durationMs: 1250, audioId: "linked", offsetMs: 450 },
    meta: {
      direction: "Private direction",
      voiceTracks: { fr: { voice: "recorded", audioId: "dub" }, ja: { voice: "pickup", audioId: "unrelated" } },
      translations: { ja: { text: "どうぞ。", status: "draft" }, fr: { text: "Entrez.", status: "final" } },
    },
  }
  const start = { id: "opening", title: "Opening", status: "draft", blocks: [cue], notes: "Private" }
  const end = { id: "ending", title: "Ending", status: "draft", blocks: [], choices: [] }
  const actor = { id: "speaker", name: "Rin", color: "#123456", description: "Private", profile: { role: "Guide" } }
  const file = { id: "linked", name: "Line.wav", description: "Private", hash: "1".repeat(64), bytes: 48, mime: "audio/wav" }
  const project = {
    id: "example", title: "Harbour", revision: 6, updatedAt: 123,
    characters: [actor, { ...actor, id: "other" }],
    assets: [file, { ...file, id: "unrelated" }, { ...file, id: "dub" }],
    scenes: [start, { ...end, id: "cut", omitted: true }, end],
    titlePage: { author: "Private" },
  }
  const before = structuredClone(project)
  const order = [end, start, end, start]
  const source = timingSource(project, order, "fr")
  assert.deepEqual(source.scenes.map((s) => s.id), ["ending", "opening"])
  assert.deepEqual(order.map((s) => s.id), ["ending", "opening", "ending", "opening"])
  assert.equal(source.id, project.id)
  assert.equal(source.revision, 6)
  assert.deepEqual(source.characters, [{ id: actor.id, name: actor.name, color: actor.color, description: "" }])
  assert.deepEqual(source.assets, [{ ...file, description: "" }])
  assert.deepEqual(source.scenes[1].blocks, [{
    ...cue, meta: { translations: { fr: cue.meta.translations.fr } },
  }])
  assert.doesNotMatch(JSON.stringify(source), /Private|Guide/)
  assert.equal(timingSource(project, [start], "").scenes[0].blocks[0].meta, undefined)
  assert.equal(timingSource(project, [start], "es").scenes[0].blocks[0].meta, undefined)
  assert.deepEqual(timingSource(project, order, "FR").scenes[1].blocks[0].meta, {
    translations: { FR: cue.meta.translations.fr },
  })
  assert.equal(timingSource(project, order, "fr-CA").scenes[1].blocks[0].meta, undefined)
  const dub = timingSource(project, [start], "FR", "dubs")
  assert.deepEqual(dub.assets, [{ ...file, id: "dub", description: "" }])
  assert.deepEqual(dub.scenes[0].blocks[0].meta, {
    translations: { FR: cue.meta.translations.fr }, voiceTracks: { fr: cue.meta.voiceTracks.fr },
  })
  assert.doesNotMatch(JSON.stringify(dub), /Private|Guide|linked|unrelated|offsetMs|どうぞ/)
  assert.deepEqual(timingSource(project, [start], "ja", "dubs").assets, [])
  const silent = timingSource(project, [end], "")
  assert.deepEqual(silent.characters, [])
  assert.deepEqual(silent.assets, [])
  assert.deepEqual(project, before)
})
