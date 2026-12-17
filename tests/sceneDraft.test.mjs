import { test } from "node:test"
import assert from "node:assert/strict"
import { makeBlock, makeScene } from "../src/model.ts"
import {
  begin,
  change,
  compareDraft,
  draftImpact,
  sameDraft,
  scenePayload,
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
