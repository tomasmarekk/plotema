import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { outlineTree, sceneStart } from "../src/outline.ts"
import {
  cardData,
  cardDuration,
  noFilters,
  visibleCards,
  changeCards,
  createCard,
  orderIndex,
  orderOf,
  moveCards,
  bundleRange,
  toggleCards,
  compatibleOrder,
  differences,
  sameOrder,
} from "../src/cardModel.ts"

const seq = (order) => orderIndex(order).positions.map((r) => r.id)
test("move a discontiguous selection in script order across nested groups, preserving every scene", () => {
  const p = example()
  const { order, index } = cardData(p)
  const src = structuredClone(order)
  const next = moveCards(order, new Set(["reef", "log"]), { id: "watch", where: "before" })
  assert.deepEqual(order, src)
  assert.deepEqual(seq(next), ["log", "reef", "watch", "answer", "stairs", "list", "dark", "dawn"])
  assert.equal(compatibleOrder(index, next), true)
  assert.equal(orderIndex(next).byId.get("reef").parent, "call")
  assert.deepEqual(
    differences(index, orderIndex(next))
      .filter((d) => d.next.parent !== d.prior.parent)
      .map((d) => d.next.id),
    ["log", "reef"],
  )
  assert.equal(sameOrder(next, order), false)
  assert.equal(sameOrder(order, src), true)
  assert.equal(sceneStart(p), "watch")
  assert.deepEqual(Object.keys(order[0]).sort(), ["children", "id", "type"])
})
test("a move into an empty group or the root preserves hierarchy and rejects missing and selected targets", () => {
  const p = example()
  p.outline.push({ type: "group", id: "empty", title: "New act", children: [], kind: "act", summary: "" })
  const { order, index } = cardData(p)
  const ids = new Set(["watch", "answer"])
  const next = moveCards(order, ids, { where: "last", id: "empty" })
  assert.deepEqual(seq(next).slice(-2), ["watch", "answer"])
  assert.equal(orderIndex(next).byId.get("watch").parent, "empty")
  const first = moveCards(next, ids, { where: "first", id: "" })
  assert.equal(orderIndex(first).byId.get("answer").parent, "")
  assert.equal(compatibleOrder(index, first), true)
  for (const target of [
    { where: "before", id: "watch" },
    { where: "last", id: "missing" },
    { where: "after", id: "missing" },
  ])
    assert.equal(moveCards(order, ids, target), order)
  assert.equal(moveCards(order, new Set(["watch", "missing"]), { where: "last", id: "" }), order)
  assert.equal(moveCards(order, new Set(["log"]), { where: "after", id: "answer" }), order)
})
test("a saved order tolerates text revisions, but rejects stale membership and moved folders", () => {
  const p = example()
  const { index, order } = cardData(p)
  p.scenes[0].synopsis = "An earlier storm arrives."
  p.outline[0].title = "Another name"
  assert.equal(compatibleOrder(index, orderOf(p.outline)), true)
  assert.equal(compatibleOrder(index, [...order].reverse()), false)
  const wrong = structuredClone(order)
  wrong[0].children[0].id = "unknown"
  assert.equal(compatibleOrder(index, wrong), false)
  assert.equal(compatibleOrder(index, order.slice(1)), false)
  assert.equal(compatibleOrder(index, [...order, { type: "scene", id: "watch" }]), false)
})
test("range and visibility follow the current filtered order, with listeners, silent cast, beats and artwork", () => {
  const p = example()
  p.scenes[0].castIds = ["ida"]
  p.scenes[1].blocks[0].meta = { listener: "ida" }
  p.scenes[2].assetIds = ["voice", "photo"]
  p.assets = [
    { id: "voice", mime: "audio/wav" },
    { id: "photo", mime: "image/jpeg" },
  ]
  const d = cardData(p)
  assert.equal(d.cards.get("log").artwork.id, "photo")
  assert.equal(d.cards.get("answer").people.has("ida"), true)
  assert.equal(d.cards.get("watch").people.has("ida"), true)
  const rows = visibleCards(d, d.index, { ...noFilters, group: "call", speaker: "ida" }, new Set())
  assert.deepEqual(
    rows.map((x) => x.id),
    ["watch", "answer"],
  )
  assert.deepEqual(bundleRange(rows, "answer", "watch"), ["watch", "answer"])
  const marked = toggleCards(new Set(["log"]), bundleRange(rows, "answer", "watch"), true)
  assert.deepEqual(
    visibleCards(d, d.index, { ...noFilters, only: true, text: "the silence" }, marked).map((r) => r.id),
    ["watch"],
  )
  assert.equal(toggleCards(marked, ["watch"], false).has("watch"), false)
  assert.equal(marked.has("watch"), true)
  assert.equal(d.cards.get("stairs").incoming.length, 2)
})
test("seeding a draft connects one loose beat only and leaves the playable choices and other arcs intact", () => {
  const p = example()
  p.storylines[0].beats.push({ id: "loose", title: "Lights", description: "", status: "draft" })
  const seed = { storyId: p.storylines[0].id, beatId: "loose" }
  const opts = { title: "Lights", heading: "", synopsis: "Flicker.", status: "draft" }
  const { project, scene } = createCard(p, "answer", opts, seed)
  assert.equal(project.scenes[2].id, scene.id)
  assert.equal(cardData(project).index.byId.get(scene.id).parent, "verify")
  assert.equal(project.storylines[0].beats.at(-1).sceneId, scene.id)
  assert.equal(p.storylines[0].beats.at(-1).sceneId, undefined)
  assert.deepEqual(project.scenes[1].choices, p.scenes[1].choices)
  assert.equal(createCard(project, "answer", opts, seed), undefined)
  assert.equal(createCard(project, "missing", opts), undefined)
  assert.equal(createCard(project, "watch", { ...opts, title: "   " }), undefined)
})
test("bulk updates are immutable, restricted to marked scenes and idempotent", () => {
  const p = example(),
    ids = new Set(["log", "watch"]),
    story = p.storylines[0].id
  const next = changeCards(p, ids, "review", story)
  for (const [i, s] of next.scenes.entries()) {
    if (!ids.has(s.id)) {
      assert.equal(p.scenes[i], s)
      continue
    }
    assert.equal(s.status, "review")
    assert.equal(s.storylineIds.filter((id) => id === story).length, 1)
    assert.equal(s.blocks, p.scenes[i].blocks)
  }
  assert.equal(changeCards(next, ids, "review", story), next)
  assert.equal(changeCards(next, ids, "final", "bad"), next)
})
test("legacy repeated section names are independent, order positions and elapsed time remain stable", () => {
  const p = example()
  delete p.outline
  p.scenes.slice(0, 3).forEach((s, i) => (s.section = ["East", "West", "East"][i]))
  const order = orderOf(outlineTree(p))
  assert.deepEqual(
    order.slice(0, 3).map((n) => n.id),
    ["section-0", "section-1", "section-2"],
  )
  assert.equal(cardDuration(3600000 + 62499), "1:01:02")
  assert.equal(cardDuration(59999), "01:00")
})
