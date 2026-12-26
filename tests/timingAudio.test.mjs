import test from "node:test"
import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import { dubPlan, hasCueAudio, retime } from "../src/timing.ts"
import { cueAudio, remainingAudio, soundtrack, waveform } from "../src/timingSound.ts"

const clip = (hash, startMs, endMs, offset = 0) => ({ hash, startMs, endMs, offset })
function player(clips, load = async (hash) => "blob:" + hash) {
  const elements = [],
    reads = [],
    alerts = []
  const transport = soundtrack(
    clips,
    (hash) => {
      reads.push(hash)
      return load(hash)
    },
    () => alerts.push(true),
    () => {
      const audio = {
        readyState: 0,
        paused: true,
        duration: 20,
        playbackRate: 1,
        currentTime: 0,
        src: "",
        starts: 0,
        ready() {
          this.readyState = 1
          this.onloadedmetadata?.()
        },
        play() {
          this.paused = false
          this.starts++
          return Promise.resolve()
        },
        pause() {
          this.paused = true
        },
        removeAttribute(key) {
          assert.equal(key, "src")
          this.src = ""
        },
        load() {
          this.readyState = 0
        },
      }
      elements.push(audio)
      return audio
    },
  )
  return { elements, reads, alerts, ...transport }
}

test("the plan uses only attached audio, keeps offsets and skips a stale block alignment", () => {
  const blocks = [
    { id: "new", timing: { audioId: "voice" } },
    { id: "plain" },
    { id: "portrait", timing: { audioId: "art" } },
    { id: "missing", timing: { audioId: "gone" } },
    { id: "sound", timing: { audioId: "voice", offsetMs: 312 } },
  ]
  const clips = cueAudio(
    [
      { id: "art", mime: "image/jpeg", hash: "x" },
      { id: "voice", mime: "audio/ogg", hash: "y" },
    ],
    blocks,
    ["old", "plain", "portrait", "missing", "sound"].map((lineId) => ({ lineId })),
  )
  assert.deepEqual(
    clips.map((c) => [c.lineId, c.hash, c.offset]),
    [
      ["portrait", "", 0],
      ["missing", "", 0],
      ["sound", "y", 312],
    ],
  )
})

test("dubbed dialogue keeps overlaps and cue boundaries, including after a trim", () => {
  const assets = [{ id: "original", mime: "audio/wav", hash: "source" }]
  const timing = { audioId: "original", offsetMs: 370 }
  const blocks = [
    { id: "line", kind: "dialogue", timing },
    { id: "dubOnly", kind: "dialogue", timing: { gapMs: -500 } },
    { id: "constructor", kind: "dialogue", timing },
    { id: "door", kind: "action", timing },
  ]
  const cues = blocks.map(({ id }, i) => {
    const startMs = 1000 * i - (i ? 500 : 0)
    return { lineId: id, startMs, endMs: startMs + 1000, clamped: false, estimated: false }
  })
  const original = { cues, durationMs: 3500 }
  const plan = dubPlan(original, blocks, new Map([["line", "a"], ["dubOnly", "b"], ["door", "ignored"]]))
  assert.deepEqual(plan.cues.map((cue, i) => hasCueAudio(cue, blocks[i])), [true, true, false, true])
  const mix = (p) => cueAudio(assets, blocks, p.cues).map(({ hash, offset, startMs, endMs }) =>
    [hash, offset, startMs, endMs])
  assert.deepEqual(mix(plan), [["a", 0, 0, 1000], ["b", 0, 500, 1500], ["source", 370, 2500, 3500]])
  assert.deepEqual(mix(retime(plan, { blocks }, "line", { durationMs: 800 })),
    [["a", 0, 0, 800], ["b", 0, 300, 1300], ["source", 370, 2300, 3300]])
  assert.deepEqual(mix(dubPlan(original, blocks, new Map())), [["source", 370, 2500, 3500]])
  assert.deepEqual(mix(original), [["source", 370, 0, 1000], ["source", 370, 1500, 2500], ["source", 370, 2500, 3500]])
})

test("fit uses only playable duration within the engine's exact range", () => {
  assert.equal(remainingAudio(1600.8, 201), 1400)
  assert.equal(remainingAudio(150, 50), 100)
  assert.equal(remainingAudio(150, 51), undefined)
  assert.equal(remainingAudio(100, 300), undefined)
  assert.equal(remainingAudio(3610000, 10000), 3600000)
  assert.equal(remainingAudio(3610001, 10000), undefined)
  assert.equal(remainingAudio(Infinity, 0), undefined)
})

test("waveform takes absolute peaks across channels, including the last sample", () => {
  assert.deepEqual(
    [...waveform([new Float32Array([0, -0.25, 0, 0, 0.5]), new Float32Array([0.125, 0, -0.5, 0, -1.2])], 2)],
    [0.25, 1],
  )
  assert.deepEqual([...waveform([new Float32Array([0, 0.125])])], [0, 0.125])
  assert.equal(waveform([]).length, 0)
})

test("overlapping lines share a load, seek independently, release on end and restart after rewind", async (t) => {
  const revoke = t.mock.method(URL, "revokeObjectURL", () => {})
  const mix = player([clip("same", 0, 2000, 300), clip("same", 500, 1000, 1300)])
  assert.equal(mix.reads.length, 0)
  mix.seek(100)
  await setImmediate()
  assert.deepEqual(mix.reads, ["same"])
  const [a, b] = mix.elements
  a.ready()
  b.ready()
  await setImmediate()
  assert.equal(a.currentTime, 0.4)
  assert(!a.paused)
  assert(b.paused)
  mix.seek(550, 1.5)
  await setImmediate()
  assert.deepEqual([a.currentTime, b.currentTime], [0.85, 1.35])
  assert.deepEqual([a.playbackRate, b.playbackRate], [1.5, 1.5])
  assert(!a.paused && !b.paused)
  mix.seek(488)
  assert.equal(a.currentTime, 0.788)
  assert(b.paused)
  mix.seek(500)
  assert.equal(b.starts, 2)
  mix.seek(1000)
  assert.equal(b.src, "")
  assert.equal(a.src, "blob:same")
  assert.equal(revoke.mock.callCount(), 0)
  mix.seek(2000)
  assert(a.paused)
  assert.equal(revoke.mock.callCount(), 1)
  assert.equal(mix.alerts.length, 0)
})

test("late metadata uses the current position. Clip endings go silent until the next seek", async () => {
  const mix = player([clip("late", 0, 9000, 500)])
  mix.seek(100)
  await setImmediate()
  mix.seek(800)
  const [a] = mix.elements
  a.duration = 2
  a.ready()
  await setImmediate()
  assert.equal(a.currentTime, 1.3)
  mix.seek(1550)
  assert(a.paused)
  mix.seek(1620)
  assert.equal(a.starts, 1)
  mix.seek(0)
  assert.equal(a.starts, 2)
  assert.equal(a.currentTime, 0.5)
  mix.stop()
  assert(a.paused)
  assert.equal(a.onloadedmetadata, null)
  assert.equal(mix.alerts.length, 0)
})

test("stale file requests cannot resurrect playback or leak an object URL", async (t) => {
  const revoke = t.mock.method(URL, "revokeObjectURL", () => {})
  const pending = []
  const mix = player(
    Array.from({ length: 30 }, (_, i) => clip(String(i), i * 2000, i * 2000 + 300)),
    (hash) => new Promise((resolve) => pending.push(() => resolve("blob:" + hash))),
  )
  for (let i = 0; i < 30; i++) mix.seek(i * 2000)
  assert.equal(pending.length, 4)
  mix.stop()
  pending.forEach((f) => f())
  await setImmediate()
  assert.equal(mix.elements.length, 0)
  assert.equal(revoke.mock.callCount(), 4)
  assert.equal(mix.alerts.length, 0)
})

test("missing clips, decode failures, bad offsets and play rejection are reported only on active cues", async () => {
  const warning = player([clip("bad", 500, 800)], async () => {
    throw new Error()
  })
  warning.seek(0)
  await setImmediate()
  assert.equal(warning.alerts.length, 0)
  warning.seek(500)
  warning.seek(510)
  assert.equal(warning.alerts.length, 1)
  const missing = player([clip("", 0, 90)])
  missing.seek(0)
  assert.equal(missing.alerts.length, 1)
  assert.equal(missing.reads.length, 0)
  for (const failure of ["decode", "offset", "play"]) {
    const mix = player([clip("file", 0, 2000, failure === "offset" ? 21000 : 0)])
    mix.seek(50)
    await setImmediate()
    const [a] = mix.elements
    if (failure === "play") a.play = () => Promise.reject(new Error())
    if (failure === "decode") a.onerror()
    else a.ready()
    await setImmediate()
    assert.equal(mix.alerts.length, 1)
    mix.stop()
  }
})

test("a dense overlap is bounded, skips distant clips and starts no more than sixteen voices", async () => {
  const mix = player([
    ...Array.from({ length: 120 }, (_, i) => clip(String(i), 0, 100)),
    clip("distant", 3000, 3500),
  ])
  mix.seek(10)
  await setImmediate()
  assert.equal(mix.elements.length, 16)
  assert.equal(mix.alerts.length, 1)
  assert(!mix.reads.includes("distant"))
  mix.stop()
  assert(mix.elements.every((a) => a.src === ""))
})
