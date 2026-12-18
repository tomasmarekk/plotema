import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { checkFiles } from "../src/mediaCheckModel.ts"

function item(id, name, data) {
  return { id, name, bytes: data.length, hash: createHash("sha256").update(data).digest("hex") }
}
const scan = (assets, files) => checkFiles(assets, files, new AbortController().signal, () => {})

test("verify bytes, renamed copies, normalized names and conflicting local files independently of order", async () => {
  const assets = [
    item("1", "Café.wav", "abc"),
    item("2", "second.wav", "abc"),
    item("3", "cue.wav", "bcd"),
    item("4", "absent.wav", "def"),
  ]
  const files = [
    new File(["abc"], "CAFE\u0301.WAV"),
    new File(["abc"], "alternate.wav"),
    new File(["XXX"], "cue.wav"),
    new File(["bigger"], "second.wav"),
  ]
  for (const selected of [files, [...files].reverse()]) {
    const { matches, failed } = await scan(assets, selected)
    assert.equal(failed, 0)
    assert.deepEqual(
      [...matches.values()].map((row) => row.state),
      ["mcMatch", "mcRenamed", "mcChanged", "mcMissing"],
    )
    assert.equal(matches.get("2").copies, 2)
  }
})

test("distinguish unreadable candidates and skip unrelated file sizes", async () => {
  let reads = 0
  const bad = (size) => ({
    name: "other",
    size,
    arrayBuffer: async () => {
      reads++
      throw Error()
    },
  })
  const { matches, failed } = await scan(
    [item("1", "x", "abc"), item("2", "y", "abcd")],
    [bad(3), bad(500000000)],
  )
  assert.equal(reads, 1)
  assert.equal(failed, 1)
  assert.equal(matches.get("1").state, "mcUnknown")
  assert.equal(matches.get("2").state, "mcMissing")
})

test("stop a superseded run before publishing the next batch of matches", async () => {
  const stop = new AbortController()
  const files = Array.from({ length: 3500 }, (_, n) => new File(["a"], String(n)))
  await assert.rejects(
    checkFiles([item("1", "x", "a")], files, stop.signal, () => stop.abort()),
    { name: "AbortError" },
  )
})

test("a folder of unrelated sizes yields to Cancel without reading or copying the list", async () => {
  const stop = new AbortController()
  let inspected = 0
  const files = new Proxy(
    { length: 100_000 },
    {
      get(target, property) {
        if (property === "length") return target.length
        inspected++
        return { name: "unrelated-" + property, size: 75 }
      },
    },
  )
  let scheduled = false
  await assert.rejects(
    checkFiles([item("1", "take", "clip")], files, stop.signal, () => {
      if (!scheduled) setTimeout(() => stop.abort(), 0)
      scheduled = true
    }),
    { name: "AbortError" },
  )
  assert.ok(inspected > 0 && inspected < files.length)
})

test("renamed and exact copies stay separate for identical names with different contents", async () => {
  const assets = [
    item("a", "Session.wav", "first"),
    item("b", "Session.wav", "other"),
    item("c", "Guide.wav", "first"),
    item("d", "Session.wav", "third"),
  ]
  const files = [
    new File(["first"], "elsewhere.wav"),
    new File(["other"], "SESSION.wav"),
    new File(["first"], "Guide.wav"),
    new File(["noise"], "Session.wav"),
  ]
  const { matches } = await scan(assets, files)
  assert.deepEqual(matches.get("a"), { state: "mcRenamed", name: "elsewhere.wav", copies: 2 })
  assert.equal(matches.get("b").state, "mcMatch")
  assert.equal(matches.get("c").state, "mcMatch")
  assert.equal(matches.get("c").copies, 2)
  assert.equal(matches.get("d").state, "mcChanged")
})
