import test from "node:test"
import assert from "node:assert/strict"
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
