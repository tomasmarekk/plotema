import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { checkFiles, createComparison, createFileScan } from "../src/mediaCheckModel.ts"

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

test("small reads overlap and a later copy finishing first cannot change the suggested filename", async () => {
  const first = Promise.withResolvers()
  const names = []
  const files = ["original.wav", "copy.wav", "copy2.wav"].map((name, i) => ({
    name,
    size: 3,
    async arrayBuffer() {
      names.push(name)
      if (!i) await first.promise
      return Buffer.from("abc")
    },
  }))
  const pending = scan([item("1", "take.wav", "abc")], files)
  await new Promise((resolve) => setImmediate(resolve))
  const started = names.length
  first.resolve()
  const { matches } = await pending
  assert.ok(started > 1)
  assert.deepEqual(matches.get("1"), { state: "mcRenamed", name: "original.wav", copies: 3 })
})

test("a slow folder keeps both the number of open files and the total size of each batch bounded", async () => {
  const small = Buffer.from("abc")
  const large = Buffer.alloc(3 * 1024 * 1024)
  const oversized = Buffer.alloc(5 * 1024 * 1024)
  const assets = [small, large, oversized].map((data, i) => item(String(i), "take" + i, data))
  const clips = [...Array(40).fill(small), large, small, large, oversized, small]
  let active = 0
  let bytes = 0
  let peak = 0
  let peakBytes = 0
  const files = clips.map((data, i) => ({
    name: String(i),
    size: data.length,
    async arrayBuffer() {
      active++
      bytes += data.length
      peak = Math.max(peak, active)
      peakBytes = Math.max(peakBytes, bytes)
      await new Promise((resolve) => setImmediate(resolve))
      bytes -= data.length
      active--
      return data
    },
  }))
  const updates = []
  const result = await checkFiles(assets, files, new AbortController().signal, (done) => updates.push(done))
  assert.ok(peak > 1 && peak <= 16)
  assert.equal(peakBytes, oversized.length)
  assert.deepEqual(updates, [32, clips.length])
  assert.deepEqual(Array.from(result.matches.values(), (v) => v.copies), [42, 2, 1])
})

test("cancelling while a batch is reading starts no further files and publishes no progress", async () => {
  const stop = new AbortController()
  const hold = Promise.withResolvers()
  let opened = 0
  const files = Array.from({ length: 200 }, () => ({
    name: "take",
    size: 3,
    async arrayBuffer() {
      opened++
      await hold.promise
      return Buffer.from("abc")
    },
  }))
  const updates = []
  const pending = checkFiles([item("1", "take", "abc")], files, stop.signal, (done) => updates.push(done))
  await new Promise((resolve) => setImmediate(resolve))
  const waiting = opened
  stop.abort()
  hold.resolve()
  await assert.rejects(pending, { name: "AbortError" })
  assert.ok(waiting > 1 && waiting <= 16)
  assert.equal(opened, waiting)
  assert.deepEqual(updates, [])
})

test("a failed read in a batch leaves verified copies intact and only uncertain matches unresolved", async () => {
  const offline = { name: "lost", size: 3, async arrayBuffer() { throw Error("offline") } }
  const { matches, failed } = await scan(
    [item("1", "take", "abc"), item("2", "lost", "xyz"), item("3", "other", "more")],
    [new File(["abc"], "backup"), offline, new File(["abc"], "take")],
  )
  assert.equal(failed, 1)
  assert.deepEqual(matches.get("1"), { state: "mcMatch", name: undefined, copies: 2 })
  assert.equal(matches.get("2").state, "mcUnknown")
  assert.equal(matches.get("3").state, "mcMissing")
})

test("pausing a comparison finishes at most the current group, then resumes without rereading", async () => {
  const job = createFileScan()
  const started = Promise.withResolvers()
  const ready = Promise.withResolvers()
  const paused = Promise.withResolvers()
  const reads = []
  const files = Array.from({ length: 41 }, (_, i) => ({
    name: "take-" + i,
    size: 3,
    async arrayBuffer() {
      reads.push(i)
      if (i === 0) {
        started.resolve()
        await ready.promise
      }
      return Buffer.from("abc")
    },
  }))
  const work = checkFiles(
    [item("1", "take", "abc")],
    files,
    job.signal,
    (done) => paused.resolve(done),
    job.waiting,
  )
  await started.promise
  job.setPaused(true)
  job.setPaused(true)
  ready.resolve()
  const done = await paused.promise
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(done, 16)
  assert.equal(reads.length, done)
  job.setPaused(false)
  const { matches } = await work
  assert.deepEqual(reads, files.map((_, i) => i))
  assert.deepEqual(matches.get("1"), { state: "mcRenamed", name: "take-0", copies: 41 })
})

test("cancel releases a paused final group without publishing a result", async () => {
  const job = createFileScan()
  const paused = Promise.withResolvers()
  const work = checkFiles(
    [item("1", "take", "clip")],
    [new File(["clip"], "take")],
    job.signal,
    paused.resolve,
    job.waiting,
  )
  job.setPaused(true)
  assert.equal(await paused.promise, 1)
  job.abort()
  assert.equal(job.waiting(), undefined)
  await assert.rejects(work, { name: "AbortError" })
})

test("streamed library pages retain pending names, failed sizes and duplicates across sources", async () => {
  const job = createFileScan()
  const assets = [
    item("1", "Café.wav", "abc"),
    item("2", "same.wav", "abc"),
    item("3", "cue.wav", "test"),
    item("4", "guide.wav", "source"),
  ]
  const updates = []
  const comparison = createComparison(assets, job.signal, (n) => updates.push(n), job.waiting)
  await comparison.addDigests([
    { name: "copy.wav", size: 3, hash: assets[0].hash },
    { name: "cue.wav", size: 9, hash: null },
    { name: "unique.wav", size: 6, hash: null },
  ])
  await comparison.addFiles([new File(["abc"], "CAFE\u0301.wav")])
  await comparison.addDigests([{ name: "renamed.wav", size: 3, hash: assets[0].hash }])
  const report = comparison.finish()
  assert.deepEqual(updates, [3, 4, 5])
  assert.equal(report.files, 5)
  assert.equal(report.failed, 1)
  assert.deepEqual(
    [...report.matches.values()].map((m) => m.state),
    ["mcMatch", "mcRenamed", "mcChanged", "mcUnknown"],
  )
  assert.deepEqual(report.matches.get("2"), { state: "mcRenamed", name: "copy.wav", copies: 3 })
})

test("pausing on the last native batch waits for resume and cancellation discards it", async () => {
  const job = createFileScan()
  const comparison = createComparison([], job.signal, () => job.setPaused(true), job.waiting)
  const pending = comparison.addDigests([])
  assert.ok(job.waiting())
  job.abort()
  await assert.rejects(pending, { name: "AbortError" })
  assert.throws(() => comparison.finish(), { name: "AbortError" })
})
