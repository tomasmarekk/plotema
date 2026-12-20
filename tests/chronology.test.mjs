import test from "node:test"
import { chronologyPatch, eventRequest, savedChronology } from "../src/scriptChronologyModel.ts"
import { readWorld } from "../src/scriptAtlasModel.ts"
import {
  applyEvents,
  count,
  impact,
  linkIds,
  requests,
  reviewRows,
  selectMember,
  selectRows,
} from "../src/eventReview.ts"
import assert from "node:assert/strict"
import { makeProject, makeBlock, makeScene, removeScene, search } from "../src/model.ts"
import { withoutTarget } from "../src/worldModel.ts"
import { removeStoryline } from "../src/storylineBoard.ts"
import { projectChanges } from "../src/projectChanges.ts"
import { mergeContext } from "../src/mergeContext.ts"
import {
  applyMoves,
  chronologyIndex,
  clearLens,
  deleteEvent,
  draftEvent,
  eventSources,
  formatStoryTime,
  storyMinute,
  storyDate,
  successorIds,
  suggestedDelay,
  visibleEvents,
  withinEventLimits,
  eventLimit,
} from "../src/chronologyModel.ts"

const item = (id, start) => ({ ...draftEvent(start), id, title: "Event " + id })
function story() {
  const p = makeProject("Winter", "Crossing")
  p.characters = [{ id: "pilot", name: "Robin", description: "", color: "#123abc" }]
  p.locations = [{ id: "sea", name: "The sound", description: "" }]
  p.scenes.push(makeScene("Memory"))
  const scene = p.scenes[0]
  scene.locationId = "sea"
  scene.castIds = ["pilot"]
  scene.blocks = [{ ...makeBlock("dialogue", "Ready", "pilot"), meta: { listener: "mate" } }]
  p.storylines = [
    { id: "trip", title: "Breakwater", beats: [{ id: "wave", sceneId: scene.id }], color: "#456abc" },
  ]
  p.events = [
    { ...eventSources(p).fromScene(scene), start: 75, id: "cross", title: "Headwind" },
    { ...item("frame", 0), sceneId: p.scenes[1].id, branch: "Winter" },
    { ...item("land", 200), branch: "Summer", after: [{ eventId: "cross", delay: 65 }] },
    { ...item("future"), after: [{ eventId: "land", delay: 0 }] },
  ]
  return p
}

test("event review ignores omitted and detached scenes, ordering and independent schedule details", () => {
  const p = story()
  const [e] = p.events
  p.scenes[1].omitted = true
  e.characterIds.reverse()
  e.color = "#888888"
  e.branch = "Night"
  e.duration = 0
  const { linked, rows } = reviewRows(chronologyIndex(p), eventSources(p), p.events)
  assert.equal(linked, 1)
  assert.equal(rows.length, 1)
  assert.deepEqual([...rows[0].counts], [["title", 1]])
  const preview = { events: [{ ...e, title: p.scenes[0].title }] }
  const updated = applyEvents(p, preview)
  assert.equal(updated.events[1], p.events[1])
  assert.equal(updated.scenes, p.scenes)
  assert.equal(e.title, "Headwind")
  assert.equal(reviewRows(chronologyIndex(updated), eventSources(updated), updated.events).rows.length, 0)
})
test("select a single participant, add a field across matches and keep earlier picks", () => {
  const p = story()
  p.events[0].characterIds = ["offstage"]
  p.scenes[0].castIds.push("witness")
  p.events.push({ ...p.events[0], id: "again", title: "A second time" })
  const { rows } = reviewRows(chronologyIndex(p), eventSources(p), p.events)
  const [first, other, again] = rows
  assert.equal(first.source, again.source)
  assert.deepEqual(linkIds(first, "addCast"), ["pilot", "witness", "mate"])
  assert.deepEqual(linkIds(first, "removeCast"), ["offstage"])
  let picks = selectRows(new Map(), [first], true, "addCast")
  const partial = selectMember(picks, first, "addCast", "witness", false)
  assert.equal(count(first, picks), 3)
  assert.equal(count(first, partial), 2)
  picks = selectRows(partial, [first, again], true, "title")
  assert.equal(count(other, picks), 0)
  assert.deepEqual(requests(rows, picks), {
    total: 4,
    changes: [
      { id: "cross", fields: ["title"], addCast: ["pilot", "mate"] },
      { id: "again", fields: ["title"] },
    ],
  })
  picks = selectRows(picks, [first], false)
  assert.equal(picks.size, 1)
  assert.equal(count(again, picks), 1)
})
test("a truncated comparison cannot claim that any overlaps were introduced or resolved", () => {
  const a = { kind: "overlap", eventId: "1", otherId: "2", characterId: "pilot" }
  const b = { ...a, characterId: "mate" }
  const before = { issues: [a], truncated: false },
    after = { issues: [b], truncated: false }
  assert.deepEqual(impact({ before, after }), { added: [b], resolved: [a] })
  assert.equal(impact({ before: { ...before, truncated: true }, after }), undefined)
  assert.equal(impact({ before, after: { ...after, truncated: true } }), undefined)
})
test("large repeated casts do not expand beyond the event reference limit", () => {
  const p = story()
  p.scenes[0].castIds = Array.from({ length: 2000 }, (_, i) => "person" + i)
  p.events = Array.from({ length: 10000 }, (_, i) => ({ ...p.events[0], id: "e" + i, characterIds: [] }))
  const { rows } = reviewRows(chronologyIndex(p), eventSources(p), p.events)
  assert.equal(rows.length, 10000)
  assert.equal(rows[0].source, rows[9999].source)
  assert.equal(requests(rows, selectRows(new Map(), rows, true, "addCast")), undefined)
  assert.equal(requests(rows, selectRows(new Map(), rows, true, "title")).total, 10000)
})

test("calendar calculations handle the day before day one, leap days and the Gregorian boundaries", () => {
  assert.equal(formatStoryTime(-1, undefined, "Day"), "Day 0 23:59")
  assert.equal(formatStoryTime(-1441, undefined, "Day"), "Day -1 23:59")
  assert.equal(formatStoryTime(-15, "2024-03-01", "Day"), "2024-02-29 23:45")
  assert.equal(storyDate(-1, "0001-01-01"), "")
  assert.equal(storyDate(1440, "9999-12-31"), "")
  assert.equal(storyMinute("0001-01-01", "0001-01-02"), -1440)
  assert.equal(storyMinute("2025-03-31", "2025-03-30"), 1440)
  assert.equal(storyMinute("1900-02-29", "1900-03-01"), undefined)
  assert.equal(storyMinute("2000-02-29", "2000-03-01"), -1440)
  assert.equal(storyMinute("0000-01-01", "0000-01-01"), undefined)
  assert.equal(formatStoryTime(eventLimit, "2020-01-01", "Day"), "Day 5000001 00:00")
})
test("scene conversion collects silent cast, dialogue, listeners and beats exactly once", () => {
  const p = story(),
    s = p.scenes[0]
  s.castIds.push("observer")
  s.storylineIds = ["trip"]
  const event = eventSources(p).fromScene(s)
  assert.deepEqual(event.characterIds, ["pilot", "observer", "mate"])
  assert.deepEqual(event.storylineIds, ["trip"])
  assert.equal(event.color, "#456abc")
  assert.equal(event.locationId, "sea")
  assert.equal(event.start, undefined)
  assert.equal(eventSources(p).missing.length, 0)
  p.scenes[1].omitted = true
  p.events = []
  assert.deepEqual(eventSources(p).missing, [s])
})
test("removing any linked record keeps the story event and its timing", () => {
  const p = story()
  const a = removeScene(p, p.scenes[0].id)
  assert.equal(a.events[0].sceneId, undefined)
  const b = removeStoryline(a, "trip")
  assert.deepEqual(b.events[0].storylineIds, [])
  const c = withoutTarget(withoutTarget(b, "character", "pilot"), "location", "sea")
  assert.deepEqual(c.events[0].characterIds, ["mate"])
  assert.equal(c.events[0].locationId, undefined)
  assert.equal(c.events[0].start, 75)
  assert.equal(c.events.length, 4)
  assert.deepEqual(p.events[0].storylineIds, ["trip"])
  assert.deepEqual(search(p, "headwind"), [p.scenes[0]])
})
test("script order and chronology are independent and filters include shared events across branches", () => {
  const p = story(),
    index = chronologyIndex(p)
  const ids = (lens = {}, scriptOrder = false) =>
    visibleEvents(index, { ...clearLens, ...lens }, new Set(["cross"]), scriptOrder).map((e) => e.id)
  assert.deepEqual(ids(), ["frame", "cross", "land", "future"])
  assert.deepEqual(ids({}, true), ["cross", "frame", "land", "future"])
  assert.deepEqual([...index.reverse], ["frame"])
  assert.deepEqual(ids({ branch: "Summer" }), ["cross", "land", "future"])
  assert.deepEqual(ids({ character: "pilot", q: "BREAKWATER", arc: "trip", location: "sea" }), ["cross"])
  assert.deepEqual(ids({ q: "Robin", scope: "outsideScript" }), [])
  assert.deepEqual(ids({ scope: "unscheduled" }), ["future"])
  assert.deepEqual(ids({ scope: "continuity" }), ["cross"])
})
test("a point and a contained appearance clear the full occupied interval", () => {
  const p = story()
  p.events = [item("first", 80), item("second", 90)]
  let issue = { kind: "overlap", otherId: "first", eventId: "second", delta: 1 }
  assert.equal(suggestedDelay(chronologyIndex(p), issue), 50)
  p.events[0].duration = 0
  p.events[1].start = 80
  assert.equal(suggestedDelay(chronologyIndex(p), issue), 1)
  assert.equal(suggestedDelay(chronologyIndex(p), { kind: "undated" }), undefined)
})
test("dependency removal, applying a proposal and revision descriptions preserve unrelated work", () => {
  const p = story()
  assert.deepEqual([...successorIds(p.events, "cross")], ["land", "future"])
  const moved = applyMoves(p, [{ id: "land", start: 780 }])
  assert.equal(moved.events[0], p.events[0])
  assert.equal(moved.events[2].start, 780)
  assert.equal(p.events[2].start, 200)
  assert.equal(moved.scenes, p.scenes)
  const removed = deleteEvent(moved, "land")
  assert.deepEqual(removed.events.at(-1).after, [])
  const t = (k) => k
  const rows = projectChanges(p, moved, t)
  assert.ok(rows.some((r) => r.name.includes("03:20") && r.name.includes("13:00")))
  const explain = mergeContext(p, moved, p, t)
  const conflict = { path: ["events", "land", "start"], base: 200, local: 780, latest: 510 }
  assert.equal(explain(conflict).title, "Event land")
  assert.equal(explain(conflict).local, "storyDay 1 13:00")
  const link = explain({ ...conflict, path: ["events", "land", "after", "cross", "delay"] })
  assert.match(link.subtitle, /Headwind/)
  assert.equal(link.local, "13:00")
})
test("deep dependency walks are iterative and event and link budgets are separate", () => {
  const chain = Array.from({ length: 10000 }, (_, i) => ({
    id: String(i),
    characterIds: [],
    storylineIds: [],
    after: i ? [{ eventId: String(i - 1), delay: 0 }] : [],
  }))
  assert.equal(successorIds(chain, "0").size, 9999)
  assert.ok(withinEventLimits(chain))
  assert.ok(!withinEventLimits([...chain, item("extra", 0)]))
  chain[0].characterIds = new Array(90002)
  assert.ok(!withinEventLimits(chain))
})

test("paged calendar pages cannot mix sources, duplicate scene IDs, revisions or catalogs", async () => {
  const full = story()
  const { events, characters, storylines, locations, scenes } = full
  const page = (offset) => ({
    id: full.id,
    revision: 5,
    total: 2,
    offset,
    rows: [scenes[offset]],
    catalog: offset
      ? undefined
      : {
          chronology: { events, characters, storylines, locations },
          world: { entries: [], templates: [] },
          targets: [],
          references: {},
          updatedAt: 1,
          protected: [],
          assets: [],
        },
  })
  const load = (read) => readWorld(full.id, full.title, 5, "chronology", read, () => {})
  const { project } = await load(page)
  assert.deepEqual(eventSources(project).details(project.scenes[0]), eventSources(full).details(scenes[0]))
  assert.deepEqual(project.events, full.events)
  for (const bad of [
    { rows: [] },
    { revision: 6 },
    { catalog: page(0).catalog },
    { rows: [scenes[0]] },
    { rows: [{ kind: "scene", target: "x" }] },
  ]) {
    await assert.rejects(load((offset) => (offset ? { ...page(offset), ...bad } : page(0))))
  }
  await assert.rejects(load(() => ({ ...page(0), catalog: { ...page(0).catalog, atlas: {} } })))
  assert.throws(() => eventRequest("chronology", { project }))
})

test("preview, export and recovery use one calendar delta and exclude the script and baseline", () => {
  const full = story()
  const request = { project: full, ids: ["cross"] }
  assert.equal(eventRequest("eventCsv", request).request, request)
  const base = savedChronology({ ...full, paged: true, revision: 6, calendarOrigin: "2020-03-01" })
  const moved = applyMoves(base, [{ id: "cross", start: 5 }])
  const next = { ...deleteEvent(moved, "future"), calendarOrigin: undefined }
  const patch = chronologyPatch(base, next)
  assert.deepEqual(patch, { events: [next.events[0]], removeEvents: ["future"], calendarOrigin: "" })
  for (const [kind, params] of [
    ["chronology", {}],
    ["eventCsv", { ids: ["cross"] }],
    ["eventReview", { changes: [{ id: "cross", fields: ["title"] }] }],
    ["eventShift", { ids: ["cross"], delta: 3, cascade: true }],
  ]) {
    const message = eventRequest(kind, { project: next, ...params })
    assert.deepEqual(message, {
      action: "scriptEventCheck",
      request: {
        id: base.id,
        revision: 6,
        draft: patch,
        query: { kind, ...params },
      },
    })
    assert.equal(JSON.stringify(message).includes("Ready"), false)
  }
  const saved = savedChronology({ ...next, revision: 7 })
  const unchanged = eventRequest("chronology", { project: saved }).request
  assert.equal(unchanged.revision, 7)
  assert.deepEqual(JSON.parse(JSON.stringify(unchanged.draft)), { events: [], removeEvents: [] })
})
