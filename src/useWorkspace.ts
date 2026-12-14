import { useCallback, useEffect, useRef, useState } from "react"
import { trackChanges } from "./workflow"
import { call, desktop } from "./api"
import { example, exampleId } from "./example"
import type { Project, Summary } from "./model"

export async function initialProject(): Promise<Project | null> {
  const list = await call<Summary[]>("list")
  if (list.length) {
    const id = localStorage.getItem("project")
    return call("get", { id: list.find((s) => s.id === id)?.id ?? list[0].id })
  }
  if ((await call<Summary[]>("list", { archived: true })).length) return null
  try {
    return await call("save", { project: example() })
  } catch (error) {
    if ((error as { code: string }).code === "conflict") return call("get", { id: exampleId })
    throw error
  }
}

// Only a single write may be outstanding. Edits made while waiting are rebased
// on the acknowledged revision, never replaced with the older response body.
export function useWorkspace(initial: Project) {
  const [project, render] = useState(initial)
  const [state, setState] = useState<"saved" | "saving" | "unsaved">("saved")
  const [error, setError] = useState<unknown>(null)
  const current = useRef(initial)
  const pending = useRef<Promise<Project> | null>(null)
  const dirty = useRef(false)
  const timer = useRef(0)
  const past = useRef<Project[]>([]),
    future = useRef<Project[]>([])
  const last = useRef({ key: "", time: 0 })
  const flush = useCallback((): Promise<Project> => {
    clearTimeout(timer.current)
    if (pending.current) return pending.current
    if (!dirty.current) return Promise.resolve(current.current)
    setState("saving")
    pending.current = (async () => {
      try {
        while (dirty.current) {
          const snapshot = current.current
          const { revision, updatedAt } = await call<Project>("save", { project: snapshot })
          dirty.current = current.current !== snapshot
          current.current = { ...current.current, revision, updatedAt }
          render(current.current)
        }
        setState("saved")
        setError(null)
        return current.current
      } catch (e) {
        setState("unsaved")
        setError(e)
        throw e
      } finally {
        pending.current = null
      }
    })()
    return pending.current
  }, [])
  const saveLater = (p: Project) => {
    dirty.current = true
    current.current = p
    render(p)
    setState("unsaved")
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => flush().catch(() => {}), 850)
  }
  function change(p: Project, key = "") {
    const now = Date.now()
    if (!key || key !== last.current.key || now - last.current.time > 1100) {
      past.current = [...past.current.slice(-79), current.current]
    }
    last.current = { key, time: now }
    future.current = []
    saveLater(trackChanges(current.current, p))
  }
  function undo(redo = false) {
    const next = (redo ? future : past).current.pop()
    if (!next) return
    const prev = current.current
    ;(redo ? past : future).current.push(prev)
    last.current.key = ""
    saveLater({ ...next, revision: prev.revision, updatedAt: prev.updatedAt })
  }
  useEffect(() => {
    localStorage.setItem("project", initial.id)
    const finishCell = () => {
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest(".production-grid"))
        document.activeElement.blur()
    }
    const protect = (e: BeforeUnloadEvent) => {
      finishCell()
      if (dirty.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    const hide = () => {
      if (document.hidden) {
        finishCell()
        if (dirty.current) void flush().catch(() => {})
      }
    }
    window.addEventListener("beforeunload", protect)
    document.addEventListener("visibilitychange", hide)
    const unlisten = desktop
      ? import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
          const w = getCurrentWindow()
          return w.onCloseRequested(async (e) => {
            e.preventDefault()
            finishCell()
            try {
              await flush()
              await w.destroy()
            } catch {
              /* Leave unsaved work open. */
            }
          })
        })
      : null
    return () => {
      clearTimeout(timer.current)
      window.removeEventListener("beforeunload", protect)
      document.removeEventListener("visibilitychange", hide)
      void unlisten?.then((remove) => remove())
    }
  }, [initial.id, flush])
  return {
    project,
    change,
    undo,
    canUndo: !!past.current.length,
    canRedo: !!future.current.length,
    state,
    error,
    flush,
  }
}
