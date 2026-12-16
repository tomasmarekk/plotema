import { useEffect, useState } from "react"
import { call } from "./api"
import type { Project } from "./model"
import type { Reading, Report } from "./continuityModel"

export type ContinuityRequest = { project: Project; mode: Reading; revision: number; beatId?: string }
type Response = { request: ContinuityRequest; data?: Report; error?: unknown }

// Keep a report tied to the exact draft it analyzed. A slow response
// for a previous selection must never describe a more recent edit.
export function useContinuity(request: ContinuityRequest | undefined, delay = 0) {
  const [response, receive] = useState<Response>()
  useEffect(() => {
    if (!request) return
    let active = true
    const { project, mode, beatId } = request
    const check = () =>
      void call<Report>("continuity", { project, mode, beatId }).then(
        (data) => {
          if (active) receive({ request, data })
        },
        (error) => {
          if (active) receive({ request, error })
        },
      )
    const timer = delay ? window.setTimeout(check, delay) : undefined
    if (!delay) check()
    return () => {
      window.clearTimeout(timer)
      active = false
    }
  }, [request, delay])
  return request && response?.request === request ? response : undefined
}
