import { useEffect, useMemo, useState } from "react"
import { call } from "./api"
import {
  resolveExcerpt,
  summarizeRanges,
  type Excerpt,
  type SceneEntry,
  type SideScene,
  type SidesPlan,
  type Span,
} from "./sidesModel"

type Person = { id: string; name: string; profile: { actor: string | null; aliases: string | null } }
export type SideRow = {
  scene: Pick<SideScene, "id" | "title">
  number: string
  position: number
  firstId: string
  lastId: string
  size: number
  speaking: number
  present: boolean
}
export type SideBook = {
  id: string
  revision: number
  characterId: string
  characters: Person[]
  rows: Map<string, SideRow>
  spans: Map<string, Span>
}
type Page = Pick<SideBook, "id" | "revision" | "characters"> & {
  offset: number
  total: number
  next: number
  rows: (SideRow & { spans: (Span & { index: number })[] })[]
}

const key = (e: Excerpt) => JSON.stringify([e.sceneId, e.firstId, e.lastId])
export const whole = (row: SideRow): Excerpt => ({
  sceneId: row.scene.id,
  firstId: row.firstId,
  lastId: row.lastId,
  direction: "",
})

export async function loadSidesBook(
  id: string,
  revision: number | undefined,
  characterId: string,
  excerpts: Excerpt[] = [],
  signal?: AbortSignal,
): Promise<SideBook> {
  const characters: Person[] = []
  const rows = new Map<string, SideRow>()
  const spans = new Map<string, Span>()
  let offset = 0
  let total: number | undefined
  for (;;) {
    signal?.throwIfAborted()
    const page: Page = await call<Page>("sidesCatalog", { id, revision, characterId, offset, excerpts }, signal)
    revision ??= page.revision
    total ??= page.total
    if (
      page.id !== id || page.revision !== revision || page.offset !== offset ||
      page.total !== total || page.next <= offset || page.next > total
    ) throw { code: "sdConflict" }
    characters.push(...page.characters)
    for (const { spans: found, ...row } of page.rows) {
      rows.set(row.scene.id, row)
      for (const { index, ...span } of found) spans.set(key(excerpts[index]), span)
    }
    offset = page.next
    if (offset === total) return { id, revision, characterId, characters, rows, spans }
  }
}

// Keep only the selected paragraph bounds and counts when moving to another
// scene. A reordered queue must never inherit the text at a former position.
export function withSpans(book: SideBook, excerpts: Excerpt[], source?: SceneEntry) {
  const spans = new Map<string, Span>()
  const index = source && new Map([[source.scene.id, source]])
  for (const e of excerpts) {
    const k = key(e)
    const previous = book.spans.get(k)
    if (previous) spans.set(k, previous)
    else if (index) {
      const range = resolveExcerpt(index, book.characterId, e)
      if (range) {
        const { first, last, spoken, nonblank } = range
        spans.set(k, { first, last, spoken, nonblank })
      }
    }
  }
  return { ...book, spans }
}

export function selectionSummary(book: SideBook, plan: SidesPlan) {
  return summarizeRanges(plan, plan.excerpts.map((e) => {
    const source = book.rows.get(e.sceneId)
    if (!source) return
    if (e.firstId === source.firstId && e.lastId === source.lastId)
      return { source, first: 0, last: source.size - 1, spoken: source.speaking, nonblank: true }
    const span = book.spans.get(key(e))
    return span && { source, ...span }
  }))
}

type ScenePage = { revision: number; scene: SideScene; number: string; speakers: Record<string, string> }
type Result<T> = { request: string; data?: T; error?: unknown }
function useSource<T extends { revision: number } | null>(
  action: "sidesScene" | "sidesSearch",
  payload: { id: string; revision: number; sourceRevision?: number; sceneId?: string; query?: string },
  enabled: boolean,
) {
  const [attempt, retry] = useState(0)
  const [result, receive] = useState<Result<T>>()
  const request = enabled ? JSON.stringify(payload) : ""
  const revision = payload.sourceRevision ?? payload.revision
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const { signal } = controller
    const fetch = async () => {
      try {
        const data = await call<T>(action, JSON.parse(request), signal)
        if (data && data.revision !== revision) throw { code: "sdConflict" }
        if (!signal.aborted) receive({ request, data })
      } catch (error) {
        if (!signal.aborted) receive({ request, error })
      }
    }
    const timer = window.setTimeout(fetch, action === "sidesSearch" ? 220 : 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [action, request, revision, attempt])
  const match = result?.request === request ? result : undefined
  return {
    data: match?.data,
    error: match?.error,
    pending: enabled && !match,
    retry: () => {
      receive(undefined)
      retry((n) => n + 1)
    },
  }
}

export function useSideSearch({ id, revision, rows }: SideBook, q: string, scope: string) {
  const query = q.trim()
  const result = useSource<{ revision: number; positions: number[] }>("sidesSearch", { id, revision, query }, !!query)
  const scenes = useMemo(() => {
    const matches = query ? new Set(result.data?.positions) : undefined
    return [...rows.values()].filter((row) =>
      (!matches || matches.has(row.position)) &&
      (scope !== "cpSpeaker" || row.speaking > 0) &&
      (scope !== "castAppearances" || row.present),
    )
  }, [rows, scope, query, result.data])
  return { ...result, scenes }
}

export function useSideReading(
  { id, revision, characterId }: SideBook,
  excerpt?: Excerpt,
  sourceRevision?: number,
) {
  const sceneId = excerpt?.sceneId
  const result = useSource<ScenePage | null>("sidesScene", { id, revision, sceneId, sourceRevision }, !!sceneId)
  const page = result.data
  const index = useMemo(() => {
    if (!page) return
    const { scene, number } = page
    const positions = new Map(scene.blocks.map((b, i) => [b.id, i]))
    return new Map([[scene.id, { scene, number, positions, speaking: 0, present: false }]])
  }, [page])
  const range = index && excerpt && resolveExcerpt(index, characterId, excerpt)
  return { ...result, range, speakers: page?.speakers }
}
