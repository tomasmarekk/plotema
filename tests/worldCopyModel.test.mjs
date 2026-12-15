import assert from "node:assert/strict"
import test from "node:test"
import {
  book,
  empty,
  entry,
  fieldRows,
  place,
  plan,
  reconcile,
  related,
  remap,
  required,
  sameFile,
  setCover,
  sourceChanged,
  template,
  toggle,
  totals,
} from "../src/worldCopyModel.ts"
import { historyKey, recent, record, remember, restore } from "../src/worldCopyHistory.ts"

function item(id, templateId, name) {
  return {
    id,
    templateId,
    name,
    description: "",
    aliases: "",
    tags: "",
    status: "draft",
    values: {},
    links: [],
    assetIds: [],
  }
}

function library() {
  const vessel = {
    id: "vessel",
    name: "Vessel",
    color: "#509980",
    fields: [
      { id: "count", name: "Passengers", kind: "number" },
      { id: "active", name: "In service", kind: "switch" },
      { id: "log", name: "Log", kind: "paragraph" },
      {
        id: "class",
        name: "Deck",
        kind: "list",
        options: [
          { id: "lounge", name: "Café" },
          { id: "open", name: "Promenade" },
        ],
      },
      { id: "route", name: "Route", kind: "text" },
    ],
  }
  const craft = {
    id: "craft",
    name: "Ferry",
    color: "#605399",
    fields: [
      {
        id: "deck",
        name: "Deck",
        kind: "list",
        options: [
          { id: "lounge", name: "Cabin" },
          { id: "coffee", name: "CAFE\u0301" },
        ],
      },
      { id: "seats", name: "PASSENGERS", kind: "number" },
      { id: "ready", name: "In service", kind: "switch" },
      { id: "journal", name: "Log", kind: "text" },
      { id: "distance", name: "Route", kind: "number" },
    ],
  }
  const ferry = {
    ...item("night", "vessel", "Night ferry"),
    description: "Last sailing before dawn.",
    aliases: "The ghost",
    tags: "  ",
    values: { count: 0, active: false, log: "Runs on foggy nights.", class: "lounge", route: "Marsh line" },
    assetIds: ["photo", "bell"],
    cover: "photo",
    links: [
      { kind: "entry", target: "dock", label: "Owned by" },
      { kind: "location", target: "dock", label: "Moored at" },
      { kind: "scene", target: "dock", label: "Discovered in" },
    ],
  }
  const pier = { id: "dock", name: "Pier nine", description: "A derelict jetty.", mapId: "map" }
  const photo = {
    id: "photo",
    name: "Ferry.png",
    hash: "b".repeat(64),
    bytes: 2090,
    mime: "image/png",
    description: "Profile",
  }
  const source = {
    id: "bible",
    title: "The estuary",
    revision: 9,
    targets: [],
    world: {
      templates: [vessel, { id: "company", name: "Company", color: "#005971", fields: [] }],
      entries: [ferry, item("day", "vessel", "Day ferry"), item("dock", "company", "River co-op")],
    },
    locations: [pier],
    assets: [
      photo,
      { ...photo, id: "map", name: "Survey.png" },
      { ...photo, id: "bell", name: "Bell.wav", hash: "c".repeat(64), bytes: 5000, mime: "audio/wav" },
    ],
  }
  const current = {
    ...item("local", "craft", "Café"),
    description: "Local continuity.",
    values: { seats: 0, ready: false, deck: "coffee" },
  }
  const dest = {
    revision: 12,
    world: { templates: [craft], entries: [current] },
    locations: [{ id: "local", name: "Quay", description: "" }],
  }
  const books = { source: book(source), local: book(dest) }
  return { source, dest, books, vessel, craft, ferry, current, pier }
}

test("new entries include typed zero and false, but never opt into files, links or maps", () => {
  const { books, vessel, ferry, pier } = library()
  const p = entry(ferry, template(vessel), books)
  assert.deepEqual(p.fields, ["count", "active", "log", "class", "route"])
  assert.deepEqual(p.properties, ["description", "aliases"])
  assert.deepEqual(p.assetIds, [])
  assert.deepEqual(p.links, [])
  assert.deepEqual(place(pier), {
    id: "dock",
    targetId: "",
    name: pier.name,
    description: true,
    map: false,
    assetIds: [],
  })
  assert.equal(place(pier, "local").description, false)
})

test("existing records preserve the local version, including explicit zero and false, when filling gaps", () => {
  const { books, vessel, craft, ferry, current } = library()
  const m = template(vessel, craft)
  const p = entry(ferry, m, books, current.id)
  assert.deepEqual(p.fields, [])
  assert.deepEqual(p.properties, [])
  const fill = entry(ferry, m, books, current.id, true)
  assert.deepEqual(fill.fields, ["log"])
  assert.deepEqual(fill.properties, ["aliases"])
  const rows = fieldRows(books, ferry, m, current, (k) => (k === "offValue" ? "Off" : "On"))
  assert.deepEqual(
    rows.map((x) => [x.id, x.destination, x.same]),
    [
      ["count", "PASSENGERS", true],
      ["active", "In service", true],
      ["log", "Log", false],
      ["class", "Deck", true],
      ["route", undefined, false],
    ],
  )
  assert.equal(rows[1].from, "Off")
  assert.equal(rows[4].problem, "wlibSkip")
  assert.deepEqual(entry(ferry, m, books, current.id, true).links, [])
  current.values = {}
  assert.deepEqual(entry(ferry, m, books, current.id, true).fields, ["count", "active", "log", "class"])
})

test("automatic field matches are unambiguous in both directions after Unicode normalization", () => {
  const { vessel, craft } = library()
  vessel.fields = [
    { id: "cafe", name: "Café", kind: "text" },
    { id: "annex", name: "Cafe\u0301", kind: "paragraph" },
  ]
  craft.fields = [{ id: "catering", name: "CAFÉ", kind: "text" }]
  assert.deepEqual(template(vessel, craft).fields, [])
  assert.deepEqual(template(craft, vessel).fields, [])
  vessel.fields[1].kind = "number"
  assert.deepEqual(template(vessel, craft).fields, [{ id: "cafe", targetId: "catering" }])
})

test("list matches require a unique normalized label at both ends, independent of option IDs and order", () => {
  const { books, vessel, craft, ferry, current } = library()
  const m = template(vessel, craft)
  const row = () => fieldRows(books, ferry, m, current).find((x) => x.id === "class")
  const incoming = vessel.fields[3].options
  const local = craft.fields[0].options
  assert.equal(row().same, true)
  local[1].name = "Upper"
  assert.equal(row().problem, "wlibOption")
  local[1].name = "Café"
  local.push({ id: "other", name: "Cafe\u0301" })
  assert.equal(row().problem, "wlibOption")
  local.pop()
  incoming.push({ id: "annex", name: "Cafe\u0301" })
  assert.equal(row().problem, "wlibOption")
  assert.ok(entry(ferry, template(vessel), books).fields.includes("class"))
})

test("implicit templates last until the final dependent entry is removed, unless pinned", () => {
  const { books, source } = library()
  const p = toggle(books, empty(), "entries", ["night", "day"], true)
  assert.equal(p.templates.length, 1)
  assert.deepEqual(p.manual, [])
  assert.equal(required(books.source, p, "vessel"), true)
  const one = toggle(books, p, "entries", ["night"], false)
  assert.deepEqual(one.templates, p.templates)
  assert.deepEqual(toggle(books, one, "entries", ["day"], false), empty())
  const pinned = toggle(books, one, "templates", ["vessel"], true)
  const schema = toggle(books, pinned, "entries", ["day"], false)
  assert.deepEqual(schema.templates, p.templates)
  assert.deepEqual(toggle(books, schema, "templates", ["vessel"], false), empty())
  const payload = plan(source, pinned)
  assert.equal(payload.sourceId, "bible")
  assert.equal(payload.sourceRevision, 9)
  assert.equal("manual" in payload, false)
  assert.deepEqual(
    payload.entries.map((x) => x.id),
    ["day"],
  )
})

test("changing a new template name keeps field choices, changing field destinations invalidates just those selections", () => {
  const { books, vessel, craft } = library()
  const p = toggle(books, empty(), "entries", ["night"], true)
  p.entries[0].fields = ["count", "active"]
  const renamed = remap(books, p, { ...p.templates[0], name: "River vessel" })
  assert.deepEqual(renamed.entries[0].fields, ["count", "active"])
  const m = template(vessel, craft)
  const next = remap(books, renamed, m)
  assert.deepEqual(next.entries[0].fields, ["count", "active", "log", "class"])
  const changed = remap(books, next, {
    ...m,
    fields: m.fields.map((f) => (f.id === "count" ? { ...f, targetId: "distance" } : f)),
  })
  assert.deepEqual(changed.entries[0].fields, ["active", "log", "class"])
})

test("checked links expire when their endpoint changes and identical IDs in other namespaces stay linked", () => {
  const { books } = library()
  let p = toggle(books, empty(), "entries", ["night"], true)
  p.entries[0].links = [
    { index: 0, targetId: "owner" },
    { index: 1, targetId: "wharf" },
    { index: 2, targetId: "arrival" },
  ]
  const links = (x) => x.entries[0].links.map((y) => y.index)
  const withCompany = toggle(books, p, "entries", ["dock"], true)
  assert.deepEqual(links(withCompany), [1, 2])
  assert.deepEqual(links(p), [0, 1, 2])
  p = toggle(books, withCompany, "locations", ["dock"], true)
  assert.deepEqual(links(p), [2])
  assert.equal(related(p, "entry", "dock"), p.entries[1])
  assert.equal(related(p, "location", "dock"), p.locations[0])
  assert.equal(related(p, "scene", "dock"), undefined)
  p.entries[0].links = [
    { index: 0, targetId: "" },
    { index: 1, targetId: "" },
    { index: 2, targetId: "arrival" },
  ]
  const moved = reconcile(books.source, p, {
    ...p,
    locations: [{ ...p.locations[0], targetId: "local", name: "" }],
  })
  assert.deepEqual(links(moved), [0, 2])
  assert.deepEqual(links(toggle(books, moved, "entries", ["dock"], false)), [2])
})

test("changing a template match clears incompatible entry assignments, media and incoming links", () => {
  const { books, vessel, craft, ferry } = library()
  const p = toggle(books, empty(), "entries", ["night", "dock"], true)
  const mapped = remap(books, p, template(vessel, craft))
  mapped.entries[0] = {
    ...entry(ferry, mapped.templates[0], books, "local"),
    assetIds: ["bell"],
    links: [{ index: 0, targetId: "" }],
  }
  books.source.entries.get("dock").links.push({ kind: "entry", target: "night", label: "Owns" })
  mapped.entries[1].links = [{ index: 0, targetId: "" }]
  const reset = remap(books, mapped, template(vessel))
  assert.deepEqual(reset.entries[0], entry(ferry, template(vessel), books))
  assert.deepEqual(reset.entries[1].links, [])
})

test("file totals count identical bytes once across cover, map and attachments even with distinct metadata", () => {
  const { books } = library()
  const p = toggle(books, toggle(books, empty(), "entries", ["night"], true), "locations", ["dock"], true)
  assert.equal(totals(books, p).bytes, 0)
  p.entries[0].assetIds = ["photo", "bell"]
  p.entries[0] = setCover(p.entries[0], "photo", true)
  assert.deepEqual(p.entries[0].assetIds, ["bell"])
  assert.equal(totals(books, p).bytes, 7090)
  p.locations[0].map = true
  assert.equal(totals(books, p).bytes, 7090)
  const photo = books.source.assets.get("photo")
  assert.equal(sameFile(photo, { ...photo, id: "new" }), true)
  assert.equal(sameFile(photo, books.source.assets.get("map")), false)
  p.entries[0] = setCover(p.entries[0], "photo", false)
  assert.deepEqual(p.entries[0].assetIds, ["bell"])
  p.locations[0].map = false
  assert.equal(totals(books, p).bytes, 5000)
})

test("entry names are unique in the destination template, locations and templates have their own namespaces", () => {
  const { books, vessel, craft } = library()
  let p = toggle(books, empty(), "entries", ["night", "day", "dock"], true)
  p = toggle(books, p, "locations", ["dock"], true)
  p.entries[0].name = "  CAFE\u0301  "
  p.entries[2].name = "Café"
  assert.equal(totals(books, p).invalid.size, 0)
  p.entries[1].name = "Café"
  p.locations[0].name = "qUAy"
  p.templates[0].name = "ferry"
  assert.deepEqual(totals(books, p).invalid, new Set(["templates:vessel", "entries:day", "locations:dock"]))
  const mapped = remap(books, p, template(vessel, craft))
  mapped.entries[0].name = "Cafe\u0301"
  assert.deepEqual(totals(books, mapped).invalid, new Set(["entries:night", "locations:dock"]))
  mapped.locations[0].targetId = "local"
  mapped.entries[0].targetId = "local"
  assert.equal(totals(books, mapped).invalid.size, 0)
  mapped.entries[1].targetId = "local"
  assert.deepEqual(totals(books, mapped).invalid, new Set(["entries:day"]))
})

test("copy names allow 1024 UTF-8 bytes and reject controls, blank or overflowing titles", () => {
  const { books } = library()
  const p = toggle(books, empty(), "locations", ["dock"], true)
  for (const name of ["", "  ", "The\nPier", "桟".repeat(342)]) {
    p.locations[0].name = name
    assert.deepEqual(totals(books, p).invalid, new Set(["locations:dock"]))
  }
  p.locations[0].name = "桟".repeat(341) + "X"
  assert.equal(totals(books, p).invalid.size, 0)
})

test("transfer limits are inclusive and independent for templates, entries, locations and links", () => {
  const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i))
  const templates = rows(257, (i) => ({ id: "t" + i, name: "Class " + i, color: "#005971", fields: [] }))
  const locations = rows(501, (i) => ({ id: "l" + i, name: "Station " + i, description: "" }))
  const entries = rows(501, (i) => ({
    ...item("e" + i, "t0", "Service " + i),
    links: rows(11, (j) => ({ kind: "location", target: "l" + j, label: "Stops at" })),
  }))
  const books = { source: book({ world: { templates, entries }, locations }), local: book({}) }
  const keys = (items) => items.slice(0, -1).map((x) => x.id)
  let p = toggle(books, empty(), "templates", keys(templates), true)
  p = toggle(books, p, "entries", keys(entries), true)
  p = toggle(books, p, "locations", keys(locations), true)
  for (const e of p.entries) e.links = rows(10, (index) => ({ index, targetId: "" }))
  assert.deepEqual(totals(books, p), {
    invalid: new Set(),
    changed: true,
    bytes: 0,
    links: 5000,
    over: false,
  })
  for (const [section, id] of [
    ["templates", "t256"],
    ["entries", "e500"],
    ["locations", "l500"],
  ]) {
    const next = toggle(books, p, section, [id], true)
    assert.equal(totals(books, next).over, true, section)
  }
  p.entries.at(-1).links.push({ index: 10, targetId: "" })
  assert.equal(totals(books, p).over, true)
})

function transfer() {
  const { source, dest, books, vessel, craft } = library()
  let picks = toggle(books, empty(), "entries", ["night", "dock"], true)
  picks = toggle(books, picks, "locations", ["dock"], true)
  const company = books.source.templates.get("company")
  company.fields = [
    { id: "owner", name: "Owner", kind: "text" },
    { id: "shares", name: "Shares", kind: "number" },
  ]
  picks = remap(books, picks, template(vessel, craft))
  picks.entries[0] = {
    ...picks.entries[0],
    targetId: "local",
    name: "",
    assetIds: ["bell"],
    links: [{ index: 0, targetId: "" }],
  }
  picks.locations[0].map = true
  dest.world.templates.unshift({
    ...company,
    id: "firm",
    fields: company.fields.map((f) => ({ ...f, id: "new-" + f.id })),
  })
  dest.world.entries.unshift(item("operator", "firm", "River co-op"))
  dest.locations.push({ id: "quay", name: "Pier nine", description: "A derelict jetty." })
  const history = record(source, plan(source, picks), {
    project: dest,
    templateIds: ["craft", "firm"],
    entryIds: ["local", "operator"],
    locationIds: ["quay"],
  })
  return { source, dest, books: { source: book(source), local: book(dest) }, history }
}

test("a receipt stores stable matches from the transfer order without names, contents or prior overwrite selections", () => {
  const { books, history } = transfer()
  assert.deepEqual(history, {
    sourceId: "bible",
    sourceRevision: 9,
    revision: 12,
    templates: [
      {
        id: "vessel",
        targetId: "craft",
        fields: [
          { id: "count", targetId: "seats" },
          { id: "active", targetId: "ready" },
          { id: "log", targetId: "journal" },
          { id: "class", targetId: "deck" },
        ],
      },
      {
        id: "company",
        targetId: "firm",
        fields: [
          { id: "owner", targetId: "new-owner" },
          { id: "shares", targetId: "new-shares" },
        ],
      },
    ],
    entries: [
      { id: "night", targetId: "local" },
      { id: "dock", targetId: "operator" },
    ],
    locations: [{ id: "dock", targetId: "quay" }],
  })
  books.local.templates.get("firm").fields.reverse()
  books.local.entries.get("operator").name = "Harbor Trust"
  const { picks, skipped } = restore(books, history)
  assert.equal(skipped, 0)
  assert.deepEqual(picks.manual, ["vessel", "company"])
  assert.deepEqual(picks.templates[1].fields, history.templates[1].fields)
  assert.deepEqual(
    picks.entries.map((x) => x.targetId),
    ["local", "operator"],
  )
  assert.equal(picks.locations[0].targetId, "quay")
  assert.deepEqual(totals(books, picks), {
    changed: false,
    invalid: new Set(),
    links: 0,
    over: false,
    bytes: 0,
  })
})

test("restoring skips deleted and retyped fields, moved entries and missing places without guessing by name", () => {
  const { books, history } = transfer()
  const fields = books.local.templates.get("craft").fields
  fields.find((f) => f.id === "seats").kind = "text"
  fields.find((f) => f.id === "ready").id = "different"
  books.local.entries.get("operator").templateId = "craft"
  books.source.locations.delete("dock")
  const { picks, skipped } = restore(books, history)
  assert.equal(skipped, 4)
  assert.deepEqual(
    picks.templates[0].fields.map((f) => f.id),
    ["log", "class"],
  )
  assert.deepEqual(
    picks.entries.map((e) => e.id),
    ["night"],
  )
  assert.deepEqual(picks.locations, [])
  books.local.templates.delete("craft")
  assert.deepEqual(restore(books, history).picks.entries, [])
})

test("comparing authorized source versions includes field labels and linked file metadata", () => {
  const { books, source, vessel, craft, ferry, current } = library()
  const previous = book(structuredClone(source))
  const changed = (section, id) => sourceChanged(books.source, previous, section, id)
  assert.equal(changed("entries", "night"), false)
  assert.equal(changed("locations", "dock"), false)
  vessel.fields[3].options[0].name = "Bar"
  assert.equal(changed("templates", "vessel"), true)
  assert.equal(changed("entries", "day"), true)
  const row = fieldRows({ ...books, previous }, ferry, template(vessel, craft), current).find(
    (x) => x.id === "class",
  )
  assert.equal(row.before, "Café")
  assert.equal(row.from, "Bar")
  assert.equal(row.problem, "wlibOption")
  vessel.fields[3].options[0].name = "Café"
  assert.equal(changed("entries", "night"), false)
  books.source.assets.get("photo").description = "Updated details"
  assert.equal(changed("entries", "night"), true)
  assert.equal(changed("entries", "day"), false)
  books.source.assets.get("map").hash = "a".repeat(64)
  assert.equal(changed("locations", "dock"), true)
  previous.entries.delete("day")
  assert.equal(changed("entries", "day"), true)
})

test("recent transfers are scoped to account and destination, bounded, and tolerate invalid or unavailable storage", (t) => {
  const storage = new Map()
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  })
  t.after(() =>
    saved
      ? Object.defineProperty(globalThis, "localStorage", saved)
      : Reflect.deleteProperty(globalThis, "localStorage"),
  )
  const key = historyKey("studio.a", "ep")
  assert.notEqual(key, historyKey("studio", "a.ep"))
  assert.notEqual(historyKey(undefined, "ep"), historyKey("null", "ep"))
  const { history } = transfer()
  const list = Array.from({ length: 11 }, (_, i) => ({ ...history, sourceId: "edition" + i }))
  assert.equal(remember(key, list), true)
  assert.deepEqual(recent(key), list.slice(0, 10))
  assert.deepEqual(recent(historyKey("studio.a", "other")), [])
  assert.equal(remember(key, []), true)
  assert.equal(storage.has(key), false)
  storage.set(
    key,
    JSON.stringify([
      { ...history, sourceRevision: 0 },
      { ...history, entries: [...history.entries, { id: "unrelated", targetId: "local" }] },
      {
        ...history,
        templates: [{ id: "vessel", targetId: "craft", fields: [{ id: "bad id", targetId: "seats" }] }],
      },
      history,
    ]),
  )
  assert.deepEqual(recent(key), [history])
  storage.set(key, "{")
  assert.deepEqual(recent(key), [])
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("Disabled")
    },
  })
  assert.equal(remember(key, list), false)
  assert.deepEqual(recent(key), [])
})
