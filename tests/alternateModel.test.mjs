import assert from "node:assert/strict"
import test from "node:test"
import { matchTargets, projectLines, reviewLines, targets } from "../src/alternateTargets.ts"
import {
  applyProblem,
  alternateEmphasis,
  canSave,
  filterLines,
  lineIndex,
  lineMatches,
  lineNumber,
  loadLine,
  nextSelection,
  orderPicks,
  pages,
  sameDraft,
} from "../src/alternateModel.ts"

const t = (key) => ({ choices: "Choice", action: "Action", dialogue: "Dialogue" })[key] ?? key
const ids = (rows) => rows.map((row) => row.id)
const summary = (lineId, overrides = {}) => ({
  lineId,
  kind: "dialogue",
  count: 1,
  mine: 1,
  shared: 0,
  preferred: null,
  ...overrides,
})
const proposal = (altId, overrides = {}) => ({
  altId,
  lineId: "call",
  kind: "dialogue",
  version: 2,
  revision: 7,
  updatedAt: 10,
  author: { kind: "desktop" },
  preferred: false,
  owned: true,
  shared: false,
  text: "Hold the line.",
  baseText: "Wait.",
  note: "",
  ...overrides,
})
const project = () => ({
  characters: [{ id: "pilot", name: "Zoë" }],
  scenes: [
    {
      id: "tower",
      title: "A distant light",
      heading: "INT. STATION – DAY",
      productionNumber: "007B",
      blocks: [
        { id: "lights", kind: "action", speaker: "", text: "A flash." },
        { id: "call", kind: "dialogue", speaker: "pilot", text: "Wait." },
      ],
      choices: [{ id: "stay", target: "dock", label: "" }],
    },
    {
      id: "dock",
      title: "Arrival",
      heading: "EXT. DOCK – NIGHT",
      blocks: [{ id: "echo", kind: "dialogue", speaker: "", text: "Wait." }],
      choices: [],
    },
  ],
})

test("stored marks override live formatting and ordinary proposals inherit surviving runs", () => {
  const p = project()
  const block = p.scenes[0].blocks[1]
  block.emphasis = [{ start: 0, end: 4, bold: true }]
  const lines = lineIndex(p, [], t)
  const live = lines.get("call")
  const typed = proposal("a", { text: "🌊 Wait." })
  const parked = proposal("b", { text: "🌊 Wait.", emphasis: [{ start: 3, end: 7, italic: true }] })
  assert.deepEqual(live.emphasis, block.emphasis)
  assert.deepEqual(alternateEmphasis(live, typed), [{ start: 3, end: 7, bold: true }])
  assert.deepEqual(alternateEmphasis(live, parked), parked.emphasis)
  assert.deepEqual(alternateEmphasis(live, parked, "Wait!."), undefined)
  assert.deepEqual(alternateEmphasis(live, parked, "Wait."), [{ start: 0, end: 4, italic: true }])
  assert.equal(alternateEmphasis(live, { ...typed, emphasis: [] }), undefined)
  assert.equal(alternateEmphasis(live, { ...typed, kind: "choices" }), undefined)
  assert.deepEqual(alternateEmphasis(undefined, parked), parked.emphasis)
  assert.equal(alternateEmphasis(lines.get("stay")), undefined)
})

test("alternates follow a moved line and choice by ID and survive removal without attaching to a namesake", () => {
  const p = project()
  const [first, second] = p.scenes
  const summaries = [summary("call"), summary("stay", { kind: "choices" })]
  const index = () => lineIndex(p, summaries, t)
  assert.equal(lineNumber(index().get("call")), "#007B · 02")
  const line = first.blocks.pop()
  const choice = first.choices.pop()
  first.blocks.push({ ...line, id: "copy" })
  first.choices.push({ ...choice, id: "other" })
  const removed = index()
  assert.deepEqual(ids(filterLines(removed, "", "altMissing", "")), ["call", "stay"])
  assert.equal(lineNumber(removed.get("call")), "")
  assert.equal(removed.get("copy").summary, undefined)
  assert.equal(removed.get("other").summary, undefined)
  assert.equal(applyProblem(removed.get("call"), proposal("a")), "revMissing")
  p.characters[0].name = "Rae"
  second.blocks.unshift({ ...line, text: "Hold on." })
  second.choices.push({ ...choice, target: first.id })
  const moved = index()
  assert.deepEqual(filterLines(moved, "", "altMissing", ""), [])
  assert.deepEqual(ids(filterLines(moved, "", "all", "")), ["call", "stay"])
  assert.equal(moved.get("call").cue, "Rae")
  assert.equal(moved.get("call").text, "Hold on.")
  assert.equal(lineNumber(moved.get("call")), "02 · 01")
  assert.equal(moved.get("stay").scene.id, "dock")
  assert.equal(moved.get("stay").cue, "Choice")
  assert.equal(moved.get("stay").text, "")
  assert.equal(moved.get("echo").cue, "Dialogue")
  assert.equal(moved.get("echo").summary, undefined)
})

test("a kind change keeps aggregate counts and a preferred candidate but prevents adopting old wording", () => {
  const rows = [
    summary("call", { kind: "action", mine: 0, shared: 1, preferred: "old" }),
    summary("call", { count: 2, mine: 2, shared: 1 }),
  ]
  const original = structuredClone(rows)
  for (const order of [rows, rows.toReversed()]) {
    const line = lineIndex(project(), order, t).get("call")
    assert.equal(line.kind, "dialogue")
    assert.equal(line.summary.count, 3)
    assert.equal(line.summary.mine, 2)
    assert.equal(line.summary.shared, 2)
    assert.equal(line.summary.preferred, "old")
    assert.equal(applyProblem(line, proposal("old", { kind: "action" })), "revKind")
    assert.equal(applyProblem(line, proposal("new")), undefined)
  }
  assert.deepEqual(rows, original)
})

test("filters preserve script order, include the requested new line and distinguish team from personal counts", () => {
  const index = lineIndex(
    project(),
    [
      summary("missing", { kind: "transition" }),
      summary("stay", { kind: "choices", mine: 0, shared: 1 }),
      summary("call", { preferred: "a", shared: 1 }),
    ],
    t,
  )
  const find = (filter, query = "", matches) => ids(filterLines(index, "lights", filter, query, matches))
  assert.deepEqual(find("all"), ["lights", "call", "stay", "missing"])
  assert.deepEqual(find("altMine"), ["call", "missing"])
  assert.deepEqual(find("altPreferred"), ["call"])
  assert.deepEqual(find("altTeam"), ["call", "stay"])
  assert.deepEqual(find("altMissing"), ["missing"])
  assert.deepEqual(find("all", "  zoE "), ["call"])
  assert.deepEqual(find("all", "Distant light"), ["lights", "call", "stay"])
  assert.deepEqual(find("all", "station"), ["lights", "call", "stay"])
  assert.deepEqual(find("all", "wait"), ["call"])
  assert.deepEqual(find("altMissing", "MISS"), ["missing"])
  assert.deepEqual(find("altTeam", "a note in a saved candidate", new Set(["stay", "missing"])), ["stay"])
  assert.deepEqual(find("all", "flash", new Set(["call"])), ["lights", "call"])
  assert.equal(lineMatches(index.get("echo"), "wait"), true)
  assert.equal(lineMatches(index.get("stay"), "choice"), true)
})

test("a blank choice stores the empty label exactly and can be adopted in either direction", () => {
  const choice = lineIndex(project(), [], t).get("stay")
  const empty = proposal("blank", { kind: "choices", lineId: "stay", text: "", baseText: "Leave" })
  assert.equal(canSave(empty), true)
  assert.equal(applyProblem(choice, empty), "altNoChange")
  assert.equal(applyProblem({ ...choice, text: "Leave" }, empty), undefined)
  assert.equal(applyProblem(choice, { ...empty, text: "Leave", baseText: "" }), undefined)
  assert.equal(applyProblem(undefined, empty), "revMissing")
  assert.equal(applyProblem({ ...choice, id: "other" }, empty), "revMissing")
})

test("wording and retained source use UTF-8 bytes while the note limit counts Unicode scalars", () => {
  const text = "📜".repeat(16383) + "海!"
  const draft = { text, note: "📜".repeat(2000), shared: false }
  assert.equal(Buffer.byteLength(text), 65536)
  assert.equal(canSave(draft), true)
  assert.equal(canSave({ ...draft, text: text + "!" }), false)
  assert.equal(canSave({ ...draft, note: draft.note + "!" }), false)
  const line = lineIndex(project(), [], t).get("call")
  assert.equal(applyProblem({ ...line, text }, proposal("a")), undefined)
  assert.equal(applyProblem({ ...line, text: text + "!" }, proposal("a")), "alternateLimit")
})

test("wording and notes accept line breaks and tabs but reject other control characters", () => {
  const draft = { text: "Wait.\r\n\tCome back.", note: "First\treading\n\r", shared: false }
  assert.equal(canSave(draft), true)
  for (const control of ["\0", "\b", "\v", "\f", "\u001f", "\u007f", "\u0085", "\u009f"]) {
    assert.equal(canSave({ ...draft, text: "Before" + control + "after" }), false)
    assert.equal(canSave({ ...draft, note: control + "note" }), false)
  }
})

test("changing only whitespace, notes or sharing still leaves an unsaved draft", () => {
  const draft = { text: " Wait.\n", note: "first\tread", shared: false }
  assert.equal(sameDraft(draft, { ...draft }), true)
  for (const change of [{ text: "Wait." }, { note: "first read" }, { shared: true }]) {
    assert.equal(sameDraft(draft, { ...draft, ...change }), false)
  }
})

test("staging replaces one pick per line, toggles it off by ID and reviews picks in manuscript order", () => {
  const lines = lineIndex(project(), [summary("gone")], t)
  const second = proposal("b", { lineId: "echo" })
  const choice = proposal("c", { lineId: "stay", kind: "choices" })
  const first = proposal("a")
  const initial = [second, choice, first].reduce(nextSelection, new Map())
  const revised = proposal("new", { text: "Stop.", version: 5 })
  const staged = nextSelection(initial, revised)
  assert.equal(initial.get("call"), first)
  assert.equal(staged.size, 3)
  assert.deepEqual(
    orderPicks(lines, staged).map(({ line, alt }) => [line.id, alt.altId, alt.version]),
    [
      ["call", "new", 5],
      ["stay", "c", 2],
      ["echo", "b", 2],
    ],
  )
  const toggled = nextSelection(staged, { ...revised })
  assert.equal(toggled.has("call"), false)
  assert.equal(staged.get("call"), revised)
  const removed = orderPicks(lines, nextSelection(toggled, proposal("m", { lineId: "gone" }))).at(-1)
  assert.equal(applyProblem(removed.line, removed.alt), "revMissing")
})

const page = (items, nextAfter, overrides = {}) => ({ head: 7, version: 21, items, nextAfter, ...overrides })
test("loading across cursors pins the initial library version and sorts all candidates together", async () => {
  const requests = []
  const fetch = async (options) => {
    requests.push(options)
    if (options.after === undefined) return page([proposal("a"), proposal("b", { updatedAt: 30 })], "b")
    if (options.after === "b") return page([proposal("c", { preferred: true, updatedAt: 1 })], "c")
    assert.equal(options.after, "c")
    return page([proposal("d", { updatedAt: 30 }), proposal("e", { updatedAt: 40 })], null)
  }
  const result = await loadLine(fetch, 7, "call")
  assert.deepEqual(
    result.map((a) => a.altId),
    ["c", "e", "b", "d", "a"],
  )
  assert.deepEqual(
    requests.map(({ lineId, after, version }) => [lineId, after, version]),
    [
      ["call", undefined, undefined],
      ["call", "b", 21],
      ["call", "c", 21],
    ],
  )
})

test("the project-wide iterator supports an empty snapshot at version zero", async () => {
  const fetch = async ({ lineId, after, version }) => {
    assert.equal(lineId, undefined)
    assert.equal(after, undefined)
    assert.equal(version, 0)
    return page([], undefined, { version: 0 })
  }
  const result = []
  for await (const part of pages(fetch, 7, undefined, 0)) result.push(part.items)
  assert.deepEqual(result, [[]])
})

test("any script or library change invalidates a paged read, including the first response", async () => {
  for (const [change, code] of [
    [{ head: 8 }, "conflict"],
    [{ version: 22 }, "alternateConflict"],
  ]) {
    const changed = page([proposal("b")], null, change)
    await assert.rejects(
      loadLine(async () => changed, 7, "call", 21),
      { code },
    )
    const fetch = async ({ after }) => (after ? changed : page([proposal("a")], "a"))
    await assert.rejects(loadLine(fetch, 7, "call"), { code })
  }
  const revoked = async ({ after }) => {
    if (after) throw { code: "forbidden" }
    return page([proposal("a")], "a")
  }
  await assert.rejects(loadLine(revoked, 7, "call"), { code: "forbidden" })
})

test("repeated and backward cursors are rejected before exposing the out-of-order page", async () => {
  for (const cursor of ["c", "b"]) {
    let calls = 0
    const fetch = async () => {
      assert.ok(++calls <= 2)
      return calls === 1 ? page([proposal("c")], "c") : page([proposal(cursor)], cursor)
    }
    const reader = pages(fetch, 7, "call", 21)
    assert.equal((await reader.next()).value.nextAfter, "c")
    await assert.rejects(reader.next(), { code: "alternateConflict" })
    assert.equal(calls, 2)
  }
})

test("a paged scene keeps its ordinal and excludes proposals outside its scope", () => {
  const { characters, scenes } = project()
  const counts = [summary("echo"), summary("call"), summary("stay", { kind: "choices" })]
  const last = lineIndex({ characters, scenes: [scenes[1]] }, counts, t, 12520)
  assert.deepEqual([...last.keys()], ["echo"])
  assert.equal(last.get("echo").sceneIndex, 12520)
  assert.equal(last.get("echo").summary.lineId, "echo")
  const first = lineIndex({ characters, scenes: [scenes[0]] }, counts, t, 0)
  assert.equal(first.has("echo"), false)
  assert.equal(first.get("call").cue, "Zoë")
  assert.equal(first.get("stay").sceneIndex, 0)
  assert.equal(first.get("stay").summary.kind, "choices")
})

test("paged routes combine visible line kinds, sort by scene and never report a later page as deleted", async () => {
  const index = { head: 8, version: 3, lines: Array.from({ length: 259 }, (_, i) => summary("l" + i)) }
  index.lines.push(summary("l0", { kind: "action" }))
  const sizes = []
  const read = async (action, { lineIds, revision, version }) => {
    assert.equal(action, "alternateTargets")
    assert.equal(revision, 8)
    sizes.push(lineIds.length)
    const items = lineIds.filter((id) => id !== "l2").map((id) => ({
      id, sceneIndex: id === "l258" ? 0 : 1, position: Number(id.slice(1)), scene: { id: "s" },
      kind: id === "l0" ? "choices" : "dialogue", speaker: "Pilot", text: "Wait.", truncated: id === "l8",
    }))
    return { head: revision, version, items }
  }
  const routed = await targets(read, "p", index, () => true)
  assert.deepEqual(sizes, [256, 3])
  const summaries = lineIndex({ scenes: [], characters: [] }, index.lines, t)
  const rows = projectLines(summaries, routed, t)
  assert.equal(rows.size, 259)
  assert.equal(rows.get("l0").summary.count, 2)
  assert.equal([...rows.keys()][0], "l258")
  assert.deepEqual([...rows.keys()].slice(-2), ["l0", "l2"])
  assert.deepEqual(ids(filterLines(rows, "", "altMissing", "")), ["l2"])
  const matches = new Set()
  await matchTargets(async (_action, payload) => {
    assert.deepEqual(payload.lineIds, ["l8"])
    return { head: 8, version: 3, items: ["l8"] }
  }, "p", index, rows, "needle", () => true, matches)
  assert.deepEqual(ids(filterLines(rows, "", "all", "needle", matches)), ["l8"])
  await assert.rejects(targets(async () => ({ head: 8, version: 3, items: [] }), "p", index, () => true, [...rows.values()]),
    { code: "alternateConflict" })
  let page = 0
  await assert.rejects(targets(async () => ({ head: 8, version: 3 + page++, items: [] }), "p", index, () => true),
    { code: "alternateConflict" })
})

test("a paged comparison reads each selected scene once and rejects a replaced or missing line", async () => {
  const p = project()
  const source = { id: "p", revision: 4, title: "Test", paged: true, scenes: [], characters: [] }
  const rows = lineIndex(p, [], t)
  const requested = []
  const read = async (action, { position, sceneId, revision }) => {
    assert.equal(action, "scriptScene")
    assert.equal(p.scenes[position].id, sceneId)
    requested.push(sceneId)
    return { revision, scene: p.scenes[position], speakers: { pilot: "Pilot" } }
  }
  const picked = new Map([["echo", 1], ["stay", 2], ["call", 3]])
  const result = await reviewLines(read, source, rows, picked, t)
  assert.deepEqual(requested, ["tower", "dock"])
  assert.deepEqual([...result.lines.keys()], ["call", "stay", "echo"])
  assert.equal(result.lines.get("call").cue, "Pilot")
  assert.equal(result.lines.get("echo").sceneIndex, 1)
  assert.equal(result.source.characters.length, 1)
  await assert.rejects(reviewLines(async () => ({ revision: 5 }), source, rows, picked, t), { code: "conflict" })
  p.scenes[0].blocks.pop()
  await assert.rejects(reviewLines(read, source, rows, picked, t), { code: "conflict" })
})
