import { call } from "./api"
import type { CalendarView, Order, PlanRow, ScheduleRow, Slice, Task } from "./assignments"

export type ScheduleBoard = {
  calendar?: CalendarView
  order: Order
  writer?: string
  workload: boolean
}

export type ScheduleView = {
  offset: number
  query: string
  filter: Slice
  locate?: string
  board: ScheduleBoard
}

export type ScheduleSummary = {
  open: number
  days: Record<string, { count: number; overdue: number }>
  undated: number
  team: { key: string; writer: string; scenes: number; words: number }[]
}

export type SchedulePage = {
  offset: number
  pageSize: number
  matches: number
  rows: Task[]
  board: ScheduleSummary
}

type Handoff<T> = Pick<SchedulePage, "offset" | "matches" | "pageSize"> & {
  rows: T[]
  revision: number
  snapshot: string
}

// Only export and deadline preview need titles outside the visible page.
// Bind the chunks to the ordered scene IDs and assignment versions.
export async function collectSchedule<Mode extends "csv" | "plan">(
  collect: Mode,
  id: string,
  revision: number,
  today: string,
  { query, filter, board }: ScheduleView,
) {
  type Row = Mode extends "csv" ? ScheduleRow : PlanRow
  const result: Row[] = []
  let snapshot: string | undefined
  let total: number | undefined
  do {
    const next: Handoff<Row> = await call<Handoff<Row>>("sceneAssignments", {
      id,
      revision,
      view: {
        today,
        query,
        filter,
        offset: result.length,
        board: { ...board, workload: false, collect, snapshot },
      },
    })
    total ??= next.matches
    snapshot ??= next.snapshot
    if (
      !snapshot ||
      snapshot !== next.snapshot ||
      total !== next.matches ||
      !Number.isSafeInteger(total) ||
      total < 0 ||
      !Number.isSafeInteger(next.pageSize) ||
      next.pageSize < 1 ||
      next.revision !== revision ||
      next.offset !== result.length ||
      next.rows.length !== Math.min(next.pageSize, total - result.length)
    )
      throw { code: "conflict" }
    result.push(...next.rows)
  } while (result.length < total)
  return result
}
