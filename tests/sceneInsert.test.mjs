import assert from "node:assert/strict"
import test from "node:test"
import { insertionPaths, insertionImpact, sharedReplies, originalLinks } from "../src/sceneInsert.ts"
import { makeChoice, makeScene, makeProject } from "../src/model.ts"
import { suggestNumber } from "../src/sceneSplit.ts"
import {
  availableBeats,
  joinPrevious,
  parseBeatLines,
  separate,
  sequenceData,
  validCard,
} from "../src/beatSequenceModel.ts"

const t = (key) => key

test("find only routes to the same scene even with duplicate labels and titles", () => {
  const p = makeProject("Opening", "Estación")
  const [s] = p.scenes
  s.id = "station"
  const dest = makeScene("Landing")
  const other = makeScene("Landing")
  p.scenes.push(dest, other)
  s.choices = Array.from({ length: 10000 }, (_, i) => ({
    ...makeChoice(i % 2 ? dest.id : other.id, "Get off"),
    id: "route" + i,
  }))
  const anchor = s.choices[1]
  anchor.condition = "!closed"
  anchor.effect = "depart"
  dest.choices.push({ ...makeChoice(dest.id), id: "again" })
  const { primary, others } = insertionPaths(p, anchor, t)
  assert.equal(primary.option, 2)
  assert.equal(primary.rules, "!closed → depart")
  assert.equal(others.length, 5000)
  assert.match(others[0].search, /estacion.*station route3 get off/)
  assert.equal(others.at(-1).label, "continue")
  assert.ok(others.every((x) => x.id !== anchor.id && x.id !== "route0"))
})

test("sum repeated visits per test and count only affected final translations", () => {
  const p = makeProject("Overnight", "Platform")
  const [s] = p.scenes
  s.choices = ["a", "b", "c"].map((id) => ({
    ...makeChoice(s.id),
    id,
    translations: { en: { text: "Ride", status: "review" }, fr: { text: "Monter", status: "final" } },
  }))
  const paths = insertionPaths(p, s.choices[0], t)
  const plan = {
    stamp: "preview",
    tests: [
      { id: "x", name: "Loop", version: 1, counts: { a: 2, b: 1, c: 1 } },
      { id: "y", name: "Loop", version: 1, counts: { c: 1 } },
    ],
  }
  assert.deepEqual(insertionImpact(paths, new Set(["a", "b"]), plan), {
    translations: 2,
    tests: [{ id: "x", name: "Loop", visits: 3 }],
  })
  assert.deepEqual(insertionImpact(paths, new Set(["a"]), plan), {
    translations: 1,
    tests: [{ id: "x", name: "Loop", visits: 2 }],
  })
})

test("production numbers follow script position without consuming a number during preview", () => {
  const p = makeProject("Act two", "Return")
  const [s] = p.scenes
  s.productionNumber = "014"
  const end = { ...makeScene("Landing"), productionNumber: "015" }
  p.scenes.push(end)
  const original = structuredClone(p)
  assert.equal(suggestNumber(p, s, true), "001")
  assert.equal(suggestNumber(p, s), "014A")
  assert.equal(suggestNumber(p, end, true), "014A")
  assert.deepEqual(p, original)
})

test("an opening scene already has an entrance, self loops stay in the reply and do not create a second entrance", () => {
  const p = makeProject("Fork", "Gate")
  const [gate] = p.scenes
  const pier = makeScene("Pier")
  p.scenes.push(pier)
  const ask = makeChoice(pier.id, "Ask")
  gate.choices = [ask]
  pier.choices = [makeChoice(pier.id, "Repeat"), makeChoice(gate.id, "Return")]
  assert.deepEqual([...sharedReplies(p)], [gate.id])
  p.startSceneId = pier.id
  assert.deepEqual([...sharedReplies(p)], [pier.id])
  const extra = makeChoice(pier.id, "Follow")
  gate.choices.push(extra)
  const reply = insertionPaths(p, ask, t, true)
  assert.deepEqual(
    reply.others.map((c) => c.id),
    [extra.id],
  )
  assert.equal(insertionPaths(p, ask, t).others.length, 2)
})

test("the variant review distinguishes original scene, choice and line references and ignores internal guards", () => {
  const p = makeProject("Fork", "Gate")
  const [gate] = p.scenes
  const pier = makeScene("Pier")
  const line = pier.blocks[0].id
  const again = makeChoice(pier.id, "Repeat")
  const leave = makeChoice(gate.id, "Leave")
  const guard = { mode: "all", tests: [{ choice: again.id, taken: true }] }
  pier.choices = [again, { ...leave, prior: guard }]
  p.scenes.push(pier)
  gate.choices = [{ ...makeChoice(pier.id, "Ask"), prior: guard }]
  p.objectives = [
    {
      title: "News",
      stages: [
        { title: "Listen", trigger: { kind: "scene", target: pier.id } },
        { title: "Escape", trigger: { kind: "choice", target: leave.id } },
        { title: "Other", trigger: { kind: "scene", target: gate.id } },
      ],
    },
  ]
  p.facts = [{ title: "Water", events: [{ blockId: line }, { blockId: line }] }]
  p.responses = [{ key: "arrive", variants: [{ lineIds: [line] }] }]
  p.worldTracks = [{ title: "Key", events: [{ blockId: line }] }]
  p.world = { entries: [{ name: "Pier", links: [{ kind: "scene", target: pier.id }] }] }
  p.storylines = [{ title: "Arc", beats: [{ title: "Notice", anchor: { kind: "line", id: line } }] }]
  const links = originalLinks(p, pier, t)
  assert.equal(links.length, 8)
  assert.match(links[0].label, /Gate · Ask$/)
  assert.deepEqual(
    links.slice(1).map((x) => x.label),
    ["News · Listen", "News · Escape", "Arc · Notice", "Water", "Key", "arrive", "Pier"],
  )
})

test("outline paste reports the offending physical row and never silently drops extra cells", () => {
  const { parts } = parseBeatLines("  Chapter 1  \r\n\nA: 雷\t  The lights go out.\rB.\t", "river")
  assert.deepEqual(
    parts.map((p) => [p.title, p.synopsis]),
    [
      ["Chapter 1", ""],
      ["A: 雷", "The lights go out."],
      ["B.", ""],
    ],
  )
  assert.equal(new Set(parts.map((p) => p.key)).size, 3)
  for (const bad of ["\tOnly a synopsis", "A\tB\tC", "河".repeat(342), "a\u0000b"]) {
    assert.deepEqual(parseBeatLines("First\n\n" + bad, "river"), { parts: [], error: 3 })
  }
  assert.equal(parseBeatLines("A\n".repeat(10001), "river").error, 10001)
})

test("a grouped scene keeps source beat text distinct from scene edits and survives separation", () => {
  const p = makeProject("Opening", "Harbour")
  p.storylines = [
    {
      id: "a",
      title: "East",
      beats: [
        { id: "a1", title: "Fog", description: "The pilot waits." },
        { id: "a2", title: "Port", description: "", sceneId: p.scenes[0].id },
      ],
    },
  ]
  const available = availableBeats(p)
  assert.equal(available.length, 1)
  const a = available[0].part
  const b = parseBeatLines("Clouds\tA signal", "b").parts[0]
  b.heading = "INT. STATION"
  b.sceneTitle = "The signal"
  b.synopsis = "A different signal"
  const input = [[a], [b]]
  const joined = joinPrevious(input, 1)
  const target = { anchorId: p.scenes[0].id, before: true, route: { kind: "script" } }
  assert.deepEqual(sequenceData(joined, target), {
    ...target,
    scenes: [
      {
        title: "Fog",
        heading: "",
        synopsis: "The pilot waits.\n\nA different signal",
        beats: [
          { kind: "existing", id: "a1" },
          { kind: "new", title: "Clouds", storyId: "b", description: "A signal" },
        ],
      },
    ],
  })
  assert.deepEqual(separate(joined, 0, b.key), input)
  assert.equal(input.length, 2)
  assert.equal(validCard([{ ...a, sceneTitle: " " }]), false)
  assert.equal(validCard([{ ...a, heading: "A\nB" }]), false)
  assert.equal(p.storylines[0].beats[0].sceneId, undefined)
})
