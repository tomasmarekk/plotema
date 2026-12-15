import { lazy, Suspense } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowRight, ChevronDown, Play, Route, TriangleAlert } from "lucide-react"
import { useT, type Translate } from "./i18n"
import { number, sceneLabel, type Project, type Choice } from "./model"
import type { Visit, PathStop } from "./scriptPathModel"
import type { PathControls } from "./useScriptPath"
import { Icon } from "./ui"
import "./scriptPath.css"

const Desk = lazy(() => import("./PathDesk"))
export function PathDialog(props: { project: Project; controls: PathControls; edit: (c?: Choice) => void }) {
  const t = useT()
  return (
    <Suspense fallback={<Spinner aria-label={t("loading")} />}>
      <Desk {...props} />
    </Suspense>
  )
}
export function stopLabel(reason: PathStop, t: Translate) {
  return t(
    (
      {
        locked: "qaLocked",
        start: "qaStart",
        missing: "qaMissing",
        moved: "qaMoved",
        redirected: "rpRedirect",
      } as const
    )[reason],
  )
}

export function PathButton({ controls: c }: { controls: PathControls }) {
  const t = useT()
  const stop = c.report?.stop
  const warn = !!(stop || c.error)
  const name = stop ? stopLabel(stop, t) : c.error ? t("rpCheck") : c.path.name
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="flow-collection rp-button"
        data-warn={warn}
        aria-label={t("rpTitle")}
        onPress={() => c.open(stop ? Math.max(0, c.through) : c.at)}
      >
        {warn ? <TriangleAlert /> : <Route />}
        <span className="ellipsis" title={name}>
          {name}
        </span>
        <ChevronDown />
      </Button>
      <Icon label={t("rpPlay")} disabled={c.through < c.at} run={() => c.preview(c.at)}>
        <Play />
      </Icon>
    </>
  )
}

export function PathBoundary({
  controls: c,
  item,
  project,
}: {
  project: Project
  controls: PathControls
  item: Visit
}) {
  const t = useT()
  const { at, index } = item
  const current = project.scenes[index]
  const next = project.scenes[c.visits[at + 1]?.index]
  const id = c.path.route.path[at]
  const choice = id ? current.choices.find((v) => v.id === id) : undefined
  const stop = c.report?.stop
  const broken = !!stop && at >= c.through
  const repeat = item.total > 1 ? t("cpStep") + " " + item.occurrence + " / " + item.total : undefined
  return (
    <div className="rp-bridge" data-warn={broken}>
      <Button
        variant="ghost"
        size="sm"
        aria-label={t("rpTitle") + " · " + number(at) + " · " + current.title}
        onPress={() => c.open(at)}
      >
        {broken ? <TriangleAlert /> : <Route />}
        <span>{number(at)}</span>
        {repeat && <small>{repeat}</small>}
        {broken ? (
          <strong className="ellipsis">{at === c.through ? stopLabel(stop!, t) : t("rpBeyond")}</strong>
        ) : id ? (
          <>
            <strong className="ellipsis">{choice?.label || (choice ? t("continue") : t("qaMissing"))}</strong>
            <ArrowRight />
            <span className="ellipsis">
              {next ? sceneLabel(next, c.visits[at + 1].index) + " · " + next.title : t("qaMoved")}
            </span>
          </>
        ) : (
          <strong className="ellipsis">{current.choices.length ? t("rpNext") : t("ending")}</strong>
        )}
        <ChevronDown />
      </Button>
    </div>
  )
}
