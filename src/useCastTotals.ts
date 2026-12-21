import { useEffect, useMemo, useState } from "react"
import { call } from "./api"
import type { Credits } from "./castModel"
import { castCounts, withWords, type CastTotals, type Counts } from "./castSheetModel"

// Keep production counts across profile-only table saves. A different project,
// local manuscript, or storyline must never reuse them.
export function useCastTotals(
  { id, revision }: { id: string; revision: number },
  credits: Map<string, Credits> | undefined,
  story: string,
  needed: boolean,
  words: boolean,
) {
  const local = useMemo(() => {
    if (!credits || !needed) return
    const groups = words ? ([] as string[][]) : undefined
    return { counts: castCounts(credits, story, groups), groups }
  }, [credits, story, words, needed])
  const [remote, set] = useState<{
    id: string
    story: string
    credits?: Map<string, Credits>
    counts?: Counts
    error?: unknown
  }>()
  const current =
    remote?.id === id && remote.story === story && remote.credits === credits ? remote : undefined
  useEffect(() => {
    if (!needed || current || (local && !local.groups)) return
    const task = new AbortController()
    async function read() {
      if (local) {
        const totals = await call<number[]>("castWords", { id, groups: local.groups }, task.signal)
        return withWords(local.counts, totals)
      }
      const rows = await call<Record<string, CastTotals>>(
        "scriptCastCounts",
        { id, revision, story },
        task.signal,
      )
      return new Map(Object.entries(rows))
    }
    void read().then(
      (counts) => {
        if (!task.signal.aborted) set({ id, story, credits, counts })
      },
      (error) => {
        if (!task.signal.aborted) set({ id, story, credits, error })
      },
    )
    return () => task.abort()
  }, [local, credits, id, revision, story, needed, current])
  const direct = local && !words
  return {
    counts: direct ? local.counts : current?.counts,
    error: needed && !direct && current?.error,
    retry: () => set(undefined),
  }
}
