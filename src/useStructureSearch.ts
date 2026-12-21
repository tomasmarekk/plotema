import { useEffect, useEffectEvent, useMemo, useState } from "react"
import { call, type Failure } from "./api"
import { useT } from "./i18n"
import type { Project } from "./model"
import { structureMatches, type StructureHits } from "./scriptCardsModel"

export function useStructureSearch(
  source: Project | undefined,
  text: string,
  onFailure?: (e: unknown) => void,
  conversation = false,
) {
  const t = useT()
  const on = t("onValue")
  const off = t("offValue")
  const query = text.trim()
  const [attempt, retry] = useState(0)
  // Key the request on the saved snapshot. Editing a local cell only changes the local filter.
  const key = useMemo(
    () => (source && query ? { source, query, on, off, attempt, conversation } : undefined),
    [source, query, on, off, attempt, conversation],
  )
  const [result, setResult] = useState<{ key: typeof key; ids?: Set<string>; error?: unknown }>()
  const notify = useEffectEvent((error: unknown) => onFailure?.(error))
  useEffect(() => {
    if (!key) return
    const task = new AbortController()
    const timer = setTimeout(() => {
      const { id, revision } = key.source
      call<StructureHits>(
        "scriptStructureSearch",
        { id, revision, query: key.query, on: key.on, off: key.off, conversation: key.conversation || undefined },
        task.signal,
      )
        .then((hits) => {
          if (!task.signal.aborted) setResult({ key, ids: structureMatches(key.source, hits) })
        })
        .catch((error) => {
          if (task.signal.aborted) return
          const code = (error as Failure)?.code
          if (code === "conflict" || code === "forbidden") notify(error)
          setResult({ key, error: error ?? { code: "invalid" } })
        })
    }, 160)
    return () => {
      clearTimeout(timer)
      task.abort()
    }
  }, [key])
  const active = result?.key === key ? result : undefined
  return {
    ids: active?.ids,
    pending: !!key && !active,
    error: active?.error,
    retry: () => retry((n) => n + 1),
  }
}
