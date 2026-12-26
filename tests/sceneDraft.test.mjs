import { test } from "node:test"
import { recoverWording, reword } from "../src/emphasis.ts"
import { localChanges, restoreWriting } from "../src/interruptedWriting.ts"
import assert from "node:assert/strict"
import { makeBlock, makeScene } from "../src/model.ts"
import { acceptWording, adoptWording, companionBase, changedCompanion, ownsReference, restoredSources, writeAlongside } from "../src/scenePair.ts"
import {
  begin,
  change,
  choiceDeclarations,
  choiceEdits,
  choiceReviews,
  compareDraft,
  draftImpact,
  followDraft,
  incomingChanges,
  sameDraft,
  scenePayload,
  sceneEdits,
  travel,
} from "../src/sceneDraft.ts"

function scene() {
  const scene = makeScene("The crossing")
  scene.status = "final"
  scene.blocks = [
    makeBlock("parenthetical", "into the radio"),
    {
      ...makeBlock("dialogue", "Come in.", "dan"),
      meta: {
        voice: "recorded",
        translations: {
          de: { text: "Hier.", status: "final" },
          it: { text: "Qui.", status: "review" },
        },
      },
    },
    makeBlock("action", "The lamp goes out."),
  ]
  return scene
}

test("scene requests preserve order, declare removed identities and never ship production data", () => {
  const base = scene(),
    draft = structuredClone(base)
  const cut = draft.blocks.shift()
  draft.blocks.reverse()
  const fresh = makeBlock("dialogue", "Roger.", "mara")
  draft.blocks.push(fresh)
  const payload = JSON.parse(JSON.stringify(scenePayload("port", 3, 5, base, draft)))
  assert.deepEqual(payload.removed, [cut.id])
  assert.deepEqual(payload.blocks[2], { ...fresh, insert: true })
  assert.deepEqual(payload.blocks[1], {
    id: base.blocks[1].id,
    kind: "dialogue",
    speaker: "dan",
    text: "Come in.",
  })
  assert.equal(payload.revision, 5)
  assert.equal(payload.reconcile, true)
  assert.equal(sameDraft(base, draft), false)
  assert.equal(sameDraft(base, structuredClone(base)), true)
})

test("describe separate wording edits around unchanged emphasis without sending styles", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "A red light"
  original.emphasis = [{ start: 2, end: 5, bold: true }]
  const draft = structuredClone(base)
  const row = draft.blocks[2]
  row.text = "🌊 A red light."
  row.emphasis = [{ start: 5, end: 8, bold: true }]
  const request = (before, after) => JSON.parse(JSON.stringify(scenePayload("p", 0, 1, before, after))).blocks[2]
  const wire = request(base, draft)
  assert.deepEqual(wire.textEdits, [[0, 0, 3], [11, 11, 1]])
  assert.equal(wire.emphasis, undefined)
  assert.deepEqual(request(draft, base).textEdits, [[0, 3, 0], [14, 15, 0]])
  assert.equal(request(base, base).textEdits, undefined)
  row.text = "🌊 A red light"
  assert.equal(request(base, draft).textEdits, undefined)

  // A concurrent metadata change keeps the local edit boundaries and the newer production record.
  row.text += "."
  const latest = structuredClone(base)
  latest.blocks[2].meta = { status: "review" }
  const { merged, conflicts } = compareDraft(base, draft, latest)
  assert.deepEqual(conflicts, [])
  assert.deepEqual(merged.blocks[2], { ...row, meta: { status: "review" } })
  assert.deepEqual(request(latest, merged).textEdits, wire.textEdits)
})

test("keeping local wording through a conflict retains matching styles and respects a remote style change", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "A red light"
  original.emphasis = [{ start: 2, end: 5, bold: true }]
  const mine = structuredClone(base)
  const draft = mine.blocks[2]
  draft.text = "🌊 A red light."
  draft.emphasis = [{ start: 5, end: 8, bold: true }]
  const latest = structuredClone(base)
  latest.blocks[2].text += "!"
  latest.blocks[2].meta = { status: "review" }
  const current = compareDraft(base, mine, latest)
  assert.equal(current.conflicts.length, 1)
  assert.deepEqual(current.merged, latest)
  const keep = () => compareDraft(base, mine, latest, new Set([0])).merged
  assert.deepEqual(keep().blocks[2], { ...draft, meta: { status: "review" } })
  assert.deepEqual(scenePayload("p", 0, 3, latest, keep()).blocks[2].textEdits, [[0, 0, 3], [11, 12, 1]])
  delete latest.blocks[2].emphasis
  assert.equal(keep().blocks[2].emphasis, undefined)
})

test("a replacement that repeats a later styled word leaves the intervening marks intact", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "Go now. Wait now."
  original.emphasis = [
    { start: 0, end: 2, bold: true },
    { start: 3, end: 6, italic: true },
    { start: 8, end: 12, bold: true },
  ]
  const draft = structuredClone(base)
  const row = draft.blocks[2]
  for (const text of ["Wait now. Wait now.", "Wait now. Wait now!"])
    Object.assign(row, reword(row, text))
  const request = scenePayload("p", 0, 1, base, draft)
  assert.deepEqual(request.blocks[2].textEdits, [[0, 2, 4], [16, 17, 1]])
})

test("retain a rewritten word and a separate punctuation edit in the same paragraph", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "A red light"
  original.emphasis = [{ start: 2, end: 5, bold: true }]
  const draft = structuredClone(base)
  const row = draft.blocks[2]
  for (const text of ["A RED light", "The RED light", "The RED light."])
    Object.assign(row, reword(row, text))
  assert.deepEqual(row.emphasis, [{ start: 4, end: 7, bold: true }])
  const request = scenePayload("p", 0, 1, base, draft)
  assert.deepEqual(request.blocks[2].textEdits, [[0, 1, 3], [2, 5, 3], [11, 11, 1]])
})

test("removing the last emphasis leaves no stray formatting on retyped letters", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "A red light"
  original.emphasis = [{ start: 2, end: 5, bold: true }]
  const draft = structuredClone(base)
  const row = draft.blocks[2]
  for (const text of ["A d light", "A rlight"]) Object.assign(row, reword(row, text))
  assert.equal(row.emphasis, undefined)
  assert.deepEqual(scenePayload("p", 0, 1, base, draft).blocks[2].textEdits, [[2, 2, 6], [2, 11, 0]])
  delete row.emphasis
  assert.equal(scenePayload("p", 0, 1, base, draft).blocks[2].textEdits, undefined)
})

test("deleting one styled word must not move its style onto a matching letter", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "X red red."
  original.emphasis = [{ start: 2, end: 5, bold: true }, { start: 6, end: 9, bold: true }]
  const draft = structuredClone(base)
  const row = draft.blocks[2]
  for (const text of ["X red d.", "X red r"]) Object.assign(row, reword(row, text))
  assert.deepEqual(row.emphasis, [{ start: 2, end: 5, bold: true }])
  const request = scenePayload("p", 0, 1, base, draft)
  assert.deepEqual(request.blocks[2].textEdits, [[6, 6, 1], [6, 10, 0]])
})

test("keep plain insertions and shared styling separate at boundaries between different marks", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "Hello!"
  original.emphasis = [
    { start: 0, end: 3, bold: true, italic: true },
    { start: 3, end: 6, bold: true, underline: true },
  ]
  const draft = structuredClone(base)
  const row = draft.blocks[2]
  for (const text of ["🌊 Hello!", "🌊 Hero!"]) Object.assign(row, reword(row, text))
  assert.deepEqual(row.emphasis, [
    { start: 3, end: 5, bold: true, italic: true },
    { start: 5, end: 6, bold: true },
    { start: 6, end: 8, bold: true, underline: true },
  ])
  const request = scenePayload("p", 0, 1, base, draft)
  assert.deepEqual(request.blocks[2].textEdits, [[0, 0, 3], [0, 3, 2], [3, 3, 1], [3, 6, 2]])
})

test("a second edit at a new join inherits only the formatting shared on both sides", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "A crimson light"
  original.emphasis = [
    { start: 2, end: 4, bold: true, italic: true },
    { start: 4, end: 7, bold: true, italic: true, underline: true },
    { start: 7, end: 9, bold: true, underline: true },
  ]
  const draft = structuredClone(base)
  const row = draft.blocks[2]
  for (const text of ["A non light", "A neon light", "🌊 A neon light", "🌊 A neon light."])
    Object.assign(row, reword(row, text))
  const { textEdits } = scenePayload("p", 0, 1, base, draft).blocks[2]
  assert.deepEqual(textEdits, [[0, 0, 3], [2, 4, 1], [4, 7, 1, "both"], [15, 15, 1]])
  assert.deepEqual(recoverWording(original, row.text, textEdits).emphasis, row.emphasis)
  const fallback = reword(original, row.text)
  for (const context of ["bold", null, undefined, {}, true]) {
    const bad = structuredClone(textEdits)
    bad[2][3] = context
    assert.deepEqual(recoverWording(original, row.text, bad), fallback)
  }
})

test("a replacement that reuses the middle letter may still inherit less emphasis", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "A green light"
  original.emphasis = [
    { start: 2, end: 3, bold: true, italic: true },
    { start: 3, end: 4, bold: true, italic: true, underline: true },
    { start: 4, end: 7, bold: true, underline: true },
  ]
  const draft = structuredClone(base)
  const row = draft.blocks[2]
  for (const text of ["A ren light", "A red light", "A red light."])
    Object.assign(row, reword(row, text))
  const { textEdits } = scenePayload("p", 0, 1, base, draft).blocks[2]
  assert.deepEqual(textEdits, [[2, 4, 1, "right"], [4, 7, 2], [13, 13, 1]])
  assert.deepEqual(recoverWording(original, row.text, textEdits).emphasis, row.emphasis)

  const other = structuredClone(base)
  const updated = other.blocks[2]
  for (const text of ["A 🌊 een light", "A 🌊ren light"]) Object.assign(updated, reword(updated, text))
  const edits = scenePayload("p", 0, 1, base, other).blocks[2].textEdits
  assert.deepEqual(edits, [[2, 3, 2], [3, 5, 1, "left"]])
  assert.deepEqual(recoverWording(original, updated.text, edits).emphasis, updated.emphasis)
})

test("draft recovery checks the style on either side of a replacement next to emoji", () => {
  const block = {
    text: "🌊i🚢",
    emphasis: [
      { start: 0, end: 2, bold: true, italic: true },
      { start: 2, end: 3, bold: true, italic: true, underline: true },
      { start: 3, end: 5, bold: true, underline: true },
    ],
  }
  const text = "🌊a🚢!"
  const recover = (side) => recoverWording(block, text, [[2, 3, 1, side], [5, 5, 1]]).emphasis
  const [left, , right] = block.emphasis
  assert.deepEqual(recover("left"), [{ ...left, end: 3 }, right])
  assert.deepEqual(recover("right"), [left, { ...right, start: 2 }])
  assert.deepEqual(recover("both"), [left, { start: 2, end: 3, bold: true }, right])
  for (const [value, edits] of [
    ["Ai🚢!", [[0, 2, 1, "left"], [5, 5, 1]]],
    ["Ai🚢!", [[0, 2, 1, "right"], [5, 5, 1]]],
    ["🌊ia🚢!", [[3, 3, 1, "both"], [5, 5, 1]]],
    ["🌊🚢!", [[2, 3, 0, "both"], [5, 5, 1]]],
  ]) assert.deepEqual(recoverWording(block, value, edits), reword(block, value))
})

test("overlapping styles keep their common flags after other changes around the word", () => {
  const base = scene()
  const original = base.blocks[2]
  original.text = "A crimson light"
  original.emphasis = [
    { start: 2, end: 4, bold: true, italic: true },
    { start: 4, end: 7, bold: true, italic: true, underline: true },
    { start: 7, end: 9, bold: true, underline: true },
  ]
  for (const [word, replacement] of [["blue", [2, 9, 4]], ["cyan", [3, 8, 2]]]) {
    const draft = structuredClone(base)
    const row = draft.blocks[2]
    for (const text of [`A ${word} light`, `Now A ${word} light`, `Now A ${word} light.`])
      Object.assign(row, reword(row, text))
    const { textEdits } = scenePayload("p", 0, 1, base, draft).blocks[2]
    assert.deepEqual(textEdits, [[0, 0, 4], replacement, [15, 15, 1]])
    assert.deepEqual(recoverWording(original, row.text, textEdits).emphasis, row.emphasis)
  }
})

test("preserve distinct runs in repeated words even when another styled word was deleted", () => {
  const base = scene()
  const before = base.blocks[2]
  before.text = "Cut red or red"
  before.emphasis = [
    { start: 0, end: 3, underline: true },
    { start: 4, end: 7, bold: true },
    { start: 11, end: 14, italic: true },
  ]
  const draft = structuredClone(base)
  draft.blocks[2].text = "red and red!"
  draft.blocks[2].emphasis = [{ start: 0, end: 3, bold: true }, { start: 8, end: 11, italic: true }]
  const wire = scenePayload("p", 0, 1, base, draft).blocks[2]
  assert.deepEqual(wire.textEdits, [[0, 4, 0], [8, 10, 3], [14, 14, 1]])
  assert.equal(wire.emphasis, undefined)
})

test("a changed direction reopens its recorded dialogue and counts only final translations", () => {
  const base = scene(),
    draft = structuredClone(base)
  draft.blocks[0].text = "into the radio "
  assert.equal(draftImpact(base, draft.blocks).pickups, 0)
  draft.blocks[0].text = "under her breath"
  const result = draftImpact(base, draft.blocks)
  assert.equal(result.pickups, 1)
  assert.equal(result.translations, 1)
  assert.equal(result.approvals, 2)
  assert.deepEqual(result.speakers.get("dan"), [base.blocks[1].id])
  draft.blocks[1].speaker = "mara"
  assert.equal(draftImpact(base, draft.blocks).pickups, 1)
})

test("conflict resolution applies only the selected wording to authoritative production fields", () => {
  const base = scene(),
    mine = structuredClone(base),
    latest = structuredClone(base)
  mine.title = "The new watch"
  latest.title = "The last watch"
  mine.blocks[1].text = "Hello?"
  latest.blocks[1].text = "Do you read?"
  latest.blocks[1].meta.voice = "pickup"
  mine.blocks[0].text = "quietly"
  latest.blocks[2].text = "A flash."
  const result = compareDraft(base, mine, latest, new Set([1]))
  assert.deepEqual(
    result.conflicts.map((d) => d.key),
    ["title", "line"],
  )
  assert.equal(result.conflicts[0].before, base.title)
  assert.equal(result.conflicts[1].before.text, "Come in.")
  assert.equal(result.merged.title, latest.title)
  assert.deepEqual(
    result.merged.blocks.map((b) => b.text),
    ["quietly", "Hello?", "A flash."],
  )
  assert.equal(result.merged.blocks[1].meta.voice, "pickup")
  assert.equal(latest.blocks[1].text, "Do you read?")
  latest.blocks.pop()
  mine.blocks[2].text = "Keep this."
  assert.equal(compareDraft(base, mine, latest), undefined)
  mine.blocks.reverse()
  assert.equal(compareDraft(base, mine, latest), undefined)
})

test("independent reordering and wording survive while deletion of a new recording stops the merge", () => {
  const base = scene(),
    mine = structuredClone(base),
    latest = structuredClone(base)
  mine.blocks.reverse()
  latest.blocks[2].text = "A flash."
  assert.equal(compareDraft(base, mine, latest).merged.blocks[0].text, "A flash.")
  mine.blocks.splice(1, 1)
  latest.blocks[1].meta.voice = "pickup"
  assert.equal(compareDraft(base, mine, latest), undefined)
})

test("typing coalesces by field, undo restores the active paragraph and a fresh branch clears redo", () => {
  const base = scene()
  const original = begin(base)
  const a = change(original, { ...original.frame, scene: { ...base, title: "A" } }, "title", 20)
  const b = change(a, { ...a.frame, scene: { ...base, title: "AB" } }, "title", 70)
  const c = change(b, { ...b.frame, active: base.blocks[1].id }, "text", 90)
  assert.equal(c.past.length, 2)
  const undo = travel(c, false)
  assert.equal(undo.frame.active, base.blocks[0].id)
  assert.equal(travel(undo, false).frame.scene.title, base.title)
  assert.equal(travel(undo, true).frame.active, base.blocks[1].id)
  assert.equal(change(undo, original.frame).next.length, 0)
})

test("an interrupted writing session exports only changed fields and structural operations", () => {
  const saved = scene()
  const draft = structuredClone(saved)
  draft.heading = "EXT. PIER"
  draft.notes = ""
  draft.blocks[1].speaker = "new"
  draft.blocks[2].text = "Wind."
  const added = makeBlock("dialogue", "Wake up.", "voice")
  draft.blocks = [added, draft.blocks[2], draft.blocks[1]]
  const patch = JSON.parse(JSON.stringify(sceneEdits("ferry", 2, 42, saved, draft)))
  assert.equal(patch.revision, 42)
  assert.equal(patch.sceneId, saved.id)
  assert.deepEqual(patch.fields, { heading: "EXT. PIER", ...(saved.notes ? { notes: "" } : {}) })
  assert.deepEqual(patch.changes, [
    { id: added.id, line: 1, insert: true, kind: "dialogue", text: "Wake up.", speaker: "voice" },
    { id: saved.blocks[2].id, line: 2, text: "Wind." },
    { id: saved.blocks[1].id, line: 3, speaker: "new" },
  ])
  assert.deepEqual(
    patch.order,
    draft.blocks.map((b) => b.id),
  )
  assert.deepEqual(patch.removed, [saved.blocks[0].id])
  assert.doesNotMatch(JSON.stringify(patch), /Come in|Hier\.|recorded|into the radio|The crossing/)
})

test("choice draft exports omit unchanged context and distinguish removed rules from untouched ones", () => {
  const original = {
    id: "leave",
    label: "Board the ferry",
    condition: "ticket",
    effect: "aboard",
    target: "deck",
    once: true,
    prior: { mode: "all", tests: [{ choice: "pay", taken: true }] },
    translations: { es: { text: "Subir al ferry", status: "final" } },
  }
  const draft = { ...original, condition: "pass", prior: undefined, once: undefined }
  const exported = JSON.parse(JSON.stringify(choiceEdits(original, draft, 0, 1)))
  assert.deepEqual(exported, {
    kind: "update",
    id: "leave",
    index: 1,
    fields: { condition: "pass", prior: null, once: false },
  })
  assert.deepEqual(choiceEdits(undefined, draft, 0, 0).fields, {
    condition: "pass",
    effect: "aboard",
    label: "Board the ferry",
    target: "deck",
  })
})

test("a draft can reuse a declaration after removing its last rule without committing orphaned variables", () => {
  const gate = { id: "gate" }
  const keys = { id: "keys" }
  const variables = [gate, keys]
  const test = { variable: "keys", op: "ge", value: 2 }
  const effect = { variable: "keys", op: "add", value: -1 }
  const previous = { variable: "saved", op: "set", value: 1 }
  const used = choiceDeclarations(variables, { tests: [test], effects: [previous, effect] })
  assert.deepEqual(used, [
    { item: gate, refs: [] },
    { item: keys, refs: [{ tests: [test], effects: [effect] }] },
  ])
  assert.deepEqual(choiceDeclarations(variables).map((v) => v.refs), [[], []])
  assert.deepEqual(variables, [gate, keys])
})

test("following another writer keeps local typing and rebases undo and redo on their exact update", () => {
  const base = scene(), incoming = structuredClone(base)
  incoming.blocks[1].text = "Please respond."
  incoming.blocks[1].meta.voice = "pickup"
  incoming.synopsis = "Waiting for an answer"
  const id = base.blocks[2].id
  const edit = (history, text) => {
    const draft = structuredClone(history.frame.scene)
    draft.blocks[2].text = text
    return change(history, { scene: draft, active: id })
  }
  const history = travel(edit(edit(begin(base, id), "One"), "Two"), false)
  const next = followDraft(base, history, incoming, "scene-write-" + id)
  assert.equal(next.frame.scene.blocks[2].text, "One")
  assert.equal(travel(next, true).frame.scene.blocks[2].text, "Two")
  assert.equal(travel(next, false).frame.scene.blocks[2].text, base.blocks[2].text)
  for (const frame of [next.frame, ...next.next, ...next.past]) {
    assert.equal(frame.scene.synopsis, incoming.synopsis)
    assert.equal(frame.scene.blocks[1], incoming.blocks[1])
    assert.equal(frame.active, id)
  }
  assert.equal(history.frame.scene.blocks[1].text, "Come in.")
})

test("a follow check never changes a focused field, undoable overlap, recast or changed structure", () => {
  const base = scene(),
    incoming = structuredClone(base),
    mine = structuredClone(base)
  mine.blocks[1].text = "Local"
  incoming.blocks[1].text = "Remote"
  const clean = begin(base)
  const edited = change(clean, { scene: mine, active: mine.blocks[1].id })
  for (const h of [edited, travel(edited, false), change(edited, clean.frame)])
    assert.equal(followDraft(base, h, incoming), undefined)
  assert.equal(followDraft(base, clean, incoming, "scene-write-" + base.blocks[1].id), undefined)
  assert.equal(followDraft(base, clean, { ...incoming, notes: "New note" }, "fields"), undefined)
  incoming.blocks[1].speaker = "ren"
  assert.equal(followDraft(base, clean, incoming), undefined)
  assert.equal(followDraft(base, clean, { ...base, blocks: base.blocks.slice(1) }), undefined)
  assert.equal(followDraft(base, clean, { ...base, omitted: true }), undefined)
  assert.equal(followDraft(base, clean, { ...base, choices: [{ id: "a", target: "new" }] }), undefined)
  assert.equal(followDraft(base, clean, { ...base, locationId: "new" }), undefined)
  const [rename] = incomingChanges(base, base, (b, before) =>
    b === base.blocks[1] ? (before ? "Kit" : "Ren") : b.text,
  )
  assert.equal(rename.before, "Kit")
  assert.equal(rename.after, "Ren")
})

test("incoming change review reports insertions and removals without false moves", () => {
  const base = scene(),
    incoming = structuredClone(base)
  const fresh = makeBlock("action", "Wait.")
  incoming.blocks.unshift(fresh)
  incoming.blocks.splice(2, 1)
  incoming.heading = "INT. ROOM"
  const rows = incomingChanges(base, incoming, (b) => b.text)
  assert.equal(rows.length, 3)
  assert.equal(rows[0].key, "heading")
  assert.equal(rows[1].to, 1)
  assert.equal(rows[1].after, "Wait.")
  assert.equal(rows[2].from, 2)
  assert.equal(rows[2].before, "Come in.")
})

test("a companion line uses its saved scene coordinate and refuses a partial or historical source", () => {
  const page = scene()
  const record = page.blocks[1]
  const target = { kind: "block", targetId: record.id }
  const context = {
    labels: [{ kind: "character", targetId: "dan", title: "Daniel" }],
    ordinal: 2,
    scene: page,
    scenePosition: 107,
  }
  const saved = { record, context, version: { revision: 12, updatedAt: 814 } }
  assert.deepEqual(companionBase(saved, 12, target), {
    position: 107,
    revision: 12,
    updatedAt: 814,
    scene: page,
    speakers: { dan: "Daniel" },
  })
  assert.equal(companionBase(saved, 13, target), undefined)
  assert.equal(companionBase(saved, 12, { ...target, revision: 12 }), undefined)
  assert.equal(companionBase(saved, 12, { ...target, targetId: "elsewhere" }), undefined)
  assert.equal(
    companionBase({ ...saved, context: { ...context, scenePosition: undefined } }, 12, target),
    undefined,
  )
  assert.equal(ownsReference(page, { ...target, kind: "choice" }), false)
  const tab = { kind: "scene", targetId: page.id }
  const live = { ...saved, record: page, context: { labels: [], ordinal: 108 } }
  assert.equal(companionBase(live, 12, tab).position, 107)
  assert.equal(companionBase({ ...live, record: { ...page, omitted: true } }, 12, tab), undefined)
})

test("a companion keeps the later keystroke or undo when the saved wording arrives", () => {
  const base = { scene: scene() }
  const first = begin(base.scene)
  const field = { kind: "block", targetId: base.scene.blocks[1].id }
  const typed = writeAlongside(first, field, "Answer.")
  const sent = typed.frame.scene
  assert.equal(sent.blocks[1].text, "Answer.")
  assert.equal(base.scene.blocks[1].text, "Come in.")
  assert.equal(changedCompanion({ base, history: typed }), true)
  assert.equal(changedCompanion({ base, history: travel(typed, false) }), false)
  const saved = structuredClone(sent)
  saved.blocks[1].meta.voice = "pickup"
  for (const [history, expected] of [
    [typed, "Answer."],
    [travel(typed, false), "Come in."],
    [writeAlongside(typed, field, "Answer me."), "Answer me."],
  ]) {
    const next = acceptWording(history, sent, saved)
    assert.equal(next.frame.scene.blocks[1].text, expected)
    assert.equal(next.frame.scene.blocks[1].meta.voice, "pickup")
    assert.equal(next.group, undefined)
  }
  assert.equal(writeAlongside(typed, "heading", "EXT. PIER\r\nNIGHT").frame.scene.heading, "EXT. PIER NIGHT")
  assert.equal(writeAlongside(typed, { ...field, kind: "choice" }, "No"), typed)
  assert.equal(writeAlongside(typed, { ...field, targetId: "missing" }, "No"), typed)
})

test("rejoining restores local structure and a separate pending attempt only against its exact base", async () => {
  const saved = scene()
  const base = { position: 11, scene: saved, revision: 3, updatedAt: 12, speakers: { dan: "Daniel" } }
  const sent = structuredClone(saved)
  sent.blocks.shift()
  sent.blocks.reverse()
  sent.blocks.push(makeBlock("dialogue", "Too late.", "dan"))
  const local = structuredClone(sent)
  local.blocks[2].text = "Too late. Turn around."
  local.notes = "Waiting for a reply."
  const attempt = { editor: "writer", number: 2 }
  const main = localChanges("ferry", base, local.blocks[2].id, local, undefined, { scene: sent, attempt })
  const raw = JSON.stringify(main)
  for (const hidden of ["into the radio", "Come in.", "The lamp goes out.", "Hier.", "recorded", "Daniel"])
    assert.equal(raw.includes(hidden), false)
  const record = {
    record: saved, version: { revision: 3, updatedAt: 12 },
    context: { ordinal: 12, labels: [], assets: [] },
  }
  const loaded = await restoreWriting({ main }, async (project, target, revision) => {
    assert.deepEqual([project, target, revision], ["ferry", saved.id, 3])
    return record
  })
  assert.deepEqual(loaded.main.history.frame, { scene: local, active: local.blocks[2].id })
  assert.deepEqual(loaded.uncertain.scene, sent)
  assert.deepEqual(loaded.uncertain.attempt, attempt)
  assert.equal(loaded.uncertain.cut, true)
  for (const wrong of [
    { ...record, version: { revision: 4 } },
    { ...record, record: { ...saved, id: "another" } },
    { ...record, context: { ...record.context, ordinal: 1 } },
  ]) await assert.rejects(restoreWriting({ main }, async () => wrong), { code: "conflict" })
})

test("rejoin keeps the emphasis of pending and later wording without exporting saved metadata", async () => {
  const saved = scene()
  const original = saved.blocks[1]
  original.emphasis = [{ start: 0, end: 4, italic: true }]
  const base = { position: 11, scene: saved, revision: 3, updatedAt: 12, speakers: { dan: "Daniel" } }
  const sent = structuredClone(saved)
  sent.blocks[1].text = "🌊 Come in. Now."
  sent.blocks[1].emphasis = [{ start: 3, end: 7, italic: true }]
  const local = structuredClone(sent)
  local.blocks[1].text = "Please, 🌊 Come in. Now!"
  local.blocks[1].emphasis = [{ start: 11, end: 15, italic: true }]
  const attempt = { editor: "writer", number: 2 }
  const main = localChanges("ferry", base, original.id, local, undefined, { scene: sent, attempt })
  assert.doesNotMatch(JSON.stringify(main), /italic|emphasis|recorded|translations|Hier\.|Daniel/)
  assert.doesNotMatch(JSON.stringify(sceneEdits("ferry", 11, 3, saved, local)), /textEdits|italic/)
  const restored = await restoreWriting({ main }, async () => ({
    record: saved, version: { revision: 3, updatedAt: 12 },
    context: { ordinal: 12, labels: [], assets: [] },
  }))
  assert.deepEqual(restored.main.history.frame.scene, local)
  assert.deepEqual(restored.uncertain.scene, sent)
  assert.deepEqual(restored.uncertain.attempt, attempt)
})

test("continuations preserve style during a loss of access without exporting voice data", async () => {
  const saved = scene()
  const base = { position: 11, scene: saved, revision: 3, updatedAt: 12, speakers: { dan: "Daniel" } }
  const format = { emphasis: [{ start: 0, end: 2, italic: true }], cueExtension: "(V.O.)" }
  const row = { ...makeBlock("dialogue", "🌊 Here.", "dan"), ...format }
  const draft = { ...saved, blocks: [...saved.blocks, { ...row, meta: saved.blocks[1].meta, timing: { durationMs: 1200 } }] }
  const main = localChanges("ferry", base, row.id, draft)
  assert.doesNotMatch(JSON.stringify(main), /timing|recorded|translations|Hier\./)
  const restored = await restoreWriting({ main }, async () => ({
    record: saved, version: { revision: 3, updatedAt: 12 },
    context: { ordinal: 12, labels: [], assets: [] },
  }))
  const recovered = restored.main.history.frame.scene
  assert.deepEqual(recovered.blocks.at(-1), row)
  const payload = (sources) => scenePayload("ferry", 11, 3, saved, recovered, sources).blocks.at(-1)
  assert.deepEqual(payload(), { ...row, insert: true })
  const restore = { revision: 1, position: 4 }
  const { emphasis, cueExtension, ...identity } = row
  assert.deepEqual(payload(new Map([[row.id, restore]])), { ...identity, insert: true, restore })
})

test("restored marks use one read per historical scene and never send production data", async () => {
  const prior = scene()
  const original = { ...prior.blocks[1], text: "Say RED now", emphasis: [{ start: 4, end: 7, bold: true }] }
  const also = { ...original, id: "another" }
  const plain = makeBlock("action", "The door opens.")
  prior.blocks = [original, also, plain]
  const base = { ...prior, blocks: [] }
  const first = { ...original, text: "🌊 Say RED now?", emphasis: [{ start: 7, end: 10, bold: true }] }
  const draft = { ...base, blocks: [first, also, plain] }
  const origin = { revision: 3, position: 7 }
  const sources = new Map([[original.id, origin], [also.id, origin], [plain.id, { revision: 1, position: 8 }]])
  const loaded = []
  const read = async (revision) => {
    loaded.push(revision)
    return { version: { revision }, record: prior, context: { ordinal: 8, labels: [] } }
  }
  const checked = await restoredSources(draft, sources, read)
  assert.deepEqual(loaded, [3])
  const payload = scenePayload("harbor", 0, 5, base, draft, checked)
  assert.deepEqual(payload.blocks[0], {
    id: original.id, kind: original.kind, speaker: original.speaker, insert: true, text: first.text,
    restore: { ...origin, textEdits: [[0, 0, 3], [11, 11, 1]] },
  })
  assert.deepEqual(payload.blocks[1].restore, origin)
  assert.deepEqual(sources.get(original.id), { revision: 3, position: 7 })
  assert.doesNotMatch(JSON.stringify(payload), /emphasis|timing|translations|recorded/)
  assert.equal(await restoredSources(base, sources, read), sources)
  assert.deepEqual(loaded, [3])
  prior.blocks = [also]
  await assert.rejects(restoredSources(draft, sources, read), { code: "conflict" })
})

function branching() {
  const page = scene()
  page.choices = [
    { id: "a", label: "Stay", target: "pier", condition: "watch", effect: "", once: true,
      translations: { it: { status: "final", text: "Resta" } } },
    { id: "b", label: "Sail", target: "sea", condition: "", effect: "sailed" },
  ]
  return page
}

test("choice wording shares undo and sparse saves while lost access keeps only local labels", async () => {
  const page = branching()
  const origin = { position: 11, scene: page, revision: 3, updatedAt: 12, speakers: {} }
  const field = { kind: "choice", targetId: "a" }
  const sent = writeAlongside(begin(page), field, "Wait here")
  const local = writeAlongside(sent, field, "")
  assert.equal(sameDraft(page, sent.frame.scene), false)
  assert.equal(travel(local, false).frame.scene, page)
  assert.equal(local.frame.scene.choices[0].label, "")
  assert.equal(local.frame.scene.choices[1], page.choices[1])
  const request = scenePayload("p", 11, 3, page, sent.frame.scene)
  assert.deepEqual(request.choiceLabels, [{ id: "a", label: "Wait here" }])
  assert.equal(scenePayload("p", 11, 3, page, page).choiceLabels, undefined)
  const pending = { scene: sent.frame.scene, attempt: { editor: "writer", number: 7 } }
  const main = localChanges("p", origin, "one", local.frame.scene, undefined, pending)
  for (const data of [request, main]) assert.doesNotMatch(JSON.stringify(data), /translations|once|watch|pier|Sail|Resta|Stay/)
  assert.deepEqual(main.patch.choiceLabels, [{ id: "a", label: "" }])
  const record = { record: page, version: { revision: 3, updatedAt: 12 }, context: { ordinal: 12, labels: [] } }
  const loaded = await restoreWriting({ main }, async () => record)
  assert.deepEqual(loaded.main.history.frame.scene, local.frame.scene)
  assert.deepEqual(loaded.uncertain.scene, sent.frame.scene)
  const saved = structuredClone(sent.frame.scene)
  saved.choices[0].translations.it.status = "review"
  const accepted = acceptWording(local, sent.frame.scene, saved)
  assert.equal(accepted.frame.scene.choices[0].label, "")
  assert.equal(accepted.frame.scene.choices[0].translations.it.status, "review")
  assert.equal(choiceReviews(page.choices[0], saved.choices[0]), 1)
  assert.equal(choiceReviews(page.choices[0]), 0)
  assert.equal(choiceReviews(sent.frame.scene.choices[0], page.choices[0]), 1)
  const impact = draftImpact(page, page.blocks, sent.frame.scene.choices)
  assert.equal(impact.edited, 1)
  assert.equal(impact.translations, 1)
})

test("compare labels by identity after reordering and retain the new branch context and approvals", () => {
  const base = branching()
  const mine = structuredClone(base)
  mine.choices[0].label = "Wait"
  const latest = structuredClone(base)
  latest.choices.reverse()
  latest.choices[0].label = "Leave"
  latest.choices[1].target = "elsewhere"
  latest.choices[1].translations.it = { text: "Aspetta", status: "review" }
  const first = compareDraft(base, mine, latest)
  assert.deepEqual(first.conflicts, [])
  assert.deepEqual(first.merged.choices, [latest.choices[0], { ...latest.choices[1], label: "Wait" }])
  latest.choices[1].label = "Stop"
  const result = compareDraft(base, mine, latest)
  assert.deepEqual(result.conflicts, [
    { key: "choiceLabel", id: "a", index: 1, before: "Stay", mine: "Wait", latest: "Stop" },
  ])
  assert.deepEqual(result.merged.choices, latest.choices)
  assert.deepEqual(compareDraft(base, mine, latest, new Set([0])).merged.choices, first.merged.choices)
  latest.choices.pop()
  assert.equal(compareDraft(base, mine, latest), undefined)
  assert.deepEqual(compareDraft(base, base, latest).merged.choices, latest.choices)
})

test("following remote paragraphs preserves choice text in both directions of local history", () => {
  const base = branching()
  const history = writeAlongside(begin(base), { kind: "choice", targetId: "a" }, "Wait")
  const latest = structuredClone(base)
  latest.blocks[0].text = "on deck"
  const next = followDraft(base, history, latest)
  assert.equal(next.frame.scene.choices[0].label, "Wait")
  assert.equal(travel(next, false).frame.scene.choices[0].label, "Stay")
  const withRedo = followDraft(base, travel(history, false), latest)
  assert.equal(travel(withRedo, true).frame.scene.choices[0].label, "Wait")
  assert.equal(travel(withRedo, true).frame.scene.blocks[0].text, "on deck")
  latest.choices[0].label = "Stay on deck"
  assert.equal(followDraft(base, history, latest), undefined)
})

test("adopting a scene groups source changes and keeps translation-only restores out of undo", () => {
  const base = scene()
  const draft = structuredClone(base)
  draft.blocks[0].text = "without turning"
  draft.blocks[1].text = "Can you hear me?"
  const saved = adoptWording(begin(base, base.blocks[1].id), draft)
  assert.equal(saved.frame.active, base.blocks[1].id)
  assert.equal(saved.past.length, 1)
  assert.deepEqual(travel(saved, false).frame.scene, base)
  const restored = structuredClone(draft)
  restored.blocks[1].meta.translations.de.text = "Hallo?"
  const next = adoptWording(saved, restored)
  assert.equal(next.past.length, 1)
  assert.equal(next.frame.scene, restored)
  assert.equal(travel(travel(next, false), true).frame.scene, restored)
})
