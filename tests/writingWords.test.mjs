import assert from "node:assert/strict"
import test from "node:test"
import { mergeContext } from "../src/mergeContext.ts"
import { makeProject } from "../src/model.ts"
import {
  aliasNames,
  headingParts,
  sameVocabulary,
  vocabulary,
  writingIssue,
  writingWords,
} from "../src/writingWords.ts"

const ferry = { id: "term-ferry", kind: "place", text: "Ferry House", shortcut: "fh" }
const dawn = { id: "term-dawn", kind: "time", text: "DAWN", hidden: true }
const find = (rows, kind, text) => rows.find((row) => row.kind === kind && row.text === text)

function project() {
  return {
    id: "river",
    title: "PRIVATE working title",
    characters: [
      {
        id: "rae",
        name: "Rae Calder",
        description: "PRIVATE backstory",
        profile: { actor: "PRIVATE performer", voice: "PRIVATE direction", aliases: "Rae, Capt. Calder" },
      },
    ],
    locations: [{ id: "pier", name: "Ferry House", description: "PRIVATE map detail" }],
    world: {
      entries: [
        {
          id: "mail",
          name: "Night Mail",
          aliases: "夜行便、야간 우편",
          tags: "PRIVATE tag",
          description: "PRIVATE reveal",
          values: { origin: "PRIVATE field" },
        },
      ],
    },
    glossary: [
      {
        id: "crossing",
        source: "High Crossing",
        locale: "fr",
        target: "PRIVATE translation",
        alternatives: ["PRIVATE alternative"],
        notes: "PRIVATE glossary notes",
      },
    ],
    elements: [{ id: "prop", name: "Tide clock", owner: "PRIVATE owner", notes: "PRIVATE element notes" }],
    assets: [{ id: "photo", name: "PRIVATE photo.jpg" }],
    scenes: [
      {
        id: "jetty",
        title: "PRIVATE title",
        heading: "EXT. Ferry House - DAWN #12A#",
        notes: "PRIVATE scene notes",
        locationId: "pier",
        castIds: ["rae"],
        blocks: [
          { id: "look", kind: "action", text: "PRIVATE action" },
          { id: "aside", kind: "parenthetical", text: "under her breath" },
          {
            id: "line",
            kind: "dialogue",
            speaker: "rae",
            text: "PRIVATE spoken text",
            meta: {
              direction: "PRIVATE direction",
              translations: { fr: { text: "PRIVATE localized line" } },
            },
          },
          { id: "out", kind: "transition", text: "WIPE TO:" },
        ],
        choices: [{ id: "option", label: "PRIVATE choice" }],
      },
      {
        id: "hold",
        heading: "INT. Cargo Hold - FIRST LIGHT",
        blocks: [{ id: "whisper", kind: "parenthetical", text: "under her breath" }],
      },
      {
        id: "scrapped",
        heading: "INT. PRIVATE SET - PRIVATE TIME",
        omitted: true,
        blocks: [{ id: "gone", kind: "transition", text: "PRIVATE CUT" }],
      },
    ],
  }
}

test("the dictionary learns author-facing spellings without exposing cast, production or script metadata", () => {
  const rows = writingWords(project())
  for (const [kind, spelling, source] of [
    ["phrase", "Rae Calder", "character"],
    ["phrase", "Capt. Calder", "character"],
    ["place", "Ferry House", "location"],
    ["phrase", "Night Mail", "worldEntry"],
    ["phrase", "夜行便", "worldEntry"],
    ["phrase", "야간 우편", "worldEntry"],
    ["phrase", "High Crossing", "locGlossary"],
    ["phrase", "Tide clock", "beElement"],
    ["heading", "EXT. Ferry House - DAWN", "wcScript"],
    ["transition", "WIPE TO:", "wcScript"],
  ]) {
    assert.equal(find(rows, kind, spelling)?.source, source, spelling)
  }
  assert.equal(find(rows, "phrase", "Rae").detail, "Rae Calder")
  assert.equal(find(rows, "phrase", "夜行便").detail, "Night Mail")
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|#12A#/)
})

test("headings preserve sublocations and hyphens, drop production numbers and split only a final time", () => {
  assert.deepEqual(headingParts("  INT./EXT. St-Denis - North Pier — PRE-DAWN #03B#  "), {
    title: "INT./EXT. St-Denis - North Pier — PRE-DAWN",
    intro: "INT./EXT.",
    place: "St-Denis - North Pier",
    time: "PRE-DAWN",
  })
  assert.deepEqual(headingParts("I/E. 西口 – 夕方"), {
    title: "I/E. 西口 – 夕方",
    intro: "I/E.",
    place: "西口",
    time: "夕方",
  })
  assert.deepEqual(headingParts("ext. Pier-9"), { title: "ext. Pier-9", intro: "ext.", place: "Pier-9" })
  for (const title of ["Interlude - The return", "Extra work - Late", "Estuary - East"]) {
    assert.deepEqual(headingParts(title), { title })
  }
})

test("excluding an active heading or paragraph drops only that source and keeps repeated spellings", () => {
  const p = project()
  const heading = writingWords(p, { scene: "jetty" })
  assert.equal(find(heading, "heading", "EXT. Ferry House - DAWN"), undefined)
  assert.equal(find(heading, "place", "Ferry House").count, 1)
  assert.equal(find(heading, "place", "Cargo Hold").count, 1)
  assert.equal(find(heading, "time", "DAWN").count, 0)
  assert.equal(find(heading, "parenthetical", "under her breath").count, 2)

  const line = writingWords(p, { scene: "jetty", line: "aside" })
  assert.equal(find(line, "parenthetical", "under her breath").count, 1)
  assert.equal(find(line, "place", "Ferry House").count, 2)
  assert.equal(find(line, "time", "DAWN").count, 1)
  const transition = writingWords(p, { scene: "jetty", line: "out" })
  assert.equal(find(transition, "transition", "WIPE TO:"), undefined)
  assert.equal(find(transition, "transition", "CUT TO:").count, 0)
})

test("aliases preserve accented, decomposed and non-Latin spellings and skip oversized words intact", () => {
  const aliases = ["María", "Ame\u0301lie", "李青", "李 青", "미나", "نورا"]
  const raw = " María ;  Ame\u0301lie，李青、李 青\r\n미나, نورا  "
  assert.deepEqual(aliasNames(raw), aliases)
  const p = project()
  p.characters[0].profile.aliases = raw + ", " + "舟".repeat(171) + ", Mina"
  const rows = writingWords(p)
  for (const spelling of [...aliases, "Mina"])
    assert.equal(find(rows, "phrase", spelling)?.detail, "Rae Calder")
  assert.equal(
    rows.some((r) => r.text.includes("舟")),
    false,
  )
})

test("hiding or abbreviating a spelling preserves its provenance, counts and unrelated categories", () => {
  const p = project()
  p.characters.push({ id: "other", name: "DAWN" })
  const learned = writingWords(p)
  const original = structuredClone(learned)
  const extra = { id: "custom", kind: "parenthetical", text: "trying not to laugh", shortcut: "tnl" }
  const rows = vocabulary(learned, [ferry, dawn, extra])
  const place = find(rows, "place", ferry.text)
  assert.deepEqual(place.term, ferry)
  assert.equal(place.count, 2)
  assert.equal(place.source, "location")
  assert.deepEqual(find(rows, "time", "DAWN").term, dawn)
  assert.equal(find(rows, "phrase", "DAWN").term, undefined)
  assert.equal(find(rows, "phrase", "DAWN").source, "character")
  assert.equal(find(rows, "parenthetical", extra.text).count, 0)
  assert.equal(find(rows, "parenthetical", extra.text).source, "wcCustom")
  assert.equal(rows.length, learned.length + 1)
  assert.deepEqual(vocabulary(learned, []), original)
  assert.deepEqual(learned, original)
})

test("text and abbreviations accept exact UTF-8 limits and reject invalid single-line input", () => {
  const exact = { ...ferry, text: "🌊".repeat(128), shortcut: "舟".repeat(16) }
  assert.equal(writingIssue(exact, []), undefined)
  for (const field of ["text", "shortcut"]) {
    for (const value of [
      "",
      " ",
      " untrimmed",
      "untrimmed ",
      "a\tb",
      "a\nb",
      "a\u2028b",
      "a\u2029b",
      "a\ud800b",
      exact[field] + "a",
    ]) {
      assert.equal(writingIssue({ ...exact, [field]: value }, []), "wcInvalid", field)
    }
  }
  assert.equal(writingIssue({ ...ferry, hidden: true }, []), "wcInvalid")
  assert.equal(writingIssue({ ...ferry, kind: "constructor" }, []), "wcInvalid")
  assert.equal(writingIssue(dawn, []), undefined)
})

test("duplicate checks use exact category and spelling, and allow edits at the project limit", () => {
  const terms = Array.from({ length: 1999 }, (_, i) => ({
    id: "word-" + i,
    text: "Word " + i,
    kind: "phrase",
    hidden: i % 2 === 0,
  }))
  assert.equal(writingIssue(ferry, terms), undefined)
  terms.push(ferry)
  assert.equal(writingIssue(dawn, terms), "wcLimit")
  assert.equal(writingIssue({ ...ferry, shortcut: "pier" }, terms), undefined)
  assert.equal(writingIssue({ ...terms[1], text: terms[0].text }, terms), "wcDuplicate")
  assert.equal(writingIssue({ ...terms[1], text: ferry.text }, terms), undefined)
  assert.equal(writingIssue({ ...terms[1], text: "word 0" }, terms), undefined)
  assert.equal(
    writingIssue({ ...ferry, id: "new", text: "Café" }, [{ ...ferry, text: "Cafe\u0301" }]),
    undefined,
  )
})

test("each editor index agrees with the corresponding entries in the full vocabulary", () => {
  const base = project()
  for (const [scope, kinds, skip] of [
    ["prose", ["phrase", "place"], undefined],
    ["heading", ["heading", "intro", "place", "time"], { scene: "jetty" }],
    ["directions", ["transition", "parenthetical"], { scene: "jetty", line: "aside" }],
  ]) {
    const expected = writingWords(base, skip).filter((word) => kinds.includes(word.kind))
    assert.deepEqual(writingWords(base, skip, scope), expected)
  }
})

test("reusing a dictionary during typing is safe only while the edited source is excluded", () => {
  const base = project()
  const [scene, ...others] = base.scenes
  const edit = (patch) => ({ ...base, scenes: [{ ...scene, ...patch }, ...others] })
  const update = (id, patch) =>
    edit({ blocks: scene.blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)) })
  const heading = edit({ heading: "EXT. Ferry House - SUNSET" })
  const line = update("aside", { text: "just audible" })
  for (const [next, active] of [
    [heading, undefined],
    [line, "aside"],
  ]) {
    assert.equal(sameVocabulary(base, next, next.scenes[0], active), true)
    const skip = { scene: scene.id, line: active }
    assert.deepEqual(writingWords(next, skip), writingWords(base, skip))
  }
  assert.equal(sameVocabulary(base, heading, heading.scenes[0], "aside"), false)
  assert.equal(sameVocabulary(base, line, line.scenes[0]), false)
  for (const next of [
    edit({ omitted: true }),
    edit({ castIds: [] }),
    edit({ locationId: undefined }),
    edit({ blocks: scene.blocks.slice(1) }),
    update("out", { text: "IRIS OUT:" }),
    update("aside", { kind: "transition" }),
    update("aside", { speaker: "rae" }),
    update("aside", { meta: { listener: "rae" } }),
    { ...base, scenes: [scene, { ...others[0], heading: "INT. Warehouse" }] },
  ]) {
    assert.equal(sameVocabulary(base, next, next.scenes[0], "aside"), false)
  }
})

test("a rename, removal, undo or project switch cannot reuse an old vocabulary", () => {
  const base = project()
  const [scene] = base.scenes
  const rename = { ...base, characters: [{ ...base.characters[0], name: "Rae Finch" }] }
  const remove = { ...base, world: { entries: [] } }
  for (const next of [
    rename,
    remove,
    { ...base, id: "another" },
    { ...base, locations: [] },
    { ...base, elements: [] },
    { ...base, glossary: [] },
    { ...base, writingTerms: [dawn] },
  ]) {
    assert.equal(sameVocabulary(base, next, scene), false)
    assert.equal(sameVocabulary(next, base, scene), false)
  }
  const rows = writingWords(rename)
  assert.equal(find(rows, "phrase", "Rae Calder"), undefined)
  assert.equal(find(rows, "phrase", "Rae").detail, "Rae Finch")
  assert.equal(find(writingWords(remove), "phrase", "夜行便"), undefined)
})

test("vocabulary conflicts identify text, category and abbreviation, including a concurrent hide", () => {
  const base = { ...makeProject("Late ferry", "Pier"), writingTerms: [ferry, dawn] }
  const hidden = { id: ferry.id, text: ferry.text, kind: ferry.kind, hidden: true }
  const updated = { ...ferry, shortcut: "fhr" }
  const local = { ...base, writingTerms: [hidden, dawn] }
  const latest = { ...base, writingTerms: [updated, dawn] }
  const present = mergeContext(base, local, latest, (key) => key)
  const describe = (field, baseValue, localValue, latestValue) =>
    present({
      id: "conflict",
      kind: "value",
      path: ["writingTerms", ferry.id, ...(field ? [field] : [])],
      base: baseValue,
      local: localValue,
      latest: latestValue,
      editable: field === "shortcut" || field === "text",
    })
  const row = describe("", ferry, hidden, updated)
  assert.match(row.title, /Ferry House/)
  assert.match(row.title, /wcPlace/)
  assert.match(row.local, /wcHidden.*onValue/)
  assert.match(row.latest, /wcShortcut.*fhr/)
  assert.doesNotMatch(row.local + row.latest + row.title, /term-ferry/)

  const shortcut = describe("shortcut", "fh", "wharf", "fhr")
  assert.equal(shortcut.field, "wcShortcut")
  assert.deepEqual([shortcut.base, shortcut.local, shortcut.latest], ["fh", "wharf", "fhr"])
  const text = describe("text", ferry.text, "Terminal", "Waiting Room")
  assert.equal(text.field, "wcText")
  assert.equal(text.latest, "Waiting Room")
  const category = describe("kind", "place", "heading", "phrase")
  assert.deepEqual([category.base, category.local, category.latest], ["wcPlace", "heading", "wcPhrase"])
})

test("competing orders show the actual words from each revision instead of storage IDs", () => {
  const evening = { id: "term-evening", kind: "time", text: "EVENING" }
  const base = { ...makeProject("Late ferry", "Pier"), writingTerms: [ferry, dawn, evening] }
  const local = { ...base, writingTerms: [dawn, ferry, evening] }
  const latest = { ...base, writingTerms: [ferry, evening, dawn] }
  const ids = (p) => p.writingTerms.map((w) => w.id)
  const result = mergeContext(
    base,
    local,
    latest,
    (key) => key,
  )({
    id: "conflict",
    kind: "order",
    path: ["writingTerms", "$order"],
    base: ids(base),
    local: ids(local),
    latest: ids(latest),
    editable: false,
  })
  assert.match(result.base, /Ferry House.*DAWN.*EVENING/s)
  assert.match(result.local, /DAWN.*Ferry House.*EVENING/s)
  assert.match(result.latest, /Ferry House.*EVENING.*DAWN/s)
  assert.doesNotMatch(result.base + result.local + result.latest, /term-/)
})
