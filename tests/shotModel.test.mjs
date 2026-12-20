import assert from "node:assert/strict"
import test from "node:test"
import { panelLimit, shotLimit } from "../src/pictureTrack.ts"
import {
  castLimit,
  cueDuration,
  savePanel,
  sameShots,
  storyboardEdit,
  shotNumber,
  shotRoom,
  shotText,
  validShot,
} from "../src/shotModel.ts"

const panel = { id: "p1", action: "She looks up.", durationMs: 1800, lineId: "beat", imageId: "art" }
const shot = {
  id: "s1",
  title: "At the door",
  framing: "Medium",
  movement: "Track right",
  setup: "Landing",
  lens: "35 mm",
  minutes: 25,
  notes: "",
  castIds: ["a"],
}
const original = {
  scenes: [
    { id: "a", blocks: [{ id: "beat", timing: { durationMs: 2050 } }] },
    { id: "b", blocks: [] },
  ],
  assets: [
    { id: "art", mime: "image/png" },
    { id: "audio", mime: "audio/mpeg" },
  ],
}
const created = savePanel(original, "a", "create", shot, panel)

test("create, append and edit preserve shot order, sibling panels and audio timings", () => {
  assert.equal(original.scenes[0].shots, undefined)
  assert.equal(created.scenes[1], original.scenes[1])
  const second = { id: "p2", durationMs: 1, action: "A silent reaction." }
  const later = { ...shot, id: "s2" }
  const withLater = savePanel(created, "a", "create", later, { ...panel, id: "p3" })
  const appended = savePanel(withLater, "a", "append", shot, second)
  const edited = savePanel(
    appended,
    "a",
    "edit",
    { ...created.scenes[0].shots[0], minutes: 12 },
    {
      ...panel,
      durationMs: 500,
    },
  )
  assert.deepEqual(edited.scenes[0].shots[0], {
    ...shot,
    minutes: 12,
    panels: [{ ...panel, durationMs: 500 }, second],
  })
  assert.equal(edited.scenes[0].shots[1], withLater.scenes[0].shots[1])
  assert.equal(edited.scenes[0].blocks, original.scenes[0].blocks)
  assert.equal(appended.scenes[0].shots[0].panels[0].durationMs, 1800)
  assert.equal(created.scenes[0].shots[0].panels.length, 1)
})

test("stale editor actions fail closed and IDs share one namespace inside each scene", () => {
  const add = { ...panel, id: "new" }
  assert.equal(savePanel(created, "a", "append", shot, panel), created)
  assert.equal(savePanel(created, "a", "append", shot, { ...panel, id: shot.id }), created)
  assert.equal(savePanel(created, "a", "create", { ...shot, id: panel.id }, add), created)
  assert.equal(savePanel(created, "a", "create", { ...shot, id: "new" }, add), created)
  assert.equal(savePanel(created, "b", "append", shot, add), created)
  assert.equal(savePanel(created, "gone", "edit", shot, panel), created)
  assert.equal(savePanel(created, "a", "edit", shot, add), created)
  assert.equal(savePanel(created, "a", "edit", { ...shot, id: "missing" }, panel), created)
  assert.deepEqual(savePanel(created, "b", "create", shot, panel).scenes[1].shots, created.scenes[0].shots)
})

test("dangling references survive edits while a known audio asset cannot become a panel picture", () => {
  const orphan = { ...panel, imageId: "missing", lineId: "moved" }
  assert.equal(validShot(original, shot, orphan), true)
  assert.equal(validShot(original, shot, { ...panel, imageId: "audio" }), false)
  assert.equal(validShot(original, shot, { ...panel, lineId: "wrong id" }), false)
  assert.equal(
    validShot(original, { ...shot, title: "", castIds: ["unknown"] }, { ...panel, imageId: "", lineId: "" }),
    true,
  )
  assert.equal(validShot(original, { ...shot, castIds: ["unknown", "unknown"] }, panel), false)
  const people = Array.from({ length: castLimit }, (_, i) => String(i))
  assert.equal(validShot(original, { ...shot, castIds: people }, panel), true)
  assert.equal(validShot(original, { ...shot, castIds: [...people, "extra"] }, panel), false)
  assert.deepEqual(savePanel(created, "a", "edit", shot, orphan).scenes[0].shots[0].panels, [orphan])
})

test("shot fields use byte limits, line breaks belong only in action and notes", () => {
  const word = "📽".repeat(64)
  assert.equal(shotText(word), true)
  assert.equal(shotText(word + "!"), false)
  const paragraph = word.repeat(15) + "\n\t\r" + "a".repeat(253)
  assert.equal(shotText(paragraph, true), true)
  assert.equal(shotText(paragraph + "a", true), false)
  assert.equal(shotText("\u0085", true), false)
  for (const key of ["title", "movement", "framing", "setup", "lens"]) {
    assert.equal(validShot(original, { ...shot, [key]: "\n" }, panel), false)
    assert.equal(validShot(original, { ...shot, [key]: word + "!" }, panel), false)
  }
  assert.equal(validShot(original, { ...shot, notes: paragraph }, { ...panel, action: paragraph }), true)
  assert.equal(validShot(original, { ...shot, notes: paragraph + "!" }, panel), false)
  assert.equal(validShot(original, shot, { ...panel, action: paragraph + "!" }), false)
})

test("screen time, cue duration and setup minutes have separate bounds", () => {
  for (const raw of ["", " ", "0x20", "2e3", "3.5", "-1"]) assert.ok(Number.isNaN(shotNumber(raw)))
  assert.equal(shotNumber("0"), 0)
  assert.equal(cueDuration({ startMs: 97, endMs: 2000 }), 1903)
  assert.equal(cueDuration({ startMs: 50, endMs: 50 }), undefined)
  assert.equal(cueDuration(), undefined)
  for (const minutes of [0, 9999])
    for (const durationMs of [1, 3600000])
      assert.equal(validShot(original, { ...shot, minutes }, { ...panel, durationMs }), true)
  for (const minutes of [-1, 0.5, 10000])
    assert.equal(validShot(original, { ...shot, minutes }, panel), false)
  for (const durationMs of [0, 0.1, NaN, 3600001])
    assert.equal(validShot(original, shot, { ...panel, durationMs }), false)
})

test("capacity prevents additions and still allows in-place edits", () => {
  const shots = Array.from({ length: shotLimit }, (_, i) => ({
    ...shot,
    id: "s" + i,
    panels: [{ ...panel, id: "p" + i }],
  }))
  assert.equal(shotRoom({ shots }, "create"), false)
  assert.equal(shotRoom({ shots }, "append"), true)
  const panels = Array.from({ length: panelLimit }, (_, i) => ({ ...panel, id: "p" + i }))
  const scene = { id: "full", shots: [{ ...shot, panels }] }
  const project = { scenes: [scene] }
  assert.equal(savePanel(project, "full", "create", { ...shot, id: "s2" }, { ...panel, id: "new" }), project)
  assert.equal(savePanel(project, "full", "append", shot, { ...panel, id: "new" }), project)
  const edited = savePanel(project, "full", "edit", shot, { ...panel, durationMs: 600 })
  assert.equal(edited.scenes[0].shots[0].panels[1].durationMs, 600)
  assert.equal(scene.shots[0].panels[1].durationMs, 1800)
})

test("paged shots send only changed cuts, keep reorders separate and recover optional references", () => {
  const first = created.scenes[0].shots[0]
  const second = { ...first, id: "s2", notes: "Private", panels: [{ ...panel, id: "p2" }] }
  const scene = { ...created.scenes[0], shots: [first, second] }
  const edit = (shots) => JSON.parse(JSON.stringify(storyboardEdit(scene, {
    scenes: [{ ...scene, shots }],
    assets: [...original.assets, { id: "new" }, { id: "removed" }],
  }, new Set(["new", "removed"])) ?? null))
  const clone = structuredClone(scene.shots)
  clone[0].panels[0] = { imageId: "art", ...clone[0].panels[0] }
  assert.ok(sameShots(scene.shots, clone))
  assert.equal(edit(clone), null)
  assert.deepEqual(edit([second, first]), { order: ["s2", "s1"], shots: [] })
  assert.deepEqual(edit([]), { order: [], shots: [] })
  const changed = { ...first, panels: [{ ...panel, imageId: "new" }] }
  assert.deepEqual(edit([changed, second]), { shots: [changed], images: [{ id: "new" }] })
  for (const patch of [{ lineId: undefined }, { action: "Look left" }, { imageId: undefined }, { durationMs: 99 }]) {
    const next = { ...first, panels: [{ ...panel, ...patch }] }
    assert.equal(sameShots([first], [next]), false)
  }
  assert.equal(sameShots([first], [{ ...first, castIds: ["b"] }]), false)
  assert.equal(sameShots([first], [{ ...first, notes: "Wait" }]), false)
})
