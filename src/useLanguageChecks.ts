import { useEffect, useMemo, useState } from "react"
import { call } from "./api"
import { checkIndex, type Check, type Limits, type Unit } from "./localization"
import type { Project } from "./model"

export function useLanguageChecks(project: Project, locale: string, units?: Unit[], limits?: Limits) {
  const input = useMemo(
    () => ({ project, locale, ...limits, units }),
    [project.scenes, project.objectives, project.characters, project.glossary, locale, limits, units],
  )
  const [result, receive] = useState<{ input: typeof input; data?: Check; error?: unknown }>()
  useEffect(() => {
    if (!locale) return
    const request = new AbortController()
    const id = setTimeout(() => {
      if (units && !units.length) {
        receive({ input, data: { issues: [], matches: [], truncated: false, checked: 0 } })
        return
      }
      call<Check>("localizationCheck", input, request.signal)
        .then((data) => {
          if (!request.signal.aborted) receive({ input, data })
        })
        .catch((error) => {
          if (!request.signal.aborted) receive({ input, error })
        })
    }, 280)
    return () => {
      request.abort()
      clearTimeout(id)
    }
  }, [input])
  const pending = result?.input !== input
  // Keep active filters and context stable during a keystroke. Never use a
  // previous scan to approve text or send a report.
  const data = result?.input.locale === locale ? result.data : undefined
  const report = useMemo(() => checkIndex(data, project.glossary ?? []), [data, project.glossary])
  return {
    report,
    pending,
    error: pending ? undefined : result?.error,
    data,
    complete: !!data && !pending && !data.truncated,
  }
}
