import type { Project, StoryEvent } from "./model.ts"

export type GroupBy = "all" | "storylines" | "characters" | "locations" | "chronBranches"
export type Scheduled = StoryEvent & { start: number }
export type Lane = {
  key: string
  name: string
  color?: string
  count: number
  first: number
  end: number
}
export type LaneRow = { lane: Lane; items: Scheduled[] }
type Group = { key: string; name: string; color?: string; items: Scheduled[] }
type Tail = { row: number; until: number }

export function scheduled(events: StoryEvent[]) {
  return events
    .filter((event): event is Scheduled => event.start !== undefined)
    .sort((a, b) => a.start - b.start)
}

export function eventGroups(project: Project, ordered: Scheduled[], by: GroupBy, empty: string, all: string) {
  const groups = new Map<string, Group>()
  if (by === "all") return [{ key: "", name: all, items: ordered }]
  if (by === "characters")
    for (const actor of project.characters)
      groups.set(actor.id, { key: actor.id, name: actor.name, color: actor.color, items: [] })
  if (by === "locations")
    for (const location of project.locations ?? [])
      groups.set(location.id, { key: location.id, name: location.name, items: [] })
  if (by === "storylines")
    for (const story of project.storylines ?? [])
      groups.set(story.id, { key: story.id, name: story.title, color: story.color, items: [] })
  const other: Group = { key: "", name: empty, items: [] }
  for (const event of ordered) {
    const ids =
      by === "characters"
        ? event.characterIds
        : by === "locations"
          ? [event.locationId]
          : by === "storylines"
            ? event.storylineIds
            : [event.branch]
    let assigned = false
    for (const id of ids) {
      if (!id) continue
      if (by === "chronBranches" && !groups.has(id)) groups.set(id, { key: id, name: id, items: [] })
      const group = groups.get(id)
      if (group) {
        assigned = true
        group.items.push(event)
      }
    }
    if (!assigned) other.items.push(event)
  }
  return [...groups.values(), other].filter((g) => g.items.length)
}

// Reserve space for the label even for a point. Intervals are scanned in
// start order. A min heap gives the next available row in logarithmic time.
function place(tails: Tail[], start: number, end: number) {
  if (!tails.length || tails[0].until > start) {
    const value = { row: tails.length, until: end }
    let i = tails.length
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (tails[parent].until <= end) break
      tails[i] = tails[parent]
      i = parent
    }
    tails[i] = value
    return value.row
  }
  const value = { row: tails[0].row, until: end }
  let i = 0
  while (i * 2 + 1 < tails.length) {
    let child = i * 2 + 1
    if (child + 1 < tails.length && tails[child + 1].until < tails[child].until) child++
    if (tails[child].until >= end) break
    tails[i] = tails[child]
    i = child
  }
  tails[i] = value
  return value.row
}

export function packEvents(groups: Group[], scale: number, card: number) {
  const rows: LaneRow[] = []
  const rowOf = new Map<string, number>()
  for (const group of groups) {
    const lane: Lane = {
      key: group.key,
      name: group.name,
      color: group.color,
      count: group.items.length,
      first: rows.length,
      end: 0,
    }
    const tails: Tail[] = []
    for (const item of group.items) {
      const until = item.start + Math.max(item.duration, card / scale) + 8 / scale
      const row = lane.first + place(tails, item.start, until)
      if (!rows[row]) rows[row] = { lane, items: [] }
      rows[row].items.push(item)
      if (!rowOf.has(item.id)) rowOf.set(item.id, row)
    }
    lane.end = rows.length
  }
  return { rows, rowOf }
}

export function nearEvent(items: Scheduled[], time: number) {
  let lo = 0,
    hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (items[mid].start <= time) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

// The same event can appear on several lanes. Walk from the row the user
// actually chose and skip duplicate-only rows, so vertical navigation advances.
export function adjacentEvent(rows: LaneRow[], from: number, current: Scheduled, step: 1 | -1) {
  for (let i = from + step; i >= 0 && i < rows.length; i += step) {
    const items = rows[i].items
    const at = nearEvent(items, current.start)
    const a = items[items[at]?.id === current.id ? at - 1 : at]
    const b = items[at + 1]
    if (a || b) {
      const event = !a || (b && b.start - current.start < current.start - a.start) ? b : a
      return { event, row: i }
    }
  }
}

export function visibleEvents(row: LaneRow, left: number, right: number, scale: number, card: number) {
  const items = row.items
  const at = Math.max(0, nearEvent(items, left))
  const visible: Scheduled[] = []
  for (let i = at; i < items.length && items[i].start <= right; i++) {
    const item = items[i]
    if (item.start + Math.max(item.duration, card / scale) > left) visible.push(item)
  }
  return visible
}

export function eventRange(items: Scheduled[]) {
  const start = items[0]?.start ?? 0
  let end = start
  for (const item of items) end = Math.max(end, item.start + item.duration)
  return { start, end }
}

// Downsample the entire story to an overview. Difference counts avoid
// scanning every column under a long event.
export function overview(items: Scheduled[], columns: number, range: { start: number; end: number }) {
  const counts = new Int32Array(columns + 1)
  const width = Math.max(1, range.end - range.start)
  const bin = (time: number) => Math.min(columns - 1, Math.floor(((time - range.start) / width) * columns))
  for (const item of items) {
    counts[bin(item.start)]++
    counts[bin(item.start + item.duration) + 1]--
  }
  let max = 1
  for (let i = 0; i < columns; i++) {
    if (i > 0) counts[i] += counts[i - 1]
    max = Math.max(max, counts[i])
  }
  return Array.from(counts.subarray(0, columns), (n) => Math.sqrt(n / max))
}

export function bound(n: number, low: number, high: number) {
  return Math.max(low, Math.min(n, high))
}

export type Camera = { center: number; scale: number }
export function eventView(
  range: { start: number; end: number },
  width: number,
  card: number,
  camera?: Camera,
) {
  const padding = 14
  const fit = bound(
    Math.max(1, width - card - 2 * padding) / Math.max(120, range.end - range.start),
    Number.EPSILON,
    64,
  )
  const scale = bound(camera?.scale ?? fit, fit, 64)
  const first = range.start - padding / scale
  const span = width / scale
  const last = scale === fit ? first : Math.max(first, range.end + (card + padding) / scale - span)
  const left = bound(camera ? camera.center - span / 2 : first, first, last)
  const right = left + span
  return { left, right, scale, fit, span, first, last, center: left + span / 2 }
}

export function moveBy(items: Scheduled[], requested: number, limit: number) {
  let lo = -Infinity,
    hi = Infinity
  for (const item of items) {
    lo = Math.max(lo, -limit - item.start)
    hi = Math.min(hi, limit - item.start)
  }
  return items.length && Number.isFinite(requested) ? bound(Math.round(requested), lo, hi) : 0
}

const day = 1440
const minutes = [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 360, 720]
const days = [
  1, 2, 5, 7, 10, 14, 30, 60, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000,
  1000000, 2000000, 5000000, 10000000,
]
type Tick = { time: number; x: number; label: string; header: string; shortHeader?: string }
const pad = (n: number) => String(n).padStart(2, "0")

// Use UTC for arithmetic. Local daylight-saving transitions must not shorten
// a day of story time. Calendar ticks align to month boundaries and leap years.
export function calendarTicks(
  left: number,
  width: number,
  scale: number,
  origin: string | undefined,
  language: string,
  dayName: string,
) {
  const base = origin ? Date.parse(origin + "T00:00:00Z") : NaN
  const dateAt = (time: number) => new Date(base + Math.round(time) * 60000)
  const right = left + width / scale
  const calendar =
    Number.isFinite(base) && dateAt(left).getUTCFullYear() > 0 && dateAt(right).getUTCFullYear() <= 9999
  const ticks: Tick[] = []
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(language, { timeZone: "UTC", calendar: "gregory", ...options })
  const daily = format({ month: "short", day: "numeric" })
  const monthly = format({ month: "long", year: "numeric" })
  const full = format({ weekday: "short", day: "numeric", month: "short", year: "numeric" })
  function emit(time: number, label: string, header: string, shortHeader?: string) {
    const x = (time - left) * scale
    if (x >= -1 && x <= width + 1) ticks.push({ time, x, label, header, shortHeader })
  }
  const clock = minutes.find((n) => n * scale >= 62)
  if (clock) {
    for (let time = Math.ceil(left / clock) * clock; time <= right; time += clock) {
      const n = Math.floor(time / day),
        offset = time - n * day
      const label = pad(Math.floor(offset / 60)) + ":" + pad(offset % 60)
      const when = dateAt(time)
      emit(
        time,
        label,
        calendar ? full.format(when) : dayName + " " + (n + 1),
        calendar ? daily.format(when) : undefined,
      )
    }
  } else if (calendar && day * 14 * scale < 96) {
    const unit =
      [1, 2, 3, 6, 12, 24, 60, 120, 240, 600, 1200, 2400, 6000, 12000, 24000, 60000, 120000].find(
        (n) => n * 28 * day * scale >= 86,
      ) ?? 120000
    const date = dateAt(left)
    const start = date.getUTCFullYear() * 12 + date.getUTCMonth()
    const months = format({ month: "short" })
    for (let m = Math.floor(start / unit) * unit; m <= 120000; m += unit) {
      // Date.UTC interprets years below 100 as 1900–1999.
      const current = new Date(0)
      const year = Math.floor(m / 12)
      current.setUTCFullYear(year, m % 12, 1)
      const time = (current.getTime() - base) / 60000
      if (time > right) break
      emit(time, unit < 12 ? months.format(current) : String(year), unit < 12 ? String(year) : "")
    }
  } else {
    const stride = days.find((n) => n * day * scale >= (calendar ? 86 : 135)) ?? days.at(-1)!
    const step = stride * day
    for (let time = Math.ceil(left / step) * step; time <= right; time += step) {
      const when = dateAt(time)
      emit(
        time,
        calendar ? daily.format(when) : dayName + " " + (time / day + 1),
        calendar ? monthly.format(when) : "",
      )
    }
  }
  return ticks
}
