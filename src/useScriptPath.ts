import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { call } from "./api"
import {
  changePath,
  pathLimit,
  pathPosition,
  pathVisits,
  sameRules,
  throughVisit,
  type PathReport,
  type ScriptPath,
} from "./scriptPathModel"
import type { Choice, Project } from "./model"
import type { TestPlay } from "./storyTests"

function usefulOrigin(original: ScriptPath, path: ScriptPath, project: Project) {
  if (original === path) return false
  const available = new Set(project.scenes.map((s) => s.id))
  return original.scenes.some((id) => available.has(id))
}
type Session = { original: ScriptPath; path: ScriptPath; at: number }
type Result = { project: Project; path: ScriptPath; at: number; data?: PathReport; error?: unknown }

function useReport(project: Project, path: ScriptPath | undefined, at: number) {
  // Retain a snapshot until a rule actually changes. Do not send the whole
  // project to the server on each keystroke or each move through the script.
  const snapshot = useRef<Project | undefined>(undefined)
  const draft = !path
    ? undefined
    : snapshot.current && sameRules(snapshot.current, project)
      ? snapshot.current
      : project
  useLayoutEffect(() => {
    snapshot.current = draft
  }, [draft])
  const [result, receive] = useState<Result>()
  const [request, retry] = useState(0)
  useEffect(() => {
    if (!draft || !path) {
      receive(undefined)
      return
    }
    let ignore = false
    const key = { project: draft, path, at }
    call<PathReport>("scriptPath", { project: draft, route: path.route, scenes: path.scenes, visit: at })
      .then((data) => {
        if (!ignore) receive({ ...key, data })
      })
      .catch((error) => {
        if (!ignore) receive({ ...key, error })
      })
    return () => {
      ignore = true
    }
  }, [draft, path, at, request])
  const current = result && result.project === draft && result.path === path ? result : undefined
  return {
    report: current?.data,
    ready: !!current?.data && current.at === at,
    error: current?.at === at ? current.error : undefined,
    retry: () => {
      receive(undefined)
      retry((n) => n + 1)
    },
  }
}

export function useScriptPath(
  project: Project,
  sceneId: string,
  go: (id: string, block?: string) => void,
  play: (test: TestPlay) => void,
) {
  const [session, store] = useState<Session>()
  const [desk, inspect] = useState<number>()
  const path = session?.path
  const map = useMemo(() => path && pathVisits(project.scenes, path), [path, project.scenes])
  const at = session ? pathPosition(session.path, sceneId, session.at) : -1
  const end = () => {
    store(undefined)
    inspect(undefined)
  }
  useEffect(() => {
    if (session && at < 0) end()
  }, [session, at])
  const check = useReport(project, path, desk ?? 0)
  function show(next: ScriptPath, index: number, original = next, block?: string) {
    store({ original, path: next, at: index })
    inspect(undefined)
    go(next.scenes[index], block)
  }
  function start(next: ScriptPath, index: number, block?: string) {
    const available = new Set(project.scenes.map((s) => s.id))
    const visit = available.has(next.scenes[index]) ? index : next.scenes.findIndex((id) => available.has(id))
    if (visit >= 0) show(next, visit, next, visit === index ? block : undefined)
  }
  if (!session || !path || !map || at < 0) return { start, end }
  const { original } = session
  const { report, ready } = check
  const through = report?.through ?? -1
  const visit = (index: number, block?: string) => show(path, index, original, block)
  const open = (index = at) => inspect(index)
  const preview = (index: number) => {
    if (index > through) return
    inspect(undefined)
    const { name, route } = throughVisit(path, index)
    play({ name, route })
  }
  const position = map.present.findIndex((v) => v.at === at)
  const canRestore = usefulOrigin(original, path, project)
  const active = {
    ...map,
    original,
    writeOriginal: (index: number, block?: string) => start(original, index, block),
    playOriginal: (index: number) => {
      inspect(undefined)
      const { name, route } = throughVisit(original, index)
      play({ name, route })
    },
    ...check,
    path,
    position,
    at,
    desk,
    through,
    visit,
    open,
    end,
    preview,
    extend: (next: ScriptPath) => show(next, next.route.path.length, original),
    previewPlan: (next: ScriptPath) => {
      inspect(undefined)
      play(next)
    },
    close: () => inspect(undefined),
    restore:
      path !== original && canRestore
        ? () => start(original, pathPosition(original, sceneId, at))
        : undefined,
    trim: (index: number) => {
      if (index <= through) show(throughVisit(path, index), index, original)
    },
    follow: (index: number, choice: Choice) => {
      if (
        !ready ||
        report?.menu?.visit !== index ||
        index >= pathLimit ||
        !report.menu.available.includes(choice.id)
      )
        return
      show(changePath(path, index, choice), index + 1, original)
    },
  }
  return { start, end, active }
}
export type PathControls = NonNullable<ReturnType<typeof useScriptPath>["active"]>
