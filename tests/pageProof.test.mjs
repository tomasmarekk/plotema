import assert from "node:assert/strict"
import test from "node:test"
import { pageRange, pageScenes, printRequest, screenplaySource, selectProof } from "../src/pageProof.ts"
import { readingBlocks, readingCopy } from "../src/reading.ts"
import { example } from "../src/example.ts"
import { search, sceneLabel } from "../src/model.ts"

const options = { paper: "letter", includeTitle: true, showNumbers: true, contact: false }
function project() {
  const source = example()
  source.titlePage = { credit: "Written by", authors: "A. Writer", contact: "Private contact" }
  source.scenes[0].productionNumber = "010A"
  source.scenes[0].omitted = true
  source.scenes[0].heading = "INT. CLOSED SET"
  source.scenes[0].blocks[0].text = "Omitted text"
  source.scenes[1].pageBreakBefore = true
  source.scenes[1].blocks[0].pageBreakBefore = true
  return source
}
test("a print range excludes the cover and preserves original folios", () => {
  const layout = { pages: [0, 1, 2, 3, 4, 5].map((number) => ({ number, lines: [] })) }
  assert.deepEqual(selectProof(layout, "all", ""), layout.pages)
  assert.deepEqual(selectProof(layout, "title", ""), [layout.pages[0]])
  for (const offset of [0, 1]) {
    const view = { pages: layout.pages.slice(offset) }
    assert.deepEqual(
      selectProof(view, "range", " 01–2 , 4—5 ").map((p) => p.number),
      [1, 2, 4, 5],
    )
    assert.deepEqual(selectProof(view, "range", "2-4,4"), [])
    assert.equal(selectProof(view, "title", "").length, 1 - offset)
  }
  assert.deepEqual(pageRange("1, 3-4, 6, 8", 8), [1, 3, 4, 6, 8])
  assert.equal(pageRange("1–2000", 2000).length, 2000)
})
test("malformed and out-of-order page selections cannot expand to the full script", () => {
  for (const value of [
    "",
    "0",
    "0,1",
    "1,",
    "1, ,2",
    "-4",
    "3abc",
    "1.2",
    "2-1",
    "1,1",
    "2,1",
    "3-6",
    "6",
    "5000000",
    "1, 2–3–4",
    "1".repeat(4097),
  ])
    assert.equal(pageRange(value, 5), undefined, value)
  assert.equal(pageRange("1", 0), undefined)
  assert.equal(pageRange("1", 2001), undefined)
})
test("a range beginning mid-scene lists that scene at its first selected page", () => {
  const pages = [
    { number: 2, lines: [{}, { scene: 3 }, { scene: 4 }] },
    { number: 4, lines: [{ scene: 4 }, { scene: 5 }] },
  ]
  assert.deepEqual(
    [...pageScenes({ pages })],
    [
      [3, 2],
      [4, 2],
      [5, 4],
    ],
  )
})
test("the print request withholds contact data and all omitted content at the source", () => {
  const src = project()
  const before = structuredClone(src)
  const result = printRequest(src, src.scenes, 0, false, options)
  const copy = result.project
  assert.equal(copy.titlePage.authors, "A. Writer")
  assert.doesNotMatch(JSON.stringify(copy), /Private contact|Omitted text|The Night Watch|CLOSED SET/)
  assert.equal(copy.scenes[0].productionNumber, "010A")
  assert.equal(copy.scenes[0].omitted, true)
  assert.equal(copy.scenes[0].heading, "OMITTED")
  assert.equal(copy.scenes[1].pageBreakBefore, true)
  assert.equal(copy.scenes[1].blocks[0].pageBreakBefore, true)
  assert.equal(
    printRequest(src, src.scenes, 0, false, { ...options, contact: true }).project.titlePage.contact,
    "Private contact",
  )
  assert.equal(
    printRequest(src, src.scenes, 0, false, { ...options, contact: true, includeTitle: false }).project
      .titlePage,
    undefined,
  )
  assert.equal(screenplaySource(src, true, false).titlePage.contact, undefined)
  assert.equal(screenplaySource(src, false, true).titlePage, undefined)
  assert.deepEqual(src, before)
})
test("unissued scenes in a numbered project never acquire a label from the print range", () => {
  const src = project()
  const result = printRequest(src, src.scenes.slice(1), 1, false, options)
  assert.equal(result.firstSceneNumber, 2)
  assert.equal(result.showNumbers, false)
  assert.equal(sceneLabel(src.scenes[0], 0), "#010A")
  assert.equal(sceneLabel(src.scenes[1], 1), "02")
  assert.deepEqual(
    search(src, "#010a").map((s) => s.id),
    [src.scenes[0].id],
  )
})
test("repeated visits carry unique structural IDs without duplicate production labels", () => {
  const src = project()
  const route = [src.scenes[0], src.scenes[1], src.scenes[0]]
  const copy = readingCopy(src, route, true)
  assert.equal(new Set(copy.scenes.map((s) => s.id)).size, 3)
  assert.doesNotMatch(JSON.stringify(copy), /productionNumber|Private contact|Omitted text/)
  assert.equal(copy.scenes[2].heading, "OMITTED")
  assert.equal(printRequest(src, route, 0, true, options).showNumbers, true)
})
test("a manual page break repeats a cue that would have been suppressed", () => {
  const line = { kind: "dialogue", speaker: "actor", text: "Wait." }
  const rows = readingBlocks([line, line, { ...line, pageBreakBefore: true }])
  assert.deepEqual(
    rows.map((r) => r.cue),
    ["actor", undefined, "actor"],
  )
})
