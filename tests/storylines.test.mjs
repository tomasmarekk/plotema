import test from "node:test"
import assert from "node:assert/strict"
import { makeBlock, makeProject, makeScene } from "../src/model.ts"
import {
  assignStorylines,
  boardWindow,
  removeStoryline,
  setBeat,
  setStoryline,
  storylineBoard,
  traceGroups,
  visibleColumns,
} from "../src/storylineBoard.ts"

const story = (id) => ({ id, title: id, summary: "", color: "#abccde", status: "draft", beats: [] })
const beat = (id, sceneId) => ({ id, sceneId, title: id, description: "", status: "review" })

function fixture() {
  const project = makeProject("Ferry", "Port")
  project.scenes.push(makeScene("Ashore"), makeScene("Last stop"))
  project.storylines = [story("boat"), story("phone")]
  const [a, b] = project.scenes
  project.storylines[0].beats = [beat("ring", b.id), beat("honk", a.id), beat("echo", a.id), beat("idea")]
  project.storylines[0].beats[0].status = "final"
  a.storylineIds = ["boat", "phone"]
  a.locationId = "fog"
  a.castIds = ["c3", "c1"]
  a.blocks = [{ ...makeBlock("dialogue", "Hold on!", "c1"), meta: { listener: "c2" } }]
  project.characters = ["Robin", "Leon", "April"].map((name, i) => ({
    id: "c" + (i + 1),
    name,
    description: "",
    color: "#acddce",
  }))
  project.locations = [{ id: "fog", name: "North bank", description: "" }]
  return project
}

test("parallel storylines merge direct membership and multiple beats without losing their order", () => {
  const p = fixture()
  const {
    tracks: [boat, phone],
    columns,
  } = storylineBoard(p)
  const [a, b] = columns
  assert.equal(boat.appearances.size, 2)
  assert.equal(phone.appearances.size, 1)
  assert.equal(boat.appearances.get(a.scene.id).direct, true)
  assert.equal(boat.appearances.get(b.scene.id).direct, false)
  assert.deepEqual(
    boat.appearances.get(a.scene.id).beats.map((x) => [x.beat.id, x.order]),
    [
      ["honk", 2],
      ["echo", 3],
    ],
  )
  assert.equal(boat.loose.beats[0].beat.id, "idea")
  assert.equal(boat.complete, 1)
  assert.deepEqual(visibleColumns(columns, "", phone), [a])
  assert.deepEqual(visibleColumns(columns, "", boat), [a, b])
})

test("scene search includes credited cast, speakers, listeners, locations and headings", () => {
  const p = fixture()
  p.scenes[1].heading = "INT. STATION"
  const { columns } = storylineBoard(p)
  assert.deepEqual(columns[0].cast, ["April", "Robin", "Leon"])
  for (const q of [" robin ", "April", "LEON", "North bank", "Port"]) {
    assert.deepEqual(visibleColumns(columns, q), [columns[0]])
  }
  assert.deepEqual(visibleColumns(columns, "station"), [columns[1]])
})

test("explicit assignments change independently of beat links and are safe for undo", () => {
  const p = fixture()
  const original = structuredClone(p)
  const next = assignStorylines(p, p.scenes[0].id, new Set(["unavailable"]))
  assert.deepEqual(next.scenes[0].storylineIds, [])
  assert.equal(storylineBoard(next).tracks[0].appearances.has(p.scenes[0].id), true)
  assert.equal(next.scenes[1], p.scenes[1])
  const linked = assignStorylines(next, p.scenes[2].id, new Set(["phone", "boat"]))
  assert.deepEqual(linked.scenes[2].storylineIds, ["boat", "phone"])
  assert.deepEqual(p, original)
})

test("reattaching, detaching or reordering beats preserves script order and manual assignments", () => {
  const p = fixture()
  const first = p.storylines[0]
  const moved = setBeat(first, { ...first.beats[0], sceneId: p.scenes[2].id }, 3)
  assert.deepEqual(
    moved.beats.map((b) => b.id),
    ["honk", "echo", "ring", "idea"],
  )
  const detached = setBeat(moved, { ...moved.beats[0], sceneId: undefined }, 4)
  const next = setStoryline(p, detached)
  const updated = storylineBoard(next).tracks[0]
  assert.equal(updated.appearances.has(p.scenes[1].id), false)
  assert.equal(updated.appearances.has(p.scenes[2].id), true)
  assert.equal(updated.appearances.get(p.scenes[0].id).direct, true)
  assert.deepEqual(
    updated.loose.beats.map((b) => b.beat.id),
    ["idea", "honk"],
  )
  assert.equal(next.scenes, p.scenes)
  assert.deepEqual(
    first.beats.map((b) => b.id),
    ["ring", "honk", "echo", "idea"],
  )
})

test("creating and deleting tracks preserves the script and cleans just their own references", () => {
  const p = fixture()
  const next = setStoryline(p, story("arrival"))
  assert.equal(next.storylines.length, 3)
  const removed = removeStoryline(next, "boat")
  assert.deepEqual(
    removed.storylines.map((s) => s.id),
    ["phone", "arrival"],
  )
  assert.deepEqual(removed.scenes[0].storylineIds, ["phone"])
  assert.equal(removed.scenes[0].blocks, p.scenes[0].blocks)
  assert.equal(removed.scenes[1], p.scenes[1])
  assert.deepEqual(p.scenes[0].storylineIds, ["boat", "phone"])
  assert.deepEqual(storylineBoard(makeProject("Book", "Page")).tracks, [])
})

test("the scene viewport stays bounded and the appearance trace covers all 1,000 scenes", () => {
  const p = fixture()
  p.scenes = Array.from({ length: 1000 }, (_, i) => ({
    ...makeScene("Scene " + i),
    id: "s" + i,
    storylineIds: i % 19 === 0 || i === 999 ? ["phone"] : [],
  }))
  p.storylines = [story("phone")]
  const { columns, tracks } = storylineBoard(p)
  const groups = traceGroups(columns, tracks[0])
  assert.equal(groups.length, 56)
  assert.equal(groups[0].start, 0)
  assert.equal(groups.at(-1).end, 1000)
  assert.equal(
    groups.reduce((sum, g) => sum + g.linked, 0),
    tracks[0].appearances.size,
  )
  for (const g of groups.filter((g) => g.linked))
    assert(tracks[0].appearances.has(columns[g.target].scene.id))
  for (const x of [0, 40000, 218000 - 900]) {
    const { start, end } = boardWindow(1000, x, 218, 900)
    assert(end - start <= 8)
    assert(start * 218 <= x && end * 218 >= x + 900)
  }
  assert.deepEqual(boardWindow(0, 0, 218, 900), { start: 0, end: 0 })
})
