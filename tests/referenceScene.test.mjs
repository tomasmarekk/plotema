import test from "node:test"
import assert from "node:assert/strict"
import { makeBlock, makeChoice, makeProject, makeScene } from "../src/model.ts"
import { editReference, referenceSceneNames } from "../src/referenceSceneModel.ts"
import { acknowledgeSave, localEdit, workspaceChange } from "../src/workspaceChange.ts"

const line = { kind: "block", targetId: "spoken" }
const action = { kind: "block", targetId: "action" }
const choice = { kind: "choice", targetId: "response" }

function fixture() {
  const project = makeProject("Night shift", "First transmission")
  project.scenes[0].id = "alpha"
  project.characters = [{ id: "alpha", name: "Elias", color: "#9ab9fc", description: "" }]
  project.locations = [{ id: "alpha", name: "Pier", description: "" }]
  const scene = makeScene("The reply")
  scene.id = "beta"
  scene.status = "final"
  const translations = {
    "pt-br": { text: "Pare.", status: "final" },
    de: { text: "Halt.", status: "draft" },
  }
  scene.blocks = [
    { ...makeBlock("action", "She listens."), id: "action", meta: { translations } },
    { ...makeBlock("parenthetical", "(distant)"), id: "cue" },
    {
      ...makeBlock("dialogue", "Stop.", "alpha"),
      id: "spoken",
      pageBreakBefore: true,
      timing: { durationMs: 1350, gapMs: -50 },
      meta: { voice: "recorded", direction: "Hold back", translations },
    },
  ]
  scene.choices = [
    {
      ...makeChoice("alpha", "Stop", "done", "!stopped"),
      id: "response",
      logic: { mode: "all", tests: [], effects: [] },
      translations,
    },
  ]
  project.scenes.push(scene)
  return project
}

function type(snapshot, field, text) {
  const { next } = editReference(snapshot.project, "beta", field, text)
  return workspaceChange(snapshot, snapshot, next)
}

test("editing another scene preserves IDs and timing and applies the same approval policy as the script", () => {
  const project = fixture()
  const baseline = structuredClone(project)
  const original = project.scenes[1]
  const edited = type(localEdit(project), line, "Wait.").project
  assert.equal(edited.scenes[0], project.scenes[0])
  const scene = edited.scenes[1]
  assert.equal(scene.choices, original.choices)
  assert.equal(scene.blocks[0], original.blocks[0])
  assert.equal(scene.blocks[1], original.blocks[1])
  const block = scene.blocks[2]
  assert.deepEqual(block, {
    ...original.blocks[2],
    text: "Wait.",
    meta: {
      direction: "Hold back",
      status: "review",
      voice: "pickup",
      translations: {
        "pt-br": { text: "Pare.", status: "review" },
        de: { text: "Halt.", status: "draft" },
      },
    },
  })
  assert.deepEqual(project, baseline)
})

test("only a changed performance cue marks the next recorded line as a pickup", () => {
  const first = type(localEdit(fixture()), action, "A ring.")
  const scene = first.project.scenes[1]
  assert.equal(scene.blocks[0].meta.translations["pt-br"].status, "review")
  assert.equal(scene.blocks[2].meta.voice, "recorded")
  const next = type(first, { kind: "block", targetId: "cue" }, "(urgent)")
  assert.equal(next.project.scenes[1].blocks[2].meta.voice, "pickup")
  assert.equal(next.project.scenes[1].blocks[2].meta.translations["pt-br"].status, "review")
})

test("rewriting or clearing a choice changes the label and approvals, preserving all logic and links", () => {
  const project = fixture()
  const before = project.scenes[1]
  const after = type(localEdit(project), choice, "").project.scenes[1]
  assert.equal(after.blocks, before.blocks)
  const expected = structuredClone(before.choices[0])
  expected.label = ""
  expected.translations["pt-br"].status = "review"
  assert.deepEqual(after.choices, [expected])
  assert.equal(before.choices[0].label, "Stop")
  assert.equal(before.choices[0].translations["pt-br"].status, "final")
})

test("scene fields normalize pasted headings only and keep separate undo groups per field and line", () => {
  const p = fixture()
  const edits = ["heading", "notes", "synopsis", line, action, choice].map((field) =>
    editReference(p, "beta", field, "East\r\nPier"),
  )
  assert.equal(new Set(edits.map((e) => e.key)).size, edits.length)
  assert.equal(edits[0].next.scenes[1].heading, "East Pier")
  assert.equal(edits[1].next.scenes[1].notes, "East\r\nPier")
  assert.equal(edits[2].next.scenes[1].synopsis, "East\r\nPier")
  assert.notEqual(edits[0].key, editReference(p, "alpha", "heading", "Day").key)
  assert.equal(edits[3].key, editReference(p, "beta", line, "Again.").key)
  assert.equal(edits[0].next.scenes[1].blocks, p.scenes[1].blocks)
})

test("missing and moved lines never fall through to a different edit target", () => {
  const p = fixture()
  assert.equal(editReference(p, "missing", line, "Late"), undefined)
  assert.equal(editReference(p, "alpha", line, "Late"), undefined)
  assert.equal(editReference(p, "beta", { ...choice, targetId: "spoken" }, "Wrong"), undefined)
  assert.equal(editReference(p, "beta", line, "Stop."), undefined)
  p.scenes.reverse()
  p.scenes[0].blocks.reverse()
  const { next } = editReference(p, "beta", line, "Earlier.")
  assert.equal(next.scenes[0].blocks[0].text, "Earlier.")
  assert.equal(next.scenes[1], p.scenes[1])
})

test("edits rebase over a save acknowledgment and reject a stale callback from the other pane", () => {
  const first = localEdit(fixture())
  const draft = editReference(first.project, "beta", line, "Wait.").next
  const saved = acknowledgeSave(first, { revision: 5, updatedAt: 12 })
  const changed = workspaceChange(first, saved, draft)
  assert.equal(changed.project.revision, 5)
  const stale = editReference(first.project, "alpha", "notes", "Do not overwrite.").next
  assert.equal(workspaceChange(first, changed, stale), undefined)
  const live = editReference(changed.project, "alpha", "notes", "Keep both.").next
  const result = workspaceChange(changed, changed, live)
  assert.equal(result.project.scenes[0].notes, "Keep both.")
  assert.equal(result.project.scenes[1].blocks[2].text, "Wait.")
})

test("historical names use only their own revision, including collisions across kinds", () => {
  const live = referenceSceneNames(fixture())
  const saved = referenceSceneNames([
    { kind: "scene", targetId: "alpha", title: "Signal" },
    { kind: "location", targetId: "alpha", title: "Pier 2" },
    { kind: "character", targetId: "alpha", title: "Sam" },
    { kind: "scene", targetId: "removed", title: "Earlier ending" },
  ])
  assert.equal(live.cast.get("alpha").name, "Elias")
  assert.equal(live.locations.get("alpha"), "Pier")
  assert.equal(live.scenes.get("alpha"), "First transmission")
  assert.deepEqual(saved.cast.get("alpha"), { name: "Sam" })
  assert.equal(saved.locations.get("alpha"), "Pier 2")
  assert.equal(saved.scenes.get("alpha"), "Signal")
  assert.equal(saved.scenes.get("removed"), "Earlier ending")
  assert.equal(saved.scenes.has("beta"), false)
  assert.equal(referenceSceneNames([]).cast.has("alpha"), false)
})
