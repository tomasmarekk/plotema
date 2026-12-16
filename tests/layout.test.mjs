import assert from "node:assert/strict"
import test from "node:test"
import {
  bounds,
  centerView,
  choiceWindow,
  fitView,
  graphLayoutKey,
  graphSlice,
  headerHeight,
  layoutScenes,
  linkPath,
  miniCenter,
  miniProjection,
  miniSize,
  miniViewport,
  nodeWidth,
  parsePositions,
  rowHeight,
  scriptWidth,
  zoomAt,
} from "../src/layout.ts"

const scene = (id, ...targets) => ({
  id,
  choices: targets.map((target) => (typeof target === "string" ? { target } : target)),
})

test("map rows stay aligned to their ports as a tall card crosses the viewport", () => {
  const prompts = Array.from({ length: 5001 }, (_, i) => ({
    id: "c" + i,
    target: "end",
    condition: i % 2 ? "open" : "",
  }))
  const [node] = layoutScenes([scene("start", ...prompts), scene("end")], { id: "start", height: 201 })
  const viewport = (y, height) => ({ x: 0, width: 600, y: node.y + y, height })
  for (const i of [0, 1, 1322, 2703, 5000]) {
    const view = viewport(node.ports[i] - 101, 202)
    const { choices, before, after } = choiceWindow(node, view)
    assert.ok(choices.length < 12)
    assert.ok(choices.includes(prompts[i]))
    let offset = headerHeight + 201 + before
    for (const c of choices) {
      const h = rowHeight(c)
      assert.equal(offset + h / 2, node.ports[prompts.indexOf(c)])
      offset += h
    }
    assert.equal(offset + after, node.height)
  }
  // Only a sliver of a tall conditional row is visible at this boundary.
  const upper = node.ports[45] - 22
  assert.ok(choiceWindow(node, viewport(upper - 7, 8)).choices.includes(prompts[45]))
  assert.ok(choiceWindow(node, viewport(upper + 43, 8)).choices.includes(prompts[45]))
  assert.deepEqual(choiceWindow(node, viewport(0, node.height)).choices, prompts)
})

test("a group keeps original scenes, ports, numbering and parallel links across its boundaries", () => {
  const project = {
    scenes: [
      scene("prologue", { id: "route-1", target: "gateway" }, { id: "route-2", target: "gateway" }, "end"),
      scene("inside", "gateway", "missing"),
      scene("gateway", "inside", "gateway", { id: "accept", target: "end", condition: "paid" }),
      scene("end", { id: "repeat", target: "gateway" }),
    ],
  }
  const original = structuredClone(project)
  const group = graphSlice(project, { start: 1, count: 2 })
  assert.equal(group.scenes.length, 2)
  assert.equal(group.scenes[0], project.scenes[1])
  assert.equal(group.offset, 1)
  assert.equal(group.lookup.get("end").index, 3)
  assert.equal(group.lookup.get("gateway").scene, group.scenes[1])
  assert.equal(group.contains("gateway"), true)
  assert.equal(group.contains("prologue"), false)
  assert.equal(group.contains("missing"), false)
  assert.equal(group.contains("end"), false)
  assert.deepEqual(
    group.links.map(({ direction, source, target, choice }) => [direction, source.id, target.id, choice.id]),
    [
      ["incoming", "prologue", "gateway", "route-1"],
      ["incoming", "prologue", "gateway", "route-2"],
      ["outgoing", "gateway", "end", "accept"],
      ["incoming", "end", "gateway", "repeat"],
    ],
  )
  assert.equal(group.links[2].choice, project.scenes[2].choices[2])
  assert.deepEqual(
    group.incoming.get("gateway").map((link) => link.choice.id),
    ["route-1", "route-2", "repeat"],
  )
  assert.equal(group.start, "prologue")
  assert.equal(group.entry, "gateway")
  const [inside, gateway] = layoutScenes(group.scenes, undefined, group.entry)
  assert.ok(gateway.x < inside.x)
  assert.equal(gateway.ports.length, 3)
  assert.equal(inside.ports.length, 2)
  const all = graphSlice(project)
  assert.equal(all.scenes, project.scenes)
  assert.deepEqual(all.links, [])
  assert.equal(all.entry, "prologue")
  assert.deepEqual(project, original)
})

test("the configured playback start takes precedence over manuscript order and incoming links", () => {
  const project = {
    startSceneId: "late",
    scenes: [scene("before", "early"), scene("early", "late"), scene("late", "early")],
  }
  for (const scope of [undefined, { start: 1, count: 2 }]) {
    const graph = graphSlice(project, scope)
    assert.equal(graph.entry, "late")
    const nodes = layoutScenes(graph.scenes, undefined, graph.entry)
    assert.equal(nodes.at(-1).x, 0)
    assert.ok(nodes.at(-2).x > nodes.at(-1).x)
  }
  assert.equal(graphSlice(project, { start: 0, count: 1 }).entry, "before")
})

test("empty groups produce no nodes or phantom links at their insertion point", () => {
  const project = { scenes: [scene("a", "b"), scene("b", "a")] }
  for (const start of [0, 1, 2]) {
    const group = graphSlice(project, { start, count: 0 })
    assert.deepEqual(group.scenes, [])
    assert.deepEqual(group.links, [])
    assert.equal(group.entry, undefined)
    assert.equal(group.contains("b"), false)
    assert.deepEqual(layoutScenes(group.scenes), [])
  }
})

test("the full map retains existing positions and group layouts stay isolated across projects", () => {
  assert.equal(graphLayoutKey("book"), "plotema.graph.book")
  assert.equal(graphLayoutKey("book", ""), graphLayoutKey("book"))
  assert.equal(
    new Set([
      graphLayoutKey("book"),
      graphLayoutKey("book", "quest"),
      graphLayoutKey("book", "quest/act"),
      graphLayoutKey("book/quest", "act"),
      graphLayoutKey("other", "quest"),
    ]).size,
    5,
  )
})

test("one-use and prerequisite rows reserve one rule line and keep each return port centered", () => {
  const prior = { mode: "all", tests: [{ choice: "question", taken: false }] }
  const hub = scene(
    "hub",
    { id: "question", target: "reply", once: true },
    { id: "optional", target: "hub", prior },
    { id: "extra", target: "reply", once: true, prior, effect: "asked" },
    { id: "exit", target: "end", once: false },
  )
  const scenes = [hub, scene("reply", "hub"), scene("end")]
  for (const height of [0, 180]) {
    const [node] = layoutScenes(scenes, { id: "hub", height })
    const top = headerHeight + height
    assert.equal(node.height, top + 44 * 3 + 28)
    assert.deepEqual(node.ports, [top + 22, top + 66, top + 110, top + 146])
  }
})

test("a shortcut does not pull a shared ending ahead of a longer route", () => {
  const project = [
    scene("start", "end", "a", "b"),
    scene("a", "middle"),
    scene("b", "middle"),
    scene("middle", "end"),
    scene("end"),
  ]
  const [start, a, b, middle, end] = layoutScenes(project)
  assert.equal(start.x, 0)
  assert.equal(a.x, b.x)
  assert.ok(a.y + a.height < b.y)
  assert.ok(start.x < a.x && a.x < middle.x && middle.x < end.x)
  assert.deepEqual(layoutScenes(project), [start, a, b, middle, end])
})

test("a self-loop, a return to the start, an unresolved port and an isolated scene stay visible", () => {
  const [start, next, other] = layoutScenes([
    scene("start", "start", "next", "missing"),
    scene("next", "start"),
    scene("isolated"),
  ])
  assert.equal(start.x, 0)
  assert.ok(start.x < next.x)
  assert.equal(start.ports.length, 3)
  assert.equal(other.x, 0)
  assert.ok(start.y + start.height < other.y)
  assert.deepEqual(other.ports, [])
  assert.ok(other.height > headerHeight)
})

test("outputs remain vertically centered for plain, conditional and state-changing choices", () => {
  const [node] = layoutScenes([
    scene("one", "two", { target: "two", condition: "flag" }, { target: "two", effect: "flag" }),
  ])
  assert.deepEqual(node.ports, [headerHeight + 14, headerHeight + 28 + 22, headerHeight + 28 + 44 + 22])
  assert.equal(node.height, headerHeight + 28 + 44 * 2)
})

test("the auto-layout handles a long connected screenplay without recursive calls", () => {
  const scenes = Array.from({ length: 10000 }, (_, i) => scene(String(i), String((i + 1) % 10000)))
  const nodes = layoutScenes(scenes)
  assert.equal(nodes.length, scenes.length)
  assert.equal(nodes[0].x, 0)
  assert.ok(nodes.at(-1).x > 9999 * nodeWidth)
  assert.ok(nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)))
})

test("normal wires curve between ports and long jumps or loops travel outside their nodes", () => {
  const source = { x: 212, y: 120 }
  assert.match(linkPath(source, { x: 277, y: 50 }, -40), /^M212,120 C.* 277,50$/)
  assert.match(linkPath(source, { x: -7, y: 19 }, -40), /V-28 .* H-19 .* V5 q0,14 24,14$/)
  assert.match(linkPath(source, { x: 561, y: 19 }, -90), /V-78 .* H525 .* V5 q0,14 24,14$/)
})

test("fit accounts for negative offsets and very large areas while keeping a finite scale", () => {
  const area = bounds([
    { x: -400, y: -900, width: 200, height: 50 },
    { x: 90000, y: 200, width: 100, height: 80 },
  ])
  assert.deepEqual(area, { x: -400, y: -900, width: 90500, height: 1180 })
  const size = { width: 860, height: 620 }
  const view = fitView(area, size)
  assert.ok(view.zoom < 0.1 && view.zoom > 0)
  assert.ok(view.x + area.x * view.zoom > 0)
  assert.ok(view.y + area.y * view.zoom > 0)
  assert.ok(view.x + (area.x + area.width) * view.zoom < size.width)
  assert.ok(view.y + (area.y + area.height) * view.zoom < size.height)
  assert.ok(fitView(bounds([]), { width: 0, height: 0 }).zoom > 0)
})

test("wheel zoom keeps the same project coordinate beneath the cursor, including at the scale cap", () => {
  const view = centerView({ x: 100, y: -600, width: 200, height: 400 }, { width: 400, height: 200 }, 1)
  assert.deepEqual(view, { x: 0, y: 500, zoom: 1 })
  const p = { x: 128, y: 42 }
  const next = zoomAt(view, p, 5)
  assert.equal(next.zoom, 2)
  for (const axis of ["x", "y"]) {
    assert.equal((p[axis] - view[axis]) / view.zoom, (p[axis] - next[axis]) / next.zoom)
  }
  assert.deepEqual(zoomAt(next, p, 0.5), view)
  assert.equal(zoomAt(view, p, 0.01).zoom, 0.1)
})

test("device-local coordinates tolerate corrupt JSON and reject unsafe position values", () => {
  for (const value of [null, "{", "null", "{}"]) assert.equal(parsePositions(value).size, 0)
  const parsed = parsePositions(
    JSON.stringify([
      null,
      ["bad"],
      ["outside", { x: 99999999, y: 1 }],
      ["string", { x: "4", y: 3 }],
      ["ok", { x: -12, y: 1.75, extra: "ignored" }],
      ["__proto__", { x: 1, y: 2 }],
    ]),
  )
  assert.deepEqual(
    [...parsed],
    [
      ["ok", { x: -12, y: 1.75 }],
      ["__proto__", { x: 1, y: 2 }],
    ],
  )
})

test("expanding one script keeps neighboring scenes and their output ports clear", () => {
  const scenes = [
    scene("one", "two", "three"),
    scene("two", { target: "four", effect: "seen" }),
    scene("three", "four"),
    scene("four"),
  ]
  const before = layoutScenes(scenes)
  const [one, two, three, four] = layoutScenes(scenes, { id: "two", height: 258 })
  assert.deepEqual(one, before[0])
  assert.equal(two.width, scriptWidth)
  assert.equal(two.height, before[1].height + 258)
  assert.equal(two.ports[0], before[1].ports[0] + 258)
  assert.ok(two.y + two.height < three.y)
  assert.deepEqual(three.ports, before[2].ports)
  assert.equal(four.x - two.x - two.width, 72)
  assert.deepEqual(layoutScenes(scenes, { id: "deleted", height: 258 }), before)
  assert.deepEqual(layoutScenes(scenes), before)
})

test("minimap navigation converts clicks back into world coordinates without changing scale", () => {
  const world = { x: -620, y: -400, width: 2600, height: 1800 }
  const canvas = { width: 400, height: 320 }
  const projection = miniProjection(world)
  const p = { x: projection.x + 130 * projection.zoom, y: projection.y - 40 * projection.zoom }
  const view = miniCenter(world, p, canvas, 1.35)
  assert.equal(view.zoom, 1.35)
  assert.ok(Math.abs(view.x + 130 * view.zoom - 200) < 1e-8)
  assert.ok(Math.abs(view.y - 40 * view.zoom - 160) < 1e-8)
  const rect = miniViewport(projection, view, canvas)
  assert.ok(Math.abs(rect.x + rect.width / 2 - p.x) < 1e-8)
  assert.ok(Math.abs(rect.y + rect.height / 2 - p.y) < 1e-8)
})

test("minimap handles distant nodes, offscreen windows and a fit wider than the project", () => {
  const canvas = { width: 800, height: 480 }
  for (const world of [bounds([]), { x: -1e7, y: 0, width: 2e7, height: 1 }]) {
    const projection = miniProjection(world)
    for (const view of [
      fitView(world, canvas),
      { x: -1e9, y: 1e9, zoom: 2 },
      { x: 1e9, y: -1e9, zoom: 0.1 },
    ]) {
      const rect = miniViewport(projection, view, canvas)
      assert.ok(rect.width >= 3 && rect.height >= 3)
      assert.ok(rect.x >= 1 && rect.x + rect.width <= miniSize.width)
      assert.ok(rect.y >= 1 && rect.y + rect.height <= miniSize.height)
    }
    const clamped = miniCenter(world, { x: -100, y: -100 }, canvas, 1)
    assert.equal(clamped.x, canvas.width / 2 - world.x)
    assert.equal(clamped.y, canvas.height / 2 - world.y)
  }
})
