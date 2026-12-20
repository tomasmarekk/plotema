import assert from "node:assert/strict"
import test from "node:test"
import { groupIndex, outlineTree } from "../src/outline.ts"
import {
  groupMap,
  detailView,
  revealScenes,
  closeBranch,
  readExpanded,
  readPlacements,
  writePlacements,
} from "../src/groupMap.ts"
import { directLayout, layoutScenes } from "../src/layout.ts"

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

test("expanding a branch in place separates parallel choices and keeps adjacent chapters folded", () => {
  const p = project(),
    before = structuredClone(p)
  const map = groupMap(p, "", new Set(["port", "empty", "gone"]))
  assert.deepEqual([...map.opened.keys()], ["port"])
  assert.deepEqual(
    [...map.nodes.keys()],
    [
      "scene/port",
      "group/empty",
      "scene/first",
      "group/inside",
      "scene/after",
      "group/land",
      "group/future",
      "scene/last",
    ],
  )
  assert.equal(map.owner.get("hall"), "group/inside")
  assert.equal(map.nodes.get("scene/first").parent.group.id, "port")
  assert.equal(map.nodes.get("group/inside").parent.path[0], "Chapter port")
  assert.equal(map.nodes.get("group/land").parent, undefined)
  assert.equal(map.start, "group/land")
  const first = map.scenes.find((n) => n.id === "scene/first")
  assert.deepEqual(targets(first), ["group/inside", "scene/after", "scene/first", "group/land"])
  assert.deepEqual(
    ports(map, first)
      .get(first.choices[0].id)
      .map((r) => r.choice.id),
    ["first-0", "first-1"],
  )
  assert.equal(map.nodes.get("group/inside").links.get("link/group/inside/group/land").length, 2)
  assert.deepEqual(p, before)
})

test("reveal a connection at both ends in the current scope and close whole subtrees including empty groups", () => {
  const p = project(),
    groups = groupIndex(outlineTree(p))
  const open = revealScenes(groups, "", ["future"], [3, 6])
  assert.deepEqual([...open], ["future", "port", "inside", "land"])
  const map = groupMap(p, "", open)
  assert.equal(map.start, "scene/day")
  assert.equal(map.nodes.get("scene/loft").parent.group.id, "inside")
  assert.equal(map.nodes.get("scene/hall").links.get("link/scene/hall/scene/hall").length, 1)
  assert.equal(map.nodes.get("scene/loft").links.get("link/scene/loft/scene/day")[0].choice.id, "loft-1")
  assert.deepEqual([...closeBranch(map.opened, "port")], ["land", "future"])
  assert.deepEqual([...closeBranch(map.opened, "inside")], ["port", "land", "future"])
  const local = revealScenes(groups, "port", [], [1, 3, 6])
  assert.deepEqual([...local], ["inside"])
  const nested = groupMap(p, "port", local)
  assert.equal(nested.entry, "scene/hall")
  assert.equal(nested.owner.has("day"), false)
  assert.deepEqual(targets(nested.scenes.find((s) => s.id === "scene/loft")), ["scene/first"])
  const empty = group("a", group("b", group("c")), group("d", group("e")))
  const withNoScenes = groupMap({ scenes: [], outline: [empty] }, "", new Set(["a", "b", "d"]))
  assert.deepEqual([...closeBranch(withNoScenes.opened, "b")], ["a", "d"])
  assert.deepEqual([...closeBranch(withNoScenes.opened, "a")], [])
})

test("view preferences tolerate invalid data and keep mixed placements away from the single level layout", () => {
  const points = new Map([["scene/lower", { x: 175, y: 601 }]])
  const legacy = writePlacements(points)
  const mixed = writePlacements(points, "one")
  assert.deepEqual(readPlacements(legacy), points)
  assert.deepEqual(readPlacements(mixed, "one"), points)
  for (const raw of [null, legacy, "null", "{}", "{", mixed]) assert.equal(readPlacements(raw, "two").size, 0)
  assert.equal(readPlacements(mixed).size, 0)
  for (const raw of ["null", "{", null, "5", "{}"]) assert.equal(readExpanded(raw).size, 0)
  assert.deepEqual([...readExpanded('["land","land",1,{},null,"port"]')], ["land", "port"])
})

test("ten thousand scenes retain every traversable edge across a mixed outline", () => {
  const p = { scenes: [], outline: [] }
  for (let i = 0; i < 10000; i++) {
    if (i % 100 === 0) p.outline.push(group("chapter-" + i))
    const here = p.outline.at(-1)
    if (i % 10 === 0) here.children.push(group("sequence-" + i))
    here.children.at(-1).children.push(ref("s" + i))
    p.scenes.push(scene("s" + i, "s" + ((i + 1) % 10000), "s" + ((i + 300) % 10000)))
  }
  const paths = revealScenes(groupIndex(p.outline), "", [], [0, 9999])
  const mixed = groupMap(p, "", paths)
  assert.equal(mixed.owner.size, 10000)
  assert.equal(mixed.nodes.size, 136)
  const routes = new Set()
  for (const [id, node] of mixed.nodes)
    for (const link of node.links.values())
      for (const { source, choice } of link) {
        assert.equal(mixed.owner.get(source.id), id)
        assert.ok(!routes.has(choice.id))
        routes.add(choice.id)
      }
  for (const s of p.scenes)
    for (const c of s.choices)
      assert.equal(routes.has(c.id), mixed.owner.get(s.id) !== mixed.owner.get(c.target))
  assert.ok(routes.has("s9999-0"))
})

test("expanding near a boundary leaves room for the neighboring scenes and keeps far endpoints readable", () => {
  const a = { x: 0, y: -35, width: 212, height: 70 }
  const b = { ...a, x: 284 }
  const size = { width: 1024, height: 690 }
  const wide = { x: 0, y: -90, width: 1064, height: 180 }
  const small = detailView(wide, size, a)
  assert.ok(small.x < 50 && small.x >= 35)
  assert.ok(small.x + wide.width * small.zoom <= size.width)
  const end = { ...a, x: 100000 }
  const world = { ...wide, width: end.x + 212 }
  const near = detailView(world, size, a, b)
  assert.ok(near.x < 40 && near.x > 0)
  assert.ok(near.x + (b.x + b.width) * near.zoom < size.width)
  for (const width of [216, 280, 320, 720, 1220]) {
    for (const [first, second] of [
      [a, end],
      [end, a],
    ]) {
      const view = detailView(world, { width, height: 500 }, first, second)
      const left = view.x + first.x * view.zoom
      assert.ok(view.zoom >= 0.9)
      assert.ok(left >= 0 && left + first.width * view.zoom <= width)
    }
  }
  const tall = { ...a, height: 6800 }
  const view = detailView(tall, size, tall)
  assert.ok(view.y + tall.y * view.zoom >= 30 && view.y + tall.y * view.zoom < 100)
})

test("sparse maps keep absolute numbers, remaining choices and room for long scene titles", () => {
  const scenes = [scene("before", "main"), scene("main", "next"), scene("next")]
  const rows = new Map([
    ["before", { position: 11, choices: 3 }],
    ["main", { position: 12000, choices: 500 }],
    ["next", { position: 14123, choices: 7 }],
  ])
  const [left, center, right] = directLayout(scenes, "main", undefined, rows, 1440)
  assert.deepEqual([left.index, center.index, right.index], [11, 12000, 14123])
  assert.deepEqual([left.hidden, center.hidden, right.hidden], [2, 499, 7])
  assert.equal(center.ports.length, 1)
  assert.equal(right.ports.length, 0)
  assert.ok(left.x + left.width < center.x && center.x + center.width < right.x)
  assert.ok(center.width > directLayout(scenes, "main", undefined, rows, 320)[1].width)
  const expanded = directLayout(scenes, "main", { id: "before", height: 190 }, rows, 1440)
  assert.ok(expanded[0].x + expanded[0].width < expanded[1].x)
  assert.equal(expanded[0].ports[0], left.ports[0] + 190)
})

test("isolate direct connections with parallel ports, one-way and two-way neighbors, loops and a true ending", () => {
  const scenes = [
    scene("unrelated", "last"),
    scene("before", "main", "other", "main"),
    scene("main", "main", "return", "last", "next", "outside"),
    scene("last"),
    scene("return", "main", "other"),
    scene("next", "other"),
    scene("other"),
  ]
  const before = structuredClone(scenes)
  const nodes = directLayout(scenes, "main")
  const [left, main, back, last, next] = nodes
  assert.deepEqual(
    nodes.map((n) => n.index),
    [1, 2, 4, 3, 5],
  )
  assert.deepEqual(
    nodes.map((n) => n.hidden),
    [1, 0, 1, 0, 1],
  )
  assert.equal(main.scene, scenes[2])
  assert.deepEqual(left.scene.choices, [scenes[1].choices[0], scenes[1].choices[2]])
  assert.ok(left.x + left.width < main.x)
  assert.equal(main.ports.length, 5)
  assert.equal(back.scene.choices[0].target, "main")
  assert.ok(nodes.slice(2).every((n) => n.x > main.x + main.width))
  assert.ok(back.y + back.height < last.y && last.y + last.height < next.y)
  assert.equal(last.ports.length, 0)
  assert.equal(next.ports.length, 0)
  const expanded = directLayout(scenes, "main", { id: "main", height: 222 })
  assert.equal(expanded[1].height, main.height + 222)
  assert.ok(expanded[2].x > expanded[1].width)
  assert.deepEqual(directLayout(scenes, "absent"), [])
  assert.deepEqual(scenes, before)
})
