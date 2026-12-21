import { useEffect, useRef, useState } from "react"
import { call } from "./api"
import type { Project } from "./model"
import { extendResponseIndex, type LinkedLine } from "./responseDeskModel"

type Page = { rows: LinkedLine[]; total: number }

export async function readResponses(id: string, revision: number, signal?: AbortSignal, lineIds?: string[]) {
  const header = await call<Pick<Project, "title" | "updatedAt" | "responses" | "variables">>(
    "scriptResponses",
    { id, revision },
    signal,
  )
  const project: Project = { ...header, id, revision, paged: true, scenes: [], characters: [] }
  const lines: LinkedLine[] = []
  if (lineIds?.length || project.responses?.some((e) => e.variants.length)) {
    for (;;) {
      signal?.throwIfAborted()
      const page = await call<Page>(
        "scriptResponses",
        { id, revision, linked: true, lineIds, offset: lines.length },
        signal,
      )
      lines.push(...page.rows)
      if (lines.length === page.total) break
      if (!page.rows.length || lines.length > page.total) throw { code: "corrupt" }
    }
  }
  signal?.throwIfAborted()
  return { project, index: extendResponseIndex(lines) }
}

export function useLinePage(
  { id, revision, paged }: Project,
  query: string,
  failed?: (error: unknown) => void,
) {
  const [offsets, jump] = useState<number[]>([])
  const [attempt, retry] = useState(0)
  const offset = offsets.at(-1) ?? 0
  const key = JSON.stringify([id, revision, query, offset, attempt])
  const [result, receive] = useState<{ key: string; page?: Page; error?: unknown }>()
  const onFailure = useRef(failed)
  useEffect(() => {
    onFailure.current = failed
  }, [failed])
  useEffect(() => {
    if (!paged) return
    const task = new AbortController()
    const { signal } = task
    const timer = window.setTimeout(
      async () => {
        try {
          const page = await call<Page>("scriptResponses", { id, revision, query, offset }, signal)
          if (!signal.aborted) receive({ key, page })
        } catch (error) {
          if (signal.aborted) return
          receive({ key, error })
          onFailure.current?.(error)
        }
      },
      query && !offset ? 180 : 0,
    )
    return () => {
      window.clearTimeout(timer)
      task.abort()
    }
  }, [paged, key])
  const current = result?.key === key ? result : undefined
  const end = offset + (current?.page?.rows.length ?? 0)
  return {
    key,
    offset,
    end,
    total: current?.page?.total ?? 0,
    rows: current?.page?.rows ?? [],
    loading: paged && !current,
    error: current?.error,
    reset: () => jump([]),
    retry: () => retry(attempt + 1),
    previous: () => jump(offsets.slice(0, -1)),
    next: () => jump([...offsets, end]),
  }
}
