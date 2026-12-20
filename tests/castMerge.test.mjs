import test from "node:test"
import assert from "node:assert/strict"
import {
  castIndex,
  mergeCandidates,
  matchesCast,
  sourcesFor,
  useSourceValues,
  mergedLines,
  mergeLinePage,
  describeLosses,
} from "../src/castMergeModel.ts"

const person = (id, name, aliases = "", role = "") => ({
  id,
  name,
  profile: { aliases, role, actor: "C. River" },
  description: "",
})

test("find whole-name and alias collisions throughout a roster without grouping roles by actor", () => {
  const roster = [
    person("one", "ÉLI  Ward", "Operator、Dispatch"),
    person("two", "eli ward"),
    person("three", "Dispatch", "Pilot"),
    person("four", "Pilot"),
    person("five", "Driver", "CONDUCTOR|Driver"),
    person("six", "Eli Ward (V.O.) (CONT’D)"),
    person("seven", "Eli"),
    person("eight", "Eli Wrad"),
    person("nine", "Ely Ward"),
    person("ten", "Eli Wardd"),
    person("eleven", "ELI Wrd"),
  ]
  const index = castIndex(roster)
  assert.deepEqual([...index.duplicates].sort(), ["four", "one", "six", "three", "two"])
  const ranked = mergeCandidates(index, "one")
  assert.deepEqual(
    ranked.slice(0, 4).map((r) => [r.person.id, r.reason]),
    [
      ["two", "cmSame"],
      ["three", "cmAlias"],
      ["six", "cmCue"],
      ["seven", "cmShort"],
    ],
  )
  assert.equal(ranked.filter((r) => r.reason === "cmSimilar").length, 4)
  assert.equal(ranked.find((r) => r.person.id === "four").reason, undefined)
  assert.equal(ranked.find((r) => r.person.id === "five").reason, undefined)
  assert.equal(matchesCast(ranked[0].search, "River élI TWO"), true)
  assert.equal(matchesCast(ranked[0].search, "elite"), false)
  assert.deepEqual(mergeCandidates(index, "unknown"), [])
})
test("numbered extras stay separate and non-Latin names keep their marks", () => {
  const cast = [
    person("1", "Guard 01"),
    person("2", "Guard 02"),
    person("3", "カイ"),
    person("4", "ガイ"),
    person("5", "ガイ (O.S.)"),
  ]
  const index = castIndex(cast)
  assert.deepEqual([...index.duplicates], ["4", "5"])
  assert.equal(
    mergeCandidates(index, "1").some((x) => x.reason),
    false,
  )
  assert.equal(mergeCandidates(index, "4").find((r) => r.person.id === "3").reason, undefined)
})
test("bulk field decisions fill only provided values and focus the first identical option", () => {
  const a = person("a", "One", "", "Pilot"),
    b = person("b", "Two", "", "Radio"),
    c = person("c", "Three", "", "Radio")
  a.description = "Main role"
  b.description = "Check"
  c.description = "   "
  const input = { description: "b", role: "a" }
  assert.deepEqual(sourcesFor([a, b, c], "description"), [a, b])
  assert.deepEqual(sourcesFor([a, b, c], "role"), [a, b])
  assert.deepEqual(useSourceValues([a, b, c], ["role", "description"], input, c), {
    description: "b",
    role: "b",
  })
  assert.deepEqual(input, { description: "b", role: "a" })
})
test("show exact losses and affected lines without losing repeated appearances", () => {
  const project = {
    characters: [person("a", "One"), person("b", "Two")],
    scenes: [
      {
        title: "Quay",
        blocks: [{ id: "l1", text: "Look.", speaker: "a", meta: { listener: "b" } }, { id: "untouched" }],
      },
      { title: "Jetty", blocks: [{ id: "l2", text: "Wait.", speaker: "b" }] },
    ],
    relationships: [
      {
        id: "r",
        from: "b",
        to: "a",
        label: "Sibling",
        description: "Uncertain",
        turns: [{ id: "u", label: "Reveal", description: "Secret" }],
      },
    ],
    facts: [
      {
        title: "Departure",
        events: [{ id: "e", characterId: "a", recipientId: "b" }],
      },
    ],
    world: {
      entries: [
        {
          id: "w",
          name: "Ship",
          links: [
            { kind: "character", target: "b", label: "Crew" },
            { kind: "location", target: "b", label: "Room" },
            { kind: "character", target: "a", label: "Captain" },
          ],
        },
      ],
    },
  }
  const preview = {
    losses: {
      aliases: ["b"],
      relationships: ["r"],
      turns: ["u"],
      tells: ["e"],
      listeners: ["l1"],
      worldLinks: ["w"],
    },
    affectedIds: ["l2", "l1"],
  }
  assert.deepEqual(
    mergedLines(project, preview).map((l) => [l.scene.title, l.block.id, l.cleared]),
    [
      ["Quay", "l1", true],
      ["Jetty", "l2", false],
    ],
  )
  const selection = { keepId: "a", removeIds: ["b"] }
  const compact = { characters: project.characters, scenes: [] }
  const { relationships, facts, world } = project
  const paged = {
    ...preview,
    losses: { ...preview.losses, listeners: [] },
    affectedIds: [],
    paged: { relationships, facts, world, cleared: 1, affected: 2 },
  }
  assert.deepEqual(
    describeLosses(compact, paged, selection),
    describeLosses(project, preview, selection).filter((row) => row.key !== "cmListener"),
  )
  assert.deepEqual(
    describeLosses(project, preview, selection).map((r) => [r.key, r.details]),
    [
      ["cmAliasLoss", "b"],
      ["castRelation", "Sibling · Uncertain"],
      ["cmTurns", "Secret"],
      ["cmTells", "One → Two"],
      ["cmListener", "Quay · Look."],
      ["cmLostLabel", "Two · Crew"],
    ],
  )
})
test("a repeated alias in a large cast produces a linear number of candidate rows", () => {
  const roster = Array.from({ length: 5000 }, (_, i) => person(String(i), "Station " + i, "Comms"))
  const index = castIndex(roster)
  assert.equal(index.duplicates.size, 5000)
  assert.equal(mergeCandidates(index, "3456").filter((r) => r.reason === "cmAlias").length, 4999)
})

test("paged line review crosses sparse scans, byte cuts and multiple windows inside a single scene", async () => {
  const values = Array.from({ length: 60 }, (_, i) => i + 1)
  const chunks = [[1], [], [], values.slice(1, 25), values.slice(25), [], []]
  const read = async ([i]) => ({ rows: chunks[i], next: i + 1 < chunks.length ? [i + 1, 0] : null })
  let start
  const trail = []
  const all = []
  do {
    trail.push(start)
    const page = await mergeLinePage(start, read)
    assert.equal(page.rows.length, 12)
    all.push(...page.rows)
    start = page.next
  } while (start)
  assert.deepEqual(all, values)
  assert.equal(trail.length, 5)
  assert.deepEqual((await mergeLinePage(trail[1], read)).rows, values.slice(12, 24))
  assert.deepEqual(await mergeLinePage(undefined, async () => ({ rows: [], next: null })), {
    rows: [],
    next: null,
  })
})
