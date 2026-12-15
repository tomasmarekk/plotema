import test from "node:test"
import assert from "node:assert/strict"
import { resolveObjectURL } from "node:buffer"
import { attachPreview, decibels, envelope, switchPosition } from "../src/takePlayerModel.ts"

const preview = { base64: Buffer.from("RIFF preview bytes").toString("base64"), peaks: [1, 120, 245] }
const settle = () => new Promise((resolve) => setImmediate(resolve))

function player() {
  return {
    src: "",
    paused: false,
    duration: 1.25,
    released: 0,
    pause() {
      this.paused = true
    },
    removeAttribute(attr) {
      assert.equal(attr, "src")
      this.src = ""
    },
    load() {
      this.released++
    },
  }
}

test("dBFS uses amplitude rather than power and has an explicit digital silence floor", () => {
  assert.equal(decibels(0), "−∞")
  assert.equal(decibels(1), "0.0")
  assert.equal(decibels(0.5), "−6.0")
  assert.equal(decibels(Math.SQRT1_2), "−3.0")
  assert.equal(decibels(0.1), "−20.0")
  assert.equal(decibels(0.99999), "0.0")
})

test("waveforms share a fixed scale and keep time positions of silent bins", () => {
  assert.equal(envelope(), "")
  assert.equal(envelope([0, 0]), "")
  assert.equal(envelope([20]), "M0.5 235v40")
  assert.equal(envelope([20, 0, 255]), "M0.5 235v40M2.5 0v510")
  assert.equal(envelope(Array(1024).fill(20)).split("M").length - 1, 512)
})

test("A/B comparison preserves elapsed time and restarts when switching beyond a shorter take", () => {
  assert.equal(switchPosition(1.256, 1.257), 1.256)
  assert.equal(switchPosition(1.256, 1.256), 0)
  assert.equal(switchPosition(2.5, 0.1), 0)
  assert.equal(switchPosition(-1, 1), 0)
})

test("only metadata-ready WAVs can play and releasing a preview revokes its object URL exactly once", async () => {
  const audio = player()
  let wave
  const dispose = attachPreview(
    audio,
    Promise.resolve(preview),
    (peaks) => {
      wave = peaks
    },
    assert.fail,
  )
  await settle()
  const url = audio.src
  const file = resolveObjectURL(url)
  assert.equal(file.type, "audio/wav")
  assert.equal(await file.text(), "RIFF preview bytes")
  assert.equal(wave, undefined)
  audio.onloadedmetadata()
  assert.deepEqual(wave, preview.peaks)
  dispose()
  dispose()
  assert.equal(audio.paused, true)
  assert.equal(audio.released, 1)
  assert.equal(audio.src, "")
  assert.equal(audio.onerror, null)
  assert.equal(audio.onloadedmetadata, null)
  assert.equal(resolveObjectURL(url), undefined)
})

test("a stale request cannot start an old recording or overwrite the new waveform", async () => {
  const audio = player()
  const late = Promise.withResolvers()
  const results = []
  const first = attachPreview(
    audio,
    late.promise,
    () => results.push("old"),
    () => results.push("old error"),
  )
  first()
  const second = attachPreview(audio, Promise.resolve(preview), () => results.push("new"), assert.fail)
  await settle()
  const url = audio.src
  audio.onloadedmetadata()
  late.resolve(preview)
  await settle()
  assert.deepEqual(results, ["new"])
  assert.equal(audio.src, url)
  second()
})

test("network, malformed base64 and decoder failures release media and each report once", async () => {
  for (const mode of ["network", "transport", "decoder", "duration"]) {
    const audio = player()
    const errors = []
    const data =
      mode === "network"
        ? Promise.reject(new Error("not found"))
        : Promise.resolve(mode === "transport" ? { base64: "!?" } : preview)
    const dispose = attachPreview(audio, data, assert.fail, (peaks) => errors.push(peaks))
    await settle()
    const url = audio.src
    if (mode === "decoder") audio.onerror()
    if (mode === "duration") {
      audio.duration = NaN
      audio.onloadedmetadata()
    }
    assert.deepEqual(errors, [mode === "decoder" || mode === "duration" ? preview.peaks : undefined])
    assert.equal(audio.paused, true)
    assert.equal(audio.src, "")
    if (url) assert.equal(resolveObjectURL(url), undefined)
    dispose()
    assert.equal(audio.released, 1)
  }
})
