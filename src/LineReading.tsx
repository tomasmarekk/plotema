import { useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  GitCompare,
  ListOrdered,
  Columns2,
  Route,
  RefreshCw,
  TriangleAlert,
} from "lucide-react"
import { failure, useT } from "./i18n"
import { Icon, Picker, SelectionMark } from "./ui"
import { stopLabel } from "./ScriptPath"
import type { Scene } from "./model"
import type { Anchor } from "./knowledgeTrace"
import { versionOf, type StoryTest, type TestRoute } from "./storyTests"
import type { PathReport } from "./scriptPathModel"
import { readingOptions, useStoryPage } from "./useStoryPage"
import type { Failure } from "./api"
import type { PathControls } from "./useScriptPath"
import { neighboringVisits, routeToLine, type ReadingMode } from "./lineReadingModel"
import "./line-reading.css"

export type SavedLineVisit = { test: StoryTest; at: number }
export type ReadingProps = {
  saved?: {
    id: string
    revision: number
    initial?: SavedLineVisit
    open: (sceneId: string, blockId: string, target?: SavedLineVisit) => void
  }
  route?: TestRoute
  path?: PathControls
  jump?: (sceneId: string, blockId: string, visit?: number) => void
  close: () => void
}

// Both inspectors can be opened in read-only playback or in the live draft.
// A path with no decisions is still a path. Missing or pending route data
// must never trigger the outline request implicitly.
export function useLineReading(
  scene: Scene,
  blockId: string | undefined,
  { route: playback, path: controls, jump: go, saved, close }: ReadingProps,
) {
  const t = useT()
  const id = saved?.id
  const revision = saved?.revision
  const suite = useStoryPage<StoryTest[]>(
    useMemo(() => (id ? { id, revision } : undefined), [id, revision]),
    "storyTestList",
  )
  const tests = useMemo(
    () => suite.data?.filter((test) => test.scenes.includes(scene.id)),
    [suite.data, scene.id],
  )
  const [selection, pick] = useState(() =>
    saved?.initial?.test.scenes[saved.initial.at] === scene.id ? saved.initial : undefined,
  )
  const test = selection?.test
  const check = useStoryPage<Pick<PathReport, "through" | "stop">>(
    useMemo(() => (id && test ? { id, revision, test: versionOf(test) } : undefined), [id, revision, test]),
    "scriptStoryPath",
  )
  const [mode, choose] = useState<ReadingMode>(controls || playback || test ? "path" : "outline")
  const [differences, filter] = useState(false)
  const [visit, inspect] = useState<number>()
  function select(next?: StoryTest) {
    pick(next && { test: next, at: next.scenes.indexOf(scene.id) })
    inspect(undefined)
    choose(next ? "path" : "outline")
  }
  const jump = saved
    ? (sceneId: string, block: string, step?: number) => {
        const target =
          test && step !== undefined && test.scenes[step] === sceneId ? { test, at: step } : undefined
        saved.open(sceneId, block, target)
      }
    : go
  const at = visit ?? controls?.at ?? selection?.at ?? playback?.path.length ?? 0
  const path = controls?.path ?? test
  const through = controls?.through ?? check.data?.through ?? -1
  const neighbors = useMemo(() => {
    if (!path) return
    const { previous, next } = neighboringVisits(path, at)
    const valid = (i: number) => (test && i > through ? -1 : i)
    return { previous: valid(previous), next: valid(next) }
  }, [path, at, test, through])
  const route = useMemo(
    () => (path ? routeToLine(path, scene.id, at, through) : playback),
    [path, at, scene.id, through, playback],
  )
  const linear = mode === "outline"
  const blocked = !linear && !route
  const compare = mode === "compare" && !blocked && !scene.omitted
  const skip = linear && scene.omitted
  const title = t(linear ? "ctOutline" : "knOnPath")
  const issue = check.error ? check : suite.error ? suite : undefined
  const savedTests = !!saved && !!(test || tests?.length || issue)
  const selector = (controls || playback || savedTests) && (
    <div className="lr-context">
      {savedTests && (
        <div className="lr-saved">
          <Picker label={t("storyTests")} {...readingOptions(tests, test, t("ctOutline"), select)} />
          <Icon
            label={t("qaRefresh")}
            run={() => {
              suite.reload()
              if (test) check.reload()
            }}
          >
            <RefreshCw />
          </Icon>
        </div>
      )}
      {issue && (
        <div className="lr-warning" role="alert">
          <TriangleAlert />
          {(issue.error as Failure)?.code === "conflict" ? t("bsStale") : failure(t, issue.error)}
          <Button size="sm" variant="secondary" onPress={issue.reload}>
            {t("retry")}
          </Button>
        </div>
      )}
      {test && !check.data && !check.error && <Spinner size="sm" aria-label={t("loading")} />}
      {check.data?.stop && test && (
        <div className="lr-warning" role="alert">
          <TriangleAlert />
          {t("pcPartial")} · {through + 1} / {test.scenes.length} · {stopLabel(check.data.stop, t)}
          {blocked && <strong>{t("rpBeyond")}</strong>}
        </div>
      )}
      {(controls || playback || test) && (
        <>
          <div className="lr-head">
            <div className="lr-choices" role="group" aria-label={t("rpTitle")}>
              {(
                [
                  ["path", t("knOnPath"), Route],
                  ["outline", t("ctOutline"), ListOrdered],
                  ["compare", t("compare"), GitCompare],
                ] as const
              ).map(([key, label, Mark]) => (
                <Button
                  key={key}
                  size="sm"
                  variant="ghost"
                  aria-pressed={mode === key}
                  isDisabled={key === "compare" && (!route || !!scene.omitted)}
                  onPress={() => choose(key)}
                >
                  <Mark />
                  {label}
                </Button>
              ))}
            </div>
            {compare && (
              <SelectionMark label={t("cxDifferences")} caption checked={differences} set={filter} />
            )}
          </div>
          {!linear && (
            <div className="lr-visit">
              {path && !test && (
                <span className="ellipsis" title={path.name}>
                  {path.name}
                </span>
              )}
              {neighbors && (neighbors.previous >= 0 || neighbors.next >= 0) && (
                <Icon
                  label={t("lrPrev")}
                  disabled={neighbors.previous < 0}
                  run={() => inspect(neighbors.previous)}
                >
                  <ChevronLeft />
                </Icon>
              )}
              <strong>
                {t("cpStep")} {at + 1}
                {path && " / " + path.scenes.length}
              </strong>
              {neighbors && (neighbors.previous >= 0 || neighbors.next >= 0) && (
                <Icon label={t("lrNext")} disabled={neighbors.next < 0} run={() => inspect(neighbors.next)}>
                  <ChevronRight />
                </Icon>
              )}
              {jump &&
                blockId &&
                visit !== undefined &&
                at !== (controls?.at ?? selection?.at) &&
                !blocked && (
                  <Button size="sm" variant="ghost" onPress={() => jump(scene.id, blockId, at)}>
                    {t("noteGo")}
                    <ArrowUpRight />
                  </Button>
                )}
              {controls && <small>{t("rpShared")}</small>}
            </div>
          )}
          {blocked &&
            controls &&
            (controls.error ? (
              <div className="lr-warning" role="alert">
                {failure(t, controls.error)}
                <Button size="sm" variant="secondary" onPress={controls.retry}>
                  {t("retry")}
                </Button>
              </div>
            ) : !controls.report ? (
              <Spinner size="sm" aria-label={t("loading")} />
            ) : (
              <div className="lr-warning" role="alert">
                <TriangleAlert />
                <strong>{t("rpBeyond")}</strong>
                {controls.report.stop && <span>{stopLabel(controls.report.stop, t)}</span>}
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    close()
                    controls.open(Math.max(0, through))
                  }}
                >
                  {t(through < 0 ? "rpCheck" : "qaStop")}
                  <ArrowUpRight />
                </Button>
              </div>
            ))}
        </>
      )}
    </div>
  )
  return {
    selector,
    title,
    mode,
    at,
    blocked,
    skip,
    compare,
    differences: compare && differences,
    route: linear ? undefined : route,
    jump,
    writingPath: !!controls,
  }
}

export function LineSource({
  anchor,
  step,
  reading,
  initial,
}: {
  anchor?: Anchor
  step?: number
  reading: ReturnType<typeof useLineReading>
  initial: string
}) {
  const t = useT()
  const { jump, writingPath } = reading
  const beside = writingPath && step === undefined
  if (!anchor) return <small className="lr-initial">{initial}</small>
  const label = [
    t("caVia"),
    step !== undefined ? t("cpStep") + " " + (step + 1) : "",
    anchor.label + " · " + anchor.scene.title,
    t("line") + " " + anchor.line,
  ]
    .filter(Boolean)
    .join(" · ")
  const body = (
    <>
      <span className="lr-caption">
        <span>{label}</span>
        {jump && (beside ? <Columns2 /> : <ArrowUpRight />)}
      </span>
      {anchor.block.text && (
        <span className="lr-quote" dir="auto">
          {anchor.block.text}
        </span>
      )}
    </>
  )
  return jump ? (
    <Button
      size="sm"
      variant="ghost"
      className="lr-origin"
      aria-label={t(beside ? "refAlongside" : "noteGo") + " · " + label}
      onPress={() => jump(anchor.scene.id, anchor.block.id, step)}
    >
      {body}
    </Button>
  ) : (
    <div className="lr-origin">{body}</div>
  )
}
