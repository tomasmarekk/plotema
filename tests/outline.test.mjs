import assert from "node:assert/strict"
import test from "node:test"
import {
  addScene,
  canSplitAfter,
  makeBlock,
  makeChoice,
  makeProject,
  makeScene,
  removeScene,
  search,
  splitScene,
} from "../src/model.ts"
import {
  canAddScene,
  destinations,
  flattenOutline,
  groupHeight,
  groupIndex,
  groupLimit,
  identify,
  insertScene,
  locate,
  maxGroupDepth,
  metrics,
  nudgeScene,
  organize,
  outlineTree,
  pathToScene,
  putGroup,
  relocate,
  sceneLimit,
  sceneStart,
  siblings,
  ungroup,
} from "../src/outline.ts"

const ref = (id) => ({ type: "scene", id })
const group = (id, children = [], title = id, summary = "") => ({
  type: "group",
  id,
  title,
  summary,
  children,
  kind: "chapter",
})
const scene = (id, section) => ({ ...makeScene(id), id, section })
const ids = (items) => items.map((item) => item.id)
const position = (parent, index) => ({ parent, index })
const project = (...scenes) => ({ ...makeProject("The ferry", "First scene"), scenes })
const keys = (rows) => rows.map((row) => row.key)

function manuscript() {
  const first = scene("intro")
  first.blocks = [makeBlock("action", "Lights flicker.")]
  first.status = "final"
  first.choices = [makeChoice("pier", "Board"), makeChoice("end", "Walk away")]
  const pier = scene("pier", "Departure")
  const remark = makeBlock("dialogue", "All aboard!", "captain")
  remark.meta = { listener: "pilot", tags: "lantern", voice: "recorded" }
  pier.blocks = [makeBlock("parenthetical", "softly"), remark]
  pier.choices = [makeChoice("route", "Cast off", "sailing", "!storm")]
  pier.status = "review"
  const route = scene("route", "The crossing")
  route.blocks = [makeBlock("action", " Fog\tcovers\nthe pier. "), makeBlock("dialogue", "Stay.", "pilot")]
  route.status = "final"
  return {
    ...project(first, pier, route, scene("end")),
    characters: [
      { id: "captain", name: "Ellis", color: "#123456", description: "" },
      { id: "pilot", name: "Avery", color: "#abcdef", description: "" },
    ],
    outline: [
      ref("intro"),
      group(
        "act",
        [
          ref("pier"),
          group("leg", [ref("route")], "The crossing", "Strong wind"),
          group("future", [], "Landfall", "Unwritten"),
        ],
        "Departure",
      ),
      ref("end"),
    ],
  }
}

// Check the serialized tree independently of the model's row and index helpers.
function checkOrder(p, expected) {
  const leaves = []
  function visit(items, section) {
    for (const item of items) {
      if (item.type === "group") visit(item.children, item.title)
      else leaves.push([item.id, section])
    }
  }
  visit(p.outline)
  assert.deepEqual(ids(p.scenes), expected)
  assert.deepEqual(
    leaves,
    p.scenes.map((s) => [s.id, s.section]),
  )
  assert.equal(new Set(expected).size, expected.length)
}

test("legacy sections group adjacent runs only, without modifying an older project", () => {
  const p = project(scene("a", " Part I "), scene("b", "Part I"), scene("c", "  "), scene("d", "Part I"))
  const before = structuredClone(p)
  const tree = outlineTree(p)
  assert.equal(tree.length, 3)
  assert.deepEqual(tree[1], ref("c"))
  assert.equal(tree[0].kind, "chapter")
  assert.equal(tree[0].title, "Part I")
  assert.notEqual(tree[0].id, tree[2].id)
  assert.deepEqual(ids(tree[0].children), ["a", "b"])
  assert.deepEqual(ids(tree[2].children), ["d"])
  assert.deepEqual(outlineTree(p), tree)
  assert.deepEqual(ids(search(p, " PART I ")), ["a", "b", "d"])
  const next = relocate(p, ref("c"), position(tree[0].id, 1))
  checkOrder(next, ["a", "c", "b", "d"])
  assert.equal(next.scenes[1].section, "Part I")
  assert.equal(p.outline, undefined)
  assert.deepEqual(p, before)
})

test("groups carry exact paths, parents and half-open offsets, including empty chapters", () => {
  const p = manuscript()
  const tree = outlineTree(p)
  assert.deepEqual(
    groupIndex(tree).map(({ group, path, parent, start, count }) => [group.id, path, parent, start, count]),
    [
      ["act", ["Departure"], "", 1, 2],
      ["leg", ["Departure", "The crossing"], "act", 2, 1],
      ["future", ["Departure", "Landfall"], "act", 3, 0],
    ],
  )
  assert.deepEqual(ids(pathToScene(tree, "route")), ["act", "leg"])
  assert.deepEqual(pathToScene(tree, "end"), [])
  assert.deepEqual(pathToScene(tree, "absent"), [])
  assert.deepEqual(locate(tree, ref("route")), position("leg", 0))
  assert.deepEqual(locate(tree, group("future")), position("act", 2))
  assert.deepEqual(ids(siblings(tree, "act")), ["pier", "leg", "future"])
  assert.equal(siblings(tree, "absent"), undefined)
  assert.equal(groupHeight(tree[1]), 2)
})

test("a group and a scene may have the same ID without sharing selection or counts", () => {
  const p = project(scene("shared"), scene("other"))
  const tree = [ref("shared"), group("shared", [ref("other")])]
  p.scenes[0].status = "final"
  assert.notEqual(identify(tree[0]), identify(tree[1]))
  assert.deepEqual(locate(tree, ref("shared")), position("", 0))
  assert.deepEqual(locate(tree, group("shared")), position("", 1))
  assert.equal(metrics(p, tree).get("group/shared").approved, 0)
  assert.equal(metrics(p, tree).get("scene/shared").approved, 1)
})

test("invalid scene coverage, duplicate groups, blank titles and cycles leave the document untouched", () => {
  const p = manuscript()
  const before = structuredClone(p)
  const cycle = group("cycle")
  cycle.children.push(cycle)
  for (const tree of [
    [],
    p.outline.slice(1),
    [...p.outline, ref("intro")],
    [...p.outline, ref("missing")],
    [...p.outline, group("leg")],
    [...p.outline, group("bad", [], "   ")],
    [...p.outline, cycle],
  ])
    assert.equal(organize(p, tree), p)
  assert.deepEqual(p, before)
})

test("nesting checks consider the complete subtree and permit scenes at the deepest level", () => {
  assert.equal(maxGroupDepth, 12)
  let branch = ref("a")
  for (let n = maxGroupDepth; n > 0; n--) branch = group("level-" + n, [branch])
  const source = project(scene("a"), scene("b"))
  const p = organize(source, [branch, group("other", [ref("b")])])
  checkOrder(p, ["a", "b"])
  assert.equal(groupHeight(branch), maxGroupDepth)
  const deepest = "level-" + maxGroupDepth
  const legal = destinations(p.outline, p.outline[1]).map((entry) => entry.group.id)
  assert.ok(legal.includes("level-" + (maxGroupDepth - 1)))
  assert.ok(!legal.includes(deepest))
  assert.equal(relocate(p, group("other"), position(deepest, 0)), p)
  assert.equal(putGroup(p, group("wrap"), "", [0, 0]), p)
  assert.equal(putGroup(p, group("too-deep"), deepest), p)
  const moved = relocate(p, ref("b"), position(deepest, 0))
  checkOrder(moved, ["b", "a"])
  assert.equal(sceneStart(moved), "a")
  assert.equal(pathToScene(moved.outline, "b").length, maxGroupDepth)
})

test("the group limit covers all nested and empty groups", () => {
  assert.equal(groupLimit, 10_000)
  const source = project(scene("first"))
  const children = Array.from({ length: groupLimit - 1 }, (_, index) => group("leaf-" + index))
  const p = organize(source, [group("root", children), ref("first")])
  assert.equal(groupIndex(p.outline).length, groupLimit)
  assert.equal(organize(p, [...p.outline, group("extra")]), p)
})

test("moves reject self-parenting, descendants, stale references and invalid insertion gaps", () => {
  const p = manuscript()
  const before = structuredClone(p)
  assert.deepEqual(destinations(p.outline, p.outline[1]), [])
  for (const target of [
    position("act", 1),
    position("leg", 0),
    position("future", 0),
    position("missing", 0),
    position("", -1),
    position("", 0.1),
    position("", NaN),
    position("", 4),
    position("", 1),
    position("", 2),
  ])
    assert.equal(relocate(p, group("act"), target), p)
  assert.equal(relocate(p, ref("missing"), position("", 0)), p)
  assert.deepEqual(p, before)
})

test("forward and backward gap moves retain the implicit playback entry and choice identities", () => {
  const p = manuscript()
  const before = structuredClone(p)
  const last = relocate(p, ref("intro"), position("", 3))
  checkOrder(last, ["pier", "route", "end", "intro"])
  assert.equal(sceneStart(last), "intro")
  assert.equal(last.startSceneId, "intro")
  assert.deepEqual(last.scenes[3].choices, p.scenes[0].choices)
  const back = relocate(last, ref("intro"), position("", 0))
  assert.deepEqual(back.outline, p.outline)
  assert.deepEqual(back.scenes, p.scenes)
  assert.equal(sceneStart(back), "intro")
  assert.deepEqual(p, before)
})

test("moving an entire chapter retains nested children and an explicit playback entry", () => {
  const p = { ...manuscript(), startSceneId: "end" }
  const moved = relocate(p, group("act"), position("", 0))
  checkOrder(moved, ["pier", "route", "intro", "end"])
  assert.equal(sceneStart(moved), "end")
  assert.deepEqual(moved.outline[0], p.outline[1])
  const nested = relocate(moved, group("leg"), position("future", 0))
  assert.deepEqual(ids(pathToScene(nested.outline, "route")), ["act", "future", "leg"])
  checkOrder(nested, ["pier", "route", "intro", "end"])
  assert.equal(sceneStart(nested), "end")
})

test("scene nudges cross group boundaries and keep vacated chapters available", () => {
  const p = manuscript()
  assert.equal(nudgeScene(p, "intro", -1), p)
  assert.equal(nudgeScene(p, "end", 1), p)
  assert.equal(nudgeScene(p, "missing", 1), p)
  const up = nudgeScene(p, "route", -1)
  checkOrder(up, ["intro", "route", "pier", "end"])
  assert.deepEqual(siblings(up.outline, "leg"), [])
  assert.equal(up.scenes[1].section, "Departure")
  const down = nudgeScene(p, "route", 1)
  checkOrder(down, ["intro", "pier", "end", "route"])
  assert.equal(down.scenes[3].section, undefined)
})

test("wrapping siblings, renaming a chapter and ungrouping preserve descendant order", () => {
  const p = manuscript()
  const before = structuredClone(p)
  const wrap = group("bundle", [], "Boarding")
  for (const range of [
    [-1, 1],
    [1, 0],
    [1, 3],
    [0.5, 1],
  ])
    assert.equal(putGroup(p, wrap, "act", range), p)
  assert.equal(putGroup(p, wrap, "missing"), p)
  const wrapped = putGroup(p, wrap, "act", [0, 1])
  checkOrder(wrapped, ids(p.scenes))
  assert.deepEqual(ids(siblings(wrapped.outline, "act")), ["bundle", "future"])
  assert.deepEqual(ids(siblings(wrapped.outline, "bundle")), ["pier", "leg"])
  const edit = { ...wrap, title: "Boarding call", kind: "conversation", summary: "Last passenger" }
  assert.equal(putGroup(wrapped, edit, ""), wrapped)
  const renamed = putGroup(wrapped, edit, "act")
  assert.equal(renamed.scenes[1].section, edit.title)
  assert.equal(renamed.scenes[2].section, "The crossing")
  assert.deepEqual(siblings(renamed.outline, "act")[0], {
    ...edit,
    children: p.outline[1].children.slice(0, 2),
  })
  const unwrapped = ungroup(renamed, "bundle")
  assert.deepEqual(unwrapped.outline, p.outline)
  assert.deepEqual(unwrapped.scenes, p.scenes)
  assert.equal(ungroup(p, "absent"), p)
  assert.deepEqual(p, before)
})

test("accepted group names and IDs obey the Rust serializer's byte and character limits", () => {
  const p = manuscript()
  for (const id of ["", "two words", "a/b", "group+", "x".repeat(129)]) {
    assert.equal(putGroup(p, group(id, [], "Valid title"), ""), p, JSON.stringify(id))
  }
  for (const title of ["", " \t ", "First\nLast", "bad\u007ftitle", "x".repeat(1025), "é".repeat(513)]) {
    assert.equal(putGroup(p, group("new", [], title), "act"), p, JSON.stringify(title))
  }
  const allowed = group("A-0." + "_".repeat(124), [], "é".repeat(512))
  const result = putGroup(p, allowed, "")
  assert.deepEqual(result.outline.at(-1), allowed)
})

test("insertion rejects non-integer gaps, missing parents and duplicate scene IDs", () => {
  const p = manuscript()
  const next = scene("first")
  for (const index of [-1, 0.1, 1.5, 4, NaN, Infinity]) {
    assert.equal(insertScene(p, next, position("act", index)), p, String(index))
  }
  assert.equal(insertScene(p, next, position("missing", 0)), p)
  assert.equal(insertScene(p, scene("pier"), position("", 0)), p)
})

test("legacy and structured scene creation share the Rust title limits and keep rejected links out", () => {
  const outlined = manuscript()
  const plain = { ...outlined, outline: undefined }
  for (const p of [plain, outlined]) {
    const source = p.scenes[2]
    for (const title of ["", "  ", "First\nLast", "X\u007f", "x".repeat(1025), "é".repeat(513)]) {
      const invalid = { ...scene("rejected"), title }
      assert.equal(canAddScene(p, invalid), false)
      assert.equal(addScene(p, invalid, true), p)
      assert.equal(insertScene(p, invalid, position("", 0), true), p)
      assert.equal(splitScene(p, source.id, source.blocks[0].id, title), p)
    }
    const valid = { ...scene("accepted"), title: "é".repeat(512) }
    assert.equal(canAddScene(p, valid), true)
    assert.equal(addScene(p, valid, true).scenes.at(-1).title, valid.title)
    assert.equal(splitScene(p, source.id, source.blocks[0].id, valid.title).scenes[3].title, valid.title)
    assert.deepEqual(p.scenes.at(-1).choices, [])
    assert.equal(addScene(p, scene("pier"), true), p)
  }
})

test("10,000 scenes remain editable and no insertion path adds a 10,001st scene or a dangling link", () => {
  assert.equal(sceneLimit, 10_000)
  const template = scene("base")
  const scenes = Array.from({ length: sceneLimit - 1 }, (_, index) => ({
    ...template,
    id: "s" + index,
    blocks: [{ ...template.blocks[0], id: "b" + index }],
  }))
  scenes[0].blocks.push(makeBlock("action", "Exit."))
  const source = { ...project(), scenes }
  for (const document of [source, organize(source, outlineTree(source))]) {
    const full = addScene(document, scene("last"), true)
    assert.equal(full.scenes.length, sceneLimit)
    assert.equal(full.scenes.at(-2).choices[0].target, "last")
    assert.equal(splitScene(document, "s0", "b0", "Extra").scenes.length, sceneLimit)
    const extra = scene("overflow")
    assert.equal(canAddScene(full, extra), false)
    assert.equal(addScene(full, extra, true), full)
    assert.equal(insertScene(full, extra, position("", sceneLimit), true), full)
    assert.equal(splitScene(full, "s0", "b0", "Overflow"), full)
    assert.deepEqual(full.scenes.at(-1).choices, [])
    assert.equal(canAddScene(removeScene(full, "last"), extra), true)
  }
})

test("insertion retains the original entry and links only an unbranched predecessor on request", () => {
  const p = manuscript()
  const before = structuredClone(p)
  const prologue = insertScene(p, scene("new"), position("", 0), true)
  checkOrder(prologue, ["new", "intro", "pier", "route", "end"])
  assert.equal(sceneStart(prologue), "intro")
  assert.deepEqual(prologue.scenes[0].choices, [])
  const branch = insertScene(p, scene("new"), position("act", 1), true)
  checkOrder(branch, ["intro", "pier", "new", "route", "end"])
  assert.deepEqual(branch.scenes[1].choices, p.scenes[1].choices)
  const nested = insertScene(p, scene("new"), position("leg", 1), true)
  checkOrder(nested, ["intro", "pier", "route", "new", "end"])
  assert.equal(nested.scenes[2].choices.length, 1)
  assert.equal(nested.scenes[2].choices[0].target, "new")
  assert.equal(nested.scenes[3].section, "The crossing")
  const unlinked = insertScene(p, scene("new"), position("future", 0))
  checkOrder(unlinked, ["intro", "pier", "route", "new", "end"])
  assert.equal(unlinked.scenes[3].section, "Landfall")
  assert.deepEqual(unlinked.scenes[2].choices, [])
  assert.deepEqual(p, before)
})

test("appending follows the final scene's parent even if a later group is empty", () => {
  const p = removeScene(manuscript(), "end")
  const next = addScene(p, scene("last"), true)
  checkOrder(next, ["intro", "pier", "route", "last"])
  assert.deepEqual(ids(siblings(next.outline, "leg")), ["route", "last"])
  assert.deepEqual(siblings(next.outline, "future"), [])
  assert.equal(next.scenes[2].choices[0].target, "last")
  assert.deepEqual(p.scenes[2].choices, [])
})

test("splitting inside a chapter preserves line metadata, links and the entry scene", () => {
  const p = { ...manuscript(), startSceneId: "pier" }
  const original = p.scenes[1]
  original.blocks.unshift(makeBlock("action", "The doors open."))
  assert.equal(canSplitAfter(original.blocks, 0), true)
  assert.equal(canSplitAfter(original.blocks, 1), false)
  assert.equal(canSplitAfter(original.blocks, 2), false)
  assert.equal(splitScene(p, "pier", original.blocks[1].id, "Detached direction"), p)
  const split = splitScene(p, "pier", original.blocks[0].id, " The call ")
  const [, head, tail] = split.scenes
  checkOrder(split, ["intro", "pier", tail.id, "route", "end"])
  assert.deepEqual(locate(split.outline, ref(tail.id)), position("act", 1))
  assert.equal(tail.title, "The call")
  assert.equal(sceneStart(split), "pier")
  assert.equal(head.choices[0].target, tail.id)
  assert.deepEqual(tail.choices, original.choices)
  assert.deepEqual(tail.blocks, original.blocks.slice(1))
  assert.equal(groupIndex(split.outline)[1].start, 3)
  assert.equal(splitScene(p, "pier", original.blocks[2].id, "Invalid"), p)
  assert.equal(splitScene(p, "missing", original.blocks[0].id, "Invalid"), p)
  assert.equal(splitScene(p, "pier", original.blocks[0].id, "  "), p)
  checkOrder(p, ["intro", "pier", "route", "end"])
})

test("removing a scene clears inbound choices and beat links, retaining the group and other beats", () => {
  const p = { ...manuscript(), startSceneId: "route" }
  const beat = (id, sceneId) => ({ id, sceneId, title: id, summary: "" })
  p.storylines = [
    {
      id: "arc",
      title: "Departure",
      summary: "",
      color: "#123456",
      status: "draft",
      beats: [beat("arrive", "pier"), beat("cross", "route")],
    },
  ]
  const before = structuredClone(p)
  const remaining = removeScene(p, "route")
  checkOrder(remaining, ["intro", "pier", "end"])
  assert.deepEqual(siblings(remaining.outline, "leg"), [])
  assert.deepEqual(remaining.scenes[1].choices, [])
  assert.deepEqual(remaining.scenes[0].choices, p.scenes[0].choices)
  assert.deepEqual(remaining.storylines[0].beats, [beat("arrive", "pier"), beat("cross", undefined)])
  assert.equal(sceneStart(remaining), "intro")
  assert.equal(sceneStart(removeScene(p, "intro")), "route")
  assert.deepEqual(p, before)
  const only = project(scene("only"))
  assert.equal(removeScene(only, "only"), only)
})

test("rollups count dialogue lines, words, choices and approved scenes exactly once", () => {
  const p = manuscript()
  const counts = metrics(p, p.outline)
  assert.equal(counts.size, 8)
  assert.deepEqual(counts.get("group/future"), { words: 0, lines: 0, choices: 0, approved: 0 })
  assert.deepEqual(counts.get("scene/pier"), { words: 3, lines: 1, choices: 1, approved: 0 })
  assert.deepEqual(counts.get("group/leg"), { words: 5, lines: 1, choices: 0, approved: 1 })
  assert.deepEqual(counts.get("group/act"), { words: 8, lines: 2, choices: 1, approved: 1 })
  assert.deepEqual(counts.get(""), { words: 10, lines: 2, choices: 3, approved: 2 })
  const moved = relocate(p, ref("route"), position("", 0))
  const after = metrics(moved, moved.outline)
  assert.deepEqual(after.get("group/act"), counts.get("scene/pier"))
  assert.deepEqual(after.get(""), counts.get(""))
})

test("collapsing groups keeps absolute scene numbers, sibling positions and full counts", () => {
  const p = manuscript()
  const rows = flattenOutline(p, p.outline, new Set(["leg"]))
  assert.deepEqual(
    rows.map(({ key, parent, position, depth, index, count }) => [
      key,
      parent,
      position,
      depth,
      index,
      count,
    ]),
    [
      ["scene/intro", "", 0, 0, 0, 1],
      ["group/act", "", 1, 0, 1, 2],
      ["scene/pier", "act", 0, 1, 1, 1],
      ["group/leg", "act", 1, 1, 2, 1],
      ["group/future", "act", 2, 1, 3, 0],
      ["scene/end", "", 2, 0, 3, 1],
    ],
  )
  const closed = flattenOutline(p, p.outline, new Set(["act", "leg"]))
  assert.deepEqual(keys(closed), ["scene/intro", "group/act", "scene/end"])
  assert.equal(closed[2].scene.id, "end")
  assert.equal(closed[2].index, 3)
})

test("search includes ancestor names, summaries, speaker, listener, tags and choice conditions", () => {
  const p = manuscript()
  for (const [query, expected] of [
    ["  DEPARTURE ", ["pier", "route"]],
    ["Strong WIND", ["route"]],
    ["Ellis", ["pier"]],
    ["Avery", ["pier", "route"]],
    ["lantern", ["pier"]],
    ["!storm", ["pier"]],
    ["walk away", ["intro"]],
    ["nowhere", []],
    ["  ", ids(p.scenes)],
  ])
    assert.deepEqual(ids(search(p, query)), expected, query)
})

test("matching descendants open their ancestor path temporarily and empty group hits remain discoverable", () => {
  const p = manuscript()
  const closed = new Set(["act", "leg"])
  const filtered = (query) => flattenOutline(p, p.outline, closed, new Set(ids(search(p, query))), query)
  const rows = filtered("strong wind")
  assert.deepEqual(keys(rows), ["group/act", "group/leg", "scene/route"])
  assert.deepEqual(
    rows.map((row) => row.matches),
    [false, true, true],
  )
  assert.equal(rows[0].count, 2)
  assert.equal(rows[2].index, 2)
  assert.deepEqual(keys(filtered("unwritten")), ["group/act", "group/future"])
  assert.deepEqual(filtered("unknown"), [])
  const approved = new Set(p.scenes.filter((s) => s.status === "final").map((s) => s.id))
  assert.deepEqual(keys(flattenOutline(p, p.outline, closed, approved)), [
    "scene/intro",
    "group/act",
    "group/leg",
    "scene/route",
  ])
  assert.deepEqual(keys(flattenOutline(p, p.outline, closed)), ["scene/intro", "group/act", "scene/end"])
  assert.deepEqual([...closed], ["act", "leg"])
})
