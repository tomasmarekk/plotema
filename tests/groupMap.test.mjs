import assert from "node:assert/strict"
import test from "node:test"
import { groupMap } from "../src/groupMap.ts"
import { layoutScenes } from "../src/layout.ts"

const ref = (id) => ({ type: "scene", id })
const group = (id, ...children) => ({
  type: "group",
  id,
  kind: "chapter",
  title: "Chapter " + id,
  summary: "About " + id,
  children,
})
const scene = (id, ...targets) => ({
  id,
  title: "Scene " + id,
  status: "final",
  heading: "EXT. PIER",
  synopsis: "A ferry returns.",
  notes: "Dawn",
  blocks: [{ id: "line-" + id, text: "All aboard.", kind: "dialogue", speaker: "captain" }],
  choices: targets.map((target, i) => ({
    id: id + "-" + i,
    target,
    label: "Route " + i,
    condition: "paid",
    effect: "boarded",
  })),
})
const targets = (node) => node.choices.map((choice) => choice.target)
const ports = (map, scene) => map.nodes.get(scene.id).links

function project() {
  return {
    startSceneId: "day",
    outline: [
      ref("port"),
      group("port", group("empty"), ref("first"), group("inside", ref("hall"), ref("loft")), ref("after")),
      group("land", ref("dawn"), ref("day")),
      group("future", group("unwritten")),
      ref("last"),
    ],
    scenes: [
      { ...scene("port", "loft", "port", "hall"), pin: { x: 2, y: 3 }, castIds: ["captain"] },
      scene("first", "loft", "loft", "after", "first", "dawn"),
      scene("hall", "loft", "hall", "first", "after", "dawn"),
      scene("loft", "first", "day"),
      scene("after", "port", "first", "dawn"),
      scene("dawn", "day"),
      scene("day", "last"),
      scene("last"),
    ],
  }
}

test("root projects immediate groups, empty folders and direct scenes with distinct namespaces", () => {
  const p = project()
  const before = structuredClone(p)
  const map = groupMap(p, "")
  const ids = ["scene/port", "group/port", "group/land", "group/future", "scene/last"]
  assert.deepEqual([...map.nodes.keys()], ids)
  assert.deepEqual(
    map.scenes.map((s) => s.id),
    ids,
  )
  assert.deepEqual(
    [...map.nodes.values()].map(({ start, count }) => [start, count]),
    [
      [0, 1],
      [1, 4],
      [5, 2],
      [7, 0],
      [7, 1],
    ],
  )
  assert.equal(map.owner.get("port"), "scene/port")
  assert.equal(map.owner.get("loft"), "group/port")
  assert.equal(map.owner.size, p.scenes.length)
  assert.equal(map.nodes.get("group/port").item, p.outline[1])
  assert.equal(map.start, "group/land")
  assert.equal(map.entry, map.start)
  const [direct, folded] = map.scenes
  assert.deepEqual(direct, { ...p.scenes[0], id: direct.id, blocks: [], choices: direct.choices })
  assert.equal(folded.title, p.outline[1].title)
  assert.equal(folded.synopsis, p.outline[1].summary)
  assert.ok(map.scenes.every((s) => !s.blocks.length))
  const layout = layoutScenes(map.scenes, undefined, map.entry)
  assert.equal(layout[2].x, 0)
  assert.ok(layout.at(-1).x > 0)
  assert.deepEqual(p, before)
})

test("parallel choices use one port per visible target and retain every original route in manuscript order", () => {
  const p = project()
  const map = groupMap(p, "")
  const [direct, folded] = map.scenes
  assert.deepEqual(targets(direct), ["group/port", "scene/port"])
  assert.deepEqual(targets(folded), ["group/land", "scene/port"])
  const [branch] = folded.choices
  assert.equal(branch.label, "Chapter land")
  assert.equal(branch.effect, "")
  assert.equal(branch.condition, "")
  const routes = ports(map, folded).get(branch.id)
  assert.deepEqual(
    routes.map(({ choice }) => choice.id),
    ["first-4", "hall-4", "loft-1", "after-2"],
  )
  assert.equal(routes[2].source, p.scenes[3])
  assert.equal(routes[2].target, p.scenes[6])
  assert.equal(routes[2].choice, p.scenes[3].choices[1])
  const ids = map.scenes.flatMap((s) => s.choices.map((c) => c.id))
  assert.equal(new Set(ids).size, ids.length)
  p.scenes[1].choices.pop()
  p.outline[2].title = "Renamed"
  const changed = groupMap(p, "")
  const next = changed.scenes[1].choices[0]
  assert.equal(next.id, branch.id)
  assert.equal(next.label, "Renamed")
  assert.equal(ports(changed, changed.scenes[1]).get(next.id).length, 3)
})

test("opening a group preserves global offsets, shows local loops and excludes outside or broken links", () => {
  const p = project()
  p.scenes[1].choices.push({ id: "unresolved", target: "missing" })
  const map = groupMap(p, "port")
  assert.deepEqual(
    [...map.owner],
    [
      ["first", "scene/first"],
      ["hall", "group/inside"],
      ["loft", "group/inside"],
      ["after", "scene/after"],
    ],
  )
  assert.equal(map.start, undefined)
  assert.equal(map.entry, "group/inside")
  assert.deepEqual(
    [...map.nodes.values()].map(({ start, count }) => [start, count]),
    [
      [1, 0],
      [1, 1],
      [2, 2],
      [4, 1],
    ],
  )
  const [empty, first, inside, after] = map.scenes
  assert.deepEqual(targets(empty), [])
  assert.deepEqual(targets(first), ["group/inside", "scene/after", "scene/first"])
  assert.deepEqual(targets(inside), ["scene/first", "scene/after"])
  assert.deepEqual(targets(after), ["scene/first"])
  assert.equal(ports(map, first).get(first.choices[0].id).length, 2)
  assert.equal(ports(map, first).get(first.choices[2].id)[0].choice, p.scenes[1].choices[3])
  const nested = groupMap(p, "inside")
  assert.deepEqual(targets(nested.scenes[0]), ["scene/loft", "scene/hall"])
  assert.deepEqual(targets(nested.scenes[1]), [])
  assert.equal(nested.entry, "scene/hall")
  p.startSceneId = "loft"
  assert.equal(groupMap(p, "inside").entry, "scene/loft")
  p.scenes[0].choices = []
  delete p.startSceneId
  assert.equal(groupMap(p, "port").entry, "scene/first")
  assert.equal(groupMap(p, "").start, "scene/port")
})

test("empty groups have no invented entry and a removed scope falls back to root", () => {
  const p = project()
  const future = groupMap(p, "future")
  assert.deepEqual([...future.nodes.keys()], ["group/unwritten"])
  assert.equal(future.owner.size, 0)
  assert.equal(future.start, undefined)
  assert.equal(future.entry, undefined)
  const empty = groupMap(p, "empty")
  assert.deepEqual(empty.scenes, [])
  assert.equal(empty.nodes.size, 0)
  assert.deepEqual(groupMap(p, "removed"), groupMap(p, ""))
})

test("legacy sections use distinct runs and leave ungrouped scenes visible", () => {
  const p = {
    scenes: [
      { ...scene("a", "b"), section: "Harbor" },
      { ...scene("b", "section-0"), section: "Harbor" },
      scene("section-0", "c"),
      { ...scene("c"), section: "Harbor" },
    ],
  }
  const root = groupMap(p, "")
  assert.deepEqual([...root.nodes.keys()], ["group/section-0", "scene/section-0", "group/section-3"])
  assert.deepEqual(targets(root.scenes[0]), ["scene/section-0"])
  assert.equal(root.entry, "group/section-0")
  assert.equal(groupMap(p, "section-3").entry, "scene/c")
  assert.equal(p.outline, undefined)
})

test("large groups aggregate many incoming routes without losing targets", () => {
  const scenes = Array.from({ length: 10000 }, (_, i) => scene("s" + i, "end"))
  const outline = [group("start", ...scenes.map((s) => ref(s.id))), ref("end")]
  const map = groupMap({ scenes: [...scenes, scene("end")], outline }, "")
  const [from] = map.scenes
  assert.equal(map.scenes.length, 2)
  assert.deepEqual(targets(from), ["scene/end"])
  assert.equal(ports(map, from).get(from.choices[0].id).length, scenes.length)
})
