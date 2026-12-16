import assert from "node:assert/strict"
import test from "node:test"
import {
  categories,
  categoryLabel,
  elementLimit,
  hasTag,
  projectCategories,
  removeElement,
  removeTag,
  setElement,
  setTag,
  tagLimit,
  validTagAnchor,
} from "../src/breakdownModel.ts"
import { removeScene, splitScene } from "../src/model.ts"
import { removeEntry } from "../src/worldModel.ts"

const item = (id, name = "Pocket watch", category = "Props") => ({
  id,
  name,
  category,
  notes: "",
  owner: "",
  status: "planned",
})
const scene = { sceneId: "station" }
const span = { ...scene, blockId: "clock", start: 3, quote: "watch" }
const tag = (id, elementId, anchor) => ({ id, elementId, anchor, quantity: 1, notes: "" })
const two = { elements: [item("watch"), item("tick", "Ticking", "Sound")] }

test("category labels are localized at display time and custom categories are reusable", () => {
  const project = {
    elements: [item("a", "Clock", " props "), item("b", "Gust", "Weather"), item("c", "Mist", "WEATHER")],
  }
  assert.deepEqual(projectCategories(project), [...categories, "Weather"])
  assert.equal(
    categoryLabel("props", (key) => "local-" + key),
    "local-beProps",
  )
  assert.equal(
    categoryLabel("constructor", () => assert.fail()),
    "constructor",
  )
  assert.equal(project.elements[0].category, " props ")
})

test("element names are unique within each category after trimming and lowercasing", () => {
  const first = setElement({}, item("a", "Écharpe", "Wardrobe"))
  assert.equal(setElement(first, item("b", " écharpe ", " WARDROBE ")), first)
  const second = setElement(first, item("b", "Écharpe"))
  assert.equal(setElement(second, item("b", "Écharpe", "Wardrobe")), second)
  const edited = setElement(second, { ...second.elements[0], owner: "Ana", status: "ready" })
  assert.deepEqual(
    edited.elements.map((e) => e.id),
    ["a", "b"],
  )
  assert.equal(edited.elements[0].status, "ready")
  assert.equal(second.elements[0].status, "planned")
  assert.equal(edited.elements[1], second.elements[1])
})

test("UTF-8 byte limits apply independently to names, owner, notes and source excerpts", () => {
  const notes = "音".repeat(21844) + "\r\n\t."
  const owner = "📜".repeat(256)
  const full = { ...item("a", owner, owner), owner, notes }
  const project = setElement({}, full)
  assert.deepEqual(project.elements, [full])
  for (const patch of [
    { name: owner + "1" },
    { owner: owner + "1" },
    { notes: notes + "1" },
    { name: "\t" },
    { category: "  " },
    { owner: "A\nB" },
    { notes: "A\u0085B" },
    { entryId: "ghost" },
  ])
    assert.equal(setElement(project, { ...full, ...patch }), project)
  const quote = "📜".repeat(1024)
  assert.equal(validTagAnchor({ ...span, quote, start: 8388608 }), true)
  for (const anchor of [
    {},
    { ...scene, start: 0 },
    { ...scene, blockId: span.blockId },
    { ...span, quote: "  " },
    { ...span, quote: quote + "x" },
    { ...span, start: -1 },
    { ...span, start: 0.5 },
    { ...span, start: 8388609 },
  ])
    assert.equal(validTagAnchor(anchor), false)
})

test("whole scene and exact passage placements are independent and editable by ID", () => {
  const first = setTag(two, tag("one", "watch", scene))
  const project = setTag(first, tag("two", "watch", span))
  assert.equal(project.breakdown.length, 2)
  assert.equal(hasTag(project, "watch", scene, "one"), false)
  assert.equal(hasTag(project, "watch", span, "two"), false)
  assert.equal(hasTag(project, "watch", { ...span, sceneId: "elsewhere" }), true)
  assert.equal(hasTag(project, "watch", { ...span, start: 5 }), false)
  assert.equal(hasTag(project, "watch", { ...span, quote: "Watch" }), false)
  assert.equal(setTag(project, tag("three", "watch", scene)), project)
  assert.equal(setTag(project, tag("two", "watch", scene)), project)
  assert.equal(setTag(project, tag("three", "unknown", scene)), project)
  const three = setTag(project, tag("three", "tick", span))
  assert.equal(three.breakdown.length, 3)
  for (const quantity of [-1, 0, 0.5, 10000, NaN]) {
    assert.equal(setTag(three, { ...three.breakdown[0], quantity }), three)
  }
  const updated = setTag(three, { ...three.breakdown[0], quantity: 9999 })
  assert.equal(updated.breakdown[0].quantity, 9999)
  assert.equal(three.breakdown[0].quantity, 1)
  const fewer = removeTag(updated, "one")
  assert.equal(fewer.elements, updated.elements)
  assert.deepEqual(fewer.breakdown, three.breakdown.slice(1))
  const last = removeElement(three, "watch")
  assert.deepEqual(last.elements, [two.elements[1]])
  assert.deepEqual(last.breakdown, [three.breakdown[2]])
})

test("scene split moves text anchors, keeps scene tags and preserves placements on later deletion", () => {
  const project = {
    ...two,
    scenes: [
      {
        id: scene.sceneId,
        blocks: [
          { id: "opening", kind: "action", text: "The station." },
          { id: "clock", kind: "action", text: "📜 watch" },
        ],
        choices: [],
      },
    ],
    breakdown: [tag("one", "watch", scene), tag("two", "watch", span)],
  }
  const plain = splitScene(project, scene.sceneId, "opening", "Later")
  assert.equal(removeScene(plain, scene.sceneId).breakdown, project.breakdown)
  assert.equal(removeScene(plain, plain.scenes[1].id).breakdown, project.breakdown)
  const split = splitScene(project, scene.sceneId, "opening", "Later", {
    number: "",
    shots: [],
    freeShots: new Set(),
    beats: new Set(),
    copyAssets: false,
    copyCast: false,
  })
  const moved = { ...span, sceneId: split.scenes[1].id }
  assert.equal(split.scenes[1].blocks[0].id, moved.blockId)
  assert.equal(setTag(split, tag("three", "watch", moved)), split)
  assert.deepEqual(split.breakdown, [project.breakdown[0], tag("two", "watch", moved)])
  assert.deepEqual(project.breakdown[1].anchor, span)
  assert.equal(removeScene(split, scene.sceneId).breakdown, split.breakdown)
  assert.equal(removeScene(split, moved.sceneId).breakdown, split.breakdown)
})

test("deleting a World entry unlinks affected elements without deleting tags or altering undo state", () => {
  const world = { templates: [], entries: ["a", "b"].map((id) => ({ id, links: [] })) }
  const project = {
    world,
    elements: two.elements.map((e, i) => ({ ...e, entryId: world.entries[i].id })),
    breakdown: [tag("one", "watch", span)],
  }
  const after = removeEntry(project, "a")
  assert.deepEqual(after.elements[0], two.elements[0])
  assert.equal(after.elements[1], project.elements[1])
  assert.equal(after.breakdown, project.breakdown)
  assert.equal(project.elements[0].entryId, "a")
  assert.equal(removeEntry(project, "not-found"), project)
})

test("capacity prevents additions and still allows edits", () => {
  const project = {
    elements: Array.from({ length: elementLimit }, (_, i) => item(String(i), "Prop " + i)),
    breakdown: Array.from({ length: tagLimit }, (_, start) => tag("t" + start, "0", { ...span, start })),
  }
  assert.equal(setElement(project, item("extra")), project)
  assert.equal(setTag(project, tag("extra", "0", scene)), project)
  assert.equal(setElement(project, item("0")).elements[0].name, "Pocket watch")
  assert.equal(setTag(project, tag("t0", "0", scene)).breakdown[0].anchor, scene)
})
