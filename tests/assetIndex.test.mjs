import test from "node:test"
import assert from "node:assert/strict"
import { validDocument } from "../src/assetType.ts"
import { example } from "../src/example.ts"
import { assetIndex, unlinked, refKey, filterAssets, compatible, usageOffset } from "../src/assetIndex.ts"

function fixture() {
  const project = example()
  const image = {
    name: "Study",
    id: "image",
    hash: "blue",
    mime: "image/png",
    description: "Wardrobe fitting",
  }
  const audio = { name: "Audition", id: "audition", hash: "red", mime: "audio/wav", description: "" }
  const unused = { ...image, id: "second", name: "Unused photo" }
  project.assets = [image, audio, unused]
  const [c] = project.characters
  c.profile = { portrait: image.id, assetIds: [image.id, audio.id] }
  const entry = project.world.entries[0]
  entry.cover = image.id
  entry.assetIds = [image.id]
  const [first, second] = project.scenes
  for (const scene of [first, second]) {
    scene.shots = [{ id: "angle", title: "Close-up", panels: [{ id: "same", imageId: image.id }] }]
  }
  const tracks = ["track1", "track2"].map((id) => ({
    id,
    title: "Continuity",
    entryId: entry.id,
    states: [{ id: "same", label: "Opened", assetId: image.id }],
  }))
  project.worldTracks = tracks
  for (const [i, block] of first.blocks.slice(0, 2).entries()) {
    block.timing = { offsetMs: i * 1000, audioId: audio.id }
  }
  first.blocks[0].text = "Very long line. ".repeat(40) + "Late marker."
  return project
}
test("the asset index counts each record once and keeps local panel and state identities distinct", () => {
  const p = fixture(),
    index = assetIndex(p)
  const images = index.uses.get("image")
  assert.equal(images.length, 6)
  assert.deepEqual(
    images.filter((r) => r.primary).map((r) => r.primary),
    ["cmPortrait", "arCover"],
  )
  const ids = images.map((r) => refKey(r.ref))
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual(
    images.filter((r) => r.ref.kind === "state").map((r) => r.ref.owner),
    ["track1", "track2"],
  )
  assert.deepEqual(
    images.filter((r) => r.ref.kind === "panel").map((r) => r.ref.owner),
    p.scenes.slice(0, 2).map((s) => s.id),
  )
  assert.deepEqual(
    index.uses
      .get("audition")
      .filter((r) => r.ref.kind === "cue")
      .map((r) => r.offset),
    [0, 1000],
  )
  const available = unlinked(index, "image")
  assert.equal(available.length, index.records.length - 2)
  assert.ok(available.some((r) => r.ref.kind === "scene" && r.ref.id === p.scenes[0].id))
})
test("one file on the same line in three languages has three independent uses", () => {
  const p = fixture()
  const b = p.scenes[0].blocks[1]
  b.meta = { voiceTracks: { cs: { audioId: "audition" }, "pt-br": { audioId: "audition" } } }
  const uses = assetIndex(p).uses.get("audition").filter((use) => use.ref.id === b.id)
  assert.equal(new Set(uses.map((use) => refKey(use.ref))).size, 3)
  assert.deepEqual(uses.map((use) => [use.ref.locale, use.offset]), [["cs", 0], ["pt-br", 0], [undefined, 1000]])
  assert.match(uses[1].label, /pt-br/)
})

test("asset filtering combines type, usage and linked text and distinguishes unused records sharing a hash", () => {
  const p = fixture(),
    index = assetIndex(p)
  const matches = (filter, q = "") => filterAssets(p.assets, index, filter, q).map((a) => a.id)
  assert.deepEqual(matches("unused"), ["second"])
  assert.deepEqual(matches("panel", "CLOSE-UP"), ["image"])
  assert.deepEqual(matches("scene", "Close-up"), [])
  assert.deepEqual(matches("audio", "late marker"), ["audition"])
  assert.deepEqual(matches("character", "MARA"), ["image", "audition"])
  assert.deepEqual(matches("image", "fitting"), ["image", "second"])
  assert.deepEqual(matches("entry", "  " + p.world.entries[0].name), ["image"])
  const [a, b, c] = p.assets
  assert.equal(compatible(a, a), false)
  assert.equal(compatible(a, b), false)
  assert.equal(compatible(a, c), true)
})

test("media use pages stay in range when a filter shrinks between visits", () => {
  assert.equal(usageOffset(80, 97, 40), 80)
  assert.equal(usageOffset(80, 81, 40), 80)
  assert.equal(usageOffset(80, 80, 40), 40)
  assert.equal(usageOffset(80, 1, 40), 0)
  assert.equal(usageOffset(80, 0, 40), 0)
  assert.equal(usageOffset(80, 97, 30), 60)
})

test("documents filter together and never appear as compatible voice or image replacements", () => {
  const voice = { id: "voice", mime: "audio/ogg" }
  const image = { id: "portrait", mime: "image/png" }
  const pdf = { id: "profile", mime: "application/pdf" }
  const text = { id: "notes", mime: "text/plain" }
  const matches = (kind) => filterAssets([image, text, voice, pdf], undefined, kind, "")
  assert.deepEqual(matches("audio"), [voice])
  assert.deepEqual(matches("image"), [image])
  assert.deepEqual(matches("document"), [text, pdf])
  assert.equal(compatible(text, pdf), true)
  assert.equal(compatible(text, text), false)
  assert.equal(compatible(voice, text), false)
  assert.equal(compatible(pdf, image), false)
})

test("document checks include malformed endings, embedded controls and late UTF-8 errors", () => {
  const encode = (s) => new TextEncoder().encode(s)
  const text = (s) => validDocument("text/plain", encode(s))
  assert.ok(text("\uFEFFDialogue\t東京\r\nصوت"))
  for (const bad of ["", "a\0b", "a\u000Bb", "\uFEFF%PDF-1.6\n%%EOF"]) assert.equal(text(bad), false)
  const bytes = encode("a".repeat(4096))
  bytes[4094] = 255
  assert.equal(validDocument("text/plain", bytes), false)
  const pdf = (s) => validDocument("application/pdf", encode(s))
  for (const ending of ["", "\r\n", "\n"]) assert.ok(pdf("%PDF-1.7\n%%EOF" + ending))
  for (const bad of ["%PDF-1.4", "bad\n%%EOF", "%PDF-2.0\n%%EOF\nunrelated", "%PDF-\n%%EOF"])
    assert.equal(pdf(bad), false)
})
