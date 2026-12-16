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
  TriangleAlert,
} from "lucide-react"
import { failure, useT } from "./i18n"
import { Icon, SelectionMark } from "./ui"
import { stopLabel } from "./ScriptPath"
import type { Scene } from "./model"
import type { Anchor } from "./knowledgeTrace"
import type { TestRoute } from "./storyTests"
import type { PathControls } from "./useScriptPath"
import { neighboringVisits, routeToLine, type ReadingMode } from "./lineReadingModel"
import "./line-reading.css"

export type ReadingProps = {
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
  { route: playback, path: controls, jump, close }: ReadingProps,
) {
  const t = useT()
  const [mode, choose] = useState<ReadingMode>(controls || playback ? "path" : "outline")
  const [differences, filter] = useState(false)
  const [visit, inspect] = useState<number>()
  const at = visit ?? controls?.at ?? playback?.path.length ?? 0
  const path = controls?.path
  const through = controls?.through ?? -1
  const neighbors = useMemo(() => path && neighboringVisits(path, at), [path, at])
  const route = useMemo(
    () => (path ? routeToLine(path, scene.id, at, through) : playback),
    [path, at, scene.id, through, playback],
  )
  const linear = mode === "outline"
  const blocked = !linear && !route
  const compare = mode === "compare" && !blocked && !scene.omitted
  const skip = linear && scene.omitted
  const title = t(linear ? "ctOutline" : "knOnPath")
  const selector = (controls || playback) && (
    <div className="lr-context">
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
        {compare && <SelectionMark label={t("cxDifferences")} caption checked={differences} set={filter} />}
      </div>
      {!linear && (
        <div className="lr-visit">
          {path && (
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
          {jump && controls && blockId && visit !== undefined && at !== controls.at && !blocked && (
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
