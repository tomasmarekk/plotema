import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { readWorld } from "../src/scriptAtlasModel.ts"
import { savedBreakdown, breakdownPatch, breakdownRequest } from "../src/scriptBreakdownModel.ts"
import {
  inventory,
  indexBreakdown,
  groupTags,
  sortInventory,
  passage,
  acceptTags,
  markedRuns,
  updateElements,
  currentAnchor,
  canReattach,
} from "../src/breakdownIndex.ts"

const labels = (k) => k
const index = (p) =>
  indexBreakdown(
    p,
    p.breakdown.map(({ id, anchor: a }) => ({
      id,
      sceneId: a.sceneId,
      state: a.blockId ? "exact" : "scene",
      start: a.start,
      omitted: !!p.scenes.find((s) => s.id === a.sceneId)?.omitted,
    })),
  )
const filters = { query: "", category: "", status: "", omitted: false }

test("peak quantities do not sum repeated mentions or occurrences in different scenes", () => {
  const p = example()
  const tag = p.breakdown[0]
  p.breakdown.push({ ...tag, id: "repeat", quantity: 5, anchor: { sceneId: tag.anchor.sceneId } })
  const data = index(p)
  const result = inventory(data, filters, labels).find((row) => row.item.id === tag.elementId)
  assert.deepEqual([result.scenes, result.tags.length, result.peak], [2, 3, 5])
  const group = groupTags(data.byScene.get(tag.anchor.sceneId)).find((row) => row.item.id === tag.elementId)
  assert.equal(group.peak, 5)
  assert.equal(group.tags.length, 2)
  const scope = new Set(["dawn"])
  assert.deepEqual(
    inventory(data, { ...filters, scope, category: "PROPS" }, labels).map((r) => [r.item.id, r.peak]),
    [["fare-coins", 2]],
  )
  p.scenes.at(-1).omitted = true
  assert.equal(inventory(index(p), { ...filters, scope }, labels).length, 0)
  assert.equal(inventory(index(p), { ...filters, scope, omitted: true }, labels).length, 2)
})
test("filtered inventory includes unused assets without fabricating a production need and sorts numerically", () => {
  const p = example()
  p.elements.push(
    { ...p.elements[0], id: "aa", name: "Coin 10" },
    { ...p.elements[0], id: "bb", name: "Coin 2" },
  )
  const rows = inventory(index(p), { ...filters, query: " Coin ", status: "active" }, labels)
  assert.deepEqual(
    sortInventory(rows, "name", false, labels).map((r) => r.item.name),
    ["Bus fare coins", "Coin 2", "Coin 10"],
  )
  assert.equal(rows.at(-1).peak, 0)
  assert.equal(rows.at(-1).scenes, 0)
})
test("overlapping marks preserve Unicode, source offsets, whitespace and cross-run selections", () => {
  const p = example()
  const scene = p.scenes[0],
    line = scene.blocks[0]
  line.text = "  🪙 A coin at dawn\r\n"
  const a = passage(scene, line.id, 0, line.text.length)
  const b = passage(scene, line.id, 7, 12)
  assert.deepEqual([a.start, a.quote, b.start, b.quote], [2, "🪙 A coin at dawn", 7, "coin"])
  const rows = [a, b].map((anchor) => ({ check: { start: anchor.start }, tag: { anchor } }))
  const runs = markedRuns(line.text, rows)
  assert.equal(runs.map((r) => r.text).join(""), line.text)
  assert.equal(runs.find((r) => r.count === 2).text, "coin")
  assert.equal(passage(scene, line.id, 0, 2), undefined)
  assert.equal(passage(scene, line.id, 0, line.text.length + 1), undefined)
})
test("a stale or duplicate suggestion rejects the entire selection", () => {
  const p = example(),
    scene = p.scenes[0],
    id = p.elements[0].id
  const a = passage(scene, scene.blocks[0].id, 0, 3)
  const b = passage(scene, scene.blocks[1].id, 0, 4)
  for (const other of [a, { ...b, start: 3 }, { ...b, sceneId: "dawn" }, p.breakdown[0].anchor])
    assert.equal(acceptTags(p, id, [a, other]), p)
  const updated = acceptTags(p, id, [a, b])
  assert.equal(updated.breakdown.length, p.breakdown.length + 2)
  assert.equal(updated.scenes, p.scenes)
  assert.equal(updated.elements, p.elements)
  assert.equal(new Set(updated.breakdown.map((t) => t.id)).size, updated.breakdown.length)
  assert.equal(canReattach(updated, p.breakdown[0], a), false)
  const check = { start: 4, sceneId: "answer", state: "shifted" }
  assert.equal(currentAnchor({ tag: p.breakdown[0], check, place: index(p).scenes.get("answer") }).start, 4)
})
test("batch editing rejects stale selections and changes only the chosen elements", () => {
  const p = example()
  const ids = new Set(["fare-coins", "work-coat"])
  const updated = updateElements(p, ids, { owner: "  Lead ", status: "ready" })
  assert.equal(updated.breakdown, p.breakdown)
  assert.ok(updated.elements.slice(0, 2).every((e) => e.owner === "Lead" && e.status === "ready"))
  assert.equal(updated.elements[2], p.elements[2])
  assert.equal(updateElements(p, ids, { owner: "bad\nname" }), p)
  assert.equal(updateElements(p, new Set(["missing", "work-coat"]), { owner: "Lead" }), p)
  assert.equal(updateElements(updated, ids, { owner: "Lead" }), updated)
})

test("paged headings retain category filters, linked records, totals and passage order", async () => {
  const full = example()
  const { id, title, revision, elements, breakdown, characters, outline, world } = full
  const headers = full.scenes.map((s) => ({ ...s, blocks: [], choices: [] }))
  const catalog = {
    production: { elements, breakdown, characters, outline },
    world, targets: [], references: {}, protected: [], assets: [],
  }
  const { project } = await readWorld(
    id, title, revision, "breakdown",
    async (offset) => ({
      id, revision, total: headers.length, offset, rows: headers.slice(offset, offset + 4),
      catalog: offset === 0 ? catalog : undefined,
    }),
    () => {},
  )
  const expected = index(full)
  const actual = indexBreakdown(project, expected.rows.map(({ check, line }) => ({ ...check, line })))
  const summary = (rows) => rows.map(({ item, tags, ...stats }) => ({
    ...stats, item, uses: tags.map(({ tag, place, line }) => [tag, place.label, line]),
  }))
  for (const extra of [{}, { category: "props" }, { scope: new Set(["watch", "answer"]) }, { query: "art" }]) {
    const view = (i) => summary(sortInventory(inventory(i, { ...filters, ...extra }, labels), "peak", true, labels))
    assert.ok(view(expected).length > 0)
    assert.deepEqual(view(actual), view(expected))
  }
  assert.deepEqual(summary(groupTags(actual.rows)), summary(groupTags(expected.rows)))
  const base = savedBreakdown(project)
  const updated = updateElements(base, new Set(["log-page"]), { owner: "Continuity" })
  const tag = { ...breakdown[0], quantity: 11 }
  const next = { ...updated, breakdown: [tag, ...breakdown.slice(2)] }
  const draft = { elements: [updated.elements.find((e) => e.id === "log-page")], tags: [tag],
    removeTags: [breakdown[1].id], removeElements: [] }
  assert.deepEqual(breakdownPatch(base, next), draft)
  const query = { kind: "breakdownCheck" }
  assert.deepEqual(breakdownRequest(next, query), {
    action: "scriptBreakdown", payload: { id, revision, draft, query },
  })
  assert.deepEqual(breakdownRequest(full, query), { action: query.kind, payload: { project: full } })
  assert.throws(() => breakdownRequest(project, query), { code: "invalid" })
})

test("paged suggestions only accept matches from this preview on this draft", () => {
  const p = example()
  const a = passage(p.scenes[0], p.scenes[0].blocks[0].id, 0, 3)
  const base = savedBreakdown({ ...p, paged: true, scenes: p.scenes.map((s) => ({ ...s, blocks: [] })) })
  const preview = { source: base, matches: [a] }
  const id = "fare-coins"
  assert.equal(acceptTags(base, id, [a]), base)
  assert.equal(acceptTags(base, id, [{ ...a }], preview), base)
  assert.equal(acceptTags(base, id, [a, a], preview), base)
  const next = acceptTags(base, id, [a], preview)
  assert.equal(next.breakdown.length, p.breakdown.length + 1)
  assert.equal(acceptTags(next, "work-coat", [a], preview), next)
})
