import assert from "node:assert/strict"
import test from "node:test"
import { suggestionCache } from "../src/writingSuggestions.ts"

const script = {
  id: "station",
  characters: [
    { id: "outside", name: "Rae Adler" },
    { id: "speaker", name: "Rae Coleman" },
    { id: "listener", name: "Rae Stone", profile: { aliases: "Chief Stone, R.S." } },
    { id: "extra", name: "Rae Nash" },
    { id: "pilot", name: "Élodie" },
    { id: "porter", name: "李明" },
  ],
  locations: [
    { id: "inn", name: "Ferry Lodge" },
    { id: "pier", name: "Ferry House" },
  ],
  world: {
    entries: [
      { name: "Blue train", links: [] },
      { name: "Blue bell", links: [{ kind: "scene", target: "pier-scene" }] },
    ],
  },
  scenes: [
    {
      id: "pier-scene",
      heading: "",
      castIds: ["extra"],
      locationId: "pier",
      blocks: [
        { id: "current", kind: "dialogue", text: "", speaker: "speaker", meta: { listener: "listener" } },
      ],
    },
    {
      id: "arrival",
      heading: "EXT. Ferry House - NIGHT #6B#",
      blocks: [
        { id: "soft", kind: "parenthetical", text: "in a whisper" },
        { id: "cut", kind: "transition", text: "WIPE TO:" },
      ],
    },
  ],
}

// The marker denotes the original textarea caret. Match ranges are UTF-16
// offsets, so rebuilding the result here also checks preservation of the tail.
function complete(kind, marked, { project = script, manual = false, suggest = suggestionCache() } = {}) {
  const caret = marked.indexOf("|")
  assert.notEqual(caret, -1)
  const text = marked.replace("|", "")
  const [first, ...others] = project.scenes
  const line = kind === "heading" ? undefined : Object.freeze({ ...first.blocks[0], kind, text })
  const scene = Object.freeze(
    line ? { ...first, blocks: [line, ...first.blocks.slice(1)] } : { ...first, heading: text },
  )
  const next = { ...project, scenes: [scene, ...others] }
  return suggest(next, scene, line, caret, manual).map((s) => {
    assert.ok(s.start >= 0 && s.start <= caret)
    if (s.end !== caret) {
      assert.equal(s.end, caret + 1)
      assert.match(text[caret], /^[.:]$/)
    }
    return { ...s, result: text.slice(0, s.start) + s.insert + text.slice(s.end) }
  })
}

const match = (rows, text) => rows.find((row) => row.word.text === text)

test("scene cast and linked records outrank unrelated records, with the addressee first in dialogue", () => {
  const rows = complete("dialogue", "Tell Ra|.")
  const names = rows.map((s) => s.word.text)
  assert.equal(names[0], "Rae Stone")
  assert.ok(names.includes("Rae Adler"))
  assert.ok(names.includes("Rae Nash"))
  assert.ok(names.indexOf("Rae Nash") < names.indexOf("Rae Adler"))
  assert.equal(complete("action", "The Bl| rings.")[0].result, "The Blue bell rings.")
  assert.equal(complete("heading", "EXT. Fer|")[0].result, "EXT. Ferry House")
})

test("a chosen alias replaces only the phrase at the caret and never assigns a speaker", () => {
  const before = structuredClone(script)
  const result = match(complete("dialogue", "Call Chief St|, now."), "Chief Stone")
  assert.equal(result.word.detail, "Rae Stone")
  assert.equal(result.result, "Call Chief Stone, now.")
  assert.equal(result.start, "Call ".length)
  assert.deepEqual(script, before)
})

test("exact abbreviations win even beyond a crowded first page of saved prefix matches", () => {
  const project = {
    ...script,
    writingTerms: [
      ...Array.from({ length: 10 }, (_, i) => ({ id: "ed-" + i, kind: "phrase", text: "Edward " + i })),
      { id: "desk", kind: "phrase", text: "Engineering Desk", shortcut: "ed" },
    ],
  }
  const rows = complete("action", "Visit ed|.", { project })
  assert.equal(rows[0].result, "Visit Engineering Desk.")
  assert.equal(rows.filter((item) => item.word.text === "Engineering Desk").length, 1)
  assert.equal(new Set(rows.map((item) => item.result)).size, rows.length)
})

test("one typed Latin letter requires an exact shortcut or a manual request", () => {
  const project = {
    ...script,
    writingTerms: [
      { id: "shift", kind: "phrase", text: "Night shift", shortcut: "r" },
      { id: "clock", kind: "phrase", text: "Old clock", shortcut: "rm" },
    ],
  }
  assert.deepEqual(complete("dialogue", "r|"), [])
  assert.deepEqual(
    complete("dialogue", "r|", { project }).map((row) => row.insert),
    ["Night shift"],
  )
  assert.ok(match(complete("dialogue", "r|", { manual: true }), "Rae Stone"))
})

test("heading completion offers entire previous headings or just a location, without a scene number", () => {
  const rows = complete("heading", "EXT. Fer|")
  const full = match(rows, "EXT. Ferry House - NIGHT")
  assert.equal(full.start, 0)
  assert.equal(full.word.kind, "heading")
  assert.equal(full.result, "EXT. Ferry House - NIGHT")
  const place = match(rows, "Ferry House")
  assert.equal(place.start, "EXT. ".length)
  assert.equal(place.word.kind, "place")
  const mid = complete("heading", "INT. Fer| - DUSK #7B#")
  assert.equal(match(mid, "Ferry House").result, "INT. Ferry House - DUSK #7B#")
  assert.ok(mid.every((row) => row.word.kind !== "heading"))
  assert.equal(match(complete("heading", "EX|"), "EXT.").result, "EXT. ")
})

test("a partial time replaces only the final segment after the last separator", () => {
  for (const dash of ["-", "–", "—"]) {
    const prefix = "INT./EXT. St-Denis - South Hall " + dash + " "
    const rows = complete("heading", prefix + "NI| #7B#")
    assert.equal(match(rows, "NIGHT").start, prefix.length)
    assert.equal(match(rows, "NIGHT").result, prefix + "NIGHT #7B#")
  }
})

test("headings and transitions cannot double existing punctuation after the caret", () => {
  for (const [kind, marked, suffix] of [
    ["heading", "EX|. Ferry House - NIGHT", ". Ferry House - NIGHT"],
    ["heading", "in|. Waiting Room", ". Waiting Room"],
    ["transition", "cut to|:", ":"],
    ["transition", "FADE OU|.", "."],
  ]) {
    for (const manual of [false, true]) {
      for (const { result } of complete(kind, marked, { manual })) {
        assert.ok(result.endsWith(suffix), result)
        assert.doesNotMatch(result, /\.\.|::/)
      }
    }
  }
})

test("manual completion after a time separator prioritizes times over the linked location", () => {
  const rows = complete("heading", "INT. Ferry House - |", { manual: true })
  assert.equal(rows[0].word.kind, "time")
  assert.equal(rows[0].start, "INT. Ferry House - ".length)
})

test("manual completion works on an empty field and after spaces without consuming typed text", () => {
  for (const [kind, marked, category] of [
    ["heading", "|", "intro"],
    ["heading", "INT. |", "place"],
    ["heading", "INT. Station - |", "time"],
    ["action", "At the end of the pier, |", "phrase"],
    ["transition", "|", "transition"],
  ]) {
    assert.deepEqual(complete(kind, marked), [])
    const rows = complete(kind, marked, { manual: true })
    const item = rows.find((row) => row.word.kind === category)
    assert.ok(item, marked)
    assert.equal(item.start, marked.length - 1)
    assert.equal(item.result, marked.slice(0, -1) + item.insert)
  }
})

test("parentheticals and transitions are restricted to their own screenplay context", () => {
  const aside = match(complete("parenthetical", "in a wh|"), "in a whisper")
  assert.equal(aside.result, "in a whisper")
  assert.equal(aside.word.kind, "parenthetical")
  assert.equal(match(complete("action", "in a wh|"), "in a whisper"), undefined)
  assert.equal(match(complete("transition", "WI|"), "WIPE TO:").result, "WIPE TO:")
  assert.equal(match(complete("action", "WI|"), "WIPE TO:"), undefined)
  assert.deepEqual(complete("transition", "Rae S|"), [])
})

test("compact headings and bracketed directions keep their punctuation", () => {
  for (const prefix of ["INT.", "INT. "]) {
    const rows = complete("heading", prefix + "Fer| - NIGHT")
    assert.equal(match(rows, "Ferry House").result, "INT. Ferry House - NIGHT")
  }
  for (const marked of ["(in a wh|", "(in a wh|)"]) {
    assert.equal(match(complete("parenthetical", marked), "in a whisper").result, "(in a whisper)")
  }
  const project = { ...script, writingTerms: [{ id: "aside", kind: "parenthetical", text: "(quietly)" }] }
  for (const marked of ["(qui|", "(qui|)", "qui|"])
    assert.equal(match(complete("parenthetical", marked, { project }), "(quietly)").result, "(quietly)")
})

test("moving between dialogue lines and scenes reuses spelling but refreshes local priorities", () => {
  const suggest = suggestionCache()
  const characters = Array.from({ length: 36 }, (_, i) => ({ id: "cast" + i, name: "Rae " + i }))
  const blocks = characters.slice(23, 26).map((c, i) => ({
    id: "line" + i,
    kind: "dialogue",
    speaker: "cast0",
    meta: { listener: c.id },
    text: "Ra",
  }))
  const make = (id, person) => ({
    id,
    heading: "INT. STATION - DAY",
    castIds: [person.id],
    blocks: [{ id, kind: "action", text: "Ra" }],
  })
  const first = { id: "scene", heading: "", blocks }
  const second = make("second", characters[33])
  const third = make("third", characters[35])
  const project = { ...script, characters, scenes: [first, second, third] }
  for (const [scene, i, top] of [
    [first, 0, 23],
    [first, 1, 24],
    [first, 2, 25],
    [third, 0, 35],
    [second, 0, 33],
    [first, 1, 24],
  ]) {
    const rows = suggest(project, scene, scene.blocks[i], 2)
    assert.equal(rows[0].word.text, "Rae " + top)
    assert.equal(rows.length, 8)
    assert.equal(new Set(rows.map((r) => r.insert)).size, 8)
  }
  const edited = { ...first, blocks: [{ id: "new", kind: "action", text: "Ra" }, ...blocks] }
  const split = { ...project, scenes: [edited, second, third] }
  assert.equal(suggest(split, edited, edited.blocks[1], 2)[0].word.text, "Rae 23")
  const other = { ...second, heading: "INT. Ferry Plaza - DAY" }
  const update = { ...split, scenes: [edited, other, third] }
  assert.ok(
    suggest(update, edited, { ...edited.blocks[0], text: "Fer" }, 3).some((r) => r.insert === "Ferry Plaza"),
  )
})

test("switching between directions and dialogue keeps names available and excludes only the active source", () => {
  const suggest = suggestionCache()
  const run = (kind, marked) => complete(kind, marked, { suggest })
  for (const kind of ["dialogue", "parenthetical", "action", "parenthetical"]) {
    assert.equal(run(kind, "Ra|")[0].insert, "Rae Stone")
    assert.equal(!!match(run(kind, "in a wh|"), "in a whisper"), kind === "parenthetical")
  }
  assert.equal(run("transition", "wi|")[0].insert, "WIPE TO:")
  assert.equal(run("heading", "INT. Fer|")[0].insert, "Ferry House")
  const [first, other] = script.scenes
  const scene = { ...first, blocks: [{ id: "start", kind: "parenthetical", text: "under her breath" }] }
  const project = { ...script, scenes: [scene, other] }
  const rows = suggest(project, scene, scene.blocks[0], 5)
  assert.ok(!rows.some((s) => s.insert === "under her breath"))
  assert.ok(match(run("parenthetical", "in a wh|"), "in a whisper"))
})

test("partial tokens, invalid cursor offsets and split surrogate pairs cannot be completed", () => {
  for (const manual of [true, false]) {
    for (const marked of ["Ra|e", "Ra|2", "Ra|_", "Ra|\u0301", "李|明", "SpaceRa|"]) {
      assert.deepEqual(complete("action", marked, { manual }), [], marked)
    }
  }
  const scene = script.scenes[0]
  const line = { ...scene.blocks[0], text: "🎭" }
  for (const caret of [-1, 1, 3]) assert.deepEqual(suggestionCache()(script, scene, line, caret, true), [])
})

test("matching keeps original UTF-16 offsets across line breaks, astral symbols, accents and CJK text", () => {
  const prefix = "An early train.\n🎭 "
  const accent = match(complete("action", prefix + "E\u0301lo|!"), "Élodie")
  assert.equal(accent.start, prefix.length)
  assert.equal(accent.result, prefix + "Élodie!")
  const cjk = match(complete("dialogue", "他看见李|。"), "李明")
  assert.equal(cjk.result, "他看见李明。")
  const project = { ...script, characters: [{ id: "astral", name: "𠀀城" }] }
  assert.equal(match(complete("action", "到达𠀀|", { project }), "𠀀城").result, "到达𠀀城")
})

test("hidden defaults and learned entries stay hidden for automatic and explicit suggestions", () => {
  const project = {
    ...script,
    writingTerms: [
      { id: "default", kind: "transition", text: "CUT TO:", hidden: true },
      { id: "cast", kind: "phrase", text: "Rae Stone", hidden: true },
    ],
  }
  const suggest = suggestionCache()
  for (const manual of [false, true]) {
    assert.equal(match(complete("transition", "cu|", { project, suggest, manual }), "CUT TO:"), undefined)
    const people = complete("dialogue", "Ra|", { project, suggest, manual })
    assert.equal(match(people, "Rae Stone"), undefined)
    assert.ok(match(people, "Rae Nash"))
  }
  assert.ok(match(complete("dialogue", "Ra|", { suggest }), "Rae Stone"))
})

test("a live cache updates after renames, role reassignment and changes to other scenes", () => {
  const suggest = suggestionCache()
  const query = (project) => complete("dialogue", "Ra|", { suggest, project })
  const [first, other] = script.scenes
  assert.equal(query(script)[0].insert, "Rae Stone")
  const changed = { ...first.blocks[0], meta: { listener: "extra" } }
  const reassigned = { ...script, scenes: [{ ...first, blocks: [changed] }, other] }
  assert.equal(query(reassigned)[0].insert, "Rae Nash")
  const renamed = {
    ...script,
    characters: script.characters.map((c) => (c.id === "listener" ? { ...c, name: "Rae Lee" } : c)),
  }
  assert.equal(query(renamed)[0].insert, "Rae Lee")
  assert.equal(match(query(renamed), "Rae Stone"), undefined)
  assert.equal(query(script)[0].insert, "Rae Stone")
  assert.ok(match(complete("transition", "wi|", { suggest }), "WIPE TO:"))
  const omitted = { ...script, scenes: [first, { ...other, omitted: true }] }
  assert.equal(match(complete("transition", "wi|", { suggest, project: omitted }), "WIPE TO:"), undefined)
})
