import { useEffect, useMemo, useState } from "react"
import { call } from "./api"
import type { Metric, WorkRequest, WorkRow } from "./workloadModel"

type Page = {
  revision: number
  offset: number
  rows: WorkRow[]
  total: number
  active: number
  words: number
  target: number
  ms: number
  estimated: boolean
  lineIds: string[]
}

export type WorkSelection = { count: number; read: () => Promise<string[]> }

// A search or a metric change invalidates every cursor. Page lengths can
// vary with text size, so remember the actual previous offsets.
export function useWorkloadPage(
  request: WorkRequest | undefined,
  index: number | null,
  metric: Metric,
  query: string,
) {
  const filter = useMemo(() => ({ index, metric, query }), [index, metric, query, request])
  const [cursor, go] = useState<{ filter: typeof filter; offsets: number[] }>()
  const offsets = cursor?.filter === filter ? cursor.offsets : []
  const offset = offsets.at(-1) ?? 0
  const [attempt, retry] = useState(0)
  const key = useMemo(() => ({ filter, offset, attempt }), [filter, offset, attempt])
  const [result, receive] = useState<{ key: typeof key; page?: Page; error?: unknown }>()
  useEffect(() => {
    if (!request) return
    const task = new AbortController()
    const { signal } = task
    async function read() {
      if (!request) return
      try {
        const page = await call<Page>(
          "dialogueWorkload",
          { ...request, detail: { ...key.filter, offset: key.offset } },
          signal,
        )
        if (signal.aborted) return
        if (
          page.revision !== request.revision ||
          page.offset !== key.offset ||
          ![page.total, page.active, page.words, page.target, page.ms].every(
            (n) => Number.isSafeInteger(n) && n >= 0,
          ) ||
          page.active > page.total ||
          !Array.isArray(page.rows) ||
          page.rows.length > 20 ||
          page.offset + page.rows.length > page.total ||
          (!page.rows.length && page.total)
        )
          throw { code: "invalid" }
        receive({ key, page })
      } catch (error) {
        if (!signal.aborted) receive({ key, error })
      }
    }
    const timer = setTimeout(() => void read(), key.filter.query && !key.offset ? 160 : 0)
    return () => {
      clearTimeout(timer)
      task.abort()
    }
  }, [request, key])
  if (!request) return
  const page = result?.key === key ? result.page : undefined
  const end = offset + (page?.rows.length ?? 0)
  const selection = page && {
    count: page.active,
    async read() {
      const ids = new Set<string>()
      while (ids.size < page.active) {
        const part = await call<Page>("dialogueWorkload", {
          ...request,
          detail: { ...filter, idsOnly: true, offset: ids.size },
        })
        if (
          part.revision !== page.revision ||
          part.total !== page.total ||
          part.active !== page.active ||
          part.offset !== ids.size ||
          !Array.isArray(part.lineIds) ||
          !part.lineIds.length ||
          part.lineIds.length > page.active - ids.size
        )
          throw { code: "invalid" }
        for (const id of part.lineIds) {
          if (!id || typeof id !== "string" || ids.has(id)) throw { code: "invalid" }
          ids.add(id)
        }
      }
      return [...ids]
    },
  }
  return {
    page,
    selection,
    offset,
    end,
    error: result?.key === key ? result.error : undefined,
    retry: () => retry((v) => v + 1),
    previous: () => go({ filter, offsets: offsets.slice(0, -1) }),
    next: () => go({ filter, offsets: [...offsets, end] }),
  }
}
