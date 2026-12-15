import test from "node:test"
import assert from "node:assert/strict"
import { makeBlock, makeChoice, makeProject, makeScene } from "../src/model.ts"
import { trackChanges } from "../src/workflow.ts"
import {
  approvable,
  editRuntimeText,
  filterRuntime,
  reviewChoiceTranslations,
  runtimeLocales,
  runtimeRows,
  runtimeTextIssue,
  setRuntimeStatus,
  validRuntimeLocale,
} from "../src/runtimeText.ts"

function fixture() {
  const project = makeProject("Weather", "Upper deck")
  project.characters = [
    { id: "keeper", name: "Robin" },
    { id: "guest", name: "Sam" },
  ]
  const [first] = project.scenes
  first.productionNumber = "04C"
  first.blocks = [
    {
      ...makeBlock("action", "Bells ring."),
      id: "bells",
      meta: { translations: { de: { text: "A chime.", status: "final" } } },
    },
    { ...makeBlock("parenthetical", "aside"), id: "aside" },
    {
      ...makeBlock("dialogue", "Out there.", "keeper"),
      id: "call",
      meta: {
        status: "final",
        voice: "recorded",
        listener: "guest",
        direction: "Point to the window",
        translations: {
          "pt-BR": { text: "Over there.", status: "review" },
          de: { text: "Across the way.", status: "draft" },
        },
      },
    },
    {
      ...makeBlock("dialogue", "   \n", "keeper"),
      id: "silence",
      meta: { translations: { "pt-BR": { text: "unused", status: "draft" } } },
    },
  ]
  const second = makeScene("Wardroom")
  second.blocks = [{ ...makeBlock("transition", "DISSOLVE TO:"), id: "dissolve" }]
  first.choices = [
    {
      ...makeChoice(second.id, "Look outside", "looked", "ready"),
      id: "door",
      translations: {
        "PT-br": { text: "Look through the door", status: "final" },
        es: { text: "Look", status: "draft" },
        ja: { text: "Take a look", status: "review" },
      },
    },
    {
      ...makeChoice(second.id, "\t"),
      id: "continue",
      translations: { es: { text: "Proceed", status: "draft" } },
    },
    {
      ...makeChoice(first.id, "Stay"),
      id: "stay",
      translations: { "pt-BR": { text: "  ", status: "review" } },
    },
  ]
  project.scenes.push(second)
  return project
}
const ids = (rows) => rows.map((row) => row.id)
const rowsOf = (p, locale = "pt-br") => runtimeRows(p, locale)
const by = (p, id, locale) => rowsOf(p, locale).find((row) => row.id === id)
const filter = (rows, patch) => filterRuntime(rows, { kind: "", query: "", status: "", ...patch })

test("runtime language tags follow the core format and preserve project spelling across nested dictionaries", () => {
  for (const tag of ["it", "EN-gb", "PT-br", "zh-Hant-HK", "en-US-x-12", "abcdefgh" + "-123456".repeat(8)])
    assert.equal(validRuntimeLocale(tag), true, tag)
  for (const tag of [
    "",
    "en_uk",
    "d",
    "en--x",
    "-en",
    "am-",
    "123",
    "en\n",
    "en-123456789",
    "abcdefgh" + "-123456".repeat(8) + "0",
    "__proto__",
    "constructor",
  ])
    assert.equal(validRuntimeLocale(tag), false, tag)
  assert.deepEqual(runtimeLocales(fixture()), ["de", "es", "ja", "pt-BR"])
})

test("script order includes nonempty directions and choices, omitting blank speech and automatic continuation", () => {
  const p = fixture(),
    rows = rowsOf(p)
  assert.deepEqual(ids(rows), ["bells", "aside", "call", "door", "stay", "dissolve"])
  assert.equal(rows[2].speaker.name, "Robin")
  assert.equal(rows[2].listener.name, "Sam")
  assert.equal(rows[3].source, "Look outside")
  assert.equal(rows[3].destination.title, "Wardroom")
  assert.equal(rows[3].locale, "PT-br")
  assert.equal(rows[4].status, "missing")
  for (const locale of ["", "en_US", "__proto__"]) {
    const source = rowsOf(p, locale)
    assert.equal(source.some(approvable), false)
    assert.ok(source.every((row) => !row.locale && !row.status && !row.text))
    assert.equal(editRuntimeText(p, source[0], "new"), p)
    assert.equal(setRuntimeStatus(p, source, "final"), p)
  }
})

test("search can be narrowed to pending, untranslated, or final entries in the selected locale", () => {
  const rows = rowsOf(fixture())
  assert.deepEqual(ids(filter(rows, { kind: "directions" })), ["bells", "aside", "dissolve"])
  assert.deepEqual(ids(filter(rows, { kind: "dialogue", query: "sam", status: "pending" })), ["call"])
  assert.deepEqual(ids(filter(rows, { status: "review" })), ["call"])
  assert.deepEqual(ids(filter(rows, { kind: "choice", status: "missing" })), ["stay"])
  assert.deepEqual(ids(filter(rows, { kind: "choice", query: "Wardroom" })), ["door"])
  assert.deepEqual(ids(filter(rows, { status: "final", query: " THROUGH THE DOOR " })), ["door"])
  for (const query of ["04C", "robin", "window", "out there", "over there", "CALL"])
    assert.deepEqual(ids(filter(rows, { kind: "dialogue", query })), ["call"])
  assert.deepEqual(ids(filter(rows, { query: "across the way" })), [])
})

test("runtime coverage excludes control-only source and target text from approval", () => {
  const project = fixture()
  project.scenes[0].blocks[0].text = "\u0000\u001b\u3000"
  project.scenes[0].choices[0].translations["PT-br"].text = "\n\u007f\u0085"
  assert.equal(by(project, "bells"), undefined)
  const choice = by(project, "door")
  assert.equal(choice.status, "missing")
  assert.equal(approvable(choice), false)
  assert.equal(setRuntimeStatus(project, [choice], "final"), project)
})

test("text updates preserve exact multiline wording, original keys, unrelated metadata and untouched identities", () => {
  const p = fixture(),
    before = structuredClone(p)
  const value = "  Wait.\n\nReally?  "
  const changed = editRuntimeText(p, by(p, "door"), value)
  assert.notEqual(changed, p)
  assert.equal(changed.scenes[1], p.scenes[1])
  assert.equal(changed.scenes[0].blocks, p.scenes[0].blocks)
  assert.equal(changed.scenes[0].choices[1], p.scenes[0].choices[1])
  const original = p.scenes[0].choices[0]
  assert.deepEqual(changed.scenes[0].choices[0], {
    ...original,
    translations: { ...original.translations, "PT-br": { text: value, status: "draft" } },
  })
  assert.equal(editRuntimeText(changed, by(changed, "door"), value), changed)
  const revised = editRuntimeText(changed, by(changed, "call", "PT-BR"), value)
  const meta = p.scenes[0].blocks[2].meta
  assert.deepEqual(revised.scenes[0].blocks[2].meta, {
    ...meta,
    translations: { ...meta.translations, "pt-BR": { text: value, status: "draft" } },
  })
  assert.equal(trackChanges(p, revised), revised)
  const cleared = editRuntimeText(revised, by(revised, "door"), "")
  assert.deepEqual(cleared.scenes[0].choices[0].translations, {
    es: original.translations.es,
    ja: original.translations.ja,
  })
  const added = editRuntimeText(cleared, by(cleared, "aside", "ar-EG"), "Here")
  assert.deepEqual(added.scenes[0].blocks[1].meta, {
    translations: { "ar-EG": { text: "Here", status: "draft" } },
  })
  assert.deepEqual(p, before)
})

test("approval includes all filtered pages, across scenes, with no false approvals or changed source data", () => {
  const p = fixture()
  p.scenes[1].choices = Array.from({ length: 94 }, (_, i) => ({
    ...makeChoice(p.scenes[0].id, "Lock " + i),
    id: "lock" + i,
    translations: { "PT-BR": { text: i === 40 ? " " : String(i), status: i % 2 ? "draft" : "review" } },
  }))
  const rows = rowsOf(p)
  const matching = filter(rows, { kind: "choice", query: "LOCK" })
  const updated = setRuntimeStatus(p, matching, "final")
  assert.equal(updated.scenes[0], p.scenes[0])
  assert.equal(updated.scenes[1].blocks, p.scenes[1].blocks)
  assert.equal(updated.scenes[1].choices[40], p.scenes[1].choices[40])
  assert.equal(filter(rowsOf(updated), { status: "final", kind: "choice", query: "Lock" }).length, 93)
  assert.equal(by(updated, "call").status, "review")
  assert.equal(by(updated, "stay").status, "missing")
  assert.equal(by(updated, "door", "es").status, "draft")
  assert.equal(
    setRuntimeStatus(
      updated,
      rowsOf(updated).filter((r) => r.status === "missing"),
      "final",
    ),
    updated,
  )
  const both = setRuntimeStatus(updated, rowsOf(updated), "review")
  assert.equal(by(both, "door").status, "review")
  assert.equal(by(both, "lock93").status, "review")
  assert.equal(by(both, "call").entry.meta.status, "final")
})

test("an out-of-date approval or field edit cannot overwrite a concurrent change", () => {
  const p = fixture()
  const withDraft = editRuntimeText(p, by(p, "dissolve"), "fade")
  const rows = rowsOf(withDraft)
  const changed = editRuntimeText(withDraft, by(withDraft, "dissolve"), "later")
  assert.equal(setRuntimeStatus(changed, rows, "final"), changed)
  assert.equal(by(changed, "call").status, "review")
  assert.equal(editRuntimeText(changed, rows.at(-1), "obsolete"), changed)
})

test("changed choice labels or destinations retain translation text, invalidate only final approvals and never transfer between choices", () => {
  const p = fixture(),
    old = p.scenes[0].choices[0]
  const { translations, ...rest } = old
  assert.equal(reviewChoiceTranslations(old, old), old)
  const renamed = reviewChoiceTranslations(old, { ...rest, label: "Check the lock" })
  assert.deepEqual(renamed.translations["PT-br"], { ...translations["PT-br"], status: "review" })
  assert.equal(renamed.translations.es, translations.es)
  assert.equal(renamed.translations.ja, translations.ja)
  assert.equal(translations["PT-br"].status, "final")
  assert.equal(reviewChoiceTranslations(old, { ...rest, id: "new" }).translations, undefined)
  const rewired = { ...old, target: p.scenes[0].id }
  const rerouted = reviewChoiceTranslations(old, rewired)
  assert.equal(rerouted.target, rewired.target)
  assert.deepEqual(rerouted.translations, {
    ...old.translations,
    "PT-br": { ...old.translations["PT-br"], status: "review" },
  })
  const effectOnly = { ...old, effect: "opened" }
  assert.equal(reviewChoiceTranslations(old, effectOnly), effectOnly)
  const next = structuredClone(p)
  next.scenes[0].choices[0].label = "Check the lock"
  next.scenes[0].blocks[0].text = "Quiet."
  const tracked = trackChanges(p, next)
  assert.equal(by(tracked, "door").status, "review")
  assert.equal(by(tracked, "bells", "de").status, "review")
})

test("translation limits count UTF-8 bytes and distinct tags on each entry independently", () => {
  const p = fixture()
  const original = by(p, "door")
  const full = "🌊".repeat(16384)
  assert.equal(runtimeTextIssue(original, full), undefined)
  assert.equal(runtimeTextIssue(original, full + "a"), "rsTooLong")
  assert.equal(editRuntimeText(p, original, full + "a"), p)
  p.scenes[0].choices[0].translations = Object.fromEntries(
    Array.from({ length: 128 }, (_, i) => ["zz-" + i, { text: "Existing", status: "draft" }]),
  )
  const newTag = by(p, "door", "fr")
  assert.equal(runtimeTextIssue(newTag, "text"), "rsTooMany")
  assert.equal(editRuntimeText(p, newTag, "text"), p)
  const edited = editRuntimeText(p, by(p, "door", "ZZ-127"), "Edited")
  assert.equal(by(edited, "door", "zz-127").text, "Edited")
  assert.equal(Object.keys(edited.scenes[0].choices[0].translations).length, 128)
})
