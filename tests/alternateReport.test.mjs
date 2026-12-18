import assert from "node:assert/strict"
import test from "node:test"
import { comparisonSheet } from "../src/alternateReport.ts"

const line = {
  id: "cue",
  kind: "dialogue",
  text: "Wait.",
  cue: "Pilot",
  sceneIndex: 0,
  position: 1,
  scene: { title: "Departure", productionNumber: "03B", notes: "Private scene notes" },
}
const item = (altId, text, overrides = {}) => ({
  altId,
  text,
  lineId: line.id,
  kind: line.kind,
  baseText: line.text,
  revision: 7,
  version: 2,
  updatedAt: 10,
  author: { kind: "account", username: "account-id", displayName: "Writer" },
  shared: false,
  owned: true,
  preferred: false,
  note: "For the room only",
  ...overrides,
})
const options = {
  title: "Working draft",
  head: 8,
  version: 12,
  rows: [line],
  filter: "all",
  notes: false,
  language: "en",
  t: (key) => key,
}
const page = (items, nextAfter, overrides = {}) => ({ head: 8, version: 12, items, nextAfter, ...overrides })
const sheet = (items, overrides = {}) =>
  comparisonSheet(async () => page(items), { ...options, ...overrides })

test("the sheet preserves styled source and retained runs with exact boundaries and escaped text", async () => {
  const main = { ...line, emphasis: [{ start: 0, end: 4, bold: true }] }
  const html = await sheet(
    [
      item("parked", "🌙 <x>&!", { emphasis: [{ start: 3, end: 7, italic: true, underline: true }] }),
      item("inherited", "🌊 Wait."),
      item("plain", "Wait?", { emphasis: [] }),
      item("excluded", "Do not include", {
        lineId: "elsewhere",
        emphasis: [{ start: 0, end: 2, bold: true }],
      }),
    ],
    { rows: [main] },
  )
  assert.match(html, /<strong>Wait<\/strong>\./)
  assert.ok(html.includes("🌙 <u><em>&lt;x&gt;&amp;</em></u>!"))
  assert.ok(html.includes("🌊 <strong>Wait</strong>."))
  assert.ok(html.includes('dir="auto">Wait?</p>'))
  assert.doesNotMatch(html, /<x>|For the room only|Do not include|emphasis|account-id/)
})

test("the sheet escapes project, cue, author, source, alternate and note text while retaining line breaks", async () => {
  const row = { ...line, text: "<Beat> & pause.", cue: 'A "voice"', scene: { title: "Sea & sky" } }
  const candidate = item("a", "One < Two\n\nThree > Four", {
    baseText: row.text,
    note: "Keep </aside> & tail",
    author: { kind: "account", username: "account-id", displayName: "D'Arcy <A>" },
  })
  const html = await sheet([candidate], {
    title: "Draft </title> & 'cut'",
    language: 'en"quoted',
    notes: true,
    rows: [row],
  })
  for (const fragment of [
    'lang="en&quot;quoted"',
    "Draft &lt;/title&gt; &amp; &#39;cut&#39;",
    "Sea &amp; sky",
    "A &quot;voice&quot;",
    "D&#39;Arcy &lt;A&gt;",
    "&lt;Beat&gt; &amp; pause.",
    "One &lt; Two\n\nThree &gt; Four",
    "Keep &lt;/aside&gt; &amp; tail",
  ])
    assert.ok(html.includes(fragment), fragment)
  assert.doesNotMatch(html, /<Beat>|<A>|Keep <\/aside>|account-id/)
  assert.match(html, /default-src 'none'/)
})

test("the selected audience filters individual alternates even when the same line has several", async () => {
  const items = [
    item("a", "Private draft"),
    item("b", "My shared draft", { shared: true }),
    item("c", "Their shared draft", { owned: false, shared: true, preferred: true }),
    item("d", "Filtered out", { lineId: "excluded", shared: true, preferred: true }),
  ]
  for (const [filter, wanted] of [
    ["all", ["a", "b", "c"]],
    ["altMine", ["a", "b"]],
    ["altTeam", ["b", "c"]],
    ["altPreferred", ["c"]],
  ]) {
    const html = await sheet(items, { filter })
    for (const a of items)
      assert.equal(html.includes(a.text), wanted.includes(a.altId), filter + " " + a.altId)
    assert.equal(html.includes("altPersonal"), wanted.includes("a"))
    assert.equal(html.includes("altPreferred"), wanted.includes("c"))
    assert.doesNotMatch(html, /Private scene notes|For the room only|<aside>|account-id/)
  }
  const shared = await sheet(items, { filter: "altTeam", notes: true })
  assert.equal(shared.match(/For the room only/g)?.length, 2)
  assert.doesNotMatch(shared, /Private draft|Filtered out|Private scene notes/)
  const none = await sheet([items[0]], { filter: "altTeam" })
  assert.doesNotMatch(none, /Private draft|Wait\.|Departure/)
})

test("source drift is distinct from an older revision, an adopted alternate and a changed paragraph kind", async () => {
  const same = await sheet([item("a", "Another wording")])
  assert.doesNotMatch(same, /altChanged|revKind/)
  const changed = await sheet([item("a", "Another wording", { baseText: "An abandoned source" })])
  assert.match(changed, /altChanged/)
  assert.doesNotMatch(changed, /An abandoned source/)
  const adopted = await sheet([item("a", line.text, { baseText: "An abandoned source" })])
  assert.doesNotMatch(adopted, /altChanged|An abandoned source/)
  const changedKind = await sheet([item("a", "New wording", { kind: "action", baseText: "Old direction" })])
  assert.match(changedKind, /revKind/)
  assert.doesNotMatch(changedKind, /altChanged|Old direction/)
})

test("empty choice labels are displayed as Continue without losing a real change to an empty source", async () => {
  const choice = { ...line, kind: "choices", text: "" }
  const rows = [choice]
  const empty = await sheet([item("a", "", { kind: "choices", baseText: "" })], { rows })
  assert.equal(empty.match(/>continue</g)?.length, 2)
  assert.doesNotMatch(empty, /altChanged/)
  const change = await sheet([item("b", "Open the door", { kind: "choices", baseText: "Stay outside" })], {
    rows,
  })
  assert.match(change, /altChanged/)
  assert.doesNotMatch(change, /Stay outside/)
})

test("missing lines remain recoverable without printing a phantom source or an obsolete baseline", async () => {
  const missing = { ...line, scene: undefined, text: "", sceneIndex: -1, position: -1 }
  const html = await sheet([item("a", "Keep this option", { baseText: "Removed source" })], {
    rows: [missing],
    filter: "altMissing",
  })
  assert.match(html, /revMissing/)
  assert.match(html, /Keep this option/)
  assert.doesNotMatch(html, /altChanged|altMain|Removed source|Departure/)
})

test("a whole-project read uses a pinned version, then groups by manuscript order and marks preferences", async () => {
  const rows = [line, { ...line, id: "reply", position: 2, text: "Go." }]
  const requests = []
  const html = await comparisonSheet(
    async (request) => {
      requests.push(request)
      return request.after
        ? page([item("c", "Earlier favorite", { updatedAt: 1, preferred: true })])
        : page(
            [item("a", "Second line", { lineId: "reply", baseText: "Go." }), item("b", "Latest idea")],
            "b",
          )
    },
    { ...options, rows },
  )
  assert.deepEqual(
    requests.map(({ lineId, after, version }) => [lineId, after, version]),
    [
      [undefined, undefined, 12],
      [undefined, "b", 12],
    ],
  )
  const phrases = ["#03B · 02", "Wait.", "Earlier favorite", "Latest idea", "#03B · 03", "Go.", "Second line"]
  let last = -1
  for (const phrase of phrases) {
    const position = html.indexOf(phrase)
    assert.ok(position > last, phrase)
    last = position
  }
})

test("a single-line sheet rejects a stale second page instead of returning partial text", async () => {
  for (const [change, code] of [
    [{ head: 9 }, "conflict"],
    [{ version: 13 }, "alternateConflict"],
  ]) {
    const fetch = async ({ lineId, after, version }) => {
      assert.equal(lineId, "cue")
      assert.equal(version, 12)
      return after ? page([item("b", "Unexpected")], null, change) : page([item("a", "First page")], "a")
    }
    await assert.rejects(comparisonSheet(fetch, options), { code })
  }
})

test("the 12 MiB report limit counts UTF-8 bytes across pages and stops the next fetch", async () => {
  const rows = Array.from({ length: 4 }, (_, n) => ({ ...line, id: "line" + n }))
  const text = "📜".repeat(16384)
  let fetched = 0
  const fetch = async () => {
    // Each batch carries 512 KiB before HTML escaping. The 25th exceeds the limit.
    assert.ok(++fetched <= 25)
    const items = Array.from({ length: 8 }, (_, n) =>
      item(String(fetched * 8 + n).padStart(3, "0"), text, { lineId: rows[n % 4].id }),
    )
    return page(items, items.at(-1).altId)
  }
  await assert.rejects(comparisonSheet(fetch, { ...options, rows }), { code: "alternateLimit" })
  assert.equal(fetched, 25)
})

test("scene reports pin every cursor and restrict each batch to the selected lines", async () => {
  const rows = Array.from({ length: 257 }, (_, i) => ({ ...line, id: "cue" + i, position: i }))
  const calls = []
  const read = async ({ lineIds, after, version }) => {
    calls.push({ lineIds, after, version })
    if (lineIds[0] === "cue256") return page([item("a", "Final signal", { lineId: "cue256" })])
    if (after) return page([item("d", "First line", { lineId: "cue0" })])
    return page([item("c", "Middle line", { lineId: "cue20" })], "c")
  }
  const html = await comparisonSheet(read, { ...options, rows, scoped: true })
  const first = rows.slice(0, 256).map((r) => r.id)
  assert.deepEqual(calls, [
    { lineIds: first, after: undefined, version: 12 },
    { lineIds: first, after: "c", version: 12 },
    { lineIds: ["cue256"], after: undefined, version: 12 },
  ])
  assert.match(html, /First line.*Middle line.*Final signal/s)
  await assert.rejects(comparisonSheet(async (request) => {
    const result = await read(request)
    return request.lineIds[0] === "cue256" ? { ...result, version: 13 } : result
  }, { ...options, rows, scoped: true }), { code: "alternateConflict" })
})
