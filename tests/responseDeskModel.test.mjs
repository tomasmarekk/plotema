import assert from "node:assert/strict"
import test from "node:test"
import {
  eventIssue,
  eventProblems,
  eventVariables,
  lineProblem,
  ms,
  replaceVariants,
  responseIndex,
  searchLines,
  validTime,
  variantIssue,
  withEvent,
} from "../src/responseDeskModel.ts"

const line = (id, text, speaker = "clerk", locales = []) => ({
  id,
  text,
  speaker,
  kind: "dialogue",
  meta: {
    translations: Object.fromEntries(locales.map((tag) => [tag, { text: "Translation", status: "draft" }])),
  },
})
const event = (id, variants = []) => ({
  id,
  key: "Station." + id,
  description: "",
  cooldownMs: 0,
  policy: "ordered",
  variants,
})
const variant = (id, ...lineIds) => ({ id, lineIds, priority: 0, once: false, cooldownMs: 0 })
const ids = (rows) => rows.map(({ block }) => block.id)

function station() {
  return {
    characters: [
      { id: "clerk", name: "Rae Hall" },
      { id: "traveler", name: "Jordan" },
    ],
    scenes: [
      {
        id: "station",
        title: "Ticket counter",
        blocks: [
          line("Cue.A", "Good morning.", "clerk", ["FR", "en-GB"]),
          { ...line("bell", "The bell rings."), kind: "action" },
          line("blank", " \t\u0000\n\u2003"),
          line("unknown", "Good evening.", "gone"),
          line("request", "One return ticket.", "traveler", ["fr"]),
        ],
      },
      { id: "cut", title: "Bus", omitted: true, blocks: [line("cut-line", "Wait.", "clerk", ["de"])] },
      { id: "track", title: "Platform", blocks: [line("last", "Last call.")] },
    ],
  }
}

test("the index preserves stale anchors for repair and offers only playable source lines", () => {
  const project = station()
  const index = responseIndex(project)
  assert.deepEqual(ids(index.available), ["Cue.A", "request", "last"])
  assert.deepEqual(index.locales, ["en-gb", "fr"])
  assert.equal(index.byId.get("Cue.A").scene, project.scenes[0])
  assert.equal(index.byId.get("request").name, "Jordan")
  for (const [id, problem] of [
    ["last", undefined],
    ["bell", "rsNotDialogue"],
    ["unknown", "rsNoSpeaker"],
    ["blank", "rsBlank"],
    ["cut-line", "rsOmitted"],
    ["deleted", "rsGone"],
  ]) {
    assert.equal(lineProblem(index, id), problem, id)
  }
  const draft = event("greet", [
    variant("greeting", "Cue.A", "request"),
    variant("alert", "bell", "unknown", "deleted"),
    variant("closing", "last", "cut-line"),
  ])
  assert.equal(eventProblems(index, draft), 2)
  project.scenes[1].omitted = false
  assert.equal(eventProblems(responseIndex(project), draft), 1)
})

test("search trims queries, matches speaker, scene and words, and respects exact stable IDs", () => {
  const index = responseIndex(station())
  const search = (text) => ids(searchLines(index, text))
  assert.deepEqual(search(" \n "), ["Cue.A", "request", "last"])
  assert.deepEqual(search("  raE hall "), ["Cue.A", "last"])
  assert.deepEqual(search("COUNTER"), ["Cue.A", "request"])
  assert.deepEqual(search("ReTurN"), ["request"])
  assert.deepEqual(search(" Cue.A "), ["Cue.A"])
  assert.deepEqual(search("cue.a"), [])
  assert.deepEqual(search("Cue."), [])
  assert.deepEqual(search("good"), ["Cue.A"])
  assert.deepEqual(search("translation"), [])
  assert.deepEqual(search("cut-line"), [])
})

test("seconds input accepts both decimal separators, retains milliseconds and enforces a one-day ceiling", () => {
  for (const [input, expected] of [
    ["0", 0],
    ["0,001", 1],
    ["12.3", 12300],
    ["12,34", 12340],
    ["1.001", 1001],
    ["86399.999", 86399999],
    ["86400,000", 86400000],
  ]) {
    assert.equal(ms(input), expected)
    assert.equal(validTime(ms(input)), true)
  }
  for (const value of ["", " ", "12.", ".5", "1.2.3", "1e2", "+2", "-1", "3,0001", "0x12"]) {
    assert.ok(Number.isNaN(ms(value)), value)
  }
  for (const value of [ms("86400.001"), -1, 0.1, Infinity, NaN]) assert.equal(validTime(value), false)
})

test("event keys, UTF-8 description size and the event count distinguish edits from new events", () => {
  const draft = event("entry")
  const check = (patch, events = []) => eventIssue(events, { ...draft, ...patch })
  assert.equal(check({ key: "A9-_." + "a".repeat(91), cooldownMs: 86400000 }), undefined)
  for (const key of ["", "9Entry", ".enter", "A B", "Entry/1", "A".repeat(97)]) {
    assert.equal(check({ key }), "rsKeyHelp", key)
  }
  assert.equal(check({ key: "STATION.ENTRY" }, [draft]), undefined)
  assert.equal(check({ id: "second", key: "sTaTiOn.EnTrY" }, [draft]), "rsKeyTaken")
  assert.equal(check({ description: "Résumé".repeat(511) + "\n\r\tNotes" }), undefined)
  assert.equal(check({ description: "Résumé".repeat(512) + "." }), "invalid")
  assert.equal(check({ description: "hidden\u007f" }), "invalid")
  assert.equal(check({ cooldownMs: 86400001 }), "invalid")
  const full = Array.from({ length: 1000 }, (_, i) => event(String(i)))
  assert.equal(check({}, full), "rsLimit")
  assert.equal(check({ id: "8" }, full), undefined)
  assert.equal(check({}, full.slice(1)), undefined)
})

test("response validation distinguishes damaged sources, invalid priority, time and typed rules", () => {
  const project = station()
  project.variables = [{ id: "open", name: "Open", kind: "switch", initial: 1 }]
  const index = responseIndex(project)
  const draft = variant("new", "Cue.A")
  const check = (patch) => variantIssue(project, event("test"), { ...draft, ...patch }, false, index)
  assert.equal(check({ lineIds: [] }), "rsNoLines")
  for (const id of ["bell", "unknown", "blank", "cut-line", "gone"]) {
    assert.equal(check({ lineIds: ["Cue.A", id] }), "rsMissing")
  }
  assert.equal(check({ lineIds: ["Cue.A", "Cue.A"] }), "invalid")
  for (const priority of [-1, 1.5, 1000, NaN]) assert.equal(check({ priority }), "invalid")
  assert.equal(check({ cooldownMs: 0.5 }), "invalid")
  const toggle = { variable: "open", op: "toggle", value: 0 }
  const logic = { mode: "all", tests: [{ variable: "open", op: "eq", value: 0 }], effects: [toggle] }
  assert.equal(check({ priority: 999, cooldownMs: 86400000, logic }), undefined)
  assert.equal(check({ logic: { ...logic, effects: [toggle, toggle] } }), "invalid")
  assert.equal(check({ logic: { ...logic, tests: [{ variable: "open", op: "gt", value: 0 }] } }), "invalid")
})

test("exchanges keep chosen order, bulk creates one ID per response and edits replace in place", () => {
  const source = event("entry", [variant("first", "last")])
  const draft = {
    ...variant("next", "request", "last", "Cue.A"),
    once: true,
    priority: 7,
    cooldownMs: 8000,
    logic: { mode: "all", tests: [], effects: [{ variable: "seen", op: "set", value: 1 }] },
  }
  let allocated = 0
  const nextId = () => "new-" + ++allocated
  const exchange = replaceVariants(source, draft, false, nextId)
  assert.deepEqual(exchange.variants, [source.variants[0], draft])
  assert.equal(allocated, 0)
  const split = replaceVariants(source, draft, true, nextId)
  assert.deepEqual(split.variants.slice(1), [
    { ...draft, lineIds: ["request"] },
    { ...draft, id: "new-1", lineIds: ["last"] },
    { ...draft, id: "new-2", lineIds: ["Cue.A"] },
  ])
  const edited = variant("new-1", "Cue.A", "request")
  const changed = replaceVariants(split, edited, false, nextId)
  assert.deepEqual(changed.variants, [split.variants[0], split.variants[1], edited, split.variants[3]])
  assert.equal(allocated, 2)
  assert.equal(source.variants.length, 1)
  assert.deepEqual(split.variants[2].lineIds, ["last"])
  const project = withEvent(withEvent(station(), split), event("exit"))
  assert.deepEqual(withEvent(project, changed).responses, [changed, event("exit")])
  assert.equal(project.responses[0], split)
})

test("bulk and exchange limits permit editing a full event in a full project", () => {
  const project = station()
  const blocks = Array.from({ length: 500 }, (_, i) => line("line-" + i, "Ticket."))
  project.scenes[0].blocks = blocks
  const index = responseIndex(project)
  const batch = (n) => variant("new", ...blocks.slice(0, n).map((b) => b.id))
  const check = (target, draft, bulk) => variantIssue(project, target, draft, bulk, index)
  const empty = event("empty")
  assert.equal(check(empty, batch(16), false), undefined)
  assert.equal(check(empty, batch(17), false), "rsLimit")
  assert.equal(check(empty, batch(500), true), undefined)
  const events = Array.from({ length: 20 }, (_, i) =>
    event(
      String(i),
      blocks.map((b) => variant(i + "-" + b.id, b.id)),
    ),
  )
  const full = events[0]
  assert.equal(check(full, batch(1), false), "rsLimit")
  project.responses = events
  assert.equal(check(full, full.variants[1], false), undefined)
  assert.equal(check(full, full.variants[1], true), "rsLimit")
  assert.equal(check(empty, batch(1), true), "rsLimit")
  events[1].variants.pop()
  assert.equal(check(empty, batch(2), true), "rsLimit")
  assert.equal(check(empty, batch(16), false), undefined)
  assert.equal(check(empty, batch(1), true), undefined)
})

test("rehearsal exposes distinct variables in project order including write-only effects", () => {
  const vars = ["count", "unused", "open", "seen"].map((id) => ({ id }))
  const logic = {
    mode: "any",
    tests: [{ variable: "open", op: "eq", value: 1 }],
    effects: [
      { variable: "count", op: "add", value: 1 },
      { variable: "seen", op: "set", value: 1 },
    ],
  }
  const entry = event("entry", [
    { ...variant("a", "Cue.A"), logic },
    { ...variant("b", "last"), logic },
  ])
  const exit = event("exit", [
    { ...variant("c", "last"), logic: { ...logic, tests: [{ variable: "unused", op: "eq", value: 0 }] } },
  ])
  const project = { variables: vars, responses: [entry, exit] }
  assert.deepEqual(eventVariables(project, entry), [vars[0], vars[2], vars[3]])
  assert.deepEqual(eventVariables(project, event("empty")), [])
  assert.deepEqual(eventVariables({}, entry), [])
})
