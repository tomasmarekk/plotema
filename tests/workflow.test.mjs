import test from "node:test"
import assert from "node:assert/strict"
import { lookup, replaceMatches, trackChanges, flagMap } from "../src/workflow.ts"
import { splitScene, addScene, makeProject, makeBlock, makeScene, makeChoice } from "../src/model.ts"

test("literal replacement, identity and downstream state change", () => {
  const p = makeProject("Test", "First")
  const b = {
    ...makeBlock("dialogue", "A.* a.*"),
    meta: {
      voice: "recorded",
      status: "final",
      translations: { de: { text: "de", status: "final" }, cs: { text: "cs", status: "draft" } },
    },
  }
  p.scenes[0].blocks = [b]
  const matches = lookup(p, "a.*", false, "$1")
  const result = trackChanges(p, replaceMatches(p, matches))
  const changed = result.scenes[0].blocks[0]
  assert.equal(changed.text, "$1 $1")
  assert.equal(changed.id, b.id)
  assert.equal(changed.meta.voice, "pickup")
  assert.equal(changed.meta.status, "review")
  assert.deepEqual(changed.meta.translations, {
    de: { text: "de", status: "review" },
    cs: { text: "cs", status: "draft" },
  })
  assert.equal(b.meta.voice, "recorded")
  assert.equal(lookup(p, "a.*", true, "x")[0].after, "A.* x")
})
test("a cue edit reopens an existing take, changing order alone doesn't", () => {
  const p = makeProject("Test", "Opening")
  const s = p.scenes[0]
  s.blocks = [
    makeBlock(),
    makeBlock("parenthetical", "quiet"),
    { ...makeBlock("dialogue", "Hello"), meta: { voice: "recorded" } },
  ]
  const move = structuredClone(p)
  move.scenes[0].blocks.shift()
  assert.equal(trackChanges(p, move).scenes[0].blocks[1].meta.voice, "recorded")
  move.scenes[0].blocks[0].text = "louder"
  assert.equal(trackChanges(p, move).scenes[0].blocks[1].meta.voice, "pickup")
})
test("a translated pickup follows just that language and preserves every previous clip", () => {
  const p = makeProject("Ferry", "Arrival")
  const [b] = p.scenes[0].blocks
  b.kind = "dialogue"
  b.timing = { audioId: "source", offsetMs: 120 }
  b.meta = {
    voice: "recorded",
    translations: { "pt-BR": { text: "Oi", status: "final" }, fr: { text: "Bonjour", status: "final" } },
    voiceTracks: { "pt-br": { voice: "recorded", audioId: "a" }, fr: { voice: "recorded", audioId: "b" } },
  }
  const check = (apply) => {
    const next = structuredClone(p)
    apply(next.scenes[0].blocks[0])
    const after = trackChanges(p, next).scenes[0].blocks[0]
    assert.deepEqual(after.timing, b.timing)
    assert.equal(after.meta.voice, "recorded")
    assert.equal(after.meta.voiceTracks["pt-br"].voice, "pickup")
    assert.deepEqual(after.meta.voiceTracks.fr, b.meta.voiceTracks.fr)
    assert.equal(b.meta.voiceTracks["pt-br"].voice, "recorded")
    return after
  }
  assert.equal(check((b) => { b.meta.translations["pt-BR"].text = "Olá" }).meta.voiceTracks["pt-br"].audioId, "a")
  check((b) => { delete b.meta.translations["pt-BR"] })
  check((b) => { b.meta.translations["pt-BR"].status = "review" })
  check((b) => { b.meta.voiceTracks["pt-br"].audioId = "other" })
  const next = structuredClone(p)
  next.scenes[0].blocks[0].meta.direction = "whisper"
  const { meta } = trackChanges(p, next).scenes[0].blocks[0]
  assert.equal(meta.voice, "pickup")
  assert.equal(meta.voiceTracks["pt-br"].voice, "pickup")
  assert.equal(meta.voiceTracks.fr.voice, "pickup")
})

test("replacing audio under the same id reopens just the affected tracks even with shared blocks", () => {
  const p = makeProject("Train", "Platform")
  p.assets = [{ id: "take", hash: "first", mime: "audio/wav" }]
  const [b] = p.scenes[0].blocks
  b.kind = "dialogue"
  b.timing = { audioId: "take" }
  b.meta = {
    voice: "recorded",
    translations: { it: { text: "Ciao", status: "final" }, fr: { text: "Salut", status: "final" } },
    voiceTracks: { it: { voice: "recorded", audioId: "take" }, fr: { voice: "recorded" } },
  }
  const replace = (patch) => trackChanges(p, { ...p, assets: [{ ...p.assets[0], ...patch }] }).scenes[0].blocks[0]
  assert.equal(replace({ name: "Rename" }), b)
  const { meta } = replace({ hash: "second" })
  assert.equal(meta.voice, "pickup")
  assert.equal(meta.voiceTracks.it.voice, "pickup")
  assert.equal(meta.voiceTracks.fr.voice, "recorded")
  assert.equal(b.meta.voiceTracks.it.voice, "recorded")
})

test("linear linking and negated flag references", () => {
  const p = addScene(makeProject("Test", "First"), makeScene("Last"), true)
  const [a, b] = p.scenes
  assert.equal(a.choices[0].target, b.id)
  b.choices = [makeChoice(a.id, "Start again", "!switch", "switch")]
  const f = flagMap(p).get("switch")
  assert.ok(f.read.has(b) && f.write.has(b))
})

test("splitting a script keeps the same dialogue, links and production references", () => {
  const p = addScene(makeProject("Test", "First"), makeScene("Ending"), true)
  const [s, end] = p.scenes
  s.section = "I"
  s.locationId = "home"
  s.pin = { x: 0.5, y: 0.6 }
  const line = { ...makeBlock("dialogue", "Hello"), meta: { voice: "recorded" } }
  s.blocks.push(line)
  s.choices[0].condition = "called"
  const split = trackChanges(p, splitScene(p, s.id, s.blocks[0].id, "The visitor"))
  const [a, b, c] = split.scenes
  assert.deepEqual(a.blocks, s.blocks.slice(0, 1))
  assert.equal(a.id, s.id)
  assert.equal(a.choices[0].target, b.id)
  assert.equal(b.choices[0].condition, "called")
  assert.equal(b.choices[0].id, s.choices[0].id)
  assert.equal(b.choices[0].target, end.id)
  assert.equal(b.section, "I")
  assert.equal(b.locationId, "home")
  assert.equal(b.pin, undefined)
  assert.deepEqual(b.blocks, [line])
  assert.equal(c, end)
  assert.equal(splitScene(p, s.id, line.id, "After"), p)
  assert.equal(splitScene(p, s.id, "unknown", "After"), p)
  assert.equal(s.blocks.length, 2)
})
