import assert from "node:assert/strict"
import test from "node:test"
import { example } from "../src/example.ts"
import {
  blankDraft,
  addVariant,
  asRead,
  cueMatches,
  checkReads,
  fromSession,
  frameOffset,
  timeValid,
  pickups,
  recordingIndex,
  seedDraft,
  wording,
} from "../src/recordingModel.ts"

test("scope a recording order to one speaker and never infer public names or private cues", () => {
  const project = example()
  const index = recordingIndex(project)
  const [a, b] = index.bySpeaker.get("eli")
  const [other] = index.bySpeaker.get("mara")
  const seed = { speaker: "", ids: [b.id, other.id, a.id], locale: "" }
  assert.equal(seedDraft(index, seed).plan.reads.length, 0)
  const draft = seedDraft(index, { ...seed, speaker: "eli" })
  assert.deepEqual(
    draft.plan.reads.map((r) => r.lineId),
    [b.id, a.id],
  )
  assert.equal(draft.plan.alias, "")
  assert.equal(draft.plan.role, "")
  assert.equal(draft.plan.brief, "")
  assert.ok(draft.plan.reads.every((r) => !r.cueId && !r.direction && !r.listener))
  assert.equal(checkReads(index, draft).size, 0)
  const wrong = checkReads(index, { ...draft, speaker: "mara" })
  assert.equal(wrong.get(draft.plan.reads[0].readId), "recDifferent")
})

test("cue suggestions respect source order, incoming branches and translation approval", () => {
  const project = example()
  const [entry, second, , third] = project.scenes
  for (const scene of project.scenes) scene.choices = []
  entry.choices = [{ target: third.id }]
  second.choices = [{ target: third.id }]
  const index = recordingIndex(project)
  const source = index.blocks.get(third.blocks.find((b) => b.kind === "dialogue").id)
  const candidates = cueMatches(index, source, "", "", "incoming")
  assert.deepEqual(new Set(candidates.map((x) => x.scene.id)), new Set([entry.id, second.id]))
  assert.ok(
    cueMatches(index, source, "", "", "scene").every((x) => x.ordinal < source.ordinal && x.scene === third),
  )
  const line = candidates.find((x) => x.block.kind === "dialogue").block
  line.meta = { translations: { "pt-BR": { text: "Somente esta frase", status: "review" } } }
  assert.equal(wording(line, "pt-br"), "")
  assert.deepEqual(cueMatches(index, source, "pt-br", "", "incoming"), [])
  line.meta.translations["pt-BR"].status = "final"
  assert.equal(wording(line, "PT-br"), "Somente esta frase")
  assert.deepEqual(
    cueMatches(index, source, "pt-br", "esta", "incoming").map((x) => x.id),
    [line.id],
  )
  const draft = blankDraft(source.speaker.id, "pt-br", [source.id])
  const [r] = draft.plan.reads
  assert.equal(checkReads(index, draft).get(r.readId), "recExclude")
  source.block.meta = { translations: { "PT-BR": { text: "Resposta", status: "final" } } }
  r.cueId = source.id
  assert.equal(checkReads(index, draft).get(r.readId), "recCueError")
  r.cueId = line.id
  assert.equal(checkReads(index, draft).size, 0)
})

test("variants have unique read IDs, validate case-insensitively and survive a selective pickup draft", () => {
  const index = recordingIndex(example())
  const [line, other] = index.bySpeaker.get("mara")
  const draft = blankDraft("mara", "", [line.id, other.id])
  const reads = addVariant(addVariant(draft.plan.reads, 0), 0)
  assert.equal(new Set(reads.map((r) => r.readId)).size, 4)
  assert.deepEqual(
    reads.map((r) => r.variant),
    ["", "3", "2", ""],
  )
  draft.plan.reads = reads
  reads[0].variant = "Shout"
  reads[2].variant = " shout  "
  assert.equal(checkReads(index, draft).get(reads[2].readId), "recDuplicate")
  const session = {
    plan: draft.plan,
    changes: { [reads[2].readId]: ["direction"] },
    logs: { [reads[1].readId]: { pickup: "Noise" }, [reads[2].readId]: { pickup: "Also requested" } },
  }
  assert.deepEqual(pickups(session), reads.slice(1, 3))
  const next = fromSession(session, "mara", true)
  assert.deepEqual(
    next.plan.reads.map((r) => r.readId),
    [reads[1].readId, reads[2].readId],
  )
  assert.equal(next.summary.version, 0)
  assert.equal(next.logs, undefined)
})

test("timecode checks frames, chronology, both bounds and free timing", () => {
  const row = asRead("line")
  assert.equal(timeValid(row, 24), true)
  assert.equal(timeValid({ ...row, sync: "timed" }, 24), false)
  assert.equal(frameOffset("00:01:05:12", 24), 1572)
  assert.equal(frameOffset("00:01:05:24", 24), -1)
  assert.equal(frameOffset("00:01:05:24", 25), 1649)
  assert.equal(frameOffset("01:00:60:00", 30), -1)
  assert.equal(frameOffset("0:01:05:12", 24), -1)
  assert.equal(timeValid({ ...row, inTime: "00:01:05:12" }, 24), false)
  assert.equal(timeValid({ ...row, inTime: "00:01:05:12", outTime: "00:01:05:12" }, 24), false)
  assert.equal(timeValid({ ...row, inTime: "00:01:05:12", outTime: "00:01:05:13" }, 24), true)
})
