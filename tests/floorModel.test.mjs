import assert from "node:assert/strict"
import test from "node:test"
import { asCopy, makeBlock, makeProject, makeScene, removeScene, splitScene } from "../src/model.ts"
import { detachPlanAsset, removeLocation, setSceneFloor, setSceneLocation } from "../src/floorModel.ts"
import { blankEntry, removeEntry, withoutTarget } from "../src/worldModel.ts"
import { liveReference } from "../src/referenceModel.ts"
import { mergeContext } from "../src/mergeContext.ts"
import { resultChanges } from "../src/mergeModel.ts"
import { projectChanges } from "../src/projectChanges.ts"
import { fieldLabel } from "../src/findModel.ts"
import { impactKeys } from "../src/castMergeModel.ts"
import { localEdit, workspaceChange } from "../src/workspaceChange.ts"

const t = (key) => key
const point = { x: 0.25, y: 0.5 }
const mark = (id, label, link) => ({
  id,
  locationId: "pier",
  floorId: "deck",
  kind: "spot",
  points: [point],
  label,
  notes: "",
  color: "#21bbaf",
  link,
})

function story() {
  const project = makeProject("Last sailing", "Take the ferry")
  project.scenes = [
    {
      ...project.scenes[0],
      id: "board",
      locationId: "pier",
      floorId: "deck",
      pin: point,
      blocks: [makeBlock("action", "The gate opens."), makeBlock("action", "A bell rings.")],
    },
    { ...makeScene("The ticket booth"), id: "booth", locationId: "pier", pin: point },
    { ...makeScene("Empty station"), id: "station", locationId: "port", pin: point },
  ]
  project.characters = [{ id: "station", name: "Porter", description: "", color: "#ffeeaa" }]
  project.locations = [
    { id: "pier", name: "Quay", description: "", mapId: "chart", assetIds: ["chart", "photo"] },
    { id: "port", name: "Station", description: "" },
  ]
  project.floors = [
    { id: "deck", name: "Upper deck", locationId: "pier", assetId: "upper" },
    { id: "engine", name: "Engine room", locationId: "pier", assetId: "chart" },
    { id: "concourse", name: "Concourse", locationId: "port", assetId: "chart" },
  ]
  project.assets = ["chart", "upper", "photo"].map((id) => ({ id, name: id + ".png", mime: "image/png" }))
  project.mapMarks = [
    mark("station", "Boarding gate", { kind: "scene", target: "station" }),
    mark("porter", "Ticket inspection", { kind: "character", target: "station" }),
    mark("clock", "Platform clock", { kind: "entry", target: "station" }),
    { ...mark("entrance", "Toward station", { kind: "location", target: "port" }), floorId: undefined },
    {
      ...mark("exit", "Toward ferry", { kind: "location", target: "pier" }),
      locationId: "port",
      floorId: "concourse",
    },
  ]
  project.world = {
    templates: [{ id: "props", name: "Props", color: "#ffaacc", fields: [] }],
    entries: [blankEntry("station", "props", "Clock")],
  }
  return project
}

test("unchanged selections keep pins, actual floor and location changes clear only the old placement", () => {
  const p = story()
  const [first, main] = p.scenes
  assert.strictEqual(setSceneLocation(first, "pier"), first)
  assert.strictEqual(setSceneFloor(first, "deck"), first)
  assert.strictEqual(setSceneFloor(main, ""), main)
  assert.deepEqual(setSceneFloor(first, "engine"), { ...first, floorId: "engine", pin: undefined })
  assert.deepEqual(setSceneFloor(first), { ...first, floorId: undefined, pin: undefined })
  assert.deepEqual(setSceneLocation(first, "port"), {
    ...first,
    locationId: "port",
    floorId: undefined,
    pin: undefined,
  })
  const detached = setSceneLocation(first)
  assert.strictEqual(setSceneFloor(detached, "deck"), detached)
  assert.equal(detached.locationId, undefined)
  assert.equal(detached.floorId, undefined)
  assert.equal(detached.pin, undefined)
  assert.equal(first.pin, point)
})

test("project copies keep local identities, splitting inherits a floor without duplicating a scene pin", () => {
  const p = story()
  const copy = asCopy(p, "Another voyage")
  assert.notEqual(copy.id, p.id)
  assert.deepEqual(copy.floors, p.floors)
  assert.deepEqual(copy.mapMarks, p.mapMarks)
  const split = splitScene(copy, "board", copy.scenes[0].blocks[0].id, "The bell")
  assert.equal(split.scenes[0].pin, point)
  assert.equal(split.scenes[1].floorId, "deck")
  assert.equal(split.scenes[1].locationId, "pier")
  assert.equal(split.scenes[1].pin, undefined)
  assert.equal(split.mapMarks, p.mapMarks)
  assert.equal(p.scenes.length, 3)
})

test("image removal leaves grid floors and preserves their annotations and scene coordinates", () => {
  const p = story()
  assert.equal(detachPlanAsset(p, "missing"), p)
  const next = detachPlanAsset(p, "chart")
  assert.deepEqual(next.locations[0].assetIds, ["photo"])
  assert.equal(next.locations[0].mapId, undefined)
  assert.strictEqual(next.locations[1], p.locations[1])
  assert.deepEqual(
    next.floors.map((f) => f.assetId),
    ["upper", undefined, undefined],
  )
  assert.strictEqual(next.floors[0], p.floors[0])
  assert.strictEqual(next.mapMarks, p.mapMarks)
  assert.strictEqual(next.scenes, p.scenes)
  assert.equal(p.locations[0].mapId, "chart")
  assert.equal(p.floors[1].assetId, "chart")
  assert.strictEqual(detachPlanAsset(p, "upper").locations, p.locations)
})

test("deleting an owner removes its plans, retains incoming annotations and detaches other references", () => {
  const p = story()
  p.world.entries[0].links = [{ kind: "location", target: "pier", label: "Seen at" }]
  p.events = [{ id: "sail", locationId: "pier" }]
  p.objectives = [{ id: "reach", locationId: "pier", stages: [] }]
  const base = localEdit(p)
  assert.equal(removeLocation(p, "missing"), p)
  const next = workspaceChange(base, base, removeLocation(p, "pier")).project
  assert.deepEqual(next.locations, [p.locations[1]])
  assert.deepEqual(next.floors, [p.floors[2]])
  assert.deepEqual(next.mapMarks, [{ ...p.mapMarks[4], link: undefined }])
  assert.equal(next.mapMarks[0].points, p.mapMarks[4].points)
  for (const s of next.scenes.slice(0, 2)) {
    assert.equal(s.locationId, undefined)
    assert.equal(s.floorId, undefined)
    assert.equal(s.pin, undefined)
  }
  assert.equal(next.scenes[2], p.scenes[2])
  assert.deepEqual(next.world.entries[0].links, [])
  assert.equal(next.events[0].locationId, undefined)
  assert.equal(next.objectives[0].locationId, undefined)
  assert.equal(next.assets, p.assets)
  assert.equal(base.project.mapMarks.length, 5)
  assert.equal(base.project.mapMarks[4].link.target, "pier")
  assert.equal(base.project.scenes[0].pin, point)
})

test("deleting one linked destination detaches only marks of that target kind, including without a world", () => {
  const p = story()
  const changed = [
    removeScene(p, "station"),
    withoutTarget({ ...p, world: undefined }, "character", "station"),
    removeEntry(p, "station"),
  ]
  changed.forEach((next, selected) => {
    assert.equal(next.mapMarks.length, p.mapMarks.length)
    next.mapMarks.forEach((item, i) => {
      if (i === selected) assert.deepEqual(item, { ...p.mapMarks[i], link: undefined })
      else assert.strictEqual(item, p.mapMarks[i])
    })
    assert.equal(next.floors, p.floors)
  })
  assert.equal(impactKeys.mapMarks, "atMarks")
})

test("character deletion detaches world and map links together even when another kind shares the ID", () => {
  const p = story()
  p.world.entries[0].links = [
    { kind: "character", target: "station", label: "Owner" },
    { kind: "scene", target: "station", label: "Mentioned at" },
  ]
  const result = withoutTarget(p, "character", "station")
  assert.deepEqual(result.world.entries[0].links, [p.world.entries[0].links[1]])
  assert.equal(result.mapMarks[1].link, undefined)
  assert.equal(result.mapMarks[1].label, "Ticket inspection")
  assert.equal(result.mapMarks[0], p.mapMarks[0])
  assert.equal(p.world.entries[0].links.length, 2)
  assert.equal(p.mapMarks[1].link.target, "station")
})

test("a location reference includes its own floors, deduplicated images and both directions of typed links", () => {
  const p = story()
  const read = (kind, targetId) => liveReference(p, { kind, targetId }).context
  const place = read("location", "pier")
  assert.deepEqual(place.floors, p.floors.slice(0, 2))
  assert.deepEqual(
    place.assets.map((a) => a.id),
    ["chart", "photo", "upper"],
  )
  assert.deepEqual(
    place.labels.map((l) => l.kind + ":" + l.targetId),
    [
      "asset:chart",
      "asset:photo",
      "asset:upper",
      "scene:station",
      "character:station",
      "entry:station",
      "location:port",
      "scene:board",
      "scene:booth",
    ],
  )
  for (const kind of ["entry", "scene", "character"])
    assert.equal(
      read(kind, "station").labels.filter((l) => l.kind === "location" && l.targetId === "pier").length,
      1,
    )
  assert.deepEqual(
    read("asset", "chart").labels.map((l) => l.title),
    ["Quay", "Station"],
  )
  assert.deepEqual(
    read("asset", "upper").labels.map((l) => l.title),
    ["Quay"],
  )
  assert.equal(read("location", "missing").floors, undefined)
  assert.equal(fieldLabel({ field: "floorName", kind: "location", area: "locations" }, t), "atFloor")
  assert.equal(fieldLabel({ field: "markLabel", kind: "location", area: "locations" }, t), "atMark")
  assert.equal(fieldLabel({ field: "markNotes", kind: "location", area: "locations" }, t), "notes")
})

test("merge review groups coordinates with their floor and renders typed links with readable names", () => {
  const p = story()
  const next = structuredClone(p)
  next.scenes[0].floorId = "engine"
  next.scenes[0].pin = { x: 0.7, y: 0.4 }
  const gate = next.mapMarks[0]
  gate.floorId = "engine"
  gate.kind = "path"
  gate.points.push({ x: 1, y: 0.3 })
  gate.link = { kind: "character", target: "station" }
  const rows = resultChanges(p, next)
  assert.deepEqual(
    rows.map((row) => row.path),
    [
      ["scenes", "board", "$placement"],
      ["mapMarks", "station", "$placement"],
      ["mapMarks", "station", "link"],
    ],
  )
  const [scene, shape, link] = rows.map(mergeContext(p, p, next, t))
  assert.match(scene.latest, /Quay.*Engine room.*70% × 40%/)
  assert.equal(shape.title, "Boarding gate")
  assert.match(shape.subtitle, /Quay.*Upper deck/)
  assert.match(shape.latest, /Engine room.*atPath.*25% × 50% → 100% × 30%/)
  assert.match(link.local, /Empty station/)
  assert.match(link.latest, /Porter/)
  const reordered = structuredClone(p)
  reordered.mapMarks[0].points = [{ y: 0.5, x: 0.25 }]
  reordered.mapMarks[0].link = { target: "station", kind: "scene" }
  reordered.scenes[1].floorId = ""
  assert.deepEqual(resultChanges(p, reordered), [])
})

test("floor map dependency previews show their image and changed marks without mixing nearby floors", () => {
  const p = story()
  const local = structuredClone(p)
  const latest = structuredClone(p)
  local.floors[0].assetId = "photo"
  latest.mapMarks[0].points = [{ x: 0.08, y: 0.91 }]
  const describe = mergeContext(p, local, latest, t)
  const conflict = (area, id, field, base, mine, theirs) =>
    describe({
      id: "case",
      path: [area, id, field],
      kind: "dependency",
      editable: false,
      base,
      local: mine,
      latest: theirs,
    })
  const plan = conflict("floors", "deck", "$pins", p.floors[0], local.floors[0], latest.floors[0])
  assert.equal(plan.title, "Upper deck")
  assert.equal(plan.baseAsset, p.assets[1])
  assert.equal(plan.localAsset, local.assets[2])
  assert.match(plan.local, /photo.png/)
  assert.match(plan.latest, /Boarding gate.*8% × 91%/)
  assert.doesNotMatch(plan.latest, /The ticket booth|Toward station|Toward ferry/)
  const file = conflict("assets", "upper", "$file", p.assets[1], local.assets[1], latest.assets[1])
  assert.match(file.latest, /Upper deck.*Boarding gate.*8% × 91%/)
  assert.doesNotMatch(file.local, /Boarding gate/)
  const primary = conflict(
    "locations",
    "pier",
    "$pins",
    p.locations[0],
    local.locations[0],
    latest.locations[0],
  )
  assert.match(primary.latest, /The ticket booth/)
  assert.match(primary.latest, /Toward station/)
  assert.doesNotMatch(primary.latest, /Boarding gate|Take the ferry/)
  const person = conflict("characters", "station", "$references", p.characters[0], null, latest.characters[0])
  assert.match(person.latest, /Ticket inspection/)
  assert.doesNotMatch(person.latest, /Boarding gate/)
})

test("revision summaries identify changed floors and marks without exposing note text", () => {
  const p = story(),
    next = structuredClone(p)
  next.floors[0].name = "Roof"
  next.mapMarks[0].notes = "Internal camera cue"
  next.mapMarks.pop()
  const rows = projectChanges(p, next, t)
  assert.ok(rows.some((row) => row.key === "edited" && /Upper deck.*Roof/.test(row.name)))
  assert.ok(rows.some((row) => row.key === "edited" && /Boarding gate/.test(row.name)))
  assert.ok(rows.some((row) => row.key === "removed" && /Concourse.*Toward ferry/.test(row.name)))
  assert.doesNotMatch(JSON.stringify(rows), /Internal camera cue/)
})
