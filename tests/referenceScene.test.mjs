import test from "node:test"
import assert from "node:assert/strict"
import { makeBlock, makeChoice, makeProject, makeScene } from "../src/model.ts"
import { dualLayout } from "../src/dualDialogue.ts"
import { patchScene } from "../src/patchScene.ts"
import { assignCue, changeKind, editLine, editReference, referenceSceneNames } from "../src/referenceSceneModel.ts"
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

test("splitting a reference keeps the original cue and gives only the continuation its clipped marks", () => {
  const p = fixture()
  const scene = p.scenes[1]
  const source = scene.blocks[2]
  source.cueExtension = "(V.O.)"
  source.text = "Stay 🌊 here."
  source.emphasis = [{ start: 2, end: 9, bold: true }]
  const layout = dualLayout(scene.blocks)
  const split = (start, end = start) => editLine(scene, layout, new Map(), 2, { start, end })
  assert.equal(split(6), undefined)
  assert.equal(split(2, 6), undefined)
  const before = split(0)
  assert.equal(before.blocks[3], source)
  assert.equal(before.blocks[2].kind, "action")
  const cut = split(4, 5)
  assert.equal(cut.active, cut.blocks[3].id)
  assert.equal(cut.offset, 0)
  assert.deepEqual(cut.blocks[2], {
    ...source, text: "Stay", emphasis: [{ start: 2, end: 4, bold: true }],
  })
  assert.deepEqual(cut.blocks[3], {
    id: cut.active, kind: "dialogue", speaker: "alpha", text: "🌊 here.", cueExtension: "(V.O.)",
    emphasis: [{ start: 0, end: 4, bold: true }],
  })
  assert.equal(scene.blocks.length, 3)
  assert.equal(source.text, "Stay 🌊 here.")
})

test("moving a paragraph preserves links and deleting it detaches only its own anchors", () => {
  const p = fixture()
  const scene = p.scenes[1]
  p.facts = [{ events: [{ blockId: "action" }, { blockId: "spoken" }] }]
  p.worldTracks = [{ events: [{ blockId: "action" }, { blockId: "spoken" }] }]
  p.storylines = [{ beats: [
    { sceneId: scene.id, anchor: { kind: "line", id: "action" } },
    { sceneId: scene.id, anchor: { kind: "line", id: "spoken" } },
  ] }]
  const run = (op) => editLine(scene, dualLayout(scene.blocks), new Map(), 0, op)
  const next = patchScene(p, scene, { blocks: run("down").blocks })
  assert.deepEqual(next.storylines, p.storylines)
  assert.equal(next.scenes[1].blocks[1], scene.blocks[0])
  const cut = patchScene(p, scene, { blocks: run("delete").blocks })
  assert.equal(cut.scenes[0], p.scenes[0])
  for (const key of ["facts", "worldTracks"]) {
    assert.equal(cut[key][0].events[0].blockId, undefined)
    assert.equal(cut[key][0].events[1].blockId, "spoken")
    assert.equal(p[key][0].events[0].blockId, "action")
  }
  assert.equal(cut.storylines[0].beats[0].anchor, undefined)
  assert.equal(cut.storylines[0].beats[1].anchor.id, "spoken")
})

test("paragraph commands cannot separate simultaneous dialogue", () => {
  const scene = makeScene("Interruption")
  const left = makeBlock("dialogue", "Wait!", "a")
  const right = { ...makeBlock("dialogue", "No!", "b"), dualWith: left.id }
  scene.blocks = [makeBlock(), left, right, makeBlock()]
  const layout = dualLayout(scene.blocks)
  assert.equal(layout.pairs.length, 1)
  const run = (i, op) => editLine(scene, layout, new Map(), i, op)
  for (const [i, op] of [[0, "down"], [1, "add"], [2, "delete"], [3, "up"]])
    assert.equal(run(i, op), undefined)
  assert.deepEqual(run(2, "add").blocks.slice(1, 3), [left, right])
  assert.deepEqual(run(1, { start: 0, end: 0 }).blocks.slice(2, 4), [left, right])
  assert.deepEqual(run(2, { start: 3, end: 3 }).blocks.slice(1, 3), [left, right])
  assert.equal(run(2, { start: 2, end: 2 }), undefined)
  assert.equal(run(1, { start: 5, end: 5 }), undefined)
})

test("recasting a continuation carries its direction and keeps protected paragraph types", () => {
  const scene = makeScene("On deck")
  const direction = makeBlock("parenthetical", "whispering", "ren")
  const cue = { ...makeBlock("dialogue", "Hold on.", "ren"), cueExtension: "(V.O.)" }
  const timed = { ...makeBlock("action", "The horn sounds."), timing: { durationMs: 1800 } }
  scene.blocks = [direction, cue, timed, makeBlock()]
  const layout = dualLayout(scene.blocks)
  const cast = new Map([["ren", {}], ["jo", {}]])
  const edit = assignCue(scene, layout, 1, "jo")
  assert.deepEqual(edit.blocks.map((b) => b.speaker), ["jo", "jo", "", ""])
  assert.equal(edit.blocks[1].cueExtension, "(V.O.)")
  assert.equal(scene.blocks[0].speaker, "ren")
  assert.equal(assignCue(scene, layout, 2, "jo"), undefined)
  assert.equal(changeKind(scene, layout, cast, 2, "dialogue"), undefined)
  assert.equal(changeKind(scene, layout, cast, 1, "action"), undefined)
  assert.equal(changeKind(scene, layout, cast, 3, "dialogue").blocks[3].speaker, "jo")
  const pair = { ...makeBlock("dialogue", "Ready!", "jo"), dualWith: cue.id }
  scene.blocks = [cue, pair]
  const dual = dualLayout(scene.blocks)
  assert.equal(assignCue(scene, dual, 0, "jo"), undefined)
  assert.equal(assignCue(scene, dual, 1, "ren"), undefined)
  assert.equal(changeKind(scene, dual, cast, 1, "action"), undefined)
})