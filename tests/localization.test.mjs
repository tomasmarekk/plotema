import test from "node:test"
import assert from "node:assert/strict"
import { makeScene, makeChoice, makeBlock, makeProject } from "../src/model.ts"
import { example } from "../src/example.ts"
import { revisionImpact } from "../src/impact.ts"
import { trackChanges } from "../src/workflow.ts"
import { mergeContext } from "../src/mergeContext.ts"
import { resultChanges } from "../src/mergeModel.ts"
import {
  languageTags,
  segments,
  translate,
  checkIndex,
  filterSegments,
  noFilters,
  batchEntries,
  neighboring,
  validTerm,
  setTerm,
  formatIssue,
  previewLimits,
  translationVoice,
} from "../src/localization.ts"

test("dub preview follows the exact language, final status and linked clip, never the source", () => {
  const project = makeProject("Train", "Platform")
  const scene = project.scenes[0]
  const line = makeBlock("dialogue", "Now?")
  line.meta = {
    voice: "recorded",
    translations: { "pt-BR": { text: "Agora?", status: "final" }, it: { text: "Ora?", status: "draft" } },
    voiceTracks: {
      "pt-br": { voice: "recorded", audioId: "take" },
      it: { voice: "recorded" },
      fr: { audioId: "file" },
      es: { voice: "pickup", audioId: "older" },
    },
  }
  scene.blocks = [line]
  scene.choices = [makeChoice(scene.id, "Now?")]
  const read = (locale, draft) => translationVoice(segments(project, locale)[0].row, draft)
  const original = { voice: "recorded", preview: false, linked: true, needsFinal: false }
  assert.deepEqual(read("pt-br"), original)
  assert.deepEqual(read("PT-BR", { text: "Agora?", status: "final" }), original)
  for (const draft of [
    { text: "Agora?", status: "draft" },
    { text: "Agora?", status: "review" },
    { text: "Agora? ", status: "final" },
  ]) assert.deepEqual(read("pt-BR", draft), { ...original, voice: "pickup", preview: true })
  assert.deepEqual(read("it"), { ...original, linked: false, needsFinal: true })
  assert.equal(read("it", { text: "Ora?", status: "final" }).voice, "pickup")
  assert.deepEqual(read("fr"), { ...original, voice: "pending" })
  assert.deepEqual(read("es", { text: "¿Ahora?", status: "draft" }), { ...original, voice: "pickup" })
  for (const tag of ["pt", "pt-PT", "de"]) assert.equal(read(tag), undefined)
  assert.equal(translationVoice(segments(project, "pt-BR")[1].row), undefined)
  assert.equal(line.meta.voiceTracks["pt-br"].voice, "recorded")
})

test("Full identifies the saved recording by line ID across a move and clears the preview after save", () => {
  const saved = makeProject("Train", "Platform")
  const line = makeBlock("dialogue", "Now?")
  line.meta = { translations: { fr: { text: "Maintenant ?", status: "final" } },
    voiceTracks: { fr: { voice: "recorded", audioId: "take" } } }
  saved.scenes[0].blocks = [line]
  const changed = structuredClone(saved)
  changed.scenes[0].blocks[0].meta.translations.fr.status = "review"
  changed.scenes.unshift(makeScene("Earlier"))
  const live = trackChanges(saved, changed)
  const row = segments(live, "fr").find((s) => s.id === line.id).row
  assert.deepEqual(translationVoice(row, undefined, saved), {
    voice: "pickup", preview: true, linked: true, needsFinal: false,
  })
  assert.equal(translationVoice(row, undefined, live).preview, false)
  assert.equal(translationVoice(segments(saved, "fr")[0].row, undefined, saved).voice, "recorded")
})

test("draft measurements match the Rust limits fixture for graphemes, choices and authored durations", () => {
  const limits = { maxDialogue: 3, maxChoice: 2, maxReadingSpeed: 3 }
  const text = "a\u0301👩‍🚀日本"
  const spoken = makeBlock("dialogue", "abc")
  const timed = { ...spoken, timing: { durationMs: 1200 } }
  const length = { code: "length", actual: 4, limit: 3 }
  const speed = { code: "speed", actual: 3.34, limit: 3 }
  assert.deepEqual(previewLimits(timed, text, limits), [length, speed])
  assert.deepEqual(previewLimits(timed, text, { maxReadingSpeed: 3 }), [speed])
  assert.deepEqual(previewLimits(spoken, text, limits), [length])
  assert.deepEqual(previewLimits({ ...spoken, timing: { gapMs: 700 } }, text, { maxReadingSpeed: 3 }), [])
  assert.deepEqual(previewLimits({ ...timed, kind: "action" }, text, limits), [])
  assert.deepEqual(previewLimits(makeChoice("end", "Run"), text, limits), [{ ...length, limit: 2 }])
})

test("translation previews preserve spaces and line endings, skipping only blank drafts and inactive rules", () => {
  const choice = makeChoice("end", "Run")
  const limits = { maxChoice: 8 }
  assert.deepEqual(previewLimits(choice, " a  b\r\n ", limits), [{ code: "length", actual: 7, limit: 8 }])
  for (const blank of ["", " \r\n\t\u00a0", "\0\u001f"]) assert.deepEqual(previewLimits(choice, blank, limits), [])
  assert.deepEqual(previewLimits(choice, "Run", { maxDialogue: 8, maxReadingSpeed: 2 }), [])
  assert.deepEqual(previewLimits(makeBlock("dialogue"), "Run", {}), [])
})

test("draft limits include equal and passing values and round a slight speed excess upwards", () => {
  const spoken = makeBlock("dialogue", "Coffee, quick!")
  const limits = { maxDialogue: 10, maxReadingSpeed: 8 }
  const preview = (durationMs, text) => previewLimits({ ...spoken, timing: { durationMs } }, text, limits)
  assert.deepEqual(preview(1250, "Cafe\u0301, vite"), [
    { code: "length", actual: 10, limit: 10 },
    { code: "speed", actual: 8, limit: 8 },
  ])
  assert.deepEqual(preview(1250, "Café"), [
    { code: "length", actual: 4, limit: 10 },
    { code: "speed", actual: 3.2, limit: 8 },
  ])
  assert.deepEqual(preview(12_499, "a".repeat(100))[1], { code: "speed", actual: 8.01, limit: 8 })
})

function fixture() {
  const p = example()
  const first = p.scenes[0]
  first.choices[0].translations = { FR: { status: "final", text: "Answer" } }
  p.objectives[0].id = first.choices[0].id
  const [stage] = p.objectives[0].stages
  stage.id = first.blocks[0].id
  stage.translations = { Fr: { text: "Record", status: "draft" } }
  return p
}

test("typed IDs prevent collisions across source kinds and mixed-case locale values survive one batch", () => {
  const p = fixture(),
    snapshot = structuredClone(p)
  const rows = segments(p, "fr")
  assert.equal(rows.length, new Set(rows.map((s) => s.key)).size)
  const edits = rows
    .filter((s) => [p.scenes[0].blocks[0].id, p.scenes[0].choices[0].id].includes(s.id))
    .map((segment) => ({ segment, text: "Copy " + segment.kind }))
  assert.equal(edits.length, 4)
  const after = translate(p, edits)
  assert.notEqual(after, p)
  assert.deepEqual(p, snapshot)
  assert.equal(after.scenes[0].choices[0].translations.FR.text, "Copy choice")
  assert.equal(after.scenes[0].choices[0].translations.fr, undefined)
  assert.equal(after.scenes[0].blocks[0].meta.translations.fr.text, "Copy block")
  assert.equal(after.objectives[0].stages[0].translations.Fr.text, "Copy stage")
  assert.equal(after.objectives[0].translations.fr.text, "Copy objective")
  assert.equal(after.scenes[1], p.scenes[1])
  for (const { segment } of edits)
    assert.equal(segments(after, "fr").find((s) => s.key === segment.key).status, "draft")
  assert.equal(translate(after, edits), after)
})

test("stale, duplicate and oversized edits abort the whole selection without changing recordings", () => {
  const p = makeProject("Platform", "Arrival")
  const s = p.scenes[0]
  s.blocks = [
    { ...makeBlock("dialogue", "Hello"), meta: { voice: "recorded", status: "final" } },
    makeBlock("dialogue", "Yes"),
  ]
  const [first, second] = segments(p, "de")
  const a = { segment: first, text: "One" }
  assert.equal(translate(p, [a, a]), p)
  assert.equal(translate(p, [a, { segment: second, text: "🌊".repeat(16385) }]), p)
  const updated = translate(p, [a])
  assert.equal(updated.scenes[0].blocks[0].meta.voice, "recorded")
  assert.equal(updated.scenes[0].blocks[0].meta.status, "final")
  assert.equal(translate(updated, [a, { segment: second, text: "Two" }]), updated)
  const clear = translate(updated, [{ segment: segments(updated, "DE")[0], text: "" }])
  assert.equal(segments(clear, "de")[0].status, "missing")
})

test("translation-only changes to choices appear in revision comparisons and retain a distinct source status", () => {
  const p = fixture()
  const segment = segments(p, "fr").find((v) => v.kind === "choice")
  const after = translate(p, [{ segment, text: "Receive the call." }])
  const changes = revisionImpact(p, after)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].sourceChanged, false)
  assert.equal(changes[0].voice, false)
  assert.deepEqual(changes[0].translations, [
    {
      locale: "FR",
      before: { text: "Answer", status: "final" },
      after: { text: "Receive the call.", status: "draft" },
    },
  ])
})

test("a moved response or line keeps approval when the context matches and requests review when its context changes", () => {
  const p = makeProject("Platform", "Arrival")
  const s = p.scenes[0],
    end = makeScene("Departure")
  const final = { es: { status: "final", text: "One" } }
  const spoken = { ...makeBlock("dialogue", "Hello"), meta: { translations: final, voice: "recorded" } }
  s.blocks = [makeBlock("parenthetical", "softly"), spoken]
  s.choices = [{ ...makeChoice(end.id, "Open"), translations: final }]
  p.scenes.push(end)
  const move = structuredClone(p)
  move.scenes[1].blocks = move.scenes[0].blocks.splice(0)
  move.scenes[1].choices = move.scenes[0].choices.splice(0)
  assert.equal(trackChanges(p, move), move)
  move.scenes[1].blocks.shift()
  move.scenes[1].choices[0].target = s.id
  const result = trackChanges(p, move).scenes[1]
  assert.equal(result.blocks[0].meta.voice, "pickup")
  assert.equal(result.blocks[0].meta.translations.es.status, "review")
  assert.equal(result.choices[0].translations.es.status, "review")
  assert.equal(spoken.meta.translations.es.status, "final")
})

const rule = {
  id: "boat",
  locale: "fr",
  source: "Meridian",
  target: "Meridian",
  notes: "Ship name",
  alternatives: ["The Meridian"],
  caseSensitive: false,
}

test("glossary forms, duplicate detection and merge previews are scoped by language and case", () => {
  const p = makeProject("Two", "Pier")
  const a = setTerm(p, rule)
  assert.equal(
    validTerm({ ...rule, id: "copy", locale: "FR", source: "meridian" }, a.glossary),
    "locConflict",
  )
  assert.equal(validTerm({ ...rule, id: "copy", locale: "it" }, a.glossary), undefined)
  assert.equal(validTerm({ ...rule, alternatives: ["meridian"] }, a.glossary), "locGlossLength")
  assert.equal(validTerm({ ...rule, notes: "🌊".repeat(513) }, a.glossary), "locGlossLength")
  assert.equal(validTerm({ ...rule, id: "copy", source: " Meridian " }, a.glossary), "locConflict")
  assert.equal(validTerm({ ...rule, alternatives: [" meridian "] }, a.glossary), "locGlossLength")
  assert.equal(validTerm({ ...rule, target: "A\u2028B" }, a.glossary), "locGlossLength")
  assert.equal(validTerm({ ...rule, notes: "a\0b" }, a.glossary), "locGlossLength")
  assert.equal(validTerm({ ...rule, notes: "a\r\n\tb", target: "\u0130".repeat(128) }, a.glossary), undefined)
  const b = setTerm(a, { ...rule, target: "Vessel" })
  assert.deepEqual(languageTags(b), ["fr"])
  const changes = resultChanges(a, b)
  assert.deepEqual(
    changes.map((item) => item.path),
    [["glossary", rule.id, "target"]],
  )
  const describe = mergeContext(a, a, b, (v) => v)(changes[0])
  assert.match(describe.title, /Meridian/)
  assert.equal(describe.latest, "Vessel")
  assert.deepEqual(setTerm(b, rule, true).glossary, [])
})

test("inconsistent wording keeps typed IDs and filters even when its partner is outside the checked selection", () => {
  const p = fixture()
  const objective = p.objectives[0]
  objective.stages[0].translations.Fr.status = "final"
  const all = segments(p, "fr")
  const choice = all.find((s) => s.kind === "choice")
  const stage = all.find((s) => s.kind === "stage")
  const report = checkIndex({
    issues: [
      { kind: "stage", id: stage.id, code: "inconsistent", other: { kind: "stage", id: "another" } },
      { kind: "block", id: stage.id, code: "speed" },
      { kind: "objective", id: choice.id, code: "placeholderOrder" },
      { kind: "choice", id: choice.id, code: "term", termId: rule.id },
      { kind: "choice", id: choice.id, code: "inconsistent", other: { kind: "choice", id: "outside" } },
    ],
    matches: [{ kind: "choice", id: choice.id, termId: rule.id }],
    truncated: true,
  }, [rule])
  const filter = { ...noFilters, state: "inconsistent" }
  assert.deepEqual(filterSegments(all, filter, report), [choice, stage])
  assert.deepEqual(filterSegments(all, { ...filter, term: rule.id }, report), [choice])
  assert.deepEqual(filterSegments(all, { ...filter, only: new Set([stage.key]) }, report), [stage])
  assert.deepEqual(filterSegments(all, { ...filter, kind: "journal", query: "Record" }, report), [stage])
  assert.deepEqual(filterSegments(all, { ...filter, speaker: "other" }, report), [])
  assert.deepEqual(filterSegments(all, filter, checkIndex(undefined, [])), [])
})

test("placeholder checks group repeated warnings and respect the selected scope and typed IDs", () => {
  const all = segments(fixture(), "fr")
  const choice = all.find((s) => s.kind === "choice")
  const stage = all.find((s) => s.kind === "stage")
  const report = checkIndex({
    issues: [
      { kind: "stage", id: stage.id, code: "placeholderOrder" },
      { kind: "choice", id: choice.id, code: "term", termId: rule.id },
      { kind: "choice", id: choice.id, code: "missingPlaceholder", token: "{name}", count: 2 },
      { kind: "choice", id: choice.id, code: "extraPlaceholder", token: "{port}", count: 1 },
      { kind: "objective", id: choice.id, code: "length" },
    ],
    matches: [{ kind: "choice", id: choice.id, termId: rule.id }],
  }, [rule])
  const filter = { ...noFilters, state: "placeholders" }
  assert.deepEqual(filterSegments(all, filter, report), [choice, stage])
  assert.deepEqual(filterSegments(all, { ...filter, term: rule.id }, report), [choice])
  assert.deepEqual(filterSegments(all, { ...filter, only: new Set([stage.key]) }, report), [stage])
  assert.deepEqual(filterSegments(all, { ...filter, kind: "journal", query: "Record" }, report), [stage])
  assert.deepEqual(filterSegments(all, { ...filter, kind: "choice", query: "Not present" }, report), [])
})

test("filtering isolates visible selection, quality checks and current terms while preserving reading order", () => {
  const p = fixture(),
    all = segments(p, "fr")
  const first = all.find((s) => s.kind === "choice"),
    second = all.find((s) => s.kind === "stage")
  const problem = { kind: first.kind, id: first.id, code: "missingPlaceholder", token: "{name}", count: 2 }
  const report = checkIndex(
    { issues: [problem], matches: [{ kind: second.kind, id: second.id, termId: rule.id }] },
    [rule],
  )
  assert.equal(formatIssue(problem), true)
  assert.equal(formatIssue({ ...problem, code: "speed" }), false)
  assert.deepEqual(filterSegments(all, { ...noFilters, state: "issues" }, report), [first])
  assert.deepEqual(filterSegments(all, { ...noFilters, term: rule.id }, report), [second])
  const rows = filterSegments(all, { ...noFilters, only: new Set([first.key, second.key]) }, report)
  assert.deepEqual(batchEntries(rows, new Set([first.key, all[0].key])), [first])
  assert.equal(neighboring(all, rows, first).next, second)
  assert.equal(neighboring(all, rows, all[0]).next, first)
  assert.deepEqual(batchEntries(rows, new Set()), rows)
})
