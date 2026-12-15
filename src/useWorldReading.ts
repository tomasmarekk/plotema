import { useMemo, useState } from "react"
import { useResult } from "./useKnowledge"
import type { ReadingRow, TrackReport } from "./worldReading"
import type { Reading } from "./continuityModel"
import type { Project } from "./model"
import type { TestRoute } from "./storyTests"

export function useWorldChecks(project: Project, mode: Reading) {
  const [cycle, set] = useState(0)
  const request = useMemo(
    () => (project.worldTracks?.some((x) => x.events.length) ? { project, mode } : undefined),
    [project, mode, cycle],
  )
  const [focus, choose] = useState<{ request: typeof request; trackId: string }>()
  const single = useMemo(
    () => (request && focus?.request === request ? { ...request, trackId: focus.trackId } : undefined),
    [request, focus],
  )
  return {
    all: useResult<TrackReport>("worldContinuity", request),
    one: useResult<TrackReport>("worldContinuity", single),
    retry: (trackId?: string) => {
      if (trackId) choose({ request, trackId })
      else set((n) => n + 1)
    },
  }
}
export function useWorldAt(project: Project, blockId?: string, route?: TestRoute, trackId?: string) {
  const request = useMemo(
    () =>
      blockId
        ? {
            project,
            blockId,
            mode: route ? "paths" : "outline",
            ...route,
            start: route?.start || undefined,
            trackId,
          }
        : undefined,
    [project, blockId, route, trackId],
  )
  return useResult<{ rows: ReadingRow[] }>("worldContinuityAt", request)
}
