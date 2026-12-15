import { Button, Spinner } from "@heroui/react"
import { ArrowRight, Check, ChevronDown, Play, TriangleAlert } from "lucide-react"
import { useState, useEffect, useMemo } from "react"
import { call } from "./api"
import { type ArcVisit, type Arrivals, level, sceneName } from "./characterArc"
import { useT, failure } from "./i18n"
import type { CharacterArc, Project } from "./model"
import { sceneStart } from "./outline"
import { Popup } from "./ui"
import { Windowed } from "./Windowed"
export type ArcPath = { project: Project; visits: string[]; path: string[] }

type Props = {
  project: Project
  arc: CharacterArc
  at: ArcVisit
  close: () => void
  follow: (path: ArcPath) => void
  launch: (path: string[], name: string) => void
}
export function ArcPaths({ project, arc, at, close, follow, launch }: Props) {
  const t = useT()
  const [detail, expand] = useState<number>()
  const [attempt, retry] = useState(0)
  const [answer, set] = useState<{ request: object; data?: Arrivals; error?: unknown }>()
  const request = useMemo(
    () => ({ project, arcId: arc.id, sceneId: at.scene.id }),
    [project, arc.id, at.scene.id, attempt],
  )
  useEffect(() => {
    let live = true
    call<Arrivals>("arcPaths", request).then(
      (data) => {
        if (live) set({ request, data })
      },
      (error) => {
        if (live) set({ request, error })
      },
    )
    return () => {
      live = false
    }
  }, [request])
  const { data, error } = answer?.request === request ? answer : {}
  const index = useMemo(() => {
    const names = new Map(project.scenes.map((s, i) => [s.id, sceneName(s, i)]))
    const choices = new Map(project.scenes.flatMap((s) => s.choices.map((c) => [c.id, c] as const)))
    const points = new Map(arc.points.map((p) => [p.sceneId, p]))
    return { names, choices, points, start: sceneStart(project) }
  }, [project, arc])
  const goal = at.point?.expected
  return (
    <Popup wide title={t("caPaths")} close={close}>
      <div className="ca-paths">
        <strong>
          {arc.title} · {sceneName(at.scene, at.index)}
        </strong>
        <p>{t("caPathTip")}</p>
        {goal !== undefined && (
          <p>
            {t("caExpected")} <b>{level(goal)}</b>
          </p>
        )}
        {error ? (
          <div role="alert">
            {failure(t, error)}{" "}
            <Button variant="secondary" size="sm" onPress={() => retry(attempt + 1)}>
              {t("retry")}
            </Button>
          </div>
        ) : !data ? (
          <Spinner aria-label={t("loading")} />
        ) : (
          <>
            {data.truncated && (
              <p role="status" className="ca-warn">
                {t("caPartial")}
              </p>
            )}
            {!data.truncated && !data.states.length && <p>{t("caNone")}</p>}
            {data.states.map((state) => {
              const { value, path, fromSceneId } = state
              const open = detail === value
              const mismatch = goal !== undefined && value !== goal
              const visits = [index.start, ...path.map((id) => index.choices.get(id)!.target)]
              const name = arc.title + " · " + level(value) + " → " + at.scene.title
              return (
                <section key={value} className="ca-arrival">
                  <div className="row">
                    <strong className={mismatch ? "ca-warn" : ""}>{level(value)}</strong>
                    <div className="ca-from">
                      <small>{fromSceneId ? t("caVia") : t("relInitial")}</small>
                      <b>
                        {fromSceneId
                          ? [index.names.get(fromSceneId), index.points.get(fromSceneId)?.title]
                              .filter(Boolean)
                              .join(" · ")
                          : arc.title}
                      </b>
                    </div>
                    {mismatch ? (
                      <span className="ca-warn row">
                        <TriangleAlert size={14} />
                        {t("caMismatch")}
                      </span>
                    ) : goal !== undefined ? (
                      <Check size={16} />
                    ) : null}
                  </div>
                  <div className="row ca-path-tools">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-expanded={open}
                      onPress={() => expand(open ? undefined : value)}
                    >
                      {t("relChoices")} · {visits.length}
                      <ChevronDown />
                    </Button>
                    <span className="spacer" />
                    <Button variant="secondary" size="sm" onPress={() => follow({ project, visits, path })}>
                      {t("caSource")}
                      <ArrowRight />
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onPress={() => {
                        close()
                        launch(path, name)
                      }}
                    >
                      <Play />
                      {t("ctLaunch")}
                    </Button>
                  </div>
                  {open && (
                    <div className="ca-steps">
                      <Windowed label={t("scenes")} items={visits} size={12}>
                        {(id, i) => (
                          <div key={i} className="row">
                            <small>{i + 1}</small>
                            <span>
                              {i > 0 && (
                                <small>{index.choices.get(path[i - 1])?.label || t("continue")} → </small>
                              )}
                              {index.names.get(id)}
                            </span>
                            <b>
                              {i === visits.length - 1
                                ? t("caArrival") + " " + level(value)
                                : index.points.has(id)
                                  ? level(index.points.get(id)!.value)
                                  : ""}
                            </b>
                          </div>
                        )}
                      </Windowed>
                    </div>
                  )}
                </section>
              )
            })}
          </>
        )}
      </div>
    </Popup>
  )
}
