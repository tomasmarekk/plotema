import type { Book } from "./writingTargets"
import { castCell } from "./castModel.ts"

export type Fields = { writer: string; deadline: string; urgent: boolean; brief: string }
export type Assignment = Fields & { version: number; author: string }
export type Schedule = { revision: number; entries: Record<string, Assignment> }
export type Task = Pick<Book["snapshot"]["scenes"][number], "id" | "title" | "status" | "words" | "lines"> &
  Assignment & { index: number }
export type ScheduleRow = Pick<
  Task,
  "id" | "index" | "title" | "status" | "writer" | "deadline" | "urgent" | "words" | "lines" | "version"
>
export type PlanRow = Omit<ScheduleRow, "words" | "lines">
export type Order = "script" | "deadline" | "words" | "writer"
export type Slice = "all" | "open" | "mine" | "late" | "today" | "urgent" | "unassigned"
export const blank: Fields = { writer: "", deadline: "", urgent: false, brief: "" }

export function assignments(book: Book, schedule: Schedule, scope: string): Task[] {
  if (book.snapshot.revision !== schedule.revision) return []
  return (book.scopes.get(scope)?.ids ?? []).map((index) => {
    const scene = book.snapshot.scenes[index]
    const entry = Object.hasOwn(schedule.entries, scene.id) ? schedule.entries[scene.id] : undefined
    return { ...scene, index, ...blank, author: "", version: 0, ...entry }
  })
}
export function late(row: Task, today: string) {
  return row.status !== "final" && !!row.deadline && row.deadline < today
}
export function writerKey(name: string) {
  return name.trim().normalize("NFC").toLowerCase()
}
// Rust orders normalized UTF-8 by Unicode scalar value. Browser collation
// varies by locale, and UTF-16 would put supplementary names before U+E000.
function compareWriterKeys(a: string, b: string) {
  let i = 0
  while (i < a.length && i < b.length) {
    const left = a.codePointAt(i)!
    const right = b.codePointAt(i)!
    if (left !== right) return left - right
    i += left > 0xffff ? 2 : 1
  }
  return a.length - b.length
}
export function summary(rows: Task[]) {
  let words = 0,
    lines = 0,
    open = 0
  for (const row of rows) {
    words += row.words
    lines += row.lines
    if (row.status !== "final") open++
  }
  return { words, lines, open }
}

export function workload(rows: Task[], today: string, account?: string) {
  const counts: Record<Slice, number> = {
    all: rows.length,
    open: 0,
    mine: 0,
    late: 0,
    today: 0,
    urgent: 0,
    unassigned: 0,
  }
  const team = new Map<string, { key: string; writer: string; scenes: number; words: number }>()
  const mine = account ? writerKey("@" + account) : null
  for (const row of rows) {
    if (row.status === "final") continue
    counts.open++
    if (late(row, today)) counts.late++
    if (row.deadline === today) counts.today++
    if (row.urgent) counts.urgent++
    const key = writerKey(row.writer)
    if (!key) {
      counts.unassigned++
      continue
    }
    if (key === mine) counts.mine++
    const member = team.get(key) ?? { key, writer: row.writer, scenes: 0, words: 0 }
    member.scenes++
    member.words += row.words
    team.set(key, member)
  }
  return {
    counts,
    team: Array.from(team.values()).sort(
      (a, b) => b.words - a.words || b.scenes - a.scenes || compareWriterKeys(a.key, b.key),
    ),
  }
}

export type Filter = Slice | `writer:${string}`
export function matches(
  rows: Task[],
  today: string,
  filter: Filter,
  query: string,
  order: Order,
  account?: string,
) {
  const term = writerKey(query)
  const mine = account ? writerKey("@" + account) : null
  const found = rows.filter((row) => {
    if (filter !== "all" && row.status === "final") return false
    if (filter === "mine" && writerKey(row.writer) !== mine) return false
    if (filter === "unassigned" && row.writer) return false
    if (filter === "urgent" && !row.urgent) return false
    if (filter === "late" && !late(row, today)) return false
    if (filter === "today" && row.deadline !== today) return false
    if (filter.startsWith("writer:") && writerKey(row.writer) !== filter.slice(7)) return false
    return (
      !term ||
      [row.title, row.writer, row.brief, row.id, row.deadline, "#" + (row.index + 1)].some((value) =>
        writerKey(value).includes(term),
      )
    )
  })
  if (order === "deadline")
    found.sort(
      (a, b) =>
        Number(a.status === "final") - Number(b.status === "final") ||
        Number(!a.deadline) - Number(!b.deadline) ||
        a.deadline.localeCompare(b.deadline) ||
        Number(b.urgent) - Number(a.urgent),
    )
  if (order === "words") found.sort((a, b) => b.words - a.words)
  if (order === "writer") found.sort((a, b) => compareWriterKeys(writerKey(a.writer), writerKey(b.writer)))
  return found
}

export function common<K extends keyof Fields>(rows: Task[], key: K): Fields[K] | undefined {
  const value = rows[0][key]
  return rows.every((row) => row[key] === value) ? value : undefined
}
export function changes(rows: Task[], patch: Partial<Fields>) {
  const clean = { ...patch }
  if (clean.writer !== undefined) clean.writer = clean.writer.trim()
  if (clean.brief !== undefined) clean.brief = clean.brief.trim()
  const keys = Object.keys(clean) as (keyof Fields)[]
  const scenes = rows
    .filter((row) => keys.some((k) => row[k] !== clean[k]))
    .map(({ id, version }) => ({ id, version }))
  return { ...clean, scenes }
}

// A schedule export is an explicit handoff. Do not include script text,
// instructions or editing identities in a production count.
export function scheduleCsv(rows: ScheduleRow[], revision: number) {
  return (
    "\ufeff" +
    [
      "scene_id,position,scene,revision,status,writer,deadline,high_priority,words,dialogue_lines",
      ...rows.map((r) =>
        [
          castCell(r.id),
          r.index + 1,
          castCell(r.title),
          revision,
          r.status,
          castCell(r.writer),
          r.deadline,
          r.urgent ? 1 : 0,
          r.words,
          r.lines,
        ].join(","),
      ),
      "",
    ].join("\r\n")
  )
}

export type CalendarView = { focus: string; mode: "month" | "day" | "undated" }

export function calendarStart(rows: Task[], today: string): CalendarView {
  return calendarFocus(
    rows.map((r) => r.deadline),
    today,
  )
}

export function calendarFocus(dates: Iterable<string>, today: string): CalendarView {
  let upcoming = "",
    past = ""
  for (const deadline of dates) {
    if (deadline >= today) {
      if (!upcoming || deadline < upcoming) upcoming = deadline
    } else if (deadline > past) past = deadline
  }
  const focus = upcoming || past
  return { focus: focus || today, mode: focus ? "month" : "undated" }
}

export function calendarAgenda(rows: Task[], view: CalendarView, today: string, order: Order = "deadline") {
  const { focus, mode } = view
  const month = focus.slice(0, 7)
  const days = new Map<string, { count: number; overdue: number }>()
  const visible: Task[] = []
  let undated = 0
  for (const row of rows) {
    const day = row.deadline
    if (!day) {
      undated++
      if (mode === "undated") visible.push(row)
      continue
    }
    const counts = days.get(day) ?? { count: 0, overdue: 0 }
    counts.count++
    if (late(row, today)) counts.overdue++
    days.set(day, counts)
    const here = day.startsWith(month)
    if (mode === "day" ? day === focus : mode === "month" && here) visible.push(row)
  }
  // Within the month keep completed scenes alongside other work on the same day.
  if (order === "deadline" && mode === "month") visible.sort((a, b) => a.deadline.localeCompare(b.deadline))
  return { visible, ...calendarTotals(days, undated, focus) }
}

export function calendarTotals(
  days: Map<string, { count: number; overdue: number }>,
  undated: number,
  focus: string,
) {
  const month = focus.slice(0, 7)
  let inMonth = 0,
    previous = "",
    next = ""
  for (const [day, counts] of days) {
    if (day.startsWith(month)) inMonth += counts.count
    if (day < focus && day > previous) previous = day
    if (day > focus && (!next || day < next)) next = day
  }
  return { days, previous, next, inMonth, undated }
}

export function firstWritingDay({ focus, mode }: CalendarView, today: string) {
  if (mode === "day") return focus
  if (mode === "undated" || focus.slice(0, 7) === today.slice(0, 7)) return today
  return focus.slice(0, 7) + "-01"
}
