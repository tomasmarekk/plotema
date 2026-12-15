import { useState, useRef, useEffect, useCallback } from "react"
import { call } from "./api"
import type { AlternateIndex } from "./alternateModel"

// The manuscript needs only a sparse badge index. Never fetch proposal
// wording for every paragraph while the writer is editing a scene.
export function useAlternateCounts(id: string) {
  const [counts, set] = useState<ReadonlyMap<string, number>>(new Map())
  const latest = useRef(0)
  const refresh = useCallback(() => {
    const request = ++latest.current
    void call<AlternateIndex>("alternateIndex", { id })
      .then((data) => {
        if (latest.current !== request) return
        const next = new Map<string, number>()
        for (const { lineId, count } of data.lines) next.set(lineId, (next.get(lineId) ?? 0) + count)
        set((prev) =>
          prev.size === next.size && [...prev].every(([key, count]) => next.get(key) === count) ? prev : next,
        )
      })
      .catch(() => {
        if (latest.current === request) set((prev) => (prev.size ? new Map() : prev))
      })
  }, [id])
  useEffect(() => {
    refresh()
    window.addEventListener("focus", refresh)
    return () => {
      ++latest.current
      window.removeEventListener("focus", refresh)
    }
  }, [id, refresh])
  return { counts, refresh }
}
