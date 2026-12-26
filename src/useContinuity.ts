import { useEffect, useState } from "react"
import { call } from "./api"
import type { Project } from "./model"
import type { Payoff } from "./payoffModel"
import type { Reading, Report } from "./continuityModel"

export type ContinuityRequest = { project: Project; mode: Reading; revision: number; beatId?: string }
type PagedCheck = {
  id: string
  revision: number
  query: { storylineId: string; beatId: string; payoff: Payoff; mode: Reading }
}
type Response = {
  request: ContinuityRequest | PagedCheck
  data?: Report & { titles?: Record<string, string>; sceneTitles?: Record<string, string> }
  error?: unknown
}

// A paged check scans the whole source under the workspace lock. Dropping
// the response cannot stop that scan. Share the slot across preview remounts
// (e.g. clearing the last setup) and let each effect withdraw its stale draft.
const queued = new Set<() => Promise<void>>()
let scanning = false
async function checkPaged(check: () => Promise<void>) {
  queued.add(check)
  if (scanning) return
  scanning = true
  try {
    for (const next of queued) {
      queued.delete(next)
      await next()
    }
  } finally {
    scanning = false
  }
}

// Keep a report tied to the exact draft it analyzed. A slow response
// for a previous selection must never describe a more recent edit.
export function useContinuity(request: ContinuityRequest | PagedCheck | undefined, delay = 0) {
  const [response, receive] = useState<Response>()
  useEffect(() => {
    if (!request) return
    let active = true
    const check = async () => {
      try {
        const data =
          "project" in request
            ? await call<Report>("continuity", {
                project: request.project,
                mode: request.mode,
                beatId: request.beatId,
              })
            : await call<Report>("scriptContinuityCheck", { ...request, kind: "continuity" })
        if (active) receive({ request, data })
      } catch (error) {
        if (active) receive({ request, error })
      }
    }
    const start = "project" in request ? check : () => checkPaged(check)
    const timer = delay ? window.setTimeout(start, delay) : undefined
    if (!delay) void start()
    return () => {
      window.clearTimeout(timer)
      active = false
      queued.delete(check)
    }
  }, [request, delay])
  return request && response?.request === request ? response : undefined
}
