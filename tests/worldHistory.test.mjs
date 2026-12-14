import assert from "node:assert/strict"
import test from "node:test"
import { worldHistory } from "../src/worldHistory.ts"
import { blankEntry } from "../src/worldModel.ts"

const t = (key) =>
  ({ onValue: "On", offValue: "Off", wtUnset: "Unset", varNumber: "Number", wtParagraph: "Paragraph" })[
    key
  ] ?? key

function project() {
  return {
    scenes: [{ id: "p", title: "Pier" }],
    characters: [{ id: "p", name: "Captain" }],
    assets: [
      { id: "a", name: "chart.png" },
      { id: "b", name: "harbor.png" },
      { id: "c", name: "horn.wav" },
    ],
    world: {
      templates: [
        {
          id: "ship",
          name: "Ferry",
          color: "#ffffff",
          fields: [
            { id: "quantity", name: "Crew", kind: "number" },
            { id: "working", name: "Working", kind: "switch" },
            {
              id: "state",
              name: "State",
              kind: "list",
              options: [
                { id: "a", name: "Docked" },
                { id: "b", name: "At sea" },
              ],
            },
            { id: "note", name: "Port", kind: "text" },
          ],
        },
      ],
      entries: [
        {
          ...blankEntry("f", "ship", "Meridian"),
          values: { quantity: 0, working: false, state: "a" },
          links: [{ kind: "scene", target: "p", label: "Arrival" }],
          assetIds: ["a", "b"],
          cover: "a",
        },
      ],
    },
  }
}

function edited(change) {
  const before = project(),
    after = structuredClone(before)
  change(after.world.entries[0], after.world.templates[0], after)
  const rows = worldHistory(before, after, t)
  assert.deepEqual(before, project())
  assert.equal(rows.length, 1)
  assert.equal(rows[0].key, "edited")
  return rows[0].name
}

test("legacy projects compare cleanly and both created and deleted records are identified", () => {
  const p = project(),
    old = { ...p, world: undefined }
  assert.deepEqual(worldHistory(old, old, t), [])
  assert.deepEqual(worldHistory(old, { ...old, world: { templates: [], entries: [] } }, t), [])
  const added = worldHistory(old, p, t)
  assert.deepEqual(
    added.map((r) => r.key),
    ["added", "added"],
  )
  assert.match(added[0].name, /worldTemplates · Ferry · wtFields 4 · Crew \(Number\)/)
  assert.match(
    added[1].name,
    /worldEntries · Ferry · Meridian · draft · wtFields 3 · worldLinks 1 · assets 2/,
  )
  const removed = worldHistory(p, old, t)
  assert.deepEqual(
    removed.map((r) => r.key),
    ["removed", "removed"],
  )
  assert.match(removed[1].name, /Ferry · Meridian/)
})

test("templates report field definitions and options without marking each consuming entry as changed", () => {
  const name = edited((_, template) => {
    template.name = "Liner"
    template.color = "#abcdef"
    template.fields[0].name = "Staff"
    template.fields[2].options = [
      { id: "a", name: "Moored" },
      { id: "c", name: "Towed" },
    ]
    template.fields[3].kind = "paragraph"
    template.fields.push({ id: "seats", name: "Seats", kind: "number" })
  })
  assert.match(name, /Ferry → Liner · color #ffffff → #abcdef/)
  assert.match(name, /Crew → Staff/)
  assert.match(name, /State · Docked → Moored, \+ Towed, − At sea/)
  assert.match(name, /Port · text → Paragraph, \+ Seats \(Number\)/)
  assert.match(
    edited((_, template) => template.fields.pop()),
    /− Port \(text\)/,
  )
})

test("reordering fields or list options preserves their identity", () => {
  assert.match(
    edited((_, template) => template.fields.reverse()),
    /Port \(4 → 1\)/,
  )
  assert.match(
    edited((_, template) => template.fields[2].options.reverse()),
    /At sea \(2 → 1\)/,
  )
})

test("entry changes resolve original and current values including zero, false and absent fields", () => {
  const name = edited((entry) => {
    entry.name = "North Wind"
    entry.status = "final"
    entry.description = "Repairs"
    entry.aliases = "NW"
    entry.tags = "Rescue"
    entry.values = { working: true, quantity: -14, state: "b", note: "Boston" }
  })
  assert.match(name, /Meridian → North Wind · draft → final · description · castAliases · tags/)
  assert.match(name, /Crew · 0 → -14/)
  assert.match(name, /Working · Off → On/)
  assert.match(name, /State · Docked → At sea/)
  assert.match(name, /Port · Unset → Boston/)
  assert.match(
    edited((entry) => {
      entry.values = {}
    }),
    /Crew · 0 → Unset, Working · Off → Unset, State · Docked → Unset/,
  )
})

test("a relationship can be relabeled or retargeted across kinds that share an identifier", () => {
  const name = edited((entry) => {
    entry.links[0] = { kind: "character", target: "p", label: "Owner" }
  })
  assert.match(name, /worldLinks · \+ Owner → character · Captain, − Arrival → scene · Pier/)
  assert.match(
    edited((entry) => {
      entry.links[0].label = "Berth"
    }),
    /Arrival → scene · Pier → Berth → scene · Pier/,
  )
})

test("media replacement, order and cover changes are visible even when counts stay constant", () => {
  const name = edited((entry) => {
    entry.assetIds = ["c", "b"]
    entry.cover = "b"
  })
  assert.match(name, /assets · \+ horn.wav, − chart.png/)
  assert.match(name, /image · chart.png → harbor.png/)
  assert.match(
    edited((entry) => entry.assetIds.reverse()),
    /harbor.png \(2 → 1\)/,
  )
  assert.match(
    edited((entry) => delete entry.cover),
    /image · chart.png → Unset/,
  )
})

test("unrelated target renames and serialization order never create entry edits", () => {
  const before = project(),
    after = structuredClone(before)
  after.scenes[0].title = "Breakwater"
  after.assets[0].name = "detail.png"
  after.world.entries[0].values = { state: "a", working: false, quantity: 0 }
  assert.deepEqual(worldHistory(before, after, t), [])
})
