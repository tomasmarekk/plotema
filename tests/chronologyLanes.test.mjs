import test from "node:test"
import assert from "node:assert/strict"
import {
  adjacentEvent,
  calendarTicks,
  eventGroups,
  eventRange,
  eventView,
  moveBy,
  nearEvent,
  overview,
  packEvents,
  scheduled,
  visibleEvents,
} from "../src/chronologyLanes.ts"

const project = {
  characters: [
    { id: "a", name: "Robin" },
    { id: "b", name: "Claire" },
    { id: "c", name: "Nel" },
  ],
  locations: [{ id: "dock", name: "Pier" }],
  storylines: [
    { id: "s1", title: "Anchor" },
    { id: "s2", title: "Sea" },
  ],
}
function event(id, start, duration = 0, other = {}) {
  return { id, start, duration, characterIds: [], storylineIds: [], branch: "", ...other }
}
function grouped(items, by = "all") {
  return eventGroups(project, scheduled(items), by, "None", "All")
}

test("Only dated events enter the chart. Identical starts keep editor order and references can share lanes.", () => {
  const e1 = event("called", 60, 0, {
    storylineIds: ["s2", "s1"],
    characterIds: ["b", "a"],
    locationId: "dock",
    branch: "night",
  })
  const items = [
    e1,
    event("seen", 60),
    event("later"),
    event("flash", -120, 100, { characterIds: ["a"], locationId: "dock", branch: "day" }),
  ]
  assert.deepEqual(
    scheduled(items).map((e) => e.id),
    ["flash", "called", "seen"],
  )
  assert.equal(items[0], e1)
  assert.deepEqual(
    grouped(items, "storylines").map((g) => g.name),
    ["Anchor", "Sea", "None"],
  )
  assert.deepEqual(
    grouped(items, "characters").map((g) => [g.name, g.items.map((e) => e.id)]),
    [
      ["Robin", ["flash", "called"]],
      ["Claire", ["called"]],
      ["None", ["seen"]],
    ],
  )
  assert.deepEqual(
    grouped(items, "locations").map((g) => g.items.length),
    [2, 1],
  )
  assert.deepEqual(
    grouped(items, "chronBranches").map((g) => g.name),
    ["day", "night", "None"],
  )
  assert.deepEqual(
    grouped(items).map((g) => g.name),
    ["All"],
  )
  assert.equal(grouped(items, "storylines")[0].items[0], e1)
})

test("Vertical navigation skips duplicates and advances from the actual row in a multi-lane selection", () => {
  const a = event("shared", 50, 0, { characterIds: ["a", "b", "c"] })
  const b = event("early", 0, 0, { characterIds: ["c"] })
  const c = event("late", 100, 0, { characterIds: ["c"] })
  const { rows } = packEvents(grouped([a, b, c], "characters"), 6, 90)
  assert.equal(rows.length, 3)
  assert.deepEqual(adjacentEvent(rows, 0, a, 1), { event: b, row: 2 })
  assert.deepEqual(adjacentEvent(rows, 2, b, -1), { event: a, row: 1 })
  assert.equal(adjacentEvent(rows, 1, a, -1), undefined)
})

test("Instant labels and duration bars never collide on the same row at any zoom", () => {
  const items = [
    event("long", -80, 6500),
    event("point", 0),
    event("also", 0),
    event("third", 151),
    event("last", 400),
  ]
  const tight = packEvents(grouped(items), 0.01, 142)
  const wide = packEvents(grouped(items), 1, 142)
  assert.equal(tight.rows.length, 5)
  assert.equal(wide.rows.length, 3)
  assert.equal(wide.rowOf.get("long"), 0)
  assert.equal(wide.rows[0].lane.count, 5)
  for (const scale of [0.01, 0.1, 1, 40]) {
    const { rows } = packEvents(grouped(items), scale, 142)
    for (const { items } of rows) {
      for (let i = 1; i < items.length; i++) {
        const a = items[i - 1],
          b = items[i]
        assert.ok((b.start - a.start) * scale >= Math.max(142, a.duration * scale) + 8)
      }
    }
  }
})

test("The chart builds 100,000 lane references without allocating one row per minute", () => {
  const actors = Array.from({ length: 10 }, (_, i) => ({ id: "a" + i, name: "Voice " + i }))
  const events = Array.from({ length: 10000 }, (_, i) =>
    event("e" + i, i * 30, 20, { characterIds: actors.map((a) => a.id) }),
  )
  const groups = eventGroups({ characters: actors }, events, "characters", "None", "All")
  const { rows, rowOf } = packEvents(groups, 10, 140)
  assert.equal(rows.length, 10)
  assert.equal(rowOf.size, 10000)
  assert.equal(rows[9].items.length, 10000)
  assert.equal(visibleEvents(rows[7], 100000, 100070, 10, 140).length, 3)
  assert.equal(nearEvent(rows[0].items, 30000), 1000)
  assert.equal(nearEvent(rows[0].items, -1), -1)
})

test("Cropping retains crossing intervals and labels attached to offscreen points", () => {
  const items = [event("prior", -2000, 3100), event("present", 1130), event("future", 1600)]
  const row = packEvents(grouped(items), 1, 105).rows[0]
  assert.deepEqual(
    visibleEvents(row, 600, 1200, 1, 105).map((e) => e.id),
    ["prior", "present"],
  )
  assert.deepEqual(
    visibleEvents(row, 1180, 1200, 1, 105).map((e) => e.id),
    ["present"],
  )
  assert.deepEqual(visibleEvents(row, 1240, 1260, 1, 105), [])
})

test("A single point supports zooming even though the entire timeline remains visible", () => {
  const range = eventRange([event("arrival", 24)])
  const fit = eventView(range, 740, 142)
  const zoom = eventView(range, 740, 142, { scale: fit.scale * 2, center: 24 })
  assert.equal(zoom.first, zoom.last)
  assert.ok(zoom.scale > zoom.fit)
  assert.ok(zoom.left < range.start && zoom.right > range.end)
})

test("Bounded joint moves keep spacing and clamp starts only", () => {
  const limit = 5000000 * 1440
  const items = [event("before", -limit + 120), event("after", limit - 60, limit)]
  assert.equal(moveBy(items, 500, limit), 60)
  assert.equal(moveBy(items, -400, limit), -120)
  assert.equal(moveBy(items, 4.2, limit), 4)
  assert.equal(moveBy([], 40, limit), 0)
  assert.equal(moveBy(items, NaN, limit), 0)
})

test("Calendar ticks align with leap years, the year boundary and years below 100 in UTC", () => {
  const day = 1440
  const monthTicks = calendarTicks(0, 700, 0.003, "2024-01-01", "en", "Day")
  assert.deepEqual(monthTicks.map((t) => t.time / day).slice(0, 4), [0, 31, 60, 91])
  assert.equal(monthTicks[2].header, "2024")
  const other = calendarTicks(0, 700, 0.003, "0096-01-01", "en", "Day")
  assert.equal(other[2].time, 60 * day)
  assert.equal(other[2].header, "96")
  const days = calendarTicks(-day * 3, 650, 0.07, "2024-01-01", "en", "Day")
  assert.equal(days[0].label, "Dec 29")
  assert.equal(days[3].label, "Jan 1")
  const clocks = calendarTicks(-60, 640, 2, undefined, "en", "Day")
  assert.deepEqual(
    clocks.slice(0, 2).map((t) => [t.label, t.header]),
    [
      ["23:00", "Day 0"],
      ["00:00", "Day 1"],
    ],
  )
  const minutes = calendarTicks(0, 500, 64, "2024-03-31", "cs", "Den")
  assert.equal(minutes[2].time, 2)
  assert.equal(minutes[2].label, "00:02")
})

test("Extreme signed dates fit with room for labels and remain precise when zoomed into one minute", () => {
  const max = 7200000000
  const items = [event("past", -max), event("future", max, max)]
  const range = eventRange(items)
  assert.deepEqual(range, { start: -max, end: 2 * max })
  const fit = eventView(range, 1300, 142)
  assert.equal(fit.first, fit.last)
  assert.ok(fit.left < range.start && fit.right > range.end)
  assert.ok((fit.right - range.end) * fit.scale >= 142)
  const distant = calendarTicks(fit.left, 1300, fit.scale, "2025-01-01", "fr", "Jour")
  assert.ok(distant.length > 1 && distant.length < 20)
  assert.ok(distant.every((t) => t.label.startsWith("Jour ")))
  const zoom = eventView(range, 1300, 142, { center: max, scale: 64 })
  assert.ok(zoom.left < max && zoom.right > max)
  assert.equal(zoom.center, max)
  const ticks = calendarTicks(zoom.left, 1300, zoom.scale, "2025-01-01", "en", "Day")
  assert.ok(ticks.some((t) => t.time === max && t.label === "00:00"))
  assert.deepEqual(overview(items, 4, range), [1, 0, 1, 1])
  assert.deepEqual(overview([], 3, eventRange([])), [0, 0, 0])
})
