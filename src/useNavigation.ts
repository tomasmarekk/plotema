import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from "react"
import type { Page, Project } from "./model"
import type { Translate } from "./i18n"
import { call } from "./api"
import {
  destinations,
  emptyTrail,
  follow,
  liveVisit,
  record,
  visitKey,
  type Target,
  type Visit,
  type Trail,
  type BookmarksData,
} from "./navigation"

type Selection = { page: Page; target?: Target }
export const VisibleRecord = createContext<(info: Selection) => void>(() => {})
// Filtered views report the row actually shown, even when it is a fallback
// after a filter change or deletion rather than an explicitly clicked row.
export function useVisibleRecord(page: Page, kind: Target["kind"], id?: string) {
  const report = useContext(VisibleRecord)
  useLayoutEffect(() => {
    report({ page, target: id ? { kind, targetId: id } : undefined })
  }, [report, page, kind, id])
}

export function useTrail(base: Visit, project: Project, t: Translate, open: (location: Visit) => void, initial?: Trail) {
  const [visible, report] = useState<Selection>()
  const current: Visit = visible?.page === base.page ? { ...base, target: visible.target } : base
  const [state, change] = useState<Trail>(() => {
    if (!initial) return emptyTrail(current)
    return visitKey(initial.current) === visitKey(current) ? initial : { ...initial, current }
  })
  const explicit = useRef(false)
  const restoring = useRef<Page | undefined>(undefined)
  const caret = useRef<{ id: string; range: [number, number]; direction: HTMLTextAreaElement["selectionDirection"] } | undefined>(undefined)
  const key = visitKey(current)
  const active = state.current
  function captured() {
    const last = caret.current
    return last &&
      active.page === "script" &&
      active.target?.kind === "block" &&
      last.id === active.target.targetId
      ? { ...state, current: { ...active, caret: last.range, direction: last.direction } }
      : state
  }
  useLayoutEffect(() => {
    if (visible && visible.page !== base.page) report((old) => (old?.page === base.page ? old : undefined))
    if (key === visitKey(active)) {
      restoring.current = undefined
      explicit.current = false
      return
    }
    const next =
      restoring.current === current.page
        ? { ...state, current }
        : record(captured(), current, explicit.current)
    restoring.current = undefined
    explicit.current = false
    if (current.page !== "script" || current.target?.targetId !== caret.current?.id) caret.current = undefined
    change(next)
  }, [key, base.page])
  function remember(input: EventTarget | null) {
    if (input instanceof HTMLTextAreaElement && input.id.startsWith("b-") && input.closest(".manuscript"))
      caret.current = { id: input.id.slice(2), range: [input.selectionStart, input.selectionEnd], direction: input.selectionDirection }
  }
  function step(forward: boolean) {
    const { resolve } = destinations(project, t)
    const next = follow(captured(), forward, (v) => liveVisit(v, resolve))
    if (!next) {
      change({ ...state, [forward ? "future" : "past"]: [] })
      return
    }
    restoring.current = next.current.page
    change(next)
    open(next.current)
  }
  return {
    report,
    captured,
    remember,
    step,
    state,
    clear: () => change(emptyTrail(active)),
    explicit: () => {
      explicit.current = true
    },
    current,
  }
}

export function useBookmarks(project: Project, flush: () => Promise<Project>) {
  const [data, set] = useState<BookmarksData>()
  const [error, warn] = useState<unknown>()
  const epoch = useRef(0)
  const id = project.id
  const reload = useCallback(async () => {
    const request = ++epoch.current
    try {
      const value = await call<BookmarksData>("bookmarkList", { id })
      if (epoch.current === request) {
        set(value)
        warn(undefined)
      }
      return value
    } catch (error) {
      if (epoch.current === request) warn(error)
      throw error
    }
  }, [id])
  async function save(next: BookmarksData) {
    const saved = await flush()
    const request = ++epoch.current
    const value = await call<BookmarksData>("bookmarkSave", { id, ...next, revision: saved.revision })
    if (epoch.current === request) {
      set(value)
      warn(undefined)
    }
    return value
  }
  function start() {
    // Mount the editor from a fresh version. A cached palette preview might
    // predate another window's edit and must never become the form base.
    set(undefined)
    warn(undefined)
    void reload().catch(() => {})
  }
  return { data, reload, save, error, start }
}
