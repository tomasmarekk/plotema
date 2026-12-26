import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { call, type Failure } from "./api"
import type { Beat } from "./model"
import type { Payoff } from "./payoffModel"
import type { UnsentEdits } from "./sceneDraft"
import type { SceneRow } from "./SceneLookup"
import type { Track } from "./ScriptStoryForm"

export type ScriptSetups = {
  id: string
  revision: number
  sceneId: string
  catalog: Track[]
  index: number
  scene?: SceneRow
  unsentEdits?: UnsentEdits
}

type SetupPage = {
  revision: number
  offset: number
  matches: number
  pageSize: number
  payoffCount: number
  scenes: SceneRow[]
  rows: {
    id: string
    title: string
    index: number
    cycle: boolean
    storylineId: string
    sceneId: string | null
    anchor: Beat["anchor"] | null
  }[]
}

export function useSetupPage(
  paged: ScriptSetups | undefined,
  beatId: string,
  query: string,
  scope: string,
  selected: ReadonlyMap<string, string> | undefined,
) {
  const [offset, go] = useState(0)
  const [attempt, retry] = useState(0)
  const { id, revision, sceneId } = paged ?? {}
  const request = useMemo(
    () =>
      id && {
        id,
        revision,
        sceneId,
        view: "setups",
        beatId,
        query,
        offset,
        storylineId: scope || undefined,
        selected: selected && [...selected.keys()],
      },
    [id, revision, sceneId, beatId, query, offset, scope, selected, attempt],
  )
  const [result, receive] = useState<{ request: typeof request; page?: SetupPage; error?: unknown }>()
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const timer = window.setTimeout(
      async () => {
        try {
          const page = await call<SetupPage>("scriptStorylines", request, controller.signal)
          if (page.revision !== request.revision) throw { code: "conflict" }
          if (!controller.signal.aborted) receive({ request, page })
        } catch (error) {
          if (!controller.signal.aborted) receive({ request, error })
        }
      },
      query ? 125 : 0,
    )
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [request])
  const current = result?.request === request ? result : undefined
  return {
    page: current?.page,
    error: current?.error,
    limitCount: result?.page?.payoffCount,
    go,
    retry: () => retry((n) => n + 1),
  }
}

// Keep the exact local proposal available through a failed write or a lost session.
export function useSetupDraft(
  paged: ScriptSetups | undefined,
  storylineId: string,
  beatId: string,
  payoff: Payoff | undefined,
  dirty: boolean,
  readError: unknown,
) {
  const [busy, wait] = useState(false)
  const [error, fail] = useState<unknown>()
  const [discard, ask] = useState(false)
  const writing = useRef(false)
  const stale = [error, readError].some((e) => (e as Failure)?.code === "conflict")
  const backup = () =>
    JSON.stringify(
      {
        id: paged?.id,
        revision: paged?.revision,
        storylineId,
        change: payoff ? { kind: "payoff", beatId, payoff } : { kind: "removePayoff", beatId },
      },
      null,
      2,
    )
  useLayoutEffect(() => {
    if (!paged || !dirty) return
    const ref = paged.unsentEdits
    const previous = ref?.current
    if (ref) ref.current = backup
    function guard(e: Event) {
      e.preventDefault()
      if (e.type === "plotema:before-close" && !writing.current) ask(true)
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      if (ref) ref.current = previous
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  })
  async function submit(write: () => Promise<void>) {
    if (writing.current || stale) return
    writing.current = true
    wait(true)
    try {
      await write()
    } catch (e) {
      fail(e)
    } finally {
      writing.current = false
      wait(false)
    }
  }
  return { busy, error, stale, discard, ask, submit, backup, fail }
}
