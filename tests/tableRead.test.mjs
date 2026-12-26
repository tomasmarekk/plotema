import test from "node:test"
import assert from "node:assert/strict"
import { readIndex, localVoices, speechParts, voiceId } from "../src/tableRead.ts"
import { collectPathRehearsal, collectRehearsal, checkPerformance } from "../src/scriptRehearsal.ts"
import { speakLocal, playTake } from "../src/tableSound.ts"

test("navigate by original visit, paragraph or role through a long repeating route", () => {
  const a = {
    blocks: [
      { kind: "action" },
      { kind: "dialogue", speaker: "a" },
      { kind: "dialogue", speaker: "b", timing: { audioId: "clip" } },
      { kind: "dialogue", speaker: "a" },
    ],
  }
  const b = { blocks: [{ kind: "action" }] }
  const plan = {
    visits: [
      { index: 0, page: 0, first: 0 },
      { index: 2, page: 1, first: 4 },
      { index: 3, page: 0, first: 5 },
    ],
    pages: [{ cues: [null, 1, 2, 3].map((block) => ({ block })) }, { cues: [{ block: 0 }] }],
    total: 9,
  }
  const index = readIndex(plan, [a, {}, b, a])
  assert.equal(index.at(0).block, undefined)
  assert.equal(index.at(6).block, a.blocks[1])
  assert.equal(index.at(8).index, 3)
  assert.equal(index.at(9), undefined)
  assert.equal(index.at(-1), undefined)
  assert.equal(index.position({ index: 1, block: 0 }), 4)
  assert.equal(index.position({ index: 0, block: 0 }), 1)
  assert.equal(index.position({ index: 3, block: -1 }), 5)
  assert.equal(index.position({ index: 3, block: 3 }), 8)
  assert.equal(index.roleCue("a", 1, 1), 3)
  assert.equal(index.roleCue("a", 6, -1), 3)
  assert.equal(index.roleCue("a", 8, 1), undefined)
  assert.equal(index.roleCue("a", 1, -1), undefined)
  assert.equal(index.roleCue("b", 4, 1), 7)
  assert.equal(index.roleCue("absent", 4, 1), undefined)
  assert.equal(index.lines.get("a"), 4)
  assert.equal(index.clips, 2)
  const size = 10000,
    repeats = new Array(size).fill(a)
  const long = readIndex(
    {
      pages: plan.pages,
      visits: repeats.map((_, i) => ({ index: i, first: i * 4, page: 0 })),
      total: size * 4,
    },
    repeats,
  )
  assert.equal(long.at(39999).index, 9999)
  assert.equal(long.roleCue("b", 39999, -1), 39998)
  assert.equal(long.lines.get("a"), 20000)
})

test("translated rehearsals count only dubs on repeated visits and ignore source trims", () => {
  const scene = { id: "s", blocks: [0, 1].map(() => ({
    kind: "dialogue", speaker: "a", timing: { audioId: "source", offsetMs: 1200 },
  })) }
  const plan = {
    total: 4, visits: [{ index: 0, page: 0, first: 0 }, { index: 1, page: 0, first: 2 }],
    pages: [{ cues: [{ block: 0, ms: 310, dubAudioId: "dub" }, { block: 1, ms: 320, missing: true }] }],
  }
  const order = [scene, scene]
  const source = readIndex(plan, order)
  assert.equal(source.clips, 4)
  assert.deepEqual(source.at(0).clip, { audioId: "source", offsetMs: 1200, ms: 310 })
  const translated = readIndex(plan, order, true)
  assert.equal(translated.clips, 2)
  assert.deepEqual(translated.at(2).clip, { audioId: "dub", offsetMs: 0, ms: undefined })
  assert.equal(translated.at(3).clip, undefined)
  const marks = [{ block: 0, recorded: true, dubbed: true, role: "a" }, { block: 1, recorded: true, role: "a" }]
  const paged = readIndex({ ...plan, characters: [], pages: [{ cues: marks }] }, [{ id: "s", blocks: [] }], true)
  assert.equal(paged.clips, 2)
  const cues = plan.pages[0].cues.map((cue) => ({ ...cue, line: { kind: "dialogue", speaker: "a" } }))
  const detail = { id: "p", revision: 3, sceneId: "s", cues, assets: [{ id: "dub" }] }
  const check = (d, expected = marks, translated = true) => checkPerformance(d, "p", 3, "s", expected, translated)
  assert.deepEqual(paged.at(0, check(detail)).clip, translated.at(0).clip)
  assert.equal(paged.at(1, check(detail)).clip, undefined)
  const unmarked = marks.map(({ block, role }) => ({ block, role }))
  for (const patch of [{ dubAudioId: undefined }, { dubAudioId: "other" }, { missing: true }])
    assert.throws(() => check({ ...detail, cues: [{ ...cues[0], ...patch }, cues[1]] }), { code: "conflict" })
  assert.throws(() => check(detail, unmarked), { code: "conflict" })
  assert.throws(() => check(detail, unmarked, false), { code: "conflict" })
  assert.throws(() => check({ ...detail, assets: [] }), { code: "conflict" })
})

test("an untrimmed take ends with the audio and cancellation discards late events", async (t) => {
  const released = []
  t.mock.method(URL, "revokeObjectURL", (s) => released.push(s))
  const results = []
  const clip = { duration: 4, play: async () => {}, pause() {}, removeAttribute() {}, load() {} }
  for (const name of ["first", "second"]) {
    const stop = playTake(async () => name, 0, undefined, 1.25, (fail) => results.push(fail), () => clip)
    await Promise.resolve()
    clip.onloadedmetadata()
    assert.equal(clip.currentTime, 0)
    assert.equal(clip.playbackRate, 1.25)
    clip.onplaying()
    const end = clip.onended
    clip.currentTime = 3.9
    clip.ontimeupdate?.()
    await new Promise((resolve) => setTimeout(resolve, 12))
    assert.deepEqual(results, [])
    if (name === "first") stop()
    end()
    end()
  }
  assert.deepEqual(results, [false])
  assert.deepEqual(released, ["first", "second"])
})

test("long multilingual utterances are short literal segments without broken code points", () => {
  const parts = [...speechParts("Hello <speak> " + "字🌌".repeat(220) + " End.")]
  assert.ok(parts.length > 3)
  assert.ok(parts.every((s) => s.length <= 190 && s.isWellFormed()))
  assert.equal(parts.join("").replaceAll(" ", ""), "Hellospeak" + "字🌌".repeat(220) + "End.")
})

test("speech rechecks local service for every chunk and ignores cancelled callbacks", async (t) => {
  const local = { voiceURI: "A", lang: "en", name: "One", localService: true }
  const cloud = { ...local, voiceURI: "B", localService: false }
  const voices = [cloud, local, { name: "unknown" }]
  let stopped = 0
  const said = []
  const synth = { getVoices: () => voices, speak: (x) => said.push(x), cancel: () => stopped++ }
  assert.deepEqual([...localVoices(synth).values()], [local])
  const before = globalThis.SpeechSynthesisUtterance
  t.after(() => {
    globalThis.SpeechSynthesisUtterance = before
  })
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text
    }
  }
  const results = []
  const say = (voice) => speakLocal(synth, voiceId(voice), "A".repeat(430), 1.25, (err) => results.push(err))
  say(cloud)
  assert.deepEqual(results, [true])
  const stop = say(local)
  assert.equal(said[0].voice, local)
  assert.equal(said[0].rate, 1.25)
  const stale = said[0].onend
  stop()
  stale()
  assert.equal(stopped, 1)
  say(local)
  voices.splice(1, 1)
  said[1].onend()
  await new Promise((resolve) => setTimeout(resolve, 12))
  assert.equal(said.length, 2)
  assert.deepEqual(results, [true, true])
})

test("a late take is discarded and playback respects offset, rate and end boundary", async (t) => {
  const released = []
  t.mock.method(URL, "revokeObjectURL", (s) => released.push(s))
  const results = []
  const clip = { duration: 4, play: async () => {}, pause() {}, removeAttribute() {}, load() {} }
  const play = (name, offset = 600) =>
    playTake(
      async () => name,
      offset,
      320,
      0.8,
      (fail) => results.push(fail),
      () => clip,
    )
  play("stale")()
  await Promise.resolve()
  assert.deepEqual(released, ["stale"])
  play("outside", 4200)
  await Promise.resolve()
  clip.onloadedmetadata()
  assert.deepEqual(results, [true])
  play("active")
  await Promise.resolve()
  clip.onloadedmetadata()
  assert.equal(clip.currentTime, 0.6)
  assert.equal(clip.playbackRate, 0.8)
  clip.onplaying()
  clip.currentTime = 0.921
  clip.ontimeupdate()
  assert.deepEqual(results, [true, false])
  assert.deepEqual(released, ["stale", "outside", "active"])
})

test("paged cues anchor by range, speaker and block while scene text stays on demand", async () => {
  const order = ["one", "omitted", "three"].map((id) => ({ id, omitted: id === "omitted", blocks: [] }))
  const options = { id: "p", revision: 3, characters: [], assets: [] }
  const pages = [{
    ...options, offset: 510, next: 512, languages: ["pt-BR"],
    rows: [{ sceneId: "one", position: 510, cues: [{ block: 1, role: "a", recorded: true }], ms: 310, missing: 0 }],
  }, {
    ...options, offset: 512, next: 513, languages: ["PT-br", "fr"],
    rows: [{ sceneId: "three", position: 512, cues: [{ block: null }, { block: 8, role: "a" }], ms: 920, missing: 1 }],
  }]
  const run = (read) => collectRehearsal("p", 3, 510, order, read)
  const plan = await run((offset) => pages.find((p) => p.offset === offset))
  assert.equal(plan.durationMs, 1230)
  assert.equal(plan.total, 3)
  assert.equal(plan.missing, 1)
  assert.deepEqual(plan.languages, ["fr", "pt-BR"])
  const index = readIndex(plan, order)
  assert.equal(index.roleCue("a", 0, 1), 2)
  assert.equal(index.lines.get("a"), 2)
  assert.equal(index.clips, 1)
  assert.equal(index.position({ index: 1, block: 0 }), 1)
  assert.equal(index.position({ index: 2, block: 8 }), 2)
  assert.equal(index.at(0), undefined)
  const detail = {
    ...options, sceneId: "one", assets: [{ id: "take" }],
    cues: [{ block: 1, text: "Ready.", line: { id: "start", speaker: "a", kind: "dialogue", timing: { audioId: "take" } } }],
  }
  const check = (d, translated = false) => checkPerformance(d, "p", 3, "one", plan.pages[0].cues, translated)
  const at = index.at(0, check(detail))
  assert.equal(at.block.id, "start")
  assert.equal(at.block.text, "Ready.")
  assert.equal(index.at(2, detail), undefined)
  for (const patch of [{ sceneId: "other" }, { revision: 2 }, { assets: [] }, { cues: [] }])
    assert.throws(() => check({ ...detail, ...patch }), { code: "conflict" })
  assert.throws(() => check(detail, true), { code: "conflict" })
  for (const patch of [{ revision: 4 }, { next: 510 }, { next: 514 }, { offset: 0 }, { rows: pages[1].rows }])
    await assert.rejects(run(() => ({ ...pages[0], ...patch })), { code: "conflict" })
})

test("paged path rehearsal indexes distinct scenes once and keeps every visit, even after short pages", async () => {
  const sources = Array.from({ length: 131 }, (_, i) => ({ position: 519 - i, sceneId: "s" + i }))
  const path = [...sources, ...Array(9000).fill(sources[0]), sources[130]]
  const order = path.map(({ sceneId }) => ({ id: sceneId, blocks: [] }))
  const batches = []
  const read = async (offset, batch) => {
    batches.push([offset, batch.length])
    assert.deepEqual(batch, sources.slice(offset, offset + 128))
    const next = Math.min(offset + 95, sources.length)
    const rows = batch.slice(0, next - offset).flatMap(({ sceneId }, i) => sceneId === "s2" ? [] : [{
      position: offset + i, sceneId, cues: [{ block: 1, role: "a" }], ms: 73, missing: 1,
    }])
    return { id: "p", revision: 3, offset, next, rows, assets: [], characters: [], languages: [] }
  }
  const plan = await collectPathRehearsal("p", 3, order, path, read)
  assert.deepEqual(batches, [[0, 128], [95, 36]])
  assert.equal(plan.pages.length, 130)
  assert.equal(plan.total, path.length - 1)
  assert.equal(plan.durationMs, plan.total * 73)
  assert.equal(plan.missing, plan.total)
  assert.equal(plan.visits.at(-2).page, 0)
  assert.equal(plan.visits.at(-1).page, 129)
  const index = readIndex(plan, order)
  assert.equal(index.mark(2).index, 3)
  assert.equal(index.mark(plan.total - 1).index, path.length - 1)
  assert.equal(index.lines.get("a"), plan.total)
  for (const wrong of [[], [sources[1]], [sources[0], { ...sources[0], position: 24 }]]) {
    await assert.rejects(collectPathRehearsal("p", 3, [order[0], order[0]].slice(0, wrong.length), wrong, read),
      { code: "conflict" })
  }
})
