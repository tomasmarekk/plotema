import test from "node:test"
import assert from "node:assert/strict"
import { picturePool } from "../src/picturePool.ts"

test("monitor, rail and lookahead share a single read and revoke only after the last viewer leaves", async () => {
  const requests = [],
    releases = [],
    values = []
  const cache = picturePool(
    async (hash) => {
      requests.push(hash)
      return "blob:" + hash
    },
    (url) => releases.push(url),
  )
  const one = cache.watch("A", (url) => values.push(url)),
    two = cache.watch("A", (url) => values.push(url))
  await Promise.resolve()
  one()
  const three = cache.watch("A", (url) => values.push(url))
  two()
  assert.deepEqual(requests, ["A"])
  assert.deepEqual(values, ["blob:A", "blob:A", "blob:A"])
  assert.deepEqual(releases, [])
  three()
  assert.deepEqual(releases, ["blob:A"])
})
test("rapid seeking skips queued thumbnails and reclaims late results after leaving the board", async () => {
  const requests = [],
    releases = [],
    values = []
  const cache = picturePool(
    async (hash) => {
      requests.push(hash)
      return "blob:" + hash
    },
    (url) => releases.push(url),
    1,
  )
  const first = cache.watch("A", (url) => values.push(url))
  const second = cache.watch("B", (url) => values.push(url))
  const third = cache.watch("C", (url) => values.push(url))
  second()
  first()
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(requests, ["A", "C"])
  assert.deepEqual(values, ["blob:C"])
  assert.deepEqual(releases, ["blob:A"])
  third()
  assert.deepEqual(releases, ["blob:A", "blob:C"])
})
test("a failed request releases a slot and can be retried", async () => {
  let i = 0
  const cache = picturePool(
    async (hash) => {
      if (!i++) throw Error(hash)
      return "blob:" + hash
    },
    () => {},
    1,
  )
  const values = []
  const close = cache.watch("A", (url) => values.push(url))
  await Promise.resolve()
  close()
  const done = cache.watch("A", (url) => values.push(url))
  await Promise.resolve()
  assert.deepEqual(values, ["", "blob:A"])
  done()
})
