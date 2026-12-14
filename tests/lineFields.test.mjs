import { test } from "node:test"
import assert from "node:assert/strict"
import {
  invalidNames,
  lineFieldUsage,
  lineValueLabel,
  parseLineValue,
  saveLineFields,
  saveLineValues,
  schemaProblem,
  valueOfField,
} from "../src/lineFields.ts"

const note = { id: "notes", name: "Room notes", kind: "text" }
const cue = { id: "cue", name: "Cue", kind: "number" }
const sync = { id: "sync", name: "Lip sync", kind: "switch" }
const stage = {
  id: "stage",
  name: "Stage",
  kind: "list",
  options: [
    { id: "a", name: "Wild" },
    { id: "b", name: "ADR" },
    { id: "c", name: "Temp" },
  ],
}
const fields = [note, cue, sync, stage]
const empty = { scenes: [] }
const label = (key) => ({ offValue: "Off", onValue: "On" })[key]
function fixture() {
  return {
    id: "sample",
    revision: 5,
    lineFields: fields,
    scenes: [
      {
        id: "s1",
        blocks: [
          {
            id: "a",
            kind: "dialogue",
            text: "Ready?",
            speaker: "c",
            meta: {
              voice: "recorded",
              status: "final",
              tags: "test",
              listener: "d",
              direction: "Softly",
              translations: { fr: { text: "Prêt ?", status: "final" } },
              values: { sync: false, cue: 0, stage: "b", notes: "" },
            },
          },
          { id: "p", kind: "action", text: "Rain.", meta: { values: { stage: "a" } } },
        ],
      },
      {
        id: "s2",
        blocks: [
          {
            id: "b",
            kind: "dialogue",
            text: "Yes.",
            speaker: "d",
            meta: { values: { sync: false, stage: "b", cue: 5 } },
          },
          { id: "c", kind: "dialogue", text: "Wait.", speaker: "d" },
        ],
      },
      { id: "s3", blocks: [{ id: "d", kind: "dialogue", text: "Here.", speaker: "d" }] },
    ],
  }
}

test("schema caps, field IDs, case-insensitive trimmed names and Unicode scalar limits", () => {
  const make = (n) => Array.from({ length: n }, (_, i) => ({ ...note, id: "id" + i, name: "Field " + i }))
  assert.equal(schemaProblem(empty, make(32)), undefined)
  assert.equal(schemaProblem(empty, make(33)), "worldLimit")
  const emoji = "🎬".repeat(64)
  assert.equal(schemaProblem(empty, [{ ...cue, name: emoji }]), undefined)
  for (const name of ["", "  ", "Cue\n", "\ud800", emoji + " ", emoji + "A"]) {
    assert.ok(schemaProblem(empty, [{ ...cue, name }]))
  }
  for (const id of ["", "a b", "a/b", "a".repeat(129)]) assert.ok(schemaProblem(empty, [{ ...cue, id }]))
  assert.ok(schemaProblem(empty, [note, { ...cue, id: note.id }]))
  const duplicates = [
    { ...note, name: " Café " },
    { ...cue, name: "CAFÉ" },
  ]
  assert.deepEqual(invalidNames(duplicates), new Set(["notes", "cue"]))
  assert.ok(schemaProblem(empty, duplicates))
  assert.ok(schemaProblem(empty, [{ ...cue, kind: "paragraph" }]))
})

test("only list fields have options and every option has a distinct ID and title within its list", () => {
  const items = (n) => Array.from({ length: n }, (_, i) => ({ id: String(i), name: "Item " + i }))
  const check = (options) => schemaProblem(empty, [{ ...stage, options }])
  for (const count of [2, 64]) assert.equal(check(items(count)), undefined)
  for (const bad of [
    undefined,
    [],
    items(1),
    items(65),
    [...items(2), { id: "x", name: " item 1 " }],
    [...items(2), { id: "1", name: "Repeated ID" }],
    [...items(2), { id: "three", name: "\u0000" }],
  ])
    assert.ok(check(bad))
  assert.ok(schemaProblem(empty, [{ ...sync, options: items(2) }]))
  assert.equal(schemaProblem(empty, [stage, { ...stage, id: "next", name: "Next stage" }]), undefined)
})

test("usage includes retained fields on other paragraph types and protects zero, false and empty text", () => {
  const p = fixture(),
    { counts } = lineFieldUsage(p)
  assert.equal(counts.get("notes").filled, 1)
  assert.equal(counts.get("sync").filled, 2)
  assert.deepEqual(
    counts.get("stage").options,
    new Map([
      ["b", 2],
      ["a", 1],
    ]),
  )
  for (const field of fields) {
    assert.equal(
      saveLineFields(
        p,
        fields.filter((f) => f !== field),
      ),
      p,
    )
    assert.equal(
      saveLineFields(
        p,
        fields.map((f) =>
          f === field ? { id: f.id, name: f.name, kind: f === note ? "switch" : "text" } : f,
        ),
      ),
      p,
    )
  }
  for (const option of ["a", "b"]) {
    const draft = [note, cue, sync, { ...stage, options: stage.options.filter((o) => o.id !== option) }]
    assert.equal(schemaProblem(p, draft), "wtProtected")
    assert.equal(saveLineFields(p, draft), p)
  }
})

test("schema reordering, renaming and removing an unused item never rewrites line data", () => {
  const p = fixture()
  const renamed = {
    ...stage,
    name: "  Studio  ",
    options: [
      { id: "b", name: "  Booth  " },
      { id: "a", name: "Field" },
    ],
  }
  const next = saveLineFields(p, [renamed, note, cue, sync])
  assert.equal(next.scenes, p.scenes)
  assert.equal(next.lineFields[0].name, "Studio")
  const block = p.scenes[0].blocks[0]
  assert.equal(lineValueLabel(next.lineFields[0], valueOfField(block, "stage"), label), "Booth")
  assert.equal(lineValueLabel(stage, valueOfField(block, "stage"), label), "ADR")
  assert.equal(lineValueLabel(cue, valueOfField(block, "cue"), label), "0")
  assert.equal(lineValueLabel(sync, valueOfField(block, "sync"), label), "Off")
  assert.equal(lineValueLabel(sync, true, label), "On")
  assert.equal(lineValueLabel(sync, undefined, label), "")
})

test("bulk prefill distinguishes missing, mixed and common values without truthiness tests", () => {
  const p = fixture()
  const { counts, total } = lineFieldUsage(p, new Set(["a", "b"]))
  assert.equal(total, 2)
  assert.equal(counts.get("sync").value, false)
  assert.equal(counts.get("stage").value, "b")
  assert.equal(counts.get("cue").mixed, true)
  assert.equal(counts.get("cue").value, undefined)
  assert.equal(counts.get("notes").mixed, true)
  assert.equal(counts.get("notes").filled, 1)
  assert.equal(lineFieldUsage(p, new Set(["a"])).counts.get("notes").value, "")
  assert.equal(lineFieldUsage(p, new Set(["c"])).counts.size, 0)
  assert.equal(lineFieldUsage(p, new Set(["p", "unknown"])).total, 0)
})

test("input parsing is strict and clearing is distinct from every supported stored value", () => {
  for (const f of fields) assert.equal(parseLineValue(f, null), null)
  assert.equal(parseLineValue(cue, " 0 "), 0)
  assert.equal(parseLineValue(cue, "-1000000000"), -1e9)
  assert.equal(parseLineValue(cue, "+1000000000"), 1e9)
  for (const raw of ["", "  ", "1.5", "1e2", "0xff", "-1000000001", "1000000001"])
    assert.equal(parseLineValue(cue, raw), undefined)
  assert.equal(parseLineValue(sync, "false"), false)
  assert.equal(parseLineValue(sync, "true"), true)
  assert.equal(parseLineValue(sync, "0"), undefined)
  assert.equal(parseLineValue(stage, "ADR"), undefined)
  assert.equal(parseLineValue(stage, "b"), "b")
  const max = "🎬".repeat(4096)
  for (const raw of [max, "", " \t ", "a\nb\rc"]) assert.equal(parseLineValue(note, raw), raw)
  for (const raw of [max + "X", "\0", "\u0085", "\u000b", "\u007f", "\udfff"])
    assert.equal(parseLineValue(note, raw), undefined)
})

test("one scoped update across scenes preserves identities, untouched values and production metadata", () => {
  const p = fixture(),
    original = structuredClone(p)
  const next = saveLineValues(
    p,
    new Set(["c", "a"]),
    new Map([
      ["cue", 12],
      ["stage", "a"],
      ["sync", false],
      ["notes", null],
    ]),
  )
  assert.deepEqual(p, original)
  const first = next.scenes[0].blocks[0],
    third = next.scenes[1].blocks[1]
  assert.deepEqual(first.meta, {
    ...p.scenes[0].blocks[0].meta,
    values: { cue: 12, stage: "a", sync: false },
  })
  assert.deepEqual(third.meta.values, first.meta.values)
  assert.equal(next.scenes[0].blocks[1], p.scenes[0].blocks[1])
  assert.equal(next.scenes[1].blocks[0], p.scenes[1].blocks[0])
  assert.equal(next.scenes[2], p.scenes[2])
  assert.equal(next.lineFields, p.lineFields)
  assert.equal(saveLineValues(next, new Set(["a"]), new Map([["cue", 12]])), next)
})

test("clearing the final value removes empty containers and permits schema changes", () => {
  const p = fixture()
  const cleared = saveLineValues(p, new Set(["a", "b"]), new Map(fields.map((f) => [f.id, null])))
  assert.equal("values" in cleared.scenes[0].blocks[0].meta, false)
  assert.equal(cleared.scenes[0].blocks[0].meta.status, "final")
  assert.equal("meta" in cleared.scenes[1].blocks[0], false)
  assert.equal(schemaProblem(cleared, [stage]), undefined)
  assert.equal(schemaProblem(cleared, []), "wtProtected")
})

test("invalid types, unknown items and stale selections abort every selected edit", () => {
  const p = fixture()
  for (const [id, value] of [
    ["unknown", null],
    ["stage", "z"],
    ["cue", 1.3],
    ["cue", 1e9 + 1],
    ["sync", 0],
    ["notes", false],
  ]) {
    assert.equal(
      saveLineValues(
        p,
        new Set(["a", "c"]),
        new Map([
          ["notes", "other"],
          [id, value],
        ]),
      ),
      p,
    )
  }
  for (const ids of [[], ["a", "p"], ["c", "missing"]]) {
    assert.equal(saveLineValues(p, new Set(ids), new Map([["cue", 16]])), p)
  }
})

test("legal field IDs that overlap built-in property names behave like ordinary keys", () => {
  const p = fixture()
  p.lineFields.push(
    { ...note, id: "__proto__", name: "Label" },
    { ...cue, id: "constructor", name: "Number" },
  )
  assert.equal(valueOfField(p.scenes[0].blocks[0], "constructor"), undefined)
  const next = saveLineValues(
    p,
    new Set(["a"]),
    new Map([
      ["__proto__", "private"],
      ["constructor", 0],
    ]),
  )
  const b = next.scenes[0].blocks[0]
  assert.equal(valueOfField(b, "__proto__"), "private")
  assert.equal(valueOfField(b, "constructor"), 0)
  assert.equal(Object.getPrototypeOf(b.meta.values), Object.prototype)
})
