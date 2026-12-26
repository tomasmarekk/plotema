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
  recordingBatch,
  recordingIndex,
  recordingTrack,
  seedDraft,
  voiceUpdates,
  wording,
} from "../src/recordingModel.ts"

test("browse the open recording source without exposing omissions, other roles or unfinished translations", () => {
  const project = example()
  const scene = project.scenes[0]
  const line = (id, text, voice, status, target = "") => ({
    id,
    text,
    kind: "dialogue",
    speaker: "eli",
    meta: { voice, translations: { it: { status, text: target } } },
  })
  const start = "⚓".repeat(179) + "🎙"
  const first = line("first", "ΑΚΤΟΣ", "recorded", "final", start + " Ancora")
  first.meta.voiceTracks = { it: { voice: "pickup", audioId: "it-recording" } }
  project.scenes = [
    { ...scene, blocks: [first, line("blank", "  \t\n", "pickup", "final", "Ancora")] },
    { ...scene, omitted: true, blocks: [line("omit", "Here", "pickup", "final", "Ancora")] },
    {
      ...scene,
      blocks: [
        line("pending", "Café", undefined, "review", "Ancora"),
        { ...line("other", "Here", "pickup", "final", "Ancora"), speaker: "mara" },
        line("last", "Cafe\u0301", "pickup", "final", "Ancora"),
      ],
    },
  ]
  const index = recordingIndex(project)
  const selection = { speaker: "eli", locale: "IT", offset: 0, limit: 1, query: "ancora" }
  const browse = (options = {}) => recordingBatch(index, { ...selection, ...options })
  assert.deepEqual(browse(), {
    total: 2,
    unapproved: 1,
    lineIds: ["first"],
    first: 0,
    last: 0,
    rows: [{ scene: 1, text: start + "…", voice: "pickup" }],
  })
  assert.equal(first.meta.translations.it.text, start + " Ancora")
  assert.deepEqual(browse({ query: "Σ" }).lineIds, ["first"])
  assert.deepEqual(browse({ offset: 1 }).lineIds, ["last"])
  assert.deepEqual(browse({ query: "CAFÉ" }).rows, [{ scene: 3, text: "Ancora", voice: "pending" }])
  assert.equal(browse({ query: "CAFÉ" }).unapproved, 1)
  assert.deepEqual(browse({ voice: "pickup" }).lineIds, ["first"])
  assert.deepEqual(browse({ voice: "pending" }).lineIds, ["last"])
  assert.deepEqual(browse({ voice: "recorded" }).lineIds, [])
  assert.deepEqual(browse({ locale: "", voice: "recorded", query: "" }).lineIds, ["first"])
  assert.deepEqual(browse({ locale: "", voice: "pickup", query: "" }).lineIds, ["last"])
  assert.deepEqual(browse({ locale: "", voice: "pending", query: "" }).lineIds, ["pending"])
})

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

function decisions() {
  const index = recordingIndex(example())
  const [a, b] = index.bySpeaker.get("mara")
  const { plan } = blankDraft("mara", "", [a.id, b.id])
  plan.reads = addVariant(plan.reads, 0)
  const reads = plan.reads.map(({ readId, lineId }) => ({
    readId,
    text: index.blocks.get(lineId).block.text,
  }))
  const logs = Object.fromEntries(reads.map(({ readId }) => [readId, { chosen: "take-1", pickup: "" }]))
  const session = {
    currentRevision: index.revision,
    plan,
    packet: { reads },
    speaker: "mara",
    logs,
    changes: Object.fromEntries(reads.map(({ readId }) => [readId, []])),
  }
  return { session, index, a, b, reads }
}

test("status follows all variants of the source line and an explicit pickup takes precedence", () => {
  const { session, index, a, b, reads } = decisions()
  a.block.meta = {}
  b.block.meta = { voice: "pickup" }
  const proposed = () =>
    voiceUpdates(session, index).map(({ line, before, after }) => [line.id, before, after])
  assert.deepEqual(proposed(), [
    [a.id, "pending", "recorded"],
    [b.id, "pickup", "recorded"],
  ])
  session.logs[reads[1].readId].chosen = ""
  assert.deepEqual(proposed(), [[b.id, "pickup", "recorded"]])
  session.logs[reads[0].readId].pickup = "Studio requested a new read"
  assert.deepEqual(proposed(), [
    [a.id, "pending", "pickup"],
    [b.id, "pickup", "recorded"],
  ])
  session.changes[reads[1].readId] = ["direction"]
  b.block.meta.voice = "recorded"
  assert.deepEqual(proposed(), [])
})

test("a linked clip can match the original or cleaned audio of any chosen variant", () => {
  const { session, index, a, reads } = decisions()
  a.block.meta = { voice: "pickup" }
  a.block.timing = { audioId: "linked" }
  const clip = (takeId, hash, cleanHash) => ({ takeId, audio: { hash, cleanHash } })
  session.logs[reads[0].readId].takes = [clip("take-1", "first", "clean-1"), clip("other", "old", "old")]
  session.logs[reads[1].readId].takes = [clip("take-1", "second", "clean-2")]
  for (const hash of ["old", "first", "second", "clean-1", "clean-2"]) {
    index.clips.set("linked", hash)
    assert.equal(voiceUpdates(session, index).find((r) => r.line.id === a.id).needsLink, hash === "old")
  }
  index.clips.set("linked", "old")
  a.block.meta.voice = "recorded"
  session.logs[reads[0].readId].pickup = "Retake"
  assert.equal(voiceUpdates(session, index).find((r) => r.line.id === a.id).needsLink, false)
})

test("translated, stale, reassigned or missing lines cannot supply source recording status", () => {
  const { session, index, a, b } = decisions()
  assert.equal(voiceUpdates(session, index).length, 2)
  session.plan.locale = "ja"
  assert.deepEqual(voiceUpdates(session, index), [])
  session.plan.locale = ""
  assert.deepEqual(voiceUpdates({ ...session, currentRevision: index.revision + 1 }, index), [])
  a.block.speaker = "eli"
  b.block.text += "!"
  assert.deepEqual(voiceUpdates(session, index), [])
  index.blocks.delete(b.id)
  assert.deepEqual(voiceUpdates(session, index), [])
})

test("review each translated track against its issued words and its own chosen recording", () => {
  const { session, index, a, b, reads } = decisions()
  const original = a.block.text
  const text = "Você me ouve?"
  a.block.timing = { audioId: "original", offsetMs: 1200, durationMs: 480 }
  a.block.meta = {
    voice: "recorded",
    translations: { "pt-BR": { text, status: "final" } },
    voiceTracks: { "pt-br": { voice: "pickup", audioId: "older" } },
  }
  b.block.meta = { translations: { "pt-BR": { text: b.block.text, status: "review" } } }
  session.packet.locale = "PT-br"
  session.plan.locale = "pt-BR"
  reads[0].text = reads[1].text = text
  index.clips.set("original", "picked")
  index.clips.set("older", "unrelated")
  session.logs[reads[0].readId].takes = [{ takeId: "take-1", audio: { hash: "raw", cleanHash: "picked" } }]
  const proposal = () => voiceUpdates(session, index).map(({ line, ...change }) => ({ id: line.id, ...change }))
  const expected = { id: a.id, text, before: "pickup", after: "recorded", needsLink: true }
  assert.deepEqual(proposal(), [expected])
  assert.deepEqual(recordingTrack(a.block, "fr"), {})
  assert.deepEqual(recordingTrack(a.block, ""), { voice: "recorded", audioId: "original" })
  index.clips.set("older", "picked")
  assert.deepEqual(proposal(), [{ ...expected, needsLink: false }])
  delete a.block.meta.voiceTracks
  assert.deepEqual(proposal(), [{ ...expected, before: "pending", needsLink: false }])
  session.logs[reads[1].readId].pickup = "Louder"
  assert.deepEqual(proposal(), [{ ...expected, before: "pending", after: "pickup", needsLink: false }])
  a.block.meta.translations["pt-BR"].status = "review"
  assert.deepEqual(proposal(), [])
  a.block.meta.translations["pt-BR"].status = "final"
  reads[1].text = original
  assert.deepEqual(proposal(), [])
  reads[1].text = text
  session.packet.locale = "fr"
  assert.deepEqual(proposal(), [])
})
