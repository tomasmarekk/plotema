import { test } from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { toFullDialogue, toPagedDialogue } from "../src/dialogueHandoff.ts"
import { dialogueRows } from "../src/grid.ts"
import { editColumn, gridSettings, productionColumns } from "../src/productionViewModel.ts"
import {
  afterFieldChange,
  catalog,
  changeLanguage,
  changedDialogue,
  defaultColumn,
  freshView,
  pinnedFirst,
  sameView,
  validSettings,
  viewRows,
} from "../src/dialogueView.ts"
import { saveLineValues, lineFieldUsage } from "../src/lineFields.ts"
import { inspectLine } from "../src/lineChanges.ts"
import { projectChanges } from "../src/projectChanges.ts"
import { mergeContext } from "../src/mergeContext.ts"
import { resultChanges } from "../src/mergeModel.ts"

const t = (k) => k
function project() {
  const p = example()
  p.lineFields = [
    { id: "order", name: "Priority", kind: "number" },
    { id: "voice", name: "Remote", kind: "switch" },
    {
      id: "cover",
      name: "Room",
      kind: "list",
      options: [
        { id: "A", name: "Studio 12" },
        { id: "B", name: "Studio 2" },
      ],
    },
    { id: "__proto__", name: "Notes", kind: "text" },
  ]
  const scene = p.scenes[0]
  p.scenes = [scene]
  const cells = [
    { voice: false, order: 0, cover: "A", ["__proto__"]: "Technical note" },
    { voice: true, order: 12, cover: "B" },
    { voice: false, order: 12, cover: "A" },
    { order: -1, cover: "B" },
    {},
  ]
  scene.blocks = cells.map((values, i) => ({
    id: "l" + i,
    speaker: p.characters[i % 2].id,
    kind: "dialogue",
    text: "Line " + i,
    meta: { values },
  }))
  return p
}
const defs = (p, locale = "") =>
  catalog(p, locale, t, { target: "Target", source: "Source", missing: "Missing" })
const view = (patch = {}) => ({ ...freshView(), ...patch })
const run = (p, s, changed) => viewRows(dialogueRows(p), s, defs(p, s.locale), changed).map((r) => r.id)
const rule = (column, op, value = "") => ({ column, op, value })
const match = (...groups) => view({ groups: groups.map((rules) => ({ rules })) })

test("distinguish missing, false and zero across independent AND groups", () => {
  const p = project()
  assert.deepEqual(
    run(
      p,
      match(
        [rule("field/voice", "is", "false"), rule("field/order", "gte", "1")],
        [rule("field/order", "is", "0")],
      ),
    ),
    ["l0", "l2"],
  )
  assert.deepEqual(run(p, match([rule("field/voice", "empty")])), ["l3", "l4"])
  assert.deepEqual(run(p, match([rule("field/order", "lt", "0")])), ["l3"])
  assert.deepEqual(run(p, match([rule("field/order", "not", "0")])), ["l1", "l2", "l3"])
  assert.deepEqual(run(p, match([rule("field/__proto__", "starts", "tech")])), ["l0"])
  assert.deepEqual(run(p, match([rule("field/__proto__", "filled")])), ["l0"])
  assert.ok(!validSettings(match([rule("field/order", "is", "0.1")]), defs(p)))
  assert.ok(!validSettings(match([rule("field/voice", "contains", "false")]), defs(p)))
})

test("renames keep stable filters and searches follow the displayed labels", () => {
  const p = project(),
    s = match([rule("field/cover", "is", "A"), rule("speaker", "is", p.characters[0].id)])
  p.characters[0].name = p.characters[1].name
  p.lineFields[2].options[0].name = "Chamber"
  assert.deepEqual(run(p, s), ["l0", "l2"])
  assert.deepEqual(run(p, view({ query: "chamber" })), ["l0", "l2"])
  assert.deepEqual(run(p, view({ query: "technical note" })), ["l0"])
  assert.notEqual(
    defs(p).get("speaker").options.get(p.characters[0].id),
    defs(p).get("speaker").options.get(p.characters[1].id),
  )
})

test("missing references invalidate the entire view, including permissive alternatives", () => {
  const p = project()
  for (const s of [
    match([rule("field/cover", "not", "removed")], [rule("text", "filled")]),
    match([rule("speaker", "not", "unknown")]),
    view({ speaker: "missing" }),
    view({ columns: [defaultColumn("field/gone")] }),
    view({ sorts: [{ column: "field/gone", direction: "descending" }] }),
    view({ columns: [] }),
    view({ columns: [{ id: "id", width: 19, pinned: false }] }),
    view({ since: 3 }),
    match([rule("translation", "empty")]),
  ])
    assert.deepEqual(run(p, s), [])
})

test("sort keys use natural labels and numeric values, with blanks last and stable ties", () => {
  const p = project()
  const sorts = [
    { column: "field/order", direction: "descending" },
    { column: "field/cover", direction: "descending" },
  ]
  assert.deepEqual(run(p, view({ sorts })), ["l2", "l1", "l0", "l3", "l4"])
  assert.deepEqual(run(p, view({ sorts: [{ column: "field/cover", direction: "ascending" }] })), [
    "l1",
    "l3",
    "l0",
    "l2",
    "l4",
  ])
  assert.deepEqual(
    p.scenes[0].blocks.map((b) => b.id),
    ["l0", "l1", "l2", "l3", "l4"],
  )
})

test("per-language queries preserve column order and size, missing targets stay explicit", () => {
  const p = project(),
    s = changeLanguage(view(), "es")
  p.scenes[0].blocks[0].meta.translations = { ES: { text: "Hello", status: "review" } }
  s.columns.find((c) => c.id === "translation").width = 333
  assert.deepEqual(changeLanguage(s, "de").columns, s.columns)
  assert.deepEqual(run(p, { ...s, status: "missing" }), ["l1", "l2", "l3", "l4"])
  const back = changeLanguage({ ...s, groups: [{ rules: [rule("translation", "filled")] }] }, "")
  assert.equal(validSettings(back, defs(p)), false)
  assert.equal(
    back.columns.some((c) => c.id === "translation"),
    false,
  )
  assert.ok(sameView(s, Object.fromEntries(Object.entries(s).reverse())))
  assert.ok(!sameView(s, { ...s, columns: s.columns.toReversed() }))
  const columns = s.columns.map((c) => ({ ...c, pinned: c.id === "speaker" || c.id === "status" }))
  assert.deepEqual(
    pinnedFirst(columns)
      .slice(0, 3)
      .map((c) => c.id),
    ["speaker", "status", "id"],
  )
})

test("a checkpoint includes changed translations, administrative fields, context and new lines", () => {
  const before = project(),
    after = structuredClone(before)
  const blocks = after.scenes[0].blocks
  blocks[0].meta.values = Object.fromEntries(Object.entries(blocks[0].meta.values).reverse())
  blocks[1].meta.tags = "rush"
  blocks[2].meta.values.order = 0
  blocks[3].meta.translations = { fr: { text: "New target", status: "draft" } }
  blocks.splice(4, 0, { id: "parent", kind: "parenthetical", speaker: "", text: "Dryly" })
  blocks.unshift({ id: "new", kind: "dialogue", speaker: "", text: "Opening" })
  const changes = changedDialogue(before, after)
  assert.deepEqual(run(after, view({ since: 1 }), changes), ["new", "l1", "l2", "l3", "l4"])
  assert.deepEqual(run(after, { ...match([rule("field/order", "is", "0")]), since: 1 }, changes), ["l2"])
})

test("show readable production fields in history and merge, including IDs named like asset keys", () => {
  const a = project(),
    b = structuredClone(a)
  b.scenes[0].blocks[0].meta.values.cover = "B"
  const delta = inspectLine(a, b, "l0", t)
  assert.equal(delta[0].name, "Room")
  assert.equal(delta[0].before, "Studio 12")
  assert.equal(delta[0].after, "Studio 2")
  const describe = mergeContext(a, a, b, t)
  const row = describe(resultChanges(a, b)[0])
  assert.equal(row.field, "Room")
  assert.equal(row.local, "Studio 12")
  assert.equal(row.latest, "Studio 2")
  assert.equal(row.localAsset, undefined)
  const dependency = describe({
    path: ["lineFields", "cover", "$values"],
    kind: "dependency",
    local: a.lineFields[2],
    latest: b.lineFields[2],
  })
  assert.match(dependency.latest, /Line 0 .*Studio 2/)
  b.lineFields[2].name = "Booth"
  assert.ok(projectChanges(a, b, t).some((change) => change.name.includes("Room → Booth")))
})

test("a paragraph can clear retained dialogue metadata without becoming a bulk dialogue target", () => {
  const p = project(),
    ids = new Set(["l0"]),
    clear = new Map([["voice", null]])
  p.scenes[0].blocks[0].kind = "action"
  assert.equal(lineFieldUsage(p, ids).total, 0)
  assert.equal(saveLineValues(p, ids, clear), p)
  assert.equal(lineFieldUsage(p, ids, "paragraph").counts.get("voice").value, false)
  const updated = saveLineValues(p, ids, clear, "paragraph")
  assert.equal(updated.scenes[0].blocks[0].meta.values.voice, undefined)
  assert.equal(updated.scenes[0].blocks[0].meta.values.order, 0)
})

test("promoting a reader filter retains both directions and incomplete translations", () => {
  const view = gridSettings("festival", {
    locale: "fr", speaker: { id: "a" }, listener: { id: "b" }, bothWays: true,
    voice: "pickup", translation: "unfinished",
  })
  const p = {
    scenes: [{ id: "s", title: "Day 1", status: "draft", blocks: [
      ["a", "b", "review"], ["b", "a"], ["b", "a", "final"], ["c", "a"], ["a", "b", "draft", "recorded"],
    ].map(([speaker, listener, status, voice = "pickup"], i) => ({
      id: String(i), speaker, kind: "dialogue", text: "Festival " + i,
      meta: { listener, voice, translations: status ? { fr: { text: "Fête", status } } : {} },
    })) }],
    characters: ["a", "b", "c"].map((id) => ({ id, name: id })),
  }
  const defs = catalog(p, "fr", t, { source: "Source", target: "French", missing: "Missing" })
  assert.equal(validSettings(view, defs), true)
  assert.deepEqual(viewRows(dialogueRows(p), view, defs).map((r) => r.id), ["0", "1"])
  assert.equal(editColumn(view, "fr"), "translation")
  assert.equal(view.speaker, "")
  assert.equal(view.groups.length, 2)
  assert.equal(view.columns.filter((c) => c.id === "translation").length, 1)
})

test("reflow keeps stored pins and widths intact and never edits a hidden column", () => {
  const view = freshView()
  view.columns = [
    { id: "voice", pinned: false, width: 130 },
    { id: "speaker", pinned: true, width: 120 },
    { id: "scene", pinned: true, width: 200 },
  ]
  assert.equal(editColumn(view), undefined)
  const narrow = productionColumns(view, 390)
  assert.equal(narrow.total, 534)
  assert.deepEqual(narrow.columns.map((c) => [c.id, c.left, c.sticky]), [
    ["speaker", 42, true], ["scene", 162, false], ["voice", 362, false],
  ])
  assert.equal(productionColumns(view, 1400).columns[1].sticky, true)
  assert.equal(view.columns[0].id, "voice")
  view.columns.push(defaultColumn("text"))
  assert.equal(editColumn(view,"de"), "text")
})

test("schema edits update live columns and sorts without changing saved layouts or broadening stale filters", () => {
  const view = freshView()
  const keep = { ...defaultColumn("field/b"), width: 201, pinned: true }
  view.columns = [defaultColumn("field/a"), keep]
  view.sorts = ["field/a", "field/b"].map((column) => ({ column, direction: "ascending" }))
  view.groups = [{ rules: [{ column: "field/a", op: "filled", value: "" }] }]
  const original = structuredClone(view)
  const before = [{ id: "a" }, { id: "b" }, { id: "hidden" }]
  const next = [{ id: "hidden" }, { id: "b" }, { id: "c" }]
  const updated = { ...view, ...afterFieldChange(view, before, next) }
  assert.deepEqual(updated.columns, [keep, defaultColumn("field/c")])
  assert.deepEqual(updated.sorts, [view.sorts[1]])
  assert.deepEqual(updated.groups, original.groups)
  assert.deepEqual(view, original)
  assert.deepEqual(afterFieldChange(view, before, []).columns, [defaultColumn("text")])
})

test("handoff carries a checked dialogue view and anchor by ID without sharing its mutable selection", () => {
  const view = { settings: { ...freshView(), query: "tide", since: 2 } }
  const sheet = {
    projectId: "draft", view, page: 2, checked: new Set(["early", "nowHidden"]),
    selected: "early", anchor: "last", includeOmitted: false,
  }
  assert.equal(toPagedDialogue("other", 7, sheet), undefined)
  const paged = toPagedDialogue("draft", 7, sheet)
  assert.equal(paged.scope.offset, 80)
  assert.equal(paged.scope.view, view)
  assert.equal(paged.scope.query, "tide")
  assert.equal(paged.scope.omitted, false)
  assert.equal(paged.anchor.id, "last")
  assert.equal(paged.revision, 7)
  assert.equal(paged.resumePage, true)
  assert.equal(toFullDialogue("other", paged), undefined)
  paged.unavailable = ["nowHidden"]
  paged.selected.add("late")
  const full = toFullDialogue("draft", paged)
  paged.selected.clear()
  assert.deepEqual([...sheet.checked], ["early", "nowHidden"])
  assert.deepEqual([...full.checked], ["early", "nowHidden", "late"])
  assert.equal(full.page, 2)
  assert.equal(full.anchor, "last")
  assert.equal(full.view, view)
  assert.equal(full.includeOmitted, false)
})

test("a reader conversation becomes equivalent two-way rules when returning to the full grid", () => {
  const filter = {
    locale: "fr", speaker: { id: "ida" }, listener: { id: "eli" }, bothWays: true, translation: "unfinished",
  }
  const full = toFullDialogue("draft", {
    id: "draft", revision: 3, selected: new Set(), unavailable: [],
    scope: { query: "quay", omitted: true, offset: 40, filter },
  })
  assert.deepEqual(full.view.settings, gridSettings("quay", filter))
  assert.equal(full.view.settings.groups.length, 2)
  assert.equal(full.page, 1)
  assert.equal(full.anchor, undefined)
  assert.equal(full.checked.size, 0)
})
