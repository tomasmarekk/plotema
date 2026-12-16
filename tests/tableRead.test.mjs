import test from "node:test"
import assert from "node:assert/strict"
import { readIndex, localVoices, speechParts, voiceId } from "../src/tableRead.ts"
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
