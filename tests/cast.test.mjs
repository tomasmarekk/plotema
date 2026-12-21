import assert from "node:assert/strict"
import test from "node:test"
import { breakdownCsv, castBreakdown, filterBreakdown } from "../src/castModel.ts"
import {
  actorBrief,
  briefLines,
  briefBody,
  appearancePage,
  connections,
  findAppearances,
  findCast,
  indexCast,
  patchCharacter,
  patchProfile,
  setRelationship,
} from "../src/castModel.ts"

import { castCounts, withWords } from "../src/castSheetModel.ts"

function breakdown(characters, scenes) {
  const groups = []
  const counts = castCounts(indexCast(scenes), "", groups)
  const cast = characters.map(({ id, name, profile }) => ({ id, name, actor: profile?.actor ?? "" }))
  const words = groups.map((lines) => lines.join(" ").split(/\s+/).filter(Boolean).length)
  return castBreakdown(cast, withWords(counts, words))
}

const dialogue = (id, speaker, listener, text) => ({
  id,
  kind: "dialogue",
  speaker,
  text,
  meta: { listener, direction: "Private direction", translations: { en: { text: "Private translation" } } },
})

function fixture() {
  const scene = (id, blocks, castIds = []) => ({ id, title: "Hidden " + id, blocks, castIds })
  const first = scene(
    "first",
    [
      { kind: "parenthetical", speaker: "a", text: "Private parenthetical" },
      dialogue("one", "a", "b", "Same line."),
      dialogue("two", "b", "a", "Another speaker."),
      dialogue("three", "a", "a", "Same line."),
      { kind: "action", speaker: "", text: "Private action" },
    ],
    ["a", "b"],
  )
  first.status = "final"
  first.storylineIds = ["story"]
  const characters = [
    {
      id: "a",
      name: "A",
      description: "Optional description",
      profile: {
        role: "Lead",
        actor: "Private casting",
        aliases: "Watcher",
        occupation: "Keeper",
        notes: "Private notes",
        backstory: "Private backstory",
        goals: "Private goals",
        pronunciation: "Optional pronunciation",
        fields: [{ name: "Private key", value: "Private value" }],
      },
    },
    { id: "b", name: "A", description: "Private description" },
    { id: "c", name: "C" },
  ]
  return {
    characters,
    scenes: [first, scene("second", [], ["a"]), scene("third", [dialogue("four", "b", "a", "Last line.")])],
    storylines: [
      { id: "story", title: "Hidden story", beats: [{ sceneId: "first" }, { sceneId: "first" }] },
      { id: "other", title: "Crossing", beats: [{ sceneId: "first" }, { sceneId: "second" }] },
    ],
  }
}

test("speaking, listening and silent presence are distinct even for identical display names", () => {
  const { scenes, storylines } = fixture()
  const cast = indexCast(scenes, storylines)
  const a = cast.get("a")
  assert.equal(a.spoken, 2)
  assert.equal(cast.get("b").spoken, 2)
  assert.equal(cast.has("c"), false)
  assert.deepEqual(
    a.appearances.map((row) => row.index),
    [0, 1, 2],
  )
  assert.deepEqual(
    a.appearances.map((row) => row.lines.length),
    [3, 0, 1],
  )
  assert.deepEqual(
    a.appearances[0].lines.map((line) => [line.index, line.spoken]),
    [
      [1, true],
      [2, false],
      [3, true],
    ],
  )
  assert.deepEqual(
    a.appearances[0].stories.map((s) => s.id),
    ["story", "other"],
  )
})

test("search includes casting, aliases, story beats and exact line identities", () => {
  const { scenes, storylines, characters } = fixture()
  const rows = indexCast(scenes, storylines).get("a").appearances
  for (const q of [" keeper ", "LEad", "watcher", "casting"])
    assert.deepEqual(findCast(characters, q), [characters[0]])
  assert.deepEqual(
    findAppearances(rows, "CROSSING").map((r) => r.index),
    [0, 1],
  )
  assert.deepEqual(
    findAppearances(rows, "Same line.")[0].lines.map((l) => l.block.id),
    ["one", "three"],
  )
  assert.deepEqual(
    findAppearances(rows, "three")[0].lines.map((l) => l.index),
    [3],
  )
  assert.equal(rows[0].lines.length, 3)
})

test("paging preserves scene context and includes silent appearances at page boundaries", () => {
  const { scenes } = fixture()
  const rows = indexCast(scenes).get("a").appearances
  const first = appearancePage(rows, 0, 2),
    second = appearancePage(rows, 1, 2),
    last = appearancePage(rows, 50, 2)
  assert.equal(first.total, 5)
  assert.deepEqual(
    first.visible[0].lines.map((v) => v.block.id),
    ["one", "two"],
  )
  assert.deepEqual(
    second.visible.map((v) => v.index),
    [0, 1],
  )
  assert.deepEqual(
    second.visible[0].lines.map((v) => v.block.id),
    ["three"],
  )
  assert.equal(last.visible[0].scene.id, "third")
  assert.deepEqual(appearancePage([], 0).visible, [])
})

test("an asset assignment preserves the latest project, other profile fields and undo history", () => {
  const before = fixture()
  const original = structuredClone(before)
  const uploaded = { ...before, assets: [{ id: "sound" }, { id: "portrait" }] }
  const linked = patchProfile(uploaded, "a", { assetIds: ["sound", "portrait"], portrait: "portrait" })
  const next = patchCharacter(linked, "a", { name: "Renamed" })
  assert.deepEqual(next.characters[0].profile, {
    ...before.characters[0].profile,
    assetIds: ["sound", "portrait"],
    portrait: "portrait",
  })
  assert.equal(next.assets, uploaded.assets)
  assert.equal(next.characters[1], before.characters[1])
  assert.equal(next.scenes, before.scenes)
  assert.deepEqual(before, original)
})

test("both profiles expose one shared relationship through edits, reversal and removal", () => {
  const before = fixture()
  const relation = { id: "link", from: "a", to: "b", label: "Parent", description: "Sample" }
  const first = setRelationship(before, "link", relation)
  assert.equal(connections(first, "a")[0], connections(first, "b")[0])
  assert.equal(connections(first, "c").length, 0)
  const next = setRelationship(first, "link", { ...relation, from: "b", to: "a", label: "Child" })
  assert.equal(next.relationships.length, 1)
  assert.equal(connections(next, "a")[0].from, "b")
  assert.equal(connections(next, "b")[0].label, "Child")
  assert.equal(first.relationships[0].label, "Parent")
  assert.equal(setRelationship(next, "link").relationships.length, 0)
  for (const patch of [{ to: "a" }, { to: "missing" }, { label: " " }, { id: "another" }]) {
    assert.equal(setRelationship(first, "link", { ...relation, ...patch }), first)
  }
})

test("the actor brief includes only requested public fields and the selected speaker's words", () => {
  const { characters, scenes } = fixture()
  const index = indexCast(scenes)
  const rows = index.get("a").appearances
  const t = (key) => ({ scene: "Scene", castPronunciation: "Pronunciation" })[key] ?? key
  const brief = (fields) => actorBrief(characters[0], rows, new Set(fields), t)
  assert.equal(brief([]), "A\n")
  assert.equal(brief(["lines"]), "A\n\nScene 01\n[2] Same line.\n[4] Same line.\n")
  assert.match(brief(["castPronunciation"]), /Pronunciation\nOptional pronunciation/)
  const attempt = brief([
    "lines",
    "notes",
    "fields",
    "castActor",
    "actor",
    "castBackstory",
    "meta",
    "direction",
  ])
  assert.doesNotMatch(attempt, /Hidden|Private|Optional|Another speaker|Last line|Lead/)
})

test("the cast breakdown counts dialogue work independently of listening and silent credits", () => {
  const { characters, scenes } = fixture()
  scenes[0].blocks[1].meta.voice = "recorded"
  scenes[0].blocks[2].meta.voice = "pickup"
  const rows = breakdown(characters, scenes)
  assert.deepEqual(
    rows.map(({ id, scenes, lines, words, pending, recorded, pickup }) => [
      id,
      scenes,
      lines,
      words,
      pending,
      recorded,
      pickup,
    ]),
    [
      ["a", 3, 2, 4, 1, 1, 0],
      ["b", 2, 2, 4, 1, 0, 1],
      ["c", 0, 0, 0, 0, 0, 0],
    ],
  )
})

test("filtering combines actor, name and workload without changing the source order", () => {
  const { characters, scenes } = fixture()
  const rows = breakdown(characters, scenes)
  const filters = { name: "a", actor: "CASTING", unassigned: false, metric: "scenes", op: "≥", value: "2" }
  const sort = { column: "scenes", direction: "ascending" }
  const ids = (patch) => filterBreakdown(rows, { ...filters, ...patch }, sort).map((v) => v.id)
  assert.deepEqual(ids({}), ["a"])
  assert.deepEqual(ids({ unassigned: true }), ["b"])
  assert.deepEqual(ids({ actor: "" }), ["b", "a"])
  assert.deepEqual(ids({ actor: "", op: "=" }), ["b"])
  assert.deepEqual(ids({ actor: "", name: "", op: "≤" }), ["c", "b"])
  assert.deepEqual(
    rows.map((r) => r.id),
    ["a", "b", "c"],
  )
})

test("breakdown CSV includes only supplied rows and neutralizes spreadsheet expressions", () => {
  const { characters, scenes } = fixture()
  const rows = breakdown(characters, scenes)
  const row = { ...rows[1], character: '  =F(1,"test")', castActor: "\t+1\nSecond line", notes: "PRIVATE" }
  const csv = breakdownCsv([row], (key) => key)
  assert.match(csv, /^\ufeff"ID","character","castActor"/)
  assert.ok(csv.includes('"\'  =F(1,""test"")"'))
  assert.ok(csv.includes('"\'\t+1\nSecond line"'))
  assert.doesNotMatch(csv, /PRIVATE|Private casting|Same line|Hidden|Another speaker/)
  assert.ok(csv.endsWith("\r\n"))
})

test("actor handoff defaults to final active dialogue and carries scene numbering across chunks", () => {
  const { characters, scenes } = fixture()
  scenes[0].blocks[3].meta.status = "review"
  scenes[1].omitted = true
  scenes[1].blocks.push(dialogue("cut", "a", "", "Cut"))
  scenes[2].blocks.push(dialogue("silent", "a", "", " \t\n"), dialogue("again", "a", "", "At sea."))
  scenes[2].blocks.at(-1).meta.status = "final"
  const rows = indexCast(scenes).get("a").appearances
  const t = (key) => key
  const final = actorBrief(characters[0], rows, new Set(["lines"]), t)
  assert.equal(final, "A\n\nscene 01\n[2] Same line.\n\nscene 03\n[3] At sea.\n")
  const draft = briefLines("a", rows, false)
  assert.equal(draft.spoken, 3)
  assert.equal(briefLines("a", rows, true).spoken, 3)
  assert.equal(
    briefBody(draft.rows.slice(0, 1), t) + briefBody(draft.rows.slice(1), t, 0),
    briefBody(draft.rows, t),
  )
  assert.equal(draft.rows[1].block, 3)
})
