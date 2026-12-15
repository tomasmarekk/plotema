import test from "node:test"
import assert from "node:assert/strict"
import { pages, sectionNames, sections } from "../src/navigation.ts"
import {
  builtins,
  deleteSet,
  parseViewSets,
  reorderTabs,
  saveSet,
  tabsFor,
  validViewName,
  viewSetKey,
  visibleTabs,
} from "../src/viewSets.ts"

const empty = Object.freeze({ active: "all", custom: Object.freeze([]) })
const decode = (value) => parseViewSets(JSON.stringify(value))

test("the full set preserves toolbar order and every section offers Script exactly once", () => {
  const all = Object.freeze([...pages].reverse())
  assert.deepEqual(builtins, ["all", ...sectionNames])
  assert.deepEqual(tabsFor(empty, all), all)
  assert.deepEqual(tabsFor(empty, all, "removed"), all)
  for (const id of sectionNames) {
    const model = decode({ active: id })
    assert.equal(model.active, id)
    assert.deepEqual(tabsFor(model, all), ["script", ...sections[id].filter((page) => page !== "script")])
    assert.deepEqual(tabsFor(model, all, "all"), all)
  }
})

test("the local library and named users have separate, stable keys", () => {
  assert.equal(viewSetKey(), viewSetKey(undefined))
  assert.equal(viewSetKey("Writer"), viewSetKey("Writer"))
  assert.equal(
    new Set([viewSetKey(), viewSetKey("local"), viewSetKey("Writer"), viewSetKey("writer")]).size,
    4,
  )
})

test("decoding damaged or stale preferences recovers good sets without project targets", () => {
  for (const raw of [null, "", "{", "null", "[]", "true", '{"custom":{},"active":"lost"}'])
    assert.deepEqual(parseViewSets(raw), empty)
  const custom = [
    null,
    { id: 32, name: "Number", tabs: ["cards"] },
    { id: "old", name: "Retired", tabs: ["gone"] },
    { id: "bad", name: "Draft", tabs: "script" },
    { id: "all", name: "Override", tabs: ["map"] },
    { id: "navWrite", name: "Override", tabs: ["map"] },
    {
      id: "edit-1",
      name: "  Re\u0301vision ",
      tabs: [null, "timing", "gone", { id: "script" }, "dialogue", "timing"],
      sceneId: "intro",
    },
    { id: "edit-1", name: "Collision", tabs: ["map"] },
    { id: "edit-2", name: "RÉVISION", tabs: ["map"] },
    { id: "edit-3", name: "Desk", tabs: ["variables"] },
  ]
  const model = decode({ active: "edit-1", custom, projectId: "one" })
  assert.deepEqual(model, {
    active: "edit-1",
    custom: [
      { id: "edit-1", name: "Révision", tabs: ["timing", "dialogue"] },
      { id: "edit-3", name: "Desk", tabs: ["variables"] },
    ],
  })
  assert.equal(decode({ active: "edit-2", custom }).active, "all")
  assert.deepEqual(decode(model), model)
})

test("custom names count Unicode code points and compare canonical spellings without losing accents", () => {
  const model = saveSet(empty, "a", "Café", ["assets"])
  assert.equal(validViewName(" CAFÉ ", model), false)
  assert.equal(validViewName("Cafe\u0301", model), false)
  assert.equal(validViewName("Cafe", model), true)
  assert.equal(validViewName("Cafe\u0301", model, "a"), true)
  assert.equal(validViewName("🎬".repeat(48), model), true)
  for (const name of ["🎬".repeat(49), " ", "Two\nlines", "A\0B"])
    assert.equal(validViewName(name, model), false)
})

test("create, rename and delete preserve identity, order and other active sets", () => {
  const input = ["dialogue", "timing"]
  const first = saveSet(empty, "a", "  Session ", input)
  input.reverse()
  const both = saveSet(first, "b", "Draft", ["script"])
  const edited = saveSet(both, "a", "SESSION", ["assets", "timing"])
  assert.equal(both.active, "b")
  assert.equal(edited.active, "a")
  assert.deepEqual(first.custom[0], { id: "a", name: "Session", tabs: ["dialogue", "timing"] })
  assert.deepEqual(edited.custom, [{ id: "a", name: "SESSION", tabs: ["assets", "timing"] }, both.custom[1]])
  assert.deepEqual(deleteSet(both, "b"), { active: "all", custom: first.custom })
  assert.deepEqual(deleteSet(both, "a"), { active: "b", custom: [both.custom[1]] })
  assert.equal(deleteSet(both, "navProduce"), both)
  assert.equal(deleteSet(both, "gone"), both)
  assert.deepEqual(decode(edited), edited)
})

test("invalid saves leave the current selection and set list untouched", () => {
  const model = saveSet(empty, "a", "Desk", ["map"])
  for (const id of [...builtins, "", "bad id"]) assert.equal(saveSet(model, id, "Test", ["map"]), model)
  for (const tabs of [[], ["map", "map"], ["stories", "world"], null])
    assert.equal(saveSet(model, "a", "Test", tabs), model)
  assert.equal(saveSet(model, "a", " ", ["map"]), model)
  assert.equal(saveSet(model, "b", "dESk", ["map"]), model)
})

test("visiting a page outside the set shows a temporary tab without changing any saved tabs", () => {
  const model = saveSet(empty, "a", "Recording", ["dialogue", "timing"])
  const tabs = Object.freeze(tabsFor(model, pages))
  assert.deepEqual(visibleTabs(tabs, "characters"), ["dialogue", "timing", "characters"])
  assert.deepEqual(visibleTabs(tabs, "script"), ["dialogue", "timing", "script"])
  assert.deepEqual(visibleTabs(tabs, "dialogue"), ["dialogue", "timing"])
  assert.deepEqual(tabsFor(model, pages), ["dialogue", "timing"])
})

test("moving in either direction uses the original destination index without mutating the source", () => {
  const tabs = Object.freeze(["map", "variables", "objectives", "storyTests"])
  assert.deepEqual(reorderTabs(tabs, "map", "objectives"), ["variables", "objectives", "map", "storyTests"])
  assert.deepEqual(reorderTabs(tabs, "storyTests", "map"), ["storyTests", "map", "variables", "objectives"])
  assert.deepEqual(reorderTabs(tabs, "map", "map"), tabs)
  assert.deepEqual(reorderTabs(tabs, "script", "map"), tabs)
  assert.deepEqual(reorderTabs(tabs, "map", "script"), tabs)
})
