import assert from "node:assert/strict"
import test from "node:test"
import {
  assignments,
  concerns,
  slot,
  matchFilenames,
  ready,
  delivery,
  selections,
  packLimit,
  audioCsv,
} from "../src/wav.ts"

const row = {
  readId: "first",
  text: "A private exchange",
  inTime: "00:01:00:12",
  outTime: "00:01:02:06",
  filename: "read_x_pt-br.wav",
}
const rows = [row, { ...row, readId: "alt", filename: "read_y_pt-br.wav" }]
const audio = { hash: "a", durationMs: 1750, sampleRate: 48000, channels: 1, bytes: 1024 }
const take = { takeId: "t1", audio, note: "Studio only" }
const manual = { takeId: "t2", note: "Private note" }
const log = { chosen: "t1", takes: [take, manual], pickup: "" }
function session() {
  return {
    packet: { reads: rows, fps: 24 },
    plan: { locale: "pt-BR", reads: rows.map((r) => ({ ...r, lineId: "same" })) },
    changes: {},
    logs: { first: log, alt: { ...log, takes: [{ ...take, takeId: "t3" }], chosen: "t3" } },
  }
}
test("a take suffix never overrides the full issued filename or chooses a logged take", () => {
  const files = [
    "Read_X_pt-BR.WAV",
    "read_X_pt-br_T012.WAV",
    "read_x_T01.wav",
    "read_x.wav",
    "read_y_pt-br_T5.wav",
    "new_read_x_pt-br.wav",
    "read_x_pt-br_t2.wav.zip",
    "read_x_pt-br_t.wav",
  ].map((name) => ({ name }))
  assert.deepEqual(matchFilenames(rows, files), ["first", "first", "", "", "alt", "", "", ""])
  assert.deepEqual(
    matchFilenames([...rows, { readId: "actual", filename: "read_y_pt-br_t5.wav" }], files.slice(4, 5)),
    ["actual"],
  )
})
test("a checked file claims its read and hash only once, attachments keep separate log identities", () => {
  const info = (hash, attach = "", skip = false) => ({
    readId: "first",
    info: { ...audio, hash },
    attach,
    skip,
  })
  const items = [
    info("a"),
    info("b", "t2", true),
    info("b", "t2"),
    info("c", "t2"),
    info("b"),
    info("d", "t1"),
    { ...info("b"), readId: "alt" },
    { ...info("e"), readId: "" },
    { ...info("e"), done: true },
  ]
  const result = assignments(session(), items)
  assert.deepEqual(
    result.map((r) => r.problem),
    [
      "waDuplicate",
      undefined,
      undefined,
      "waUsed",
      "waDuplicate",
      "waChanged",
      undefined,
      "waUnknown",
      undefined,
    ],
  )
  assert.deepEqual(
    result.filter((r) => r.include).map((r) => r.f),
    [items[2], items[6]],
  )
})
test("preflight leaves room to attach audio at the take limit", () => {
  const s = session()
  s.logs.first = { ...log, takes: Array.from({ length: 127 }, (_, i) => ({ takeId: String(i) })) }
  const item = { readId: "first", info: audio }
  const r = assignments(s, [
    item,
    { ...item, info: { hash: "b" } },
    { ...item, attach: "6", info: { hash: "c" } },
  ])
  assert.deepEqual(
    r.map((e) => e.problem),
    [undefined, "waLimit", undefined],
  )
})
test("validate new take notes by encoded size without blocking an attachment to a logged take", () => {
  const entry = { readId: "first", info: { ...audio, hash: "b" }, note: "🌊".repeat(1025) }
  const long = assignments(session(), [entry, { ...entry, note: "\x01" }, { ...entry, attach: "t2" }])
  assert.deepEqual(
    long.map((x) => x.problem),
    ["takeTooLong", "invalid", undefined],
  )
})
test("timed readings use packet frames, and warnings distinguish overrun from silence and full scale", () => {
  assert.equal(slot(row, 24), 1750)
  assert.equal(slot({ ...row, inTime: "" }, 24), 0)
  assert.deepEqual(concerns(audio, row, 24), [])
  assert.deepEqual(concerns({ ...audio, fullScale: 2, durationMs: 1751 }, row, 24), ["waFull", "waOver"])
  assert.deepEqual(concerns({ ...audio, silent: true, durationMs: 20 }, row, 24), ["waSilent", "waShort"])
})
test("delivery allows variants, linking requires one recording for each line", () => {
  const s = session(),
    both = new Set(["first", "alt"]),
    list = selections(s)
  assert.equal(list.length, 2)
  assert.equal(delivery(list, both, true).reason, "waConflict")
  assert.equal(delivery(list, both, false).reason, undefined)
  assert.equal(delivery(list, new Set(["first"]), true).group.length, 1)
  const big = [{ ...list[0], audio: { bytes: packLimit } }, list[1]]
  assert.equal(delivery(big, both, false).reason, "waZipLimit")
  assert.equal(delivery(big, new Set(["first"]), false).reason, undefined)
  assert.equal(ready({ ...log, chosen: "t2" }), undefined)
  assert.equal(ready({ ...log, pickup: "Check again" }), undefined)
  s.changes.first = ["direction"]
  assert.deepEqual(
    selections(s).map((r) => r.row.readId),
    ["alt"],
  )
})
test("reports cover missing reads and manual takes without source text, as-recorded words or notes", () => {
  const s = session()
  delete s.logs.alt
  const report = audioCsv(s)
  assert.equal(report.trim().split("\r\n").length, 4)
  assert.match(report, /read_y_pt-br\.wav/)
  assert.match(report, /48000/)
  assert.doesNotMatch(report, /private|studio|exchange/i)
})
