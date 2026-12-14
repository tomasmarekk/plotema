import test from "node:test"
import assert from "node:assert/strict"
import {
  dialogueRows,
  editStatus,
  editText,
  filterLines,
  lineStatus,
  translation,
  updateLines,
} from "../src/grid.ts"
import { makeBlock, makeProject, makeScene } from "../src/model.ts"

function fixture() {
  const project = makeProject("Tower", "Bridge")
  project.characters = ["Robin", "Robin", "Lou"].map((name, i) => ({
    name,
    id: "c" + i,
    color: "#aaaaaa",
    description: "",
  }))
  const [bridge] = project.scenes
  bridge.status = "final"
  bridge.section = "First act"
  bridge.blocks = [
    { ...makeBlock("action", "Footsteps."), id: "action" },
    {
      ...makeBlock("dialogue", "Radio check.", "c0"),
      id: "line10",
      meta: {
        listener: "c2",
        direction: "Whisper",
        tags: "radio, rain",
        assignee: "Sam",
        voice: "pickup",
        translations: {
          es: { text: "Prueba de radio.", status: "final" },
          de: { text: "Funkprobe.", status: "review" },
        },
      },
    },
    {
      ...makeBlock("dialogue", "Go ahead.", "c1"),
      id: "line2",
      meta: { status: "review", voice: "recorded" },
    },
  ]
  const roof = makeScene("Roof")
  roof.blocks = [{ ...makeBlock("dialogue", "Radio check.", "c0"), id: "line3" }]
  project.scenes.push(roof)
  return project
}

const ids = (rows) => rows.map((row) => row.id)
const filter = { query: "", speaker: "", status: "", voice: "", locale: "" }

test("the scene dock and project grid share dialogue IDs and original narrative order", () => {
  const project = fixture()
  assert.deepEqual(ids(dialogueRows(project)), ["line10", "line2", "line3"])
  const scoped = dialogueRows(project, project.scenes[1].id)
  assert.deepEqual(ids(scoped), ["line3"])
  assert.equal(scoped[0].sceneIndex, 1)
  assert.deepEqual(dialogueRows(project, "deleted"), [])
})

test("line filters combine exact speaker identity, inherited or overridden status, voice and context", () => {
  const rows = dialogueRows(fixture())
  const find = (overrides) => ids(filterLines(rows, { ...filter, ...overrides }))
  assert.deepEqual(find({ speaker: "c0", query: "RADIO" }), ["line10", "line3"])
  assert.deepEqual(find({ speaker: "c1", status: "review", voice: "recorded" }), ["line2"])
  assert.deepEqual(find({ status: "final" }), ["line10"])
  assert.deepEqual(find({ speaker: "c0", voice: "pending" }), ["line3"])
  assert.deepEqual(find({ query: "first act" }), ["line10", "line2"])
  for (const query of [" LINE10 ", "Lou", "rain", "whisper", "Sam"])
    assert.deepEqual(find({ query }), ["line10"])
  assert.deepEqual(find({ locale: "de", query: "prueba" }), [])
  assert.deepEqual(find({ locale: "es", query: "prueba" }), ["line10"])
  assert.deepEqual(find({ locale: "es", status: "missing" }), ["line2", "line3"])
})

test("natural sorting leaves matching rows stable and the original script untouched", () => {
  const rows = dialogueRows(fixture())
  const sorted = (column, direction = "ascending") => ids(filterLines(rows, filter, { column, direction }))
  assert.deepEqual(sorted("id"), ["line2", "line3", "line10"])
  assert.deepEqual(sorted("text", "descending"), ["line10", "line3", "line2"])
  assert.deepEqual(sorted("voice"), ["line3", "line10", "line2"])
  assert.deepEqual(sorted("status"), ["line3", "line2", "line10"])
  assert.deepEqual(ids(rows), ["line10", "line2", "line3"])
})

test("a cross-scene bulk edit never updates actions, unmarked rows or the undo snapshot", () => {
  const project = fixture()
  const snapshot = structuredClone(project)
  const selected = new Set(["line3", "action", "stale", "line10"])
  const changed = updateLines(project, selected, (block) => editStatus(block, "review", ""))
  assert.deepEqual(project, snapshot)
  assert.deepEqual(ids(dialogueRows(changed)), ["line10", "line2", "line3"])
  assert.deepEqual(
    dialogueRows(changed).map((row) => lineStatus(row, "")),
    ["review", "review", "review"],
  )
  assert.equal(changed.scenes[0].blocks[0], project.scenes[0].blocks[0])
  assert.equal(changed.scenes[0].blocks[2], project.scenes[0].blocks[2])
  assert.equal(
    updateLines(project, new Set(["stale"]), (block) => editStatus(block, "review", "")),
    project,
  )
  const edited = updateLines(project, new Set(["line10"]), (block) => editText(block, "New source", ""))
  assert.equal(edited.scenes[1], project.scenes[1])
  assert.equal(edited.scenes[0].blocks[1].text, "New source")
})

test("editing one translation resets only its approval and prevents approval of blanks", () => {
  const [row] = dialogueRows(fixture())
  const original = row.block
  assert.equal(editText(original, "Prueba de radio.", "es"), original)
  const changed = editText(original, "¿Me oyes?", "es")
  assert.equal(changed.text, original.text)
  assert.equal(changed.meta.voice, "pickup")
  assert.equal(changed.meta.translations.de, original.meta.translations.de)
  assert.deepEqual(changed.meta.translations.es, { text: "¿Me oyes?", status: "draft" })
  const approved = editStatus(changed, "final", "es")
  assert.equal(lineStatus({ ...row, block: approved }, "es"), "final")
  const cleared = editText(approved, "  ", "es")
  assert.equal(lineStatus({ ...row, block: cleared }, "es"), "missing")
  assert.equal(editStatus(cleared, "final", "es"), cleared)
  assert.equal(lineStatus({ ...row, block: cleared }, "de"), "review")
  assert.equal(lineStatus({ ...row, block: cleared }, ""), "final")
})

test("imported locale tags preserve their spelling through lookup, filtering, edits and approval", () => {
  const rows = dialogueRows(fixture())
  const [row] = rows
  row.block.meta.translations = { "pt-br": { text: "Oi", status: "final" } }
  const locale = "pt-BR"
  assert.equal(translation(row.block, locale).text, "Oi")
  assert.deepEqual(ids(filterLines(rows, { ...filter, locale, status: "final", query: "oi" })), ["line10"])
  const changed = editText(row.block, "Olá", locale)
  assert.deepEqual(changed.meta.translations, { "pt-br": { text: "Olá", status: "draft" } })
  const approved = editStatus(changed, "final", locale)
  assert.deepEqual(approved.meta.translations, { "pt-br": { text: "Olá", status: "final" } })
  assert.deepEqual(editText(approved, "", locale).meta.translations, {})
})
