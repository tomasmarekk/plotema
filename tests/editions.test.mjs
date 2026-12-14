import assert from "node:assert/strict"
import test from "node:test"
import {
  labeledPages,
  selectEdition,
  indexEdition,
  nextEditionRequest,
  colorKey,
  editionColors,
} from "../src/editions.ts"
import { readFileSync } from "node:fs"
const labels = ["Title", "1", "1AA", "1A", "1B", "2", "3"]
const pages = labels.map((label, number) => ({ label, number, lines: [] }))
const script = {
  layout: { pages },
  scenes: [],
  changes: ["unchanged", "revised", "inserted", "unchanged", "unchanged", "omitted", "revised"].map(
    (kind, number) => ({ kind, number }),
  ),
}
const subset = (value) => labeledPages(pages, value).map((p) => p.label)
test("a label interval includes locked inserts in physical script order", () => {
  assert.deepEqual(subset(" 1–1b, 3 "), ["1", "1AA", "1A", "1B", "3"])
  assert.deepEqual(subset("title,1aa-2"), ["Title", "1AA", "1A", "1B", "2"])
  assert.deepEqual(subset("1AA, 1A, 2—3"), ["1AA", "1A", "2", "3"])
  assert.deepEqual(subset("1AA"), ["1AA"])
})
test("invalid selections never expand to a valid but unintended delivery", () => {
  for (const bad of [
    "",
    " ",
    ",",
    "1,",
    "1,0",
    "01",
    "1A-1AA",
    "1AA-",
    "1A--1B",
    "1A–3,2",
    "1,1",
    "2–missing",
    "2–3–4",
    "1C",
    "0",
    "1,1AA-xyz",
    " ".repeat(8192) + "1",
  ])
    assert.deepEqual(subset(bad), [], bad)
  assert.deepEqual(labeledPages(pages.slice(1), "title"), [])
})
test("changed pages include new and omitted sheets but skip carried revision marks", () => {
  assert.deepEqual(
    selectEdition(script, "changes", "").map((p) => p.label),
    ["1", "1AA", "2", "3"],
  )
  assert.equal(selectEdition(script, "all", ""), pages)
  assert.deepEqual(selectEdition(script, "range", "1AA-1A"), [pages[2], pages[3]])
  assert.deepEqual(
    selectEdition(
      { ...script, changes: script.changes.map((c) => ({ ...c, kind: "unchanged", marks: 4 })) },
      "changes",
      "",
    ),
    [],
  )
})
test("a page search includes every visible scene including dialogue continued from an earlier page", () => {
  const source = structuredClone(script)
  source.scenes = [
    { id: "a", title: "Morning", productionNumber: "013C" },
    { id: "b", title: "The Tide" },
  ]
  source.layout.pages[1].lines = [
    { kind: "dialogue", scene: 0, text: "Wait for the ferry." },
    { kind: "heading", scene: 1, text: "EXT. NORTH PIER" },
    { kind: "heading", scene: 1, text: "- NIGHT" },
    { kind: "revision", text: "BLUE" },
  ]
  const row = indexEdition(source)[1]
  assert.equal(row.first.title, "Morning")
  assert.match(row.search, /#013c/)
  assert.match(row.search, /north pier - night/)
  assert.match(row.search, /the tide/)
  assert.doesNotMatch(row.search, /ferry|blue/)
})
test("a plan identifies two independent versions and sends no text or page geometry", () => {
  const project = {
    id: "p",
    revision: 9,
    titlePage: { contact: "Private contact" },
    scenes: [{ notes: "Private notes" }],
  }
  const draft = {
    name: "Table read",
    base: 2,
    paper: "a4",
    color: "blue",
    date: "2025-03-19",
    includeTitle: true,
    showNumbers: false,
  }
  assert.deepEqual(nextEditionRequest(project, 2, draft), { ...draft, id: "p", revision: 9, latest: 2 })
  assert.equal(nextEditionRequest(project, 2, { ...draft, base: null }).base, null)
})
test("all print colors have labels in every supported interface language", () => {
  const catalog = JSON.parse(readFileSync(new URL("../src/messages.json", import.meta.url), "utf8"))
  assert.equal(new Set(Object.values(editionColors)).size, 10)
  for (const color of Object.keys(editionColors)) {
    for (const lang of Object.keys(catalog.languages)) assert.ok(catalog.ui[colorKey(color)][lang])
  }
})
