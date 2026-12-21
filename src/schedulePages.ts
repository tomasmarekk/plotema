import { call } from "./api"
import { writingOrder, type WritingRow } from "./scheduleWritingModel"
import type { CalendarView, Order, PlanRow, ScheduleRow, Slice, Task } from "./assignments"

export type ScheduleCatalog = {
  revision: number
  scopes: { id: string; name: string; kind: "group" | "story"; depth: number; count: number }[]
}

export type ScheduleBoard = {
  scope?: string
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
  snapshot: string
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

// Bind the chunks to the ordered scene IDs and assignment versions.
export async function collectSchedule<Mode extends "csv" | "plan" | "write" | "selection">(
  collect: Mode,
  id: string,
  revision: number,
  today: string,
  { query, filter, board }: ScheduleView,
  request?: { ids?: string[]; snapshot?: string; signal?: AbortSignal },
) {
  type Row = Mode extends "csv"
    ? ScheduleRow
    : Mode extends "plan"
      ? PlanRow
      : Mode extends "selection"
        ? Task
        : WritingRow
  const result: Row[] = []
  let snapshot: string | undefined
  let total: number | undefined
  do {
    const next: Handoff<Row> = await call<Handoff<Row>>(
      "sceneAssignments",
      {
        id,
        revision,
        view: {
          today,
          query,
          filter,
          offset: result.length,
          ids: request?.ids,
          board: { ...board, workload: false, collect, snapshot },
        },
      },
      request?.signal,
    )
    total ??= next.matches
    snapshot ??= next.snapshot
    if (
      !snapshot ||
      (request?.snapshot !== undefined && snapshot !== request.snapshot) ||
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

// Refresh a previously reviewed selection independently of the visible filters.
export async function assignmentSelection(
  id: string,
  revision: number,
  today: string,
  ids: string[],
  signal?: AbortSignal,
) {
  const view: ScheduleView = {
    offset: 0,
    filter: "all",
    query: "",
    board: { order: "script", workload: false },
  }
  const rows = await collectSchedule("selection", id, revision, today, view, { ids, signal })
  const expected = new Set(ids)
  if (rows.length !== ids.length || rows.some((row) => !expected.delete(row.id)) || expected.size)
    throw { code: "conflict" }
  return rows
}

export async function writingSet(
  id: string,
  revision: number,
  today: string,
  view: ScheduleView,
  page: SchedulePage,
  chosen: Task[],
  signal: AbortSignal,
) {
  const source = chosen.length
    ? {
        offset: 0,
        filter: "all" as const,
        query: "",
        board: { order: "script" as const, workload: false },
      }
    : view
  if (!chosen.length && !page.board.snapshot) throw { code: "conflict" }
  const rows = await collectSchedule("write", id, revision, today, source, {
    signal,
    ids: chosen.length ? chosen.map((row) => row.id) : undefined,
    snapshot: chosen.length ? undefined : page.board.snapshot,
  })
  if (!chosen.length && rows.length !== page.matches) throw { code: "conflict" }
  return writingOrder(rows, chosen)
}
