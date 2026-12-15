import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import {
  areas,
  defaults,
  searchScopes,
  asQuery,
  asRequest,
  fieldLabel,
  remember,
  initialSelection,
  selectedCount,
  toggleOrdinal,
  validationError,
  rewriteImpact,
  activatedPanel,
} from "../src/findModel.ts"

test("default replacement is restricted to the script and preserves whitespace", () => {
  const project = example()
  const filters = defaults(true)
  filters.text = "  "
  const literal = asQuery(filters, [], "watch", "")
  assert.deepEqual(literal.areas, ["script"])
  assert.equal(literal.replacement, "")
  assert.equal(literal.text, "  ")
  assert.equal(areas.length, 17)
  assert.ok(areas.includes("knowledge"))
  assert.ok(areas.includes("breakdown"))
  const lookup = asQuery(defaults(false), [], "watch")
  assert.deepEqual(lookup.areas, [])
  assert.equal(lookup.replacement, undefined)
  assert.deepEqual(asRequest(project, true), { id: project.id, revision: project.revision })
  assert.equal(asRequest(project, false).project, project)
})
test("scene scopes reflect the active path and optional selected group without unrelated scenes", () => {
  const project = example()
  const scopes = searchScopes(project, "answer", "crossing")
  const range = (scope) =>
    asQuery({ ...defaults(false), scope, speakerId: "eli", kinds: ["dialogue"] }, scopes, "answer")
  assert.deepEqual(range("here").sceneIds, ["answer"])
  assert.deepEqual(range("group/call").sceneIds, ["watch", "answer", "log"])
  assert.deepEqual(range("group/verify").sceneIds, ["answer", "log"])
  assert.deepEqual(range("group/crossing").sceneIds, ["stairs", "reef", "list"])
  assert.equal(range("group/unknown").sceneIds, undefined)
  assert.equal(range("here").speakerId, "eli")
  assert.deepEqual(range("").kinds, ["dialogue"])
  assert.equal(searchScopes(project, "answer", "verify").filter((g) => g.id === "verify").length, 1)
})
test("ordinal selections work across pages in both include and exclude modes", () => {
  for (const all of [true, false]) {
    const initial = { ...initialSelection, all }
    const selected = [0, 28, 89].reduce(toggleOrdinal, initial)
    assert.equal(selectedCount(selected, 100), all ? 97 : 3)
    const toggled = toggleOrdinal(selected, 28)
    assert.deepEqual(toggled.ordinals, [0, 89])
    assert.equal(selectedCount(toggled, 100), all ? 98 : 2)
    assert.deepEqual(initial.ordinals, [])
  }
})
test("history only remembers queries and matching options, limited to ten and deduplicated", () => {
  let recent = []
  const entry = (text) => ({
    ...defaults(true),
    speakerId: "eli",
    text,
    replacement: "private",
    scope: "here",
  })
  for (let i = 0; i < 13; i++) recent = remember(recent, entry(String(i)))
  recent = remember(recent, { ...entry("9"), regex: true })
  assert.equal(recent.length, 10)
  assert.deepEqual(recent[0], { text: "9", regex: true, words: false, sensitive: false })
  assert.equal(recent.at(-1).text, "3")
  assert.equal(recent.filter((x) => x.text === "9").length, 1)
  assert.equal(remember(recent, entry("  ")), recent)
})
test("the browser counts UTF-8 bytes at the same boundaries as search validation", () => {
  const text = "🌊".repeat(256)
  assert.equal(validationError({ text, replacement: text.repeat(8) }), undefined)
  assert.equal(validationError({ text: text + "!" }), "findLength")
  assert.equal(validationError({ text, replacement: text.repeat(8) + "!" }), "findLength")
})
test("impact distinguishes newly invalidated approvals, translations and performance pickups", () => {
  const project = example()
  function copies(p) {
    return [p.scenes[0].blocks[2].meta, p.scenes[0].choices[0], p.objectives[0], p.objectives[0].stages[0]]
  }
  for (const item of copies(project))
    item.translations = { fr: { text: "test", status: "final" }, es: { text: "test", status: "review" } }
  const draft = structuredClone(project)
  assert.deepEqual(rewriteImpact(project, draft), { pickups: 0, approvals: 0 })
  for (const item of copies(draft)) item.translations.fr.status = "review"
  Object.assign(draft.scenes[0].blocks[2].meta, { voice: "pickup", status: "review" })
  assert.deepEqual(rewriteImpact(project, draft), { pickups: 1, approvals: 5 })
})
test("result metadata resolves related fields and opens the correct section of a profile", () => {
  const t = (key) => key
  assert.equal(fieldLabel({ field: "voice", kind: "block" }, t), "voice")
  assert.equal(fieldLabel({ field: "voice", kind: "character" }, t), "castVoiceDirection")
  assert.equal(fieldLabel({ field: "text", kind: "stage" }, t), "objLog")
  assert.equal(fieldLabel({ field: "id", kind: "asset" }, t), "ID")
  assert.equal(activatedPanel("pronunciation"), "castVoice")
  assert.equal(activatedPanel("backstory"), "castBiography")
  assert.equal(activatedPanel("name"), "castProfile")
})
