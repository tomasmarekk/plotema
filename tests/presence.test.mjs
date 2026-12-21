import assert from "node:assert/strict"
import test from "node:test"
import { collectPresence, presenceEdit } from "../src/scriptPresenceModel.ts"
import { presenceCsv } from "../src/presenceCsv.ts"
import {
  appearances,
  cellValue,
  compareRoles,
  initialRange,
  listCharacter,
  presenceRows,
  presenceScope,
  roleLines,
} from "../src/presenceModel.ts"
import { groupIndex, outlineTree } from "../src/outline.ts"

const project = {
  characters: [
    { id: "a", name: "=ONE", profile: { actor: "PRIVATE_A", aliases: "Star", occupation: "guide" } },
    { id: "b", name: "Two", profile: { actor: "PRIVATE_B" } },
    { id: "c", name: "Third" },
    { id: "z", name: "Other" },
  ],
  scenes: [
    {
      id: "s",
      title: "@pier",
      section: "One",
      notes: "PRIVATE_NOTES",
      storylineIds: ["line"],
      castIds: ["b"],
      blocks: [
        { kind: "dialogue", speaker: "a", meta: { listener: "b" }, text: "SECRET_TEXT" },
        { kind: "dialogue", speaker: "b", meta: { listener: "a" }, text: "Hello" },
        { kind: "dialogue", speaker: "a", meta: { listener: "b" }, text: " \u0085\t" },
        { kind: "action", speaker: "a", meta: { listener: "b" }, text: "No cue" },
        { kind: "dialogue", speaker: "a", text: "Monologue" },
      ],
    },
    { id: "t", title: "No cast", section: "One", blocks: [] },
    {
      id: "u",
      title: "Other role",
      section: "Two",
      blocks: [{ kind: "dialogue", speaker: "b", meta: { listener: "c" }, text: "Talk" }],
    },
    { id: "v", title: "Cut", omitted: true, section: "Two", blocks: [] },
  ],
  storylines: [{ id: "line", beats: [{ sceneId: "t" }, { sceneId: "t" }, { sceneId: "s" }] }],
}
const report = {
  revision: 5,
  visits: ["t", "s", "u", "u", "t", "s", "v", "t"],
  result: { passed: false },
  scenes: [
    {
      sceneId: "s",
      unassigned: 0,
      cast: [
        { person: 0, lines: 2, listens: 1, words: 5, speechMs: 800, estimated: true, paired: true },
        { person: 1, listed: true, lines: 1, listens: 1, words: 3, speechMs: 1000, paired: true },
      ],
    },
    { sceneId: "t", unassigned: 1, cast: [] },
    {
      sceneId: "u",
      unassigned: 0,
      cast: [
        { person: 1, lines: 1, words: 4, speechMs: 1200 },
        { person: 2, listens: 1 },
      ],
    },
    {
      sceneId: "v",
      omitted: true,
      unassigned: 0,
      cast: [
        { person: 0, listed: true },
        { person: 2, shot: true },
      ],
    },
  ],
}
const scope = (range = {}) =>
  presenceScope(project, report, { ...initialRange, ...range }, groupIndex(outlineTree(project)))

test("revisits contribute playback totals, with source columns and unassigned speech intact", () => {
  const v = scope()
  assert.deepEqual(
    v.visits.map((c) => c.step),
    [0, 1, 2, 3, 4, 5, 7],
  )
  assert.equal(v.visits[2].cast, v.visits[3].cast)
  assert.deepEqual(
    v.distinct.map((c) => [c.scene.id, c.count]),
    [
      ["t", 3],
      ["s", 2],
      ["u", 2],
    ],
  )
  assert.equal(v.unassigned, 3)
  assert.equal(v.lines, 11)
  assert.equal(v.overlaps, 2)
  const a = v.roles[0]
  assert.deepEqual(
    [a.visits, a.scenes, a.lines, a.words, a.listens, a.speechMs, a.paired, a.first, a.last],
    [2, 1, 4, 10, 2, 1600, 2, 1, 5],
  )
  assert.equal(a.estimated, true)
  assert.equal(v.roles[1].estimated, false)
  assert.equal(cellValue(v.visits[1].cast.get(1), "cpTime"), 1000)
  assert.equal(cellValue(v.visits[2].cast.get(0), "cpHeard"), 0)
  assert.equal(cellValue(v.visits[2].cast.get(2), "cpHeard"), 1)
})

test("gap bounds use filtered visit positions and never count absence at either end", () => {
  assert.deepEqual(appearances(scope().visits, 0, 3), { before: 1, after: 5, from: 1, to: 5, gap: 3 })
  assert.equal(appearances(scope().visits, 0, 1).before, -1)
  assert.equal(appearances(scope().visits, 0, 5).after, -1)
  assert.equal(appearances(scope().visits, 3, 5).gap, 0)
  const beat = scope({ story: "line" })
  assert.deepEqual(
    beat.visits.map((c) => c.step),
    [0, 1, 4, 5, 7],
  )
  assert.equal(appearances(beat.visits, 0, 1).gap, 1)
  assert.deepEqual(
    scope({ group: "section-2", omitted: true }).visits.map((c) => c.step),
    [2, 3, 6],
  )
  assert.equal(scope({ group: "section-2", story: "line" }).visits.length, 0)
  assert.equal(scope({ story: "removed" }).visits.length, 0)
})

test("co-presence, explicit addresses and silent cast use independent evidence", () => {
  const v = scope({ omitted: true })
  assert.deepEqual(compareRoles(v, v.roles[0], v.roles[1]), {
    shared: 2,
    both: 2,
    outgoing: 2,
    incoming: 2,
    sceneIds: new Set(["s"]),
  })
  assert.deepEqual(compareRoles(v, v.roles[0], v.roles[2]), {
    shared: 1,
    both: 0,
    outgoing: 0,
    incoming: 0,
    sceneIds: new Set(["v"]),
  })
  assert.equal(compareRoles(v, v.roles[2], v.roles[1]).incoming, 2)
  assert.equal(roleLines(project.scenes[0], "a").length, 3)
  assert.deepEqual(
    scope({ together: ["a", "b"] }).visits.map((c) => c.step),
    [1, 5],
  )
  assert.equal(scope({ together: ["a", "c"] }).visits.length, 0)
  assert.equal(scope({ together: ["a", "gone"] }).visits.length, 0)
})
test("row filters and sort retain totals and never change the comparison denominator", () => {
  const v = scope()
  const ids = (filter, sort = "lines", q = "") => presenceRows(v, q, filter, sort).map((r) => r.person)
  assert.deepEqual(ids("cpRoles"), [0, 1, 2])
  assert.deepEqual(ids("cpAway"), [3])
  assert.deepEqual(ids("cpSilent"), [])
  assert.deepEqual(ids("cpHeard", "words"), [1, 0, 2])
  assert.deepEqual(ids("cpOverlap", "cpTime"), [1, 0])
  assert.deepEqual(ids("knAll", "lines", "star"), [0])
  assert.deepEqual(ids("cpSpoken", "cpFirst", "private_b"), [1])
  assert.equal(v.lines, 11)
  assert.deepEqual(
    presenceRows(scope({ omitted: true }), "", "cpSilent", "lines").map((r) => r.person),
    [0, 2],
  )
})
test("bulk scene casting changes only distinct selected cast lists", () => {
  const changed = listCharacter(project, "a", new Set(["s", "u"]), true)
  assert.deepEqual(changed.scenes[0].castIds, ["b", "a"])
  assert.deepEqual(changed.scenes[2].castIds, ["a"])
  assert.equal(changed.scenes[1], project.scenes[1])
  assert.equal(changed.scenes[0].blocks, project.scenes[0].blocks)
  assert.deepEqual(project.scenes[0].castIds, ["b"])
  assert.equal(listCharacter(changed, "a", new Set(["s", "u"]), true), changed)
  assert.equal(listCharacter(project, "bad", new Set(["s"]), true), project)
  assert.deepEqual(listCharacter(changed, "a", new Set(["s"]), false).scenes[0], project.scenes[0])
})
test("production CSV aggregates each source credit once, marks divergence and withholds private material", () => {
  const v = scope(),
    rows = v.roles.slice(0, 1)
  const route = { testId: "qa", version: 2, notes: "TEST_NOTE" }
  const csv = presenceCsv(v, rows, report, true, route)
  assert.ok(csv.startsWith("\ufeff"))
  assert.equal(csv.trimEnd().split("\r\n").length, 2)
  assert.ok(
    csv.includes('"diverged","a","\'=ONE","s","1","\'@pier","0","2","6","2","0","0","2","1","5","800"'),
  )
  const totals = presenceCsv(v, rows, report, false, route)
  assert.ok(totals.includes('"1","2","2","6","2","0","4","2","10","1600","1","2","11"'))
  for (const text of [totals, csv]) assert.doesNotMatch(text, /PRIVATE|SECRET|TEST_NOTE|Two/)
})
test("long loops keep one credit map and one scene row regardless of cast size", () => {
  const characters = Array.from({ length: 2000 }, (_, i) => ({ id: String(i), name: "Role " + i }))
  const v = presenceScope(
    { ...project, characters },
    {
      ...report,
      visits: Array(10001).fill("t"),
      scenes: [
        { sceneId: "t", unassigned: 0, cast: characters.map((_, person) => ({ person, listed: true })) },
      ],
    },
    initialRange,
    [],
  )
  assert.equal(v.distinct.length, 1)
  assert.equal(v.visits.at(-1).cast, v.visits[0].cast)
  assert.equal(v.roles[1999].silent, 10001)
})

test("paged exchanges match speaker and listener evidence through every repeated visit", async () => {
  const page = { id: "p", revision: 5, total: 4, offset: 0 }
  const rows = project.scenes.map(({ id, title, castIds }) => ({
    id, title, castIds, exchanges: id === "s" ? [["a", "b", 1], ["b", "a", 1]] : id === "u" ? [["b", "c", 1]] : [],
  }))
  const read = (patch = {}) => collectPresence("p", 5,
    async (offset) => ({ ...page, offset, rows: rows.slice(offset, offset + 2), ...(offset && patch) }),
    () => {})
  const { scenes, exchanges } = await read()
  const paged = presenceScope({ ...project, scenes }, report, initialRange, [], exchanges)
  const full = scope()
  for (const [i, role] of paged.roles.entries()) {
    for (const [j, peer] of paged.roles.entries())
      assert.deepEqual(compareRoles(paged, role, peer), compareRoles(full, full.roles[i], full.roles[j]))
  }
  assert.equal(presenceCsv(paged, paged.roles, report, true), presenceCsv(full, full.roles, report, true))
  assert.ok(scenes.every((s) => !s.blocks.length && !s.notes))
  for (const patch of [{ offset: 0 }, { revision: 6 }, { id: "elsewhere" }, { total: 3 }, { rows: [] }, { rows: rows.slice(0, 2) }])
    await assert.rejects(read(patch), (e) => ["invalid", "conflict"].includes(e.code))
})

test("presence patches only select explicit credits or a single actor cell", () => {
  const p = { ...project, id: "p", revision: 5 }
  const add = listCharacter(p, "c", new Set(["s", "u"]), true)
  assert.deepEqual(presenceEdit(p, add), { characterId: "c", listed: true, sceneIds: ["s", "u"] })
  assert.deepEqual(presenceEdit(add, p), { characterId: "c", listed: false, sceneIds: ["s", "u"] })
  const actor = { ...p, characters: p.characters.map((c, i) => i ? c : { ...c, profile: { ...c.profile, actor: "Park" } }) }
  assert.deepEqual(presenceEdit(p, actor), { cells: [{ id: "a", column: "actor", value: "Park" }] })
  assert.throws(() => presenceEdit(p, { ...actor, scenes: add.scenes }), { code: "invalid" })
  assert.throws(() => presenceEdit(p, { ...add, revision: 6 }), { code: "conflict" })
  assert.throws(() => presenceEdit(p, listCharacter(add, "a", new Set(["t"]), true)), { code: "invalid" })
})
