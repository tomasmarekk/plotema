import { useState, useEffect, useMemo } from "react"
import { call } from "./api"
import { continuityCall } from "./scriptContinuityModel"
import { useT, failure } from "./i18n"
import type { Project } from "./model"
import type { Reading } from "./continuityModel"
import type { Report, Snapshot } from "./knowledgeTrace"
import type { TestRoute } from "./storyTests"

export function useResult<T>(action: string, request?: object) {
  const t = useT()
  const [answer, set] = useState<{ request: object; data?: T; error?: unknown }>()
  useEffect(() => {
    if (!request) return
    const task = new AbortController()
    const result = continuityCall(action, request)
    call<T>(result.action, result.request, task.signal).then(
      (data) => {
        if (!task.signal.aborted) set({ request, data })
      },
      (error) => {
        if (!task.signal.aborted) set({ request, error })
      },
    )
    return () => task.abort()
  }, [request, action])
  const result = answer?.request === request ? answer : undefined
  return {
    data: result?.data,
    error: result?.error ? failure(t, result.error) : undefined,
    waiting: !!request && !result,
  }
}

export function useChecks(project: Project, mode: Reading) {
  const [revision, refresh] = useState(0)
  const request = useMemo(
    () => (project.facts?.some((f) => f.events.length) ? { project, mode } : undefined),
    [project, mode, revision],
  )
  const [focus, set] = useState<{ request: typeof request; factId: string }>()
  const single = useMemo(
    () => (request && focus?.request === request ? { ...request, factId: focus.factId } : undefined),
    [request, focus],
  )
  const all = useResult<Report>("knowledge", request)
  const one = useResult<Report>("knowledge", single)
  return {
    all,
    one,
    retry: (factId: string) => set({ request, factId }),
    refresh: () => refresh((n) => n + 1),
  }
}

export function useSnapshot(
  project: Project,
  blockId?: string,
  route?: TestRoute,
  factId?: string,
  eventId?: string,
  characterId?: string,
) {
  const request = useMemo(
    () =>
      blockId
        ? {
            project,
            blockId,
            mode: route ? "paths" : "outline",
            ...route,
            start: route?.start || undefined,
            factId,
            eventId,
            characterId,
          }
        : undefined,
    [project, blockId, route, factId, eventId, characterId],
  )
  return useResult<{ rows: Snapshot[] }>("knowledgeAt", request)
}
