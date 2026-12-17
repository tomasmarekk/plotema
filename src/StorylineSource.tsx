import { useEffect, useMemo, useState } from "react"
import { Button } from "@heroui/react"
import { ChevronDown, FileText, ListChecks, Route, TriangleAlert } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import type { Project } from "./model"
import type { Pacing } from "./pacingModel"
import { stopLabel } from "./ScriptPath"
import type { ScriptPath } from "./scriptPathModel"
import type { StoryTest } from "./storyTests"
import { Menu } from "./ui"

type Request = { project: Project; path?: { route: ScriptPath["route"]; scenes: string[] } }
type Answer = { request: Request; data?: Pacing; error?: unknown }
type Session = { path: ScriptPath; at?: number }

// Storyline views share a pinned reading. A refreshed test list must never
// replace the author's chosen route. Only a new selection changes the path.
export function useStorylineSource(
  project: Project,
  content: Project,
  session: Session | undefined,
  view: "pacing" | "compare" | "arcs" | undefined,
) {
  const t = useT()
  const [selection, pick] = useState<Session>()
  const path = selection?.path
  const [suite, list] = useState<StoryTest[]>([])
  const [suiteError, failed] = useState<unknown>()
  const [answer, receive] = useState<Answer>()
  const [retry, reload] = useState(0)
  const enabled = !!view
  useEffect(() => {
    let live = true
    failed(undefined)
    list([])
    if (enabled && project.revision)
      call<StoryTest[]>("storyTestList", { id: project.id, revision: project.revision })
        .then((rows) => {
          if (live) list(rows)
        })
        .catch((error) => {
          if (live) failed(error)
        })
    return () => {
      live = false
    }
  }, [enabled, project.id, project.revision, retry])
  // A save acknowledgement only advances revision metadata. Reuse the same
  // report so it cannot clear a selection or dismiss a pending edit.
  const measure = enabled && (!!path || view === "pacing")
  const request = useMemo<Request | undefined>(
    () =>
      measure
        ? {
            project: content,
            path: path ? { route: path.route, scenes: path.scenes } : undefined,
          }
        : undefined,
    [measure, content, path],
  )
  useEffect(() => {
    if (!request) {
      receive(undefined)
      return
    }
    let live = true
    call<Pacing>("storyPacing", request)
      .then((data) => {
        if (live) receive({ request, data })
      })
      .catch((error) => {
        if (live) receive({ request, error })
      })
    return () => {
      live = false
    }
  }, [request, retry])
  const result = answer?.request === request ? answer : undefined
  const items = useMemo(
    () => [
      { id: "script", label: t("scriptOrder"), icon: <FileText /> },
      ...(session
        ? [{ id: "current", label: t("rpTitle") + " · " + session.path.name, icon: <Route /> }]
        : []),
      ...suite.map((test) => ({ id: "test:" + test.testId, label: test.name, icon: <ListChecks /> })),
    ],
    [suite, t, session],
  )
  function select(id: string) {
    const test = suite.find((row) => "test:" + row.testId === id)
    if (id === "script") pick(undefined)
    else if (id === "current" && session) pick({ path: session.path, at: session.at })
    else if (test) pick({ path: test })
  }
  return {
    items,
    select,
    path,
    at: selection?.at,
    request,
    report: result?.data,
    issue: result?.error,
    suiteError,
    refresh: () => reload((i) => i + 1),
  }
}
export type StorylineSource = ReturnType<typeof useStorylineSource>

export function SourceMenu({
  source,
  pacing = false,
  reset,
}: {
  source: StorylineSource
  pacing?: boolean
  reset?: () => void
}) {
  const t = useT()
  return (
    <Menu
      style={pacing ? "pc-source" : "scx-source"}
      items={source.items}
      label={t(pacing ? "pcScope" : "scxSource")}
      select={(id) => {
        source.select(id)
        reset?.()
      }}
    >
      {source.path ? <Route /> : <FileText />}
      <strong className="ellipsis" dir="auto">
        {source.path?.name || t("scriptOrder")}
      </strong>
      <ChevronDown />
    </Menu>
  )
}

export function SourceNotice({
  source,
  error,
  clear,
  style,
}: {
  source: StorylineSource
  error?: unknown
  clear?: () => void
  style: string
}) {
  const t = useT()
  const { suiteError, report, path } = source
  const issue = error || source.issue
  return (
    <>
      {!!(issue || suiteError) && (
        <div className={style} role="alert">
          <TriangleAlert size={15} />
          {issue ? failure(t, issue) : t("storyTests") + " · " + failure(t, suiteError)}
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              clear?.()
              source.refresh()
            }}
          >
            {t("retry")}
          </Button>
        </div>
      )}
      {report?.stop && (
        <div className={style} role="alert">
          <TriangleAlert size={15} />
          {t("pcPartial")} · {report.sequence.length} / {path?.scenes.length} · {stopLabel(report.stop, t)}
        </div>
      )}
    </>
  )
}
