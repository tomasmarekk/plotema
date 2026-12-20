import test from "node:test"
import assert from "node:assert/strict"
import { makeBlock, makeChoice, makeProject, makeScene, removeScene, search } from "../src/model.ts"
import { removeVariable } from "../src/stateModel.ts"
import { removeStoryline } from "../src/storylineBoard.ts"
import { byName, cell, updateWorldRows, worldRows } from "../src/worldGrid.ts"
import {
  blankEntry,
  collectMentions,
  entryProblem,
  matchesEntry,
  mentions,
  removeEntry,
  removeTemplate,
  setWorldLink,
  storeEntry,
  storeTemplate,
  templateProblem,
  withoutTarget,
  withoutWorldAsset,
  worldBacklinks,
  worldTargets,
  worldValue,
} from "../src/worldModel.ts"

const t = (key) => ({ offValue: "Off", onValue: "On", review: "In review" })[key] ?? key
const ids = (rows) => rows.map((r) => r.id)
const edge = (kind, target = "shared", label = "Assigned") => ({ kind, target, label })
const scene = (id, title) => ({ ...makeScene(title), id, blocks: [{ ...makeBlock(), id: "line-" + id }] })
const kinds = ["entry", "character", "scene", "storyline", "location", "variable"]

function template() {
  return {
    id: "prop",
    name: "Prop",
    color: "#cc99ae",
    fields: [
      { id: "stock", name: "Quantity", kind: "number" },
      { id: "lit", name: "Glowing", kind: "switch" },
      { id: "tone", name: "Finish", kind: "text" },
      { id: "notes", name: "Continuity", kind: "paragraph" },
      {
        id: "version",
        name: "Variant",
        kind: "list",
        options: [
          { id: "a", name: "Original" },
          { id: "b", name: "Replica" },
          { id: "c", name: "Repaired" },
        ],
      },
    ],
  }
}

function fixture() {
  const project = makeProject("Night train", "Platform")
  project.scenes = [scene("other", "Depot"), { ...scene("shared", "Platform"), section: "Departure" }]
  project.characters = [{ id: "shared", name: "Kim", profile: { role: "Conductor" } }]
  project.locations = [{ id: "shared", name: "Station" }]
  project.variables = [{ id: "shared", name: "Late", kind: "switch", initial: 0 }]
  project.storylines = [{ id: "shared", title: "Escape", beats: [{ id: "cue", sceneId: "shared" }] }]
  project.assets = [
    { id: "shared", mime: "image/png" },
    { id: "bell", mime: "audio/wav" },
  ]
  const prop = {
    ...blankEntry("lamp", "prop", "Lantern"),
    values: { stock: 0, lit: false, tone: "Brass", notes: "Dented\nhandle", version: "b" },
    aliases: "Signal light, Beacon",
    tags: "Costume, Night shift",
    description: "Packed in the baggage car",
    status: "review",
    assetIds: ["shared", "bell"],
    cover: "shared",
    links: kinds.map((kind) => edge(kind)),
  }
  project.world = {
    templates: [template(), { id: "guild", name: "Guild", color: "#4499ee", fields: [] }],
    entries: [prop, blankEntry("shared", "guild", "Union")],
  }
  return project
}

test("legacy projects gain trimmed templates and entries without mutating earlier snapshots", () => {
  const old = makeProject("Transit", "Opening")
  assert.equal(entryProblem(old, blankEntry("x", "prop", "Lamp")), "invalid")
  const temp = template()
  temp.name = "  Prop "
  temp.fields[0].name = " Quantity "
  temp.fields[4].options[0].name = " Original "
  const empty = storeTemplate(old, temp)
  assert.deepEqual(JSON.parse(JSON.stringify(empty.world.templates)), [template()])
  assert.equal(temp.fields[4].options[0].name, " Original ")
  assert.equal(old.world, undefined)
  const project = storeEntry(empty, blankEntry("one", "prop", "  Lantern "))
  assert.deepEqual(project.world.entries, [blankEntry("one", "prop", "Lantern")])
  assert.equal(empty.world.entries.length, 0)
  assert.equal(entryProblem(project, blankEntry("two", "prop", "LaNtErN ")), "worldUnique")
  assert.equal(entryProblem(fixture(), blankEntry("two", "guild", "Lantern")), undefined)
  assert.equal(removeTemplate(project, "prop"), project)
  assert.deepEqual(removeTemplate(removeEntry(project, "one"), "prop").world.templates, [])
})

test("schema validation rejects ambiguous identities and enforces field and option limits", () => {
  const project = fixture()
  const fresh = { ...template(), id: "fresh", name: "Vehicle" }
  const field = fresh.fields[0],
    list = fresh.fields[4]
  const options = Array.from({ length: 64 }, (_, i) => ({ id: "i" + i, name: "Item " + i }))
  const fields = options.map((o) => ({ ...o, kind: "text" }))
  for (const patch of [
    { id: "bad:id" },
    { id: "a".repeat(129) },
    { name: "  " },
    { name: " PRoP " },
    { color: "#123" },
    { fields: [field, { ...field, id: "different", name: " quantity " }] },
    { fields: [field, { ...field, name: "Other" }] },
    { fields: [{ ...field, options }] },
    { fields: [{ ...list, options: options.slice(0, 1) }] },
    { fields: [{ ...list, options: [...options, { id: "extra", name: "Extra" }] }] },
    { fields: [{ ...list, options: [options[0], { id: "else", name: "ITEM 0" }] }] },
    { fields: [{ ...list, options: [options[0], { id: "i0", name: "Else" }] }] },
  ]) {
    assert.equal(templateProblem(project, { ...fresh, ...patch }), "worldSchema")
    assert.equal(storeTemplate(project, { ...fresh, ...patch }), project)
  }
  assert.equal(templateProblem(project, { ...fresh, fields: [{ ...list, options }] }), undefined)
  assert.equal(templateProblem(project, { ...fresh, fields }), undefined)
  assert.equal(templateProblem(project, { ...fresh, fields: [...fields, field] }), "worldLimit")
})

test("at capacity authors can edit existing templates, entries and links", () => {
  const project = fixture()
  const world = project.world
  for (let i = world.templates.length; i < 256; i++)
    world.templates.push({ id: "t" + i, name: "Type " + i, color: "#000000", fields: [] })
  assert.equal(templateProblem(project, { ...template(), name: "Equipment" }), undefined)
  assert.equal(templateProblem(project, { ...template(), id: "new", name: "Extra" }), "worldLimit")
  project.scenes = Array.from({ length: 11 }, (_, i) => scene("s" + i, "Stop " + i))
  const ten = project.scenes.slice(0, 10).map((s) => edge("scene", s.id))
  world.entries = Array.from({ length: 10000 }, (_, i) => ({
    ...blankEntry("e" + i, "prop", "Prop " + i),
    links: ten,
  }))
  const item = world.entries.at(-1)
  assert.equal(entryProblem(project, blankEntry("new", "prop", "One more")), "worldLimit")
  const changed = setWorldLink(project, item, edge("scene", "s0", "Revised"))
  assert.equal(changed.world.entries.at(-1).links[0].label, "Revised")
  assert.equal(entryProblem(project, { ...item, links: [...ten, edge("scene", "s10")] }), "worldLimit")
  assert.equal(setWorldLink(project, item, edge("scene", "s10")), project)
})

test("typed values distinguish zero, false and absent fields and enforce integer bounds", () => {
  const project = fixture()
  const [item] = project.world.entries
  const empty = blankEntry("spare", "prop", "Spare")
  const fields = template().fields
  assert.deepEqual(
    fields.map((f) => worldValue(item, f, t)),
    ["0", "Off", "Brass", "Dented\nhandle", "Replica"],
  )
  assert.deepEqual(
    fields.map((f) => worldValue(empty, f, t)),
    ["", "", "", "", ""],
  )
  assert.equal(worldValue(empty, { id: "constructor", kind: "text" }), "")
  for (const stock of [0, -1_000_000_000, 1_000_000_000])
    assert.equal(entryProblem(project, { ...empty, values: { stock } }), undefined)
  for (const values of [
    { stock: 1_000_000_001 },
    { stock: -1_000_000_001 },
    { stock: 0.1 },
    { stock: NaN },
    { stock: "12" },
    { lit: 0 },
    { lit: "false" },
    { tone: true },
    { notes: 1 },
    { version: "Replica" },
    { missing: "x" },
  ])
    assert.equal(entryProblem(project, { ...empty, values }), "invalid")
})

test("single-line limits count UTF-8 bytes for names, aliases, tags and relationship labels", () => {
  const project = fixture()
  const limit = "🚂".repeat(256)
  const item = {
    ...blankEntry("u".repeat(128), "prop", limit),
    aliases: limit,
    tags: limit.repeat(4),
    links: [edge("scene", "shared", limit)],
  }
  assert.equal(entryProblem(project, item), undefined)
  for (const patch of [
    { id: item.id + "1" },
    { status: "unknown" },
    { templateId: "wrong" },
    { aliases: limit + "a" },
    { tags: item.tags + "a" },
    { aliases: "Track\nTwo" },
    { tags: "a\tb" },
    { links: [edge("scene", "shared", limit + "a")] },
    { links: [edge("scene", "shared", "a\rb")] },
  ])
    assert.equal(entryProblem(project, { ...item, ...patch }), "invalid")
  for (const name of ["", "  ", "Line\nbreak", limit + "a"])
    assert.equal(entryProblem(project, { ...item, name }), "worldUnique")
})

test("used zero, false and option IDs survive renames and block incompatible schema changes", () => {
  const project = fixture()
  const temp = template()
  const list = temp.fields[4]
  for (const change of [
    temp.fields.filter((f) => f.id !== "stock"),
    temp.fields.filter((f) => f.id !== "lit"),
    temp.fields.map((f) => (f.id === "tone" ? { ...f, kind: "paragraph" } : f)),
    [...temp.fields.slice(0, 4), { ...list, options: list.options.filter((o) => o.id !== "b") }],
  ]) {
    const updated = { ...temp, fields: change }
    assert.equal(templateProblem(project, updated), "worldProtected")
    assert.equal(storeTemplate(project, updated), project)
  }
  const renamed = {
    ...temp,
    name: "Wardrobe",
    fields: [
      { ...list, name: "Edition", options: [{ id: "b", name: "Duplicate" }, list.options[0]] },
      ...temp.fields.slice(0, 4),
    ],
  }
  const after = storeTemplate(project, renamed)
  const [item] = after.world.entries
  assert.deepEqual(item.values, project.world.entries[0].values)
  assert.equal(worldValue(item, renamed.fields[0]), "Duplicate")
  for (const keyword of [
    "wardrobe",
    "edition",
    "DuPLicate",
    "Beacon",
    "night SHIFT",
    "baggage",
    "brass",
    "assigned",
    "off",
  ])
    assert.ok(matchesEntry(item, renamed, keyword, false, t), keyword)
  for (const word of ["Replica", "Variant", "Prop"]) assert.equal(matchesEntry(item, renamed, word), false)
  assert.equal(matchesEntry(item, renamed, "duplicate", true), false)
  assert.equal(matchesEntry(item, renamed, "Duplicate", true), true)
  assert.deepEqual(ids(search(after, "Duplicate")), ["shared"])
  assert.deepEqual(search(after, "Replica"), [])
  const cleared = storeEntry(after, { ...item, values: {} })
  assert.equal(templateProblem(cleared, { ...renamed, fields: [] }), undefined)
})

test("references use a typed identity and reciprocal relationships keep their own origin", () => {
  const project = fixture()
  const before = structuredClone(project)
  const [prop, guild] = project.world.entries
  const names = worldTargets(project)
  assert.deepEqual(
    kinds.map((kind) => names.get(kind + ":shared").name),
    ["Union", "Kim", "Platform", "Escape", "Station", "Late"],
  )
  assert.equal(names.get("scene:shared").detail, "02 · Departure")
  assert.equal(names.get("entry:shared").detail, "Guild")
  assert.equal(names.get("character:shared").detail, "Conductor")
  for (const links of [
    [edge("entry", "lamp")],
    [edge("location", "missing")],
    [edge("scene"), edge("scene", "shared", "Again")],
  ]) {
    assert.equal(entryProblem(project, { ...prop, links }), "invalid")
    assert.equal(storeEntry(project, { ...prop, links }), project)
  }
  const reverse = setWorldLink(project, guild, edge("entry", "lamp", "Owns"))
  const renamed = storeEntry(reverse, { ...prop, name: "Signal" })
  const edited = setWorldLink(renamed, renamed.world.entries[0], edge("entry", "shared", "Issued by"))
  const refs = worldBacklinks(edited.world.entries)
  assert.equal(refs.get("entry:shared").length, 1)
  assert.equal(refs.get("entry:shared")[0].source.name, "Signal")
  assert.equal(refs.get("entry:shared")[0].edge.label, "Issued by")
  assert.equal(refs.get("entry:lamp")[0].edge.label, "Owns")
  const unlinked = setWorldLink(edited, edited.world.entries[0], edge("entry"), true)
  assert.equal(worldBacklinks(unlinked.world.entries).has("entry:shared"), false)
  assert.equal(worldBacklinks(unlinked.world.entries).get("entry:lamp")[0].source.id, "shared")
  assert.deepEqual(project, before)
})

test("deletion removes only matching references and preserves guards for required targets", () => {
  const project = fixture()
  project.scenes[0].storylineIds = ["shared"]
  project.startSceneId = "shared"
  const original = structuredClone(project)
  for (const [kind, remove] of [
    ["scene", removeScene],
    ["entry", removeEntry],
    ["storyline", removeStoryline],
    ["variable", removeVariable],
    ["character", (p, id) => withoutTarget(p, "character", id)],
    ["location", (p, id) => withoutTarget(p, "location", id)],
  ]) {
    const changed = remove(project, "shared")
    assert.deepEqual(
      changed.world.entries[0].links.map((l) => l.kind),
      kinds.filter((k) => k !== kind),
    )
    assert.equal(changed.world.entries[0].cover, "shared")
    if (kind === "scene") {
      assert.deepEqual(ids(changed.scenes), ["other"])
      assert.equal(changed.storylines[0].beats[0].sceneId, undefined)
      assert.equal(changed.startSceneId, undefined)
    }
    if (kind === "entry") assert.deepEqual(ids(changed.world.entries), ["lamp"])
    if (kind === "storyline") {
      assert.deepEqual(changed.storylines, [])
      assert.deepEqual(changed.scenes[0].storylineIds, [])
    }
    if (kind === "variable") assert.deepEqual(changed.variables, [])
  }
  assert.deepEqual(project, original)
  const last = { ...project, scenes: [project.scenes[1]] }
  assert.equal(removeScene(last, "shared"), last)
  project.scenes[0].choices = [
    {
      ...makeChoice("shared", "Jump"),
      logic: { mode: "all", tests: [{ variable: "shared", op: "eq", value: 0 }], effects: [] },
    },
  ]
  assert.equal(removeVariable(project, "shared"), project)
  assert.equal(withoutTarget(project, "variable", "absent"), project)
})

test("covers require attached images and removing shared media clears all affected covers", () => {
  const project = fixture()
  const [prop, guild] = project.world.entries
  for (const patch of [
    { assetIds: ["bell"] },
    { assetIds: ["shared", "shared"] },
    { cover: "bell" },
    { assetIds: ["shared", "unknown"] },
  ])
    assert.equal(entryProblem(project, { ...prop, ...patch }), "invalid")
  const both = storeEntry(project, { ...guild, assetIds: ["shared"], cover: "shared" })
  const cleaned = withoutWorldAsset(both, "shared")
  assert.deepEqual(
    cleaned.world.entries.map((e) => e.assetIds),
    [["bell"], []],
  )
  assert.ok(cleaned.world.entries.every((e) => e.cover === undefined))
  assert.ok(both.world.entries.every((e) => e.cover === "shared"))
  assert.deepEqual(cleaned.world.entries[0].links, prop.links)
  assert.equal(withoutWorldAsset(both, "bell").world.entries[0].cover, "shared")
})

test("scene search includes confirmed assignments in outline order and uses localized switch labels", () => {
  const project = fixture()
  for (const term of ["BEACON", "Quantity", "REPLICA", "Off", "baggage car", "night shift", "assigned"])
    assert.deepEqual(ids(search(project, term, t)), ["shared"], term)
  assert.deepEqual(ids(search(project, "false")), ["shared"])
  assert.deepEqual(search(project, "Union"), [])
  const [item] = project.world.entries
  const also = setWorldLink(project, item, edge("scene", "other", "Present"))
  assert.deepEqual(ids(search(also, "Lantern")), ["other", "shared"])
  assert.deepEqual(ids(search(also, "  ")), ["other", "shared"])
  const detached = withoutTarget(project, "scene", "shared")
  assert.deepEqual(search(detached, "Beacon"), [])
  assert.deepEqual(ids(search(detached, "Platform")), ["shared"])
})

test("mentions preserve the first excerpt per scene, escape literals and exclude assigned scenes", () => {
  const entry = {
    ...blankEntry("light", "prop", "Bay"),
    aliases: "Pier 2, A+B; [red].*, Bay",
    links: [edge("scene", "linked"), edge("character", "title")],
  }
  const lines = [
    scene("title", "To the BAY!"),
    { ...scene("heading", "Rain"), heading: "EXT. PIER 2 – NIGHT" },
    { ...scene("summary", "Fire"), synopsis: "A+B" },
    {
      ...scene("line", "Shore"),
      blocks: [
        { ...makeBlock("action", "—".repeat(75) + "[red].*" + ".".repeat(122)), id: "first" },
        { ...makeBlock("action", "Bay"), id: "second" },
      ],
    },
    { ...scene("choice", "Signal"), choices: [makeChoice("title", "Go to Bay")] },
    scene("linked", "Bay"),
    scene("embedded", "Bayonet, eBay, Bay3, Bay\u0301, Pier 20, AAB and red"),
    { ...scene("private", "Quay"), notes: "Bay" },
  ]
  const before = structuredClone(entry)
  const hits = mentions(lines, entry)
  assert.deepEqual(
    hits.map((h) => h.scene.id),
    ["title", "heading", "summary", "line", "choice"],
  )
  assert.equal(hits[3].block, "first")
  assert.ok(hits[3].text.startsWith("…") && hits[3].text.endsWith("…") && hits[3].text.includes("[red].*"))
  assert.equal(hits[4].block, undefined)
  assert.equal(hits[4].choice, lines[4].choices[0].id)
  assert.deepEqual(hits.map((hit) => hit.position), [0, 1, 2, 3, 4])
  assert.deepEqual(entry, before)
})

test("CJK aliases match in uninterrupted text including a long vowel mark and Korean particles", () => {
  const item = { ...blankEntry("a", "prop", "海岸"), aliases: "メリー、항구，しお" }
  const lines = ["白い海岸を歩く", "メリーに会う", "항구에서", "このしおの香り"].map((text, i) =>
    scene("s" + i, text),
  )
  assert.deepEqual(
    mentions(lines, item).map((h) => h.scene.id),
    ids(lines),
  )
})

test("a long alias list keeps matches across multiple pattern chunks", () => {
  const aliases = Array.from({ length: 205 }, (_, i) => "K" + i).join(",")
  const item = { ...blankEntry("a", "prop", "Key"), aliases }
  assert.equal(entryProblem(fixture(), item), undefined)
  const scenes = [scene("first", "Use K0."), scene("last", "Take K204."), scene("partial", "K2049")]
  const context = ".".repeat(37) + "K204" + "-".repeat(73)
  const both = scene("both", "🪸" + context + "🪸 and K0.")
  assert.equal(mentions([both], item)[0].text, "…" + context + "…")
  assert.deepEqual(
    mentions(scenes, item).map((hit) => hit.scene.id),
    ["first", "last"],
  )
})

function grid(project, { type = "", filter = "all", query = "", sort = byName } = {}) {
  const { entries, templates } = project.world
  return worldRows(
    entries,
    new Map(templates.map((temp) => [temp.id, temp])),
    worldBacklinks(entries),
    type,
    filter,
    query,
    sort,
    t,
  )
}
const rowIds = (rows) => rows.map((r) => r.entry.id)
test("grid counts both directions, filters disconnected records and displays translated values", () => {
  const project = fixture()
  project.world.entries.push(blankEntry("new", "prop", "Spare"))
  const rows = grid(project)
  assert.deepEqual(
    rows.map((row) => [row.entry.id, row.links]),
    [
      ["lamp", 6],
      ["new", 0],
      ["shared", 1],
    ],
  )
  assert.deepEqual(rowIds(grid(project, { filter: "worldUnlinked" })), ["new"])
  assert.deepEqual(rowIds(grid(project, { type: "prop", filter: "review", query: "off" })), ["lamp"])
  assert.deepEqual(rowIds(grid(project, { type: "guild", filter: "review" })), [])
  assert.deepEqual(rowIds(grid(project, { filter: "draft", query: "guild" })), ["shared"])
  assert.deepEqual(rowIds(grid(project, { sort: { column: "worldLinks", direction: "descending" } })), [
    "lamp",
    "shared",
    "new",
  ])
  const [row] = rows
  assert.deepEqual(
    ["name", "type", "status", "tags", "assets", "worldLinks"].map((k) => cell(row, k, t)),
    ["Lantern", "Prop", "In review", "Costume, Night shift", "2", "6"],
  )
  assert.deepEqual(
    row.template.fields.slice(0, 2).map((f) => cell(row, "field:" + f.id, t, f)),
    ["0", "Off"],
  )
})

test("numeric grid sorting keeps missing values last in both directions and ties follow natural names", () => {
  const project = fixture()
  project.world.entries = [
    ["none", "Bare"],
    ["ten", "Tin", 10],
    ["negative", "Glass", -11],
    ["zero", "Wick", 0],
    ["two", "Spare 10", 2],
    ["another", "Spare 2", 2],
  ].map(([id, name, stock]) => ({
    ...blankEntry(id, "prop", name),
    values: stock === undefined ? {} : { stock },
  }))
  const sorted = (direction) =>
    rowIds(grid(project, { type: "prop", sort: { column: "field:stock", direction } }))
  const before = structuredClone(project.world.entries)
  assert.deepEqual(sorted("ascending"), ["negative", "zero", "another", "two", "ten", "none"])
  assert.deepEqual(sorted("descending"), ["ten", "another", "two", "zero", "negative", "none"])
  assert.deepEqual(project.world.entries, before)
})

test("batch changes preserve unmarked entries, ignore duplicate tags and reuse unchanged projects", () => {
  const p = fixture()
  const [first, second] = p.world.entries
  const ids = new Set([first.id])
  first.tags = " CostumE、Night shift，  Blue "
  assert.equal(updateWorldRows(p, ids, { action: "add", tag: "costume" }), p)
  assert.equal(updateWorldRows(p, ids, { action: "remove", tag: "missing" }), p)
  assert.equal(updateWorldRows(p, ids, { action: "status", status: first.status }), p)
  const removed = updateWorldRows(p, ids, { action: "remove", tag: " nIght SHIFT " })
  assert.equal(removed.world.entries[0].tags, "CostumE, Blue")
  assert.equal(removed.world.entries[1], second)
  const next = updateWorldRows(removed, ids, { action: "add", tag: " Rain " })
  assert.equal(next.world.entries[0].tags, "CostumE, Blue, Rain")
  assert.equal(next.world.entries[1], second)
  assert.equal(first.tags, " CostumE、Night shift，  Blue ")
})
test("one invalid tag or a UTF-8 overflow prevents the entire batch", () => {
  const p = fixture()
  p.world.entries[1].tags = "星".repeat(1364)
  const before = structuredClone(p)
  const ids = new Set(p.world.entries.map((e) => e.id))
  for (const tag of ["", "  ", "sep、arator", "one,two", "a\nb", "one，two"]) {
    assert.throws(() => updateWorldRows(p, ids, { action: "add", tag }), { code: "worldOneTag" })
  }
  assert.throws(() => updateWorldRows(p, ids, { action: "add", tag: "空" }), { code: "worldLimit" })
  assert.deepEqual(p, before)
  const exact = updateWorldRows(p, ids, { action: "add", tag: "AB" })
  assert.equal(Buffer.byteLength(exact.world.entries[1].tags), 4096)
})

test("paged suggestions advance across empty batches and reject mixed revisions, scenes and anchors", async () => {
  const p = { ...makeProject("Coast", "Night"), revision: 3, paged: true, scenes: [] }
  p.worldCatalog = [
    { kind: "character", target: "s0", name: "Ann" },
    ...Array.from({ length: 5 }, (_, i) => ({ kind: "scene", target: "s" + i, name: "Sea " + i })),
  ]
  const hit = (n) => ({
    scene: { id: "s" + n, title: "Sea " + n },
    position: n,
    text: "Jetty",
    block: "line" + n,
  })
  const read = (offset) => ({
    id: p.id,
    revision: 3,
    total: 5,
    offset,
    scanned: Math.min(2, 5 - offset),
    rows: offset === 2 ? [] : [hit(offset)],
  })
  const counts = []
  const rows = await collectMentions(p, read, (n, total) => counts.push([n, total]))
  assert.deepEqual(counts, [[2, 5], [4, 5], [5, 5]])
  assert.deepEqual(rows, [hit(0), hit(4)])
  for (const patch of [
    { id: "other" },
    { revision: 4 },
    { total: 6 },
    { scanned: 0 },
    { scanned: 1.5 },
    { offset: 1 },
    { rows: [hit(1)] },
    { rows: [hit(3), hit(2)] },
    { rows: [hit(3), hit(3)] },
    { rows: [{ ...hit(2), choice: "c" }] },
    { rows: [{ ...hit(3), position: 2 }] },
    { rows: [{ ...hit(2), scene: { id: "s2", title: "Wrong" } }] },
  ])
    await assert.rejects(collectMentions(p, (n) => n === 2 ? { ...read(n), ...patch } : read(n), () => {}))
})
