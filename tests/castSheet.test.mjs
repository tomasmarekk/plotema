import assert from "node:assert/strict"
import test from "node:test"
import { indexCast } from "../src/castModel.ts"
import {
  castCounts,
  withWords,
  castDelta,
  acceptedCast,
  freshCast,
  validCastView,
  validCastRule,
  measures,
  layoutFits,
  cell,
  customColumns,
  matching,
  setCell,
  reviewSelection,
} from "../src/castSheetModel.ts"

const roles = [
  { id: "a", name: "Role 30", profile: { actor: "", fields: [{ name: "Team", value: "Red" }] } },
  { id: "b", name: "Role 2", profile: { actor: "Liz", notes: "Internal" } },
  { id: "c", name: "Role 1", profile: { actor: "  " } },
]
test("a custom field has an exact name and never replaces an actor or another field", () => {
  const c = {
    ...roles[0],
    profile: {
      actor: "Alex",
      fields: [
        { name: "actor", value: "Peter" },
        { name: "Actor", value: "Will" },
      ],
    },
  }
  const p = { characters: [c, roles[1]] }
  const changed = setCell(p, "a", "field:actor", "New")
  assert.equal(cell(changed.characters[0], "field:actor"), "New")
  assert.equal(cell(changed.characters[0], "field:Actor"), "Will")
  assert.equal(cell(changed.characters[0], "actor"), "Alex")
  assert.equal(cell(p.characters[0], "field:actor"), "Peter")
  assert.equal(changed.characters[1], p.characters[1])
  const first = setCell(changed, "b", "field:Unit", "North")
  assert.equal(first.characters[1].profile.notes, "Internal")
  assert.equal(first.characters[1].profile.fields[0].value, "North")
})
test("duplicate custom fields are visible but must be resolved on the profile", () => {
  const fields = ["first", "second"].map((value) => ({ name: "Unit", value }))
  const characters = [{ id: "a", profile: { fields: [...fields, { name: " ", value: "Blank" }] } }]
  assert.deepEqual(customColumns(characters), ["field:Unit"])
  assert.equal(cell(characters[0], "field:Unit"), null)
  assert.equal(setCell({ characters }, "a", "field:Unit", "new").characters[0], characters[0])
})
test("storyline scope skips omitted appearances and searches only the displayed fields and identity", () => {
  const credits = new Map(
    roles.map((c) => [
      c.id,
      { appearances: [{ scene: { omitted: c.id === "c" }, lines: [], stories: [{ id: "one" }] }] },
    ]),
  )
  const find = (text, story = "", missing) =>
    matching(roles, castCounts(credits, story), {
      ...freshCast(),
      columns: ["actor", "field:Team"],
      query: text,
      story,
      missing,
      sorts: [{ column: "name", direction: "ascending" }],
    }).map((c) => c.id)
  assert.deepEqual(find("Red"), ["a"])
  assert.deepEqual(find("Internal"), [])
  assert.deepEqual(find("role"), ["c", "b", "a"])
  assert.deepEqual(find("", "one", "actor"), ["a"])
  assert.deepEqual(find("", "", "actor"), ["c", "a"])
})
test("only deliberate conflict, rename and removal decisions carry overrides", () => {
  const edits = ["ready", "missing", "clear", "renamed", "conflict", "ambiguous", "invalid"].map((state) => ({
    state,
  }))
  const source = { kind: "workbook", data: "original" }
  const v = reviewSelection({ report: { edits }, source }, new Set([2, 1, 0, 3, 7, 4, 5, 6]))
  assert.deepEqual(v, { source, picks: [2, 0, 3, 4], overrides: [2, 3, 4] })
})
test("live counts follow silent roles, listeners and speaking work inside the selected storyline", () => {
  const line = (speaker, text, voice, listener) => ({
    kind: "dialogue",
    speaker,
    text,
    meta: { voice, listener },
  })
  const scenes = [
    {
      id: "main",
      castIds: ["c"],
      blocks: [line("a", "One two", "recorded", "b"), line("a", "Three", "pickup"), line("a", "Four")],
    },
    { id: "other", blocks: [line("b", "Five", "pickup", "b")] },
    { id: "cut", omitted: true, storylineIds: ["north"], blocks: [line("c", "Six", "pickup")] },
  ]
  const credits = indexCast(scenes, [{ id: "north", beats: [{ sceneId: "main" }, { sceneId: "main" }] }])
  const groups = []
  const raw = castCounts(credits, "north", groups)
  assert.deepEqual([...raw.keys()], ["c", "a", "b"])
  assert.deepEqual(groups, [[], ["One two", "Three", "Four"], []])
  assert.throws(() => withWords(raw, [4]))
  assert.throws(() => withWords(raw, [0, -1, 0]))
  const counts = withWords(raw, [0, 4, 0])
  assert.deepEqual(counts.get("a"), { scenes: 1, lines: 3, words: 4, recorded: 1, pending: 1, pickup: 1 })
  assert.equal(counts.get("b").scenes, 1)
  assert.equal(counts.get("b").lines, 0)
  assert.equal(counts.get("c").lines, 0)
  const q = {
    ...freshCast(),
    story: "north",
    groups: [{ rules: [{ column: "count:pickup", op: "gt", value: "0" }] }],
  }
  assert.deepEqual(matching(roles, counts, q), [roles[0]])
  const all = castCounts(credits, "")
  assert.deepEqual(matching(roles, all, { ...q, story: "" }), [roles[0], roles[1]])
  assert.equal(all.get("b").lines, 1)
  assert.equal(all.get("c").pickup, 0)
  assert.equal(validCastView(q, { storylines: [] }), false)
  assert.deepEqual(matching(roles, castCounts(credits, "missing"), { ...q, story: "missing" }), [])
})

test("apply rule groups, text search and multi-level sorting without changing the source", () => {
  const actors = [
    ...roles,
    { id: "d", name: "Role 3", profile: { actor: "Liz", fields: [{ name: "Team", value: "Blue" }] } },
    {
      id: "e",
      name: "Role 4",
      profile: {
        actor: "Liz",
        fields: [
          { name: "Team", value: "Blue" },
          { name: "Team", value: "Blue" },
        ],
      },
    },
  ]
  const view = {
    ...freshCast(),
    columns: ["actor", "field:Team"],
    groups: [
      {
        rules: [
          { column: "actor", op: "starts", value: "li" },
          { column: "field:Team", op: "lacks", value: "red" },
        ],
      },
      {
        rules: [
          { column: "actor", op: "empty", value: "" },
          { column: "count:lines", op: "is", value: "0" },
        ],
      },
    ],
    sorts: [
      { column: "count:lines", direction: "descending" },
      { column: "name", direction: "ascending" },
    ],
  }
  const counts = new Map([["d", { lines: 3 }]])
  const match = (patch) => matching(actors, counts, { ...view, ...patch }).map((c) => c.id)
  assert.deepEqual(match({}), ["d", "c", "a"])
  assert.deepEqual(match({ query: "blue" }), ["d"])
  assert.deepEqual(match({ missing: "actor" }), ["c", "a"])
  assert.deepEqual(
    actors.map((c) => c.id),
    ["a", "b", "c", "d", "e"],
  )
  assert.deepEqual(measures(view), ["count:lines"])
  assert.equal(layoutFits(view, ["actor"]), false)
  assert.equal(layoutFits(view, ["field:Team", "actor"]), true)
  assert.equal(validCastView(view, {}), true)
  assert.equal(validCastRule({ column: "count:words", op: "lte", value: "1e3" }), false)
  assert.equal(validCastRule({ column: "actor", op: "contains", value: " " }), false)
  assert.equal(validCastRule({ column: "actor", op: "filled", value: "" }), true)
})

test("paged recoveries contain only changed fields and preserve unrelated profiles", () => {
  const base = { characters: roles }
  const write = setCell(setCell(base, "a", "actor", "Tom"), "b", "field:Unit", "East")
  const next = setCell(write, "a", "actor", "")
  assert.deepEqual(castDelta(base, next), [{ id: "b", column: "field:Unit", value: "East" }])
  assert.equal(next.characters[1].profile.notes, "Internal")
  assert.equal(next.characters[2], roles[2])
  assert.deepEqual(castDelta(base, base), [])
})

test("paged receipts follow report order, IDs and explicit picks when custom columns are new", () => {
  const report = {
    people: [
      ["b", "Role 2"],
      ["a", "Role 30"],
    ],
    fields: ["actor", "field:Studio", "field:Unit", "notes"],
    edits: [
      { person: 0, field: 0, proposed: "Carol" },
      { person: 0, field: 1, proposed: "One" },
      { person: 0, field: 2, proposed: "East" },
      { person: 0, field: 3, proposed: "" },
      { person: 1, field: 0, proposed: "Pat" },
    ],
  }
  const next = acceptedCast({ characters: roles }, report, [4, 2, 1, 0])
  assert.equal(next.characters[0].profile.actor, "Pat")
  assert.deepEqual(next.characters[1].profile, {
    notes: "Internal",
    actor: "Carol",
    fields: [
      { name: "Studio", value: "One" },
      { name: "Unit", value: "East" },
    ],
  })
  assert.equal(next.characters[2], roles[2])
  assert.equal(roles[1].profile.actor, "Liz")
})
