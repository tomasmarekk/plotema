import { test } from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { splitScene, makeBlock } from "../src/model.ts"
import {
  authorKey,
  byline,
  filterHistory,
  initialFilter,
  changedWording,
  wording,
  currentLine,
  localeOptions,
  restoreReason,
} from "../src/historyModel.ts"
import { inspectLine, affectedApprovals } from "../src/lineChanges.ts"
import { projectChanges } from "../src/projectChanges.ts"
import catalog from "../src/messages.json" with { type: "json" }

const t = (key) => catalog.ui[key].en
const alex = { kind: "account", username: "alex", displayName: "Alex Kim" }
const kit = { kind: "account", username: "kit", displayName: "Kit Cole" }
const rows = [
  { revision: 12, operation: "merge", author: kit },
  {
    revision: 2,
    author: alex,
    operation: "save",
    checkpoint: { author: kit, name: "Cast read", note: "Watch the fog signal" },
  },
  { revision: 1, author: { kind: "unknown" }, operation: "unknown" },
]
const find = (filter) => filterHistory(rows, { ...initialFilter, ...filter }, t).map((r) => r.revision)

test("history filters can distinguish the saver from the person filing a checkpoint", () => {
  assert.deepEqual(find({ query: "@kit cast FOG" }), [2])
  assert.deepEqual(find({ author: "@kit", checkpoints: true }), [])
  assert.deepEqual(find({ author: "@alex", checkpoints: true }), [2])
  assert.deepEqual(find({ query: "#2" }), [2])
  assert.deepEqual(find({ query: "changes merged" }), [12])
  assert.deepEqual(find({ action: "save" }), [2])
  assert.deepEqual(find({ oldest: true }), [1, 2, 12])
  assert.deepEqual(find({}), [12, 2, 1])
})

test("desktop, shared and unknown never collide with account display names or usernames", () => {
  const keys = new Set()
  for (const kind of ["desktop", "shared", "unknown"]) {
    keys.add(authorKey({ kind }))
    keys.add(authorKey({ ...alex, username: kind }))
    assert.ok(byline({ kind }, t))
  }
  assert.equal(keys.size, 6)
})

test("case-insensitive historical locales survive removal and keep separate authorship", () => {
  const now = { text: "Present", kind: "dialogue", translations: { ES: { text: "Ahora", status: "review" } } }
  const prior = {
    text: "Present",
    kind: "dialogue",
    translations: { "pt-BR": { text: "Ontem", status: "final" }, es: { text: "Ayer", status: "final" } },
  }
  const entry = { line: prior, changes: ["translations"], locales: ["pt-BR", "es"] }
  assert.deepEqual([...localeOptions(now, [entry], "es").values()], ["es", "pt-BR"])
  assert.equal(wording(prior, "PT-br"), "Ontem")
  assert.equal(wording(now, "es"), "Ahora")
  assert.equal(changedWording(entry, ""), false)
  assert.equal(changedWording(entry, "PT-br"), true)
  assert.equal(changedWording({ ...entry, locales: [] }, "es"), false)
  assert.equal(restoreReason(now, entry, "es"), undefined)
  assert.equal(restoreReason(now, entry, "pt-br"), undefined)
  assert.equal(restoreReason(now, entry, ""), "revSame")
  assert.equal(restoreReason(now, entry, "de"), "revNoText")
})

test("a move, production update or speaker reassignment does not confer wording credit", () => {
  for (const change of ["production", "context", "moved", "rules", "translations"]) {
    assert.equal(changedWording({ changes: [change], locales: [] }, ""), false)
  }
  assert.ok(changedWording({ changes: ["moved", "text"], locales: [] }, ""))
})

test("review guards distinguish a missing line, a type change and an empty source line", () => {
  const active = { kind: "action", text: "A bell rings." }
  const empty = { line: { kind: "action", text: "" } }
  assert.equal(restoreReason(undefined, empty, ""), "revMissing")
  assert.equal(restoreReason(active, {}, ""), "revNoText")
  assert.equal(restoreReason({ ...active, kind: "transition" }, empty, ""), "revKind")
  assert.equal(restoreReason(active, empty, ""), undefined)
})

test("follow the same block through a split and show the actual changed fields", () => {
  const a = example(),
    s = a.scenes[0]
  const b = splitScene(a, s.id, s.blocks[1].id, "Radio")
  const id = s.blocks[2].id
  assert.equal(currentLine(b, id).sceneTitle, "Radio")
  assert.equal(currentLine(a, id).text, currentLine(b, id).text)
  assert.equal(currentLine(b, s.choices[0].id).kind, "choices")
  assert.equal(currentLine(b, "unknown"), undefined)
  const fields = inspectLine(a, b, id, t)
  assert.ok(fields.some((f) => f.label === "scene" && f.after === "Radio"))
  assert.ok(!fields.some((f) => f.label === "text"))
})

test("show a reassignment even when the new performer has the same display name", () => {
  const a = example(),
    b = structuredClone(a)
  const line = b.scenes[0].blocks[2]
  const actor = b.characters.find((c) => c.id === line.speaker)
  b.characters.push({ ...actor, id: "new-actor" })
  line.speaker = "new-actor"
  const fields = inspectLine(a, b, line.id, t)
  assert.equal(fields.length, 1)
  assert.equal(fields[0].label, "speakerLabel")
  assert.match(fields[0].after, /new-actor/)
})

test("preview source resets and translated wording separately, including a parenthetical", () => {
  const p = example(),
    s = p.scenes[0]
  const line = s.blocks[2]
  const cue = makeBlock("parenthetical", "softly")
  s.blocks.splice(2, 0, cue)
  line.meta.translations = { fr: { text: "Salut", status: "final" }, es: { text: "Hola", status: "draft" } }
  const approval = {
    id: line.id,
    kind: "dialogue",
    speaker: "Eli Ward",
    status: true,
    pickup: true,
    locales: ["fr"],
  }
  assert.deepEqual(affectedApprovals(p, line.id, "replacement", ""), [approval])
  assert.deepEqual(affectedApprovals(p, cue.id, "urgently", ""), [approval])
  assert.deepEqual(affectedApprovals(p, cue.id, " softly ", ""), [])
  assert.deepEqual(affectedApprovals(p, line.id, "Buenos días", "es"), [
    { ...approval, status: false, pickup: false, locales: ["es"] },
  ])
  assert.deepEqual(affectedApprovals(p, s.choices[0].id, "replacement", ""), [])
  assert.equal(line.meta.voice, "recorded")
})

test("history distinguishes scene and paragraph breaks, including disabled flags and restored scenes", () => {
  const a = example(),
    b = structuredClone(a)
  const s = b.scenes[0]
  s.productionNumber = "007b"
  s.omitted = true
  s.pageBreakBefore = true
  s.blocks[2].pageBreakBefore = true
  const id = s.blocks[2].id
  const changed = inspectLine(a, b, id, t)
  assert.deepEqual(
    changed.map(({ label, before, after }) => [label, before, after]),
    [
      ["spNumber", "Unnumbered", "007b"],
      ["spOmitted", "Off", "On"],
      ["spBreak", "Off", "On"],
      ["spManual", "Off", "On"],
    ],
  )
  assert.deepEqual(
    inspectLine(b, a, id, t).map((row) => row.after),
    ["Unnumbered", "Off", "Off", "Off"],
  )
  assert.deepEqual(
    inspectLine(a, b, s.choices[0].id, t).map((row) => row.label),
    ["spNumber", "spOmitted", "spBreak"],
  )
  const structure = projectChanges(a, b, t)
  assert.equal(structure.length, 1)
  assert.match(
    structure[0].name,
    /The Night Watch.*Scene number Unnumbered → 007b.*Omitted Off → On.*Start on new page Off → On.*Manual page break None → 3/,
  )
})

test("the structure summary identifies each changed title-page field without repeating private values", () => {
  const a = example(),
    b = structuredClone(a)
  a.titlePage = { credit: "A film by", contact: "Production mailbox", authors: "A. Hill" }
  b.titlePage = {
    credit: "Written by",
    authors: "A. Hill",
    notes: "Reading draft",
    draftDate: "Blue",
    source: "Short story",
  }
  const summary = projectChanges(a, b, t)
  assert.deepEqual(summary, [
    { key: "edited", name: "Title page · Credit" },
    { key: "added", name: "Title page · Based on" },
    { key: "added", name: "Title page · Draft date" },
    { key: "removed", name: "Title page · Contact" },
    { key: "added", name: "Title page · Notes" },
  ])
  assert.ok(!JSON.stringify(summary).includes("Production mailbox"))
  assert.deepEqual(inspectLine(a, b, a.scenes[0].blocks[0].id, t), [])
})
