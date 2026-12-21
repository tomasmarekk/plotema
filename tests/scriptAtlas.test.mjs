import test from "node:test"
import assert from "node:assert/strict"
import { removeVariable, storeVariable, usageIndex } from "../src/stateModel.ts"
import { readWorld, variablePatch, worldPatch } from "../src/scriptAtlasModel.ts"
import { connections, movePin, withoutFloor } from "../src/atlasModel.ts"
import { removeLocation } from "../src/floorModel.ts"
import { worldTargets } from "../src/worldModel.ts"

const id = "script"
function page(offset = 0, atlas = true) {
  return {
    id,
    revision: 2,
    total: 2,
    offset,
    catalog: offset ? undefined : {
      world: { entries: [], templates: [] },
      targets: [{ kind: "variable", target: "tide", name: "Tide" }],
      updatedAt: 1,
      assets: [],
      references: {},
      protected: [],
      atlas: atlas ? {
        locations: [{ id: "hut", name: "Hut" }, { id: "dock", name: "Dock" }],
        characters: [{ id: "hero", name: "Hero" }],
        floors: [{ id: "attic", locationId: "hut", name: "Attic" }],
        mapMarks: [{ id: "exit", locationId: "hut", floorId: "attic", link: { kind: "location", target: "dock" } }],
      } : undefined,
    },
    rows: atlas ? [
      offset ? { id: "b", title: "Signal", choices: [], locationId: "dock" } :
        { id: "a", title: "Arrival", locationId: "hut", floorId: "attic", pin: { x: 0.3, y: 1 },
          choices: [{ id: "walk", target: "b", conditional: true }] },
    ] : [{ kind: "scene", name: "Scene " + offset, target: "s" + offset }],
  }
}
const read = (next = page, progress = () => {}) => readWorld(id, "Story", 2, "locations", next, progress)

test("only map requests collect scene summaries, including conditional exits and live destination names", async () => {
  const progress = []
  const { project } = await read(page, (text) => progress.push(text))
  assert.deepEqual(progress, ["1 / 2", "2 / 2"])
  assert.equal(project.scenes.length, 2)
  assert.equal(connections(project.scenes, "hut", "attic")[0].conditional, true)
  const names = worldTargets(project)
  assert.equal(names.get("scene:b").name, "Signal")
  assert.equal(names.get("location:dock").name, "Dock")
  assert.equal(names.get("character:hero").name, "Hero")
  assert.equal(names.get("variable:tide").name, "Tide")
  const small = await readWorld(id, "Story", 2, "world", (offset) => page(offset, false), () => {})
  assert.deepEqual(small.project.scenes, [])
  assert.equal(worldTargets(small.project).get("scene:s1").name, "Scene 1")
})

test("mixed revisions, modes, positions and duplicate scene identities cannot create an editable map", async () => {
  for (const bad of [{ revision: 3 }, { offset: 0 }, { total: 5 }, { id: "other" },
    { rows: [] }, { rows: page(0).rows }, { rows: page(1, false).rows }]) {
    await assert.rejects(read((offset) => offset ? { ...page(1), ...bad } : page()))
  }
  await assert.rejects(read(() => page(0, false)))
})

test("placement writes exclude display fields and send only attached new images, order and edited IDs", async () => {
  const { project } = await read()
  const draft = movePin(project, "b", "hut", "attic", { x: 1, y: 0 })
  draft.floors = [{ ...project.floors[0], assetId: "paper" }]
  draft.assets = [{ id: "paper" }, { id: "unused" }]
  const edit = worldPatch(project, draft, true)
  assert.deepEqual(edit.assets, [{ id: "paper" }])
  assert.deepEqual(edit.atlas.floorOrder, ["attic"])
  assert.deepEqual(edit.atlas.placements, [{ id: "b", locationId: "hut", floorId: "attic", pin: { x: 1, y: 0 } }])
  assert.equal(edit.atlas.marks.length, 0)
  assert.equal(JSON.stringify(edit).includes("Signal"), false)
  assert.throws(() => worldPatch(project, { ...draft, scenes: draft.scenes.toReversed() }, true))
  assert.throws(() => worldPatch(project, { ...draft, scenes: [] }, true))
})

test("removing floors and locations produces explicit detachments without removing unrelated annotations", async () => {
  const { project } = await read()
  const draft = removeLocation(withoutFloor(project, "attic"), "dock")
  const patch = JSON.parse(JSON.stringify(worldPatch(project, draft, true))).atlas
  assert.deepEqual(patch.removeFloors, ["attic"])
  assert.deepEqual(patch.removeLocations, ["dock"])
  assert.deepEqual(patch.placements, [{ id: "a", locationId: "hut" }, { id: "b" }])
  assert.deepEqual(patch.marks, [{ id: "exit", locationId: "hut" }])
  assert.deepEqual(patch.removeMarks, [])
  assert.deepEqual(project.scenes[0].pin, { x: 0.3, y: 1 })
})

test("variable pages reject mixed catalogs and keep dependencies through a sparse definition change", async () => {
  const variable = { id: "depth", name: "Depth", kind: "switch", description: "", initial: 0 }
  const logic = { mode: "all", tests: [{ variable: "depth", op: "eq", value: 1 }], effects: [] }
  const choice = { id: "launch", label: "Launch", logic }
  const variant = { id: "burst", lineIds: ["horn"], logic }
  const readState = (offset) => {
    const part = page(offset)
    if (!offset) {
      delete part.catalog.atlas
      part.catalog.targets = []
      part.catalog.state = { variables: [variable], responses: [{ id: "warning", variants: [variant] }] }
    } else part.rows[0].choices = [choice]
    return part
  }
  const readVariables = (fetch) => readWorld(id, "Story", 2, "variables", fetch, () => {})
  const { project } = await readVariables(readState)
  assert.deepEqual(
    usageIndex(project)
      .get("depth")
      .map((use) => use.choice?.id ?? use.variant.id),
    ["launch", "burst"],
  )
  const changed = storeVariable(project, { ...variable, name: "Water level", initial: 1 })
  assert.deepEqual(variablePatch(project, changed), { changed: changed.variables, removed: [], entries: [] })
  assert.equal(removeVariable(project, "depth"), project)
  assert.equal(worldTargets(changed).get("variable:depth").name, "Water level")
  await assert.rejects(readVariables(page))
  await assert.rejects(
    readVariables((offset) => (offset ? { ...readState(offset), revision: 3 } : readState(offset))),
  )
  await assert.rejects(read(readState))
})

test("variable patches can detach a backlink without replacing its source or another namespace", () => {
  const entry = {
    id: "buoy",
    name: "Red buoy",
    description: "Partial record",
    links: [{ kind: "variable", target: "lamp", label: "Controls" }],
  }
  const p = { scenes: [], variables: [{ id: "lamp" }], world: { entries: [entry] } }
  assert.deepEqual(variablePatch(p, removeVariable(p, "lamp")), {
    changed: [],
    removed: ["lamp"],
    entries: [{ id: "buoy", links: [] }],
  })
  assert.throws(() => variablePatch(p, { ...p, world: { entries: [] } }))
  assert.throws(() =>
    variablePatch(p, {
      ...p,
      world: { entries: [{ ...entry, links: [{ kind: "scene", target: "lamp", label: "Wrong" }] }] },
    }),
  )
})
