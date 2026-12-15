import test from "node:test"
import assert from "node:assert/strict"
import { makeProject } from "../src/model.ts"
import { blankDraft, recordingIndex } from "../src/recordingModel.ts"
import { missingSpeaker, recoverDraft, replacementSpeakers } from "../src/sessionRecovery.ts"

function setup() {
  const project = makeProject("Relay", "Control room")
  project.characters = [
    { id: "operator", name: "Operator" },
    { id: "remote", name: "Operator" },
  ]
  const lines = [
    { id: "cue", text: "Ready?", kind: "dialogue", speaker: "remote" },
    { id: "one", text: "Go ahead.", kind: "dialogue", speaker: "operator" },
    { id: "two", text: "Stand by.", kind: "dialogue", speaker: "operator" },
  ]
  project.scenes[0].blocks = lines
  const draft = blankDraft("removed", "", ["one", "one", "two"])
  draft.plan.role = "Receiver"
  draft.plan.alias = "Contact"
  draft.plan.brief = "Keep the signal clear."
  Object.assign(draft.plan.reads[1], {
    cueId: "cue",
    variant: "Urgent",
    direction: "Quietly",
    listener: "Control",
    sync: "timed",
    inTime: "00:00:02:12",
    outTime: "00:00:03:00",
  })
  return { project, lines, draft }
}

test("the script identifies a speaker by ID and counts all variants without changing the saved plan", () => {
  const { project, draft } = setup()
  const original = structuredClone(draft)
  const index = recordingIndex(project)
  assert.equal(missingSpeaker(index, draft), true)
  assert.deepEqual(
    replacementSpeakers(index, draft).map(({ id, count }) => [id, count]),
    [
      ["operator", 3],
      ["remote", 0],
    ],
  )
  for (const id of ["remote", "missing", ""]) assert.equal(recoverDraft(index, draft, id).next, undefined)
  const { matched, usable, next } = recoverDraft(index, draft, "operator")
  assert.equal(matched, 3)
  assert.equal(usable, 3)
  assert.deepEqual(next, { ...original, speaker: "operator" })
  assert.deepEqual(draft, original)
  assert.equal(missingSpeaker(index, next), false)
  assert.equal(recoverDraft(index, next, "operator").next, undefined)
})

test("missing, unassigned, non-dialogue and mixed speakers require an explicit repair", () => {
  for (const patch of [{ id: "gone" }, { speaker: "" }, { kind: "action" }, { speaker: "remote" }]) {
    const { project, draft, lines } = setup()
    Object.assign(lines[2], patch)
    const result = recoverDraft(recordingIndex(project), draft, "operator")
    assert.equal(result.first, 2)
    assert.equal(result.matched, 2)
    assert.equal(result.usable, 2)
    assert.equal(result.reason, "recMismatch")
    assert.equal(result.next, undefined)
    assert.equal(draft.plan.reads.length, 3)
  }
})

test("broken cues block reassignment, while draft timing and localization can still be repaired later", () => {
  const { project, draft, lines } = setup()
  const index = recordingIndex(project)
  const variant = draft.plan.reads[1]
  for (const cue of ["missing", "one", "cue"]) {
    lines[0].kind = "transition"
    variant.cueId = cue
    const result = recoverDraft(index, draft, "operator")
    assert.equal(result.reason, "recBrokenCue")
    assert.equal(result.first, 1)
    assert.equal(result.next, undefined)
  }
  lines[0].kind = "dialogue"
  draft.plan.locale = "de"
  for (const line of lines)
    line.meta = { translations: { DE: { text: "Hallo", status: line.id === "two" ? "review" : "final" } } }
  variant.inTime = ""
  const result = recoverDraft(index, draft, "operator")
  assert.equal(result.matched, 3)
  assert.equal(result.usable, 1)
  assert.deepEqual(result.next.plan, draft.plan)
})

test("an empty draft can retain its role and brief even if no speakers remain in the project", () => {
  const { project, draft } = setup()
  project.characters = []
  draft.plan.reads = []
  const index = recordingIndex(project)
  const { next } = recoverDraft(index, draft, "")
  assert.deepEqual(next, { ...draft, speaker: "" })
  assert.equal(missingSpeaker(index, next), false)
  assert.equal(missingSpeaker(index, blankDraft("")), false)
})
