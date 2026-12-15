import assert from "node:assert/strict"
import test from "node:test"
import { makeChoice, makeProject, makeScene } from "../src/model.ts"
import {
  changePath,
  fromScene,
  pathPosition,
  pathVisits,
  sameRules,
  throughVisit,
} from "../src/scriptPathModel.ts"
import { pageOffsets } from "../src/scriptFlowModel.ts"

function train() {
  const route = {
    path: ["visit", "return", "depart"],
    initial: ["member"],
    initialValues: { time: 2 },
    start: "hall",
  }
  return { name: "Arrival", scenes: ["hall", "booth", "hall", "train"], route }
}

test("a repeat visit remains distinct in a reordered script with a missing scene", () => {
  const path = train()
  const scenes = [{ id: "train" }, { id: "hall" }]
  const result = pathVisits(scenes, path)
  assert.deepEqual(result.sequence, [1, 1, 0])
  assert.deepEqual(
    result.present.map((v) => v.at),
    [0, 2, 3],
  )
  assert.equal(result.visits[1].index, -1)
  assert.deepEqual(result.visits[2], { at: 2, index: 1, total: 2, occurrence: 2 })
  assert.equal(pathPosition(path, "hall", 2), 2)
  assert.equal(pathPosition(path, "hall", 1), 0)
  assert.equal(pathPosition(path, "outside", 0), -1)
})

test("replacing a decision preserves the incoming state and original path, including a changed target", () => {
  const path = train()
  const next = changePath(path, 0, { id: "visit", target: "other" })
  assert.deepEqual(next.scenes, ["hall", "other"])
  assert.deepEqual(next.route, { ...path.route, path: ["visit"] })
  assert.equal(changePath(path, 0, { id: "visit", target: "booth" }), path)
  const other = changePath(path, 2, { id: "different", target: "train" })
  assert.deepEqual(other.route.path, ["visit", "return", "different"])
  assert.deepEqual(other.scenes, path.scenes)
  assert.deepEqual(throughVisit(path, 0), {
    name: path.name,
    scenes: ["hall"],
    route: { ...path.route, path: [] },
  })
  assert.deepEqual(path, train())
})

test("per-visit measurements are independent of script and collection heights", () => {
  const hall = makeScene("Hall")
  const heights = new Map([
    [hall.id, 200],
    ["0/" + hall.id, 300],
    ["2/" + hall.id, 420],
  ])
  assert.deepEqual(pageOffsets([hall, hall], 0, 2, heights, [{ at: 0 }, { at: 2 }]), [0, 300, 720])
  assert.deepEqual(pageOffsets([hall], 0, 1, heights), [0, 200])
})

test("only structural and rule edits require a fresh route check", () => {
  const p = makeProject("Train", "Hall")
  const scene = p.scenes[0]
  const path = fromScene(scene.id, scene.title)
  assert.equal(path.route.start, scene.id)
  assert.deepEqual(path.scenes, [scene.id])
  assert.ok(sameRules(p, { ...p, scenes: [{ ...scene, blocks: [], heading: "New heading" }] }))
  assert.ok(!sameRules(p, { ...p, scenes: [{ ...scene, choices: [makeChoice(scene.id)] }] }))
  assert.ok(!sameRules(p, { ...p, variables: [] }))
  assert.ok(!sameRules(p, { ...p, startSceneId: scene.id }))
  assert.ok(!sameRules(p, { ...p, scenes: [makeScene("Other")] }))
})
