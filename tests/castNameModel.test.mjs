import test from "node:test"
import assert from "node:assert/strict"
import {
  aliasSeparators,
  chooseNames,
  editRequest,
  excerpt,
  filterOccurrences,
  impact,
  initialFilters,
  makeSettings,
  nameIndex,
  nameIssue,
  normalized,
  suggestions,
  validName,
  wording,
} from "../src/castNameModel.ts"

const lead = { id: "lead", name: "Noémie Vale", profile: { actor: "Private performer" } }
const person = { id: "caller", name: "Leigh" }
const settings = makeSettings(person)
const form = (from, to = "") => ({ from, to })
const scan = (fields) => ({ fields, collisions: [], sharedForms: [], aliasAdded: false })
const preview = (project) => ({ project, collisions: [], sharedForms: [], aliasAdded: false })

// Model a Rust scan with offsets into the original UTF-16 string, even when two
// matches in the same paragraph have very different replacement lengths.
function line(id, text, replacements, patch = {}) {
  let cursor = 0
  const matches = replacements.map(([source, replacement, form = 0]) => {
    const start = text.indexOf(source, cursor)
    assert.ok(start >= cursor)
    cursor = start + source.length
    return { start, end: cursor, replacement, form }
  })
  return {
    sceneId: "pier",
    area: "script",
    kind: "block",
    blockKind: "dialogue",
    id,
    field: "text",
    text,
    matches,
    ...patch,
  }
}
const project = {
  characters: [lead, person],
  scenes: [
    { id: "arrival", title: "Arrival", blocks: [], choices: [] },
    { id: "pier", title: "Old pier", blocks: [{ id: "call", speaker: "lead" }], choices: [] },
  ],
}

test("start from the stable role, then audit spelling without changing linked credits", () => {
  assert.deepEqual(settings, {
    characterId: "caller",
    name: "Leigh",
    keepAlias: false,
    sensitive: false,
    wholeWords: true,
    adaptCase: true,
    forms: [form("Leigh", "Leigh")],
  })
  const draft = {
    ...settings,
    keepAlias: true,
    name: "  Leigh ",
    sensitive: true,
    wholeWords: false,
    adaptCase: false,
    forms: [form("  Leigh ", " "), form(" 李 ", "  莉  ")],
  }
  const original = structuredClone(draft)
  const result = normalized(draft, person)
  assert.deepEqual(result, {
    ...draft,
    keepAlias: false,
    name: "Leigh",
    forms: [form("Leigh", "Leigh"), form("李", "莉")],
  })
  const rename = normalized({ ...draft, name: " Robin " }, person, true)
  assert.deepEqual(editRequest(rename, new Set()), {
    ...draft,
    name: "Robin",
    keepAlias: true,
    forms: [],
    ordinals: [],
  })
  assert.deepEqual(draft, original)
})

test("validate spellings by UTF-8 bytes and reject controls in either name", () => {
  const boundary = "𠮷".repeat(64)
  assert.ok(validName("  " + boundary + "  "))
  assert.ok(validName("界".repeat(85) + "a"))
  assert.equal(nameIssue({ ...settings, forms: [form(boundary, "é".repeat(128))] }), undefined)
  for (const name of ["", "  ", "\u00a0", "A\nB", "A\tB", "A\u007fB", boundary + "!", "界".repeat(86)]) {
    assert.equal(validName(name), false)
    assert.equal(nameIssue({ ...settings, name }), "cnMany")
    assert.equal(nameIssue({ ...settings, forms: [form(name)] }), "cnMany")
    if (name.trim()) assert.equal(nameIssue({ ...settings, forms: [form("Leigh", name)] }), "cnMany")
  }
  assert.deepEqual(makeSettings({ ...person, name: boundary + "!" }).forms, [])
})

test("form count and duplicate checks use the source spelling, independent of replacement", () => {
  const forms = Array.from({ length: 24 }, (_, i) => form("Role " + i, "Operator"))
  assert.equal(nameIssue({ ...settings, forms }), undefined)
  assert.equal(nameIssue({ ...settings, forms: [...forms, form("Operator")] }), "cnMany")
  assert.equal(nameIssue({ ...settings, forms: [form("Éli", "A"), form("  e\u0301LI  ", "B")] }), "cnMany")
  assert.equal(nameIssue({ ...settings, forms: [form("Éli"), form("Eli")] }), undefined)
})

test("Unicode line and paragraph separators cannot enter a single-line name or spelling", () => {
  for (const name of ["A\u2028B", "A\u2029B"]) {
    assert.equal(validName(name), false)
    assert.equal(nameIssue({ ...settings, forms: [form(name)] }), "cnMany")
    assert.equal(nameIssue({ ...settings, forms: [form("Leigh", name)] }), "cnMany")
  }
})

test("case-sensitive forms can request different changes while NFC duplicates remain invalid", () => {
  const forms = [form("MAX", "Max"), form("Max", "Mark")]
  assert.equal(nameIssue({ ...settings, forms }), "cnMany")
  assert.equal(nameIssue({ ...settings, forms, sensitive: true, adaptCase: false }), undefined)
  assert.equal(
    nameIssue({ ...settings, sensitive: true, forms: [form("Noémie"), form(" Noe\u0301mie ")] }),
    "cnMany",
  )
})

test("aliases and individual name fragments are optional suggestions with a finite cap", () => {
  const aliases = " Nell, NELL; Noe\u0301mie Vale，Sailor、Beacon|Nell\r\nThe operator\n北野"
  const subject = { ...lead, profile: { ...lead.profile, aliases } }
  for (const char of [",", ";", "，", "、", "|", "\n", "\r"])
    assert.equal(aliasSeparators.test("A" + char + "B"), true)
  assert.equal(aliasSeparators.test("Anne-Marie O’Neil"), false)
  const offered = suggestions(subject, [form("sailor"), form("NOE\u0301MIE")])
  assert.deepEqual(new Set(offered), new Set(["Nell", "Beacon", "The operator", "北野", "Vale"]))
  assert.equal(offered.length, 5)
  assert.deepEqual(makeSettings(subject).forms, [form(lead.name, lead.name)])
  const many = ["𠮷".repeat(65), ...Array.from({ length: 200 }, (_, i) => "Call sign " + i)]
  const capped = suggestions({ ...person, profile: { aliases: many.join(",") } }, [])
  assert.equal(capped.length, 24)
  assert.ok(capped.every(validName))
})

test("scanned translations and deliberately retained forms count as mentions but cannot be picked", () => {
  const text = line("call", "👀 LEIGH, ask the operator for Leigh.", [
    ["LEIGH", "ROBIN"],
    ["operator", "operator", 1],
    ["Leigh", "Robin"],
  ])
  const translation = line("call", "Leigh ?", [["Leigh", "Robin"]], {
    area: "translations",
    field: "translation",
    locale: "fr",
  })
  const { rows, counts, byForm } = nameIndex(project, scan([text, translation]))
  assert.deepEqual(
    rows.map((r) => [r.ordinal, r.source, r.editable]),
    [
      [0, "LEIGH", true],
      [1, "operator", false],
      [2, "Leigh", true],
      [3, "Leigh", false],
    ],
  )
  assert.deepEqual(
    [...counts],
    [
      ["script", 3],
      ["translations", 1],
    ],
  )
  assert.deepEqual(
    [...byForm],
    [
      [0, 3],
      [1, 1],
    ],
  )
  assert.ok(rows.every((r) => r.caption === "#2 · Old pier · Noémie Vale"))
  const picked = chooseNames(new Set(), rows, true)
  assert.deepEqual(editRequest(settings, picked).ordinals, [0, 2])
  assert.deepEqual(filterOccurrences(rows, { ...initialFilters, area: "translations" }, picked), [rows[3]])
  assert.deepEqual(filterOccurrences(rows, { ...initialFilters, form: 1 }, picked), [rows[1]])
  assert.deepEqual(
    filterOccurrences(rows, { ...initialFilters, selected: true, area: "translations" }, picked),
    [],
  )
})

test("filters retain original ordinals across pages, disjoint picks and selective clearing", () => {
  const fields = Array.from({ length: 73 }, (_, i) =>
    line("line-" + i, (i % 3 ? "Port" : "Rail") + " Leigh", [["Leigh", "Robin"]]),
  )
  const { rows } = nameIndex(project, scan(fields))
  const later = chooseNames(new Set(), rows.slice(54), true)
  const picked = chooseNames(later, [rows[10], rows[2], rows[72]], true)
  assert.equal(later.size, 19)
  assert.equal(picked.size, 21)
  const visible = filterOccurrences(rows, { ...initialFilters, query: " RAIL ", selected: true }, picked)
  assert.deepEqual(
    visible.map((r) => r.ordinal),
    [54, 57, 60, 63, 66, 69, 72],
  )
  const kept = chooseNames(picked, visible, false)
  assert.deepEqual(
    editRequest(settings, kept).ordinals,
    [2, 10, 55, 56, 58, 59, 61, 62, 64, 65, 67, 68, 70, 71],
  )
  assert.equal(picked.size, 21)
  assert.deepEqual(filterOccurrences(rows, { ...initialFilters, query: "LINE-69" }, picked), [rows[69]])
})

test("filter captions distinguish the speaker from private metadata and resolve parent records by domain", () => {
  const p = {
    ...project,
    world: { entries: [{ id: "lead", name: "Signal book" }] },
    objectives: [{ id: "lead", title: "Make contact" }],
    storylines: [{ id: "lead", title: "Low tide" }],
    relationships: [{ id: "lead", from: "caller", to: "lead" }],
  }
  const fields = [
    line("call", "Leigh?", [["Leigh", "Robin"]]),
    ...[
      ["world", "entry", "lead", "description"],
      ["objectives", "stage", "entry", "text", "lead"],
      ["storylines", "beat", "meet", "description", "lead"],
      ["relationships", "turn", "truce", "label", "lead"],
    ].map(([area, kind, id, field, parentId]) => ({
      area,
      kind,
      id,
      field,
      parentId,
      text: "Leigh",
      matches: [{ start: 0, end: 5, replacement: "Robin", form: 0 }],
    })),
  ]
  const { rows } = nameIndex(p, scan(fields))
  const search = (query) =>
    filterOccurrences(rows, { ...initialFilters, query }, new Set()).map((r) => r.ordinal)
  assert.deepEqual(search("NOE\u0301MIE"), [0, 4])
  assert.deepEqual(search("Old pier"), [0])
  assert.deepEqual(search("PRIVATE PERFORMER"), [])
  assert.deepEqual(search("Signal book"), [1])
  assert.deepEqual(search("Make contact"), [2])
  assert.deepEqual(search("Low tide"), [3])
  assert.deepEqual(search("Leigh → Noémie Vale"), [4])
})

test("context windows keep surrogate pairs intact at both edges of an occurrence", () => {
  const text = "X👋Leigh🚆Y"
  const { rows } = nameIndex(project, scan([line("call", text, [["Leigh", "Robin"]])]))
  assert.deepEqual(excerpt(rows[0], 1), { before: "…👋", after: "🚆…" })
  assert.deepEqual(excerpt(rows[0]), { before: "X👋", after: "🚆Y" })
})

test("a nested group summary can be identified and filtered by the group title", () => {
  const sequence = {
    id: "seq-1",
    type: "group",
    kind: "sequence",
    title: "Missed connection",
    summary: "Leigh leaves.",
    children: [{ type: "scene", id: "pier" }],
  }
  const outline = [
    {
      type: "group",
      id: "act",
      kind: "act",
      title: "Act one",
      summary: "",
      children: [{ type: "scene", id: "arrival" }, sequence],
    },
  ]
  const field = {
    area: "structure",
    kind: "group",
    field: "summary",
    id: sequence.id,
    text: sequence.summary,
    matches: [{ start: 0, end: 5, replacement: "Robin", form: 0 }],
  }
  const { rows } = nameIndex({ ...project, outline }, scan([field]))
  assert.equal(rows[0].caption, sequence.title)
  assert.deepEqual(filterOccurrences(rows, { ...initialFilters, query: "CONNECTION" }, new Set()), rows)
})

test("one preview group per edited field preserves skipped words, punctuation and original case", () => {
  const text = line("call", "🛟 Leigh, pass Leigh’s note to LEIGH.", [
    ["Leigh", "Lee"],
    ["Leigh", "Lee"],
    ["LEIGH", "CAPTAIN"],
  ])
  const direction = line("call", "To Leigh.", [["Leigh", "Lee"]], { area: "production", field: "direction" })
  const { rows } = nameIndex(project, scan([text, direction]))
  const source = {
    ...project,
    scenes: [
      {
        ...project.scenes[1],
        blocks: [{ id: "call", text: text.text, meta: { direction: direction.text } }],
      },
    ],
  }
  const next = structuredClone(source)
  next.scenes[0].blocks[0].text = "🛟 Lee, pass Leigh’s note to CAPTAIN."
  next.scenes[0].blocks[0].meta.direction = "To Lee."
  const result = impact(source, preview(next), rows, new Set([3, 2, 0]))
  assert.deepEqual(
    result.changes.map((group) => group.map((r) => r.ordinal)),
    [[0, 2], [3]],
  )
  const { pieces, suffix } = wording(result.changes[0])
  assert.deepEqual(pieces, [
    { unchanged: "🛟 ", source: "Leigh", replacement: "Lee" },
    { unchanged: ", pass Leigh’s note to ", source: "LEIGH", replacement: "CAPTAIN" },
  ])
  assert.equal(suffix, ".")
  for (const [key, expected] of [
    ["source", text.text],
    ["replacement", next.scenes[0].blocks[0].text],
  ]) {
    assert.equal(pieces.map((p) => p.unchanged + p[key]).join("") + suffix, expected)
  }
})

test("impact counts approvals and pickups from the preview, including the line following a rewritten cue", () => {
  const cue = line("cue", "(to Leigh)", [["Leigh", "Robin"]], { blockKind: "parenthetical" })
  const speech = line("call", "Leigh, Leigh!", [
    ["Leigh", "Robin"],
    ["Leigh", "Robin"],
  ])
  const direction = line("out", "Call Leigh.", [["Leigh", "Robin"]], {
    area: "production",
    field: "direction",
  })
  const fields = [cue, speech, direction]
  const tagged = ["cue", "call", "call", "next", "out"]
  const source = {
    ...project,
    breakdown: [
      ...tagged.map((blockId, i) => ({ id: "tag" + i, anchor: { sceneId: "pier", blockId } })),
      { id: "scene-tag", anchor: { sceneId: "pier" } },
    ],
    scenes: [
      {
        id: "pier",
        title: "Signal",
        status: "final",
        choices: [],
        blocks: [
          { id: "cue", kind: "parenthetical", speaker: "lead", text: cue.text },
          {
            id: "next",
            kind: "dialogue",
            speaker: "lead",
            text: "Look.",
            meta: {
              voice: "recorded",
              translations: {
                es: { status: "final", text: "Mira." },
                it: { status: "draft", text: "Guarda." },
              },
            },
          },
          {
            id: "call",
            kind: "dialogue",
            speaker: "lead",
            text: speech.text,
            meta: { voice: "recorded", status: "final" },
          },
          {
            id: "out",
            kind: "dialogue",
            speaker: "lead",
            text: "Now!",
            meta: { voice: "pickup", status: "review", direction: direction.text },
          },
        ],
      },
    ],
  }
  const { rows } = nameIndex(source, scan(fields))
  const next = structuredClone(source)
  const [prompt, following, spoken, last] = next.scenes[0].blocks
  prompt.text = "(to Robin)"
  following.meta.status = "review"
  following.meta.voice = "pickup"
  following.meta.translations.es.status = "review"
  spoken.text = "Robin, Robin!"
  spoken.meta.status = "review"
  spoken.meta.voice = "pickup"
  last.meta.direction = "Call Robin."
  const result = impact(source, preview(next), rows, chooseNames(new Set(), rows, true))
  assert.equal(result.pickups, 2)
  assert.equal(result.approvals, 3)
  assert.equal(result.changes.length, 3)
  // Two tags on a rewritten line count once. A cue-induced pickup or an
  // edited direction by itself never changes the tagged wording on that line.
  assert.equal(result.tagged, 2)
})

test("a linked name alone has no text impact, while choice and journal approvals count individually", () => {
  const translation = () => ({ fr: { text: "Leigh", status: "final" } })
  const source = {
    ...project,
    scenes: [
      {
        id: "pier",
        title: "Signal",
        blocks: [],
        choices: [{ id: "ask", label: "Ask Leigh", translations: translation() }],
      },
    ],
    objectives: [
      {
        id: "goal",
        title: "Find Leigh",
        translations: translation(),
        stages: [{ id: "stage", text: "Leigh left.", translations: translation() }],
      },
    ],
  }
  const renamed = structuredClone(source)
  renamed.characters[1].name = "Robin"
  assert.deepEqual(impact(source, preview(renamed), [], new Set()), {
    changes: [],
    approvals: 0,
    pickups: 0,
    tagged: 0,
  })
  const fields = [
    { area: "choices", kind: "choice", id: "ask", field: "label", sceneId: "pier", text: "Ask Leigh" },
    { area: "objectives", kind: "objective", id: "goal", field: "title", text: "Find Leigh" },
    { area: "objectives", kind: "stage", id: "stage", field: "text", parentId: "goal", text: "Leigh left." },
  ].map((f) => ({
    ...f,
    matches: [
      { form: 0, start: f.text.indexOf("Leigh"), end: f.text.indexOf("Leigh") + 5, replacement: "Robin" },
    ],
  }))
  const { rows } = nameIndex(source, scan(fields))
  const goal = renamed.objectives[0]
  for (const [entry, field] of [
    [renamed.scenes[0].choices[0], "label"],
    [goal, "title"],
    [goal.stages[0], "text"],
  ]) {
    entry[field] = entry[field].replace("Leigh", "Robin")
    entry.translations.fr.status = "review"
  }
  const result = impact(source, preview(renamed), rows, chooseNames(new Set(), rows, true))
  assert.equal(result.approvals, 3)
  assert.equal(result.pickups, 0)
  assert.equal(result.changes.length, 3)
})

test("paged context identifies speakers and combines selected fields with the server impact", () => {
  const page = { characters: project.characters, scenes: [] }
  const header = {
    caption: "Final crossing",
    area: "storylines",
    kind: "beat",
    field: "description",
    sceneId: undefined,
  }
  const row = line("last", "Leigh.", [["Leigh", "Lena"]], { caption: "#521 · Quay", speakerId: "lead" })
  const translated = { ...row, area: "translations", locale: "fr" }
  const goal = line("beat", "Leigh waits.", [["Leigh", "Lena"]], header)
  const { rows } = nameIndex(page, scan([row, translated, goal]))
  assert.deepEqual(
    rows.map((r) => r.caption),
    ["#521 · Quay · Noémie Vale", "#521 · Quay · Noémie Vale", "Final crossing"],
  )
  const matches = filterOccurrences(rows, { ...initialFilters, query: "Noémie" }, new Set())
  const picks = chooseNames(new Set(), matches, true)
  assert.deepEqual([...picks], [0])
  picks.add(2)
  const totals = { approvals: 4, pickups: 1, tagged: 1 }
  assert.deepEqual(impact(page, { impact: totals }, rows, picks), {
    ...totals,
    changes: [[rows[0]], [rows[2]]],
  })
})
