import { IssueReport, type CheckActions } from "./IssueReport"
import type { Reproduction } from "./issueRoutes"
import { sceneStart } from "./outline"
import { useState, useEffect, useMemo } from "react"
import { Button, Spinner } from "@heroui/react"
import { BookOpen, ArrowRight, ArrowLeft, RotateCcw, Flag, TriangleAlert } from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { sceneLabel, type Analysis, type Project, type Scene } from "./model"
import { Popup } from "./ui"
import { PlayState, type Frame } from "./PlayState"
import "./play-state.css"

type Props = { project: Project; close: () => void }
export function Checks({ project, close, ...actions }: CheckActions & Props) {
  const t = useT()
  const [report, set] = useState<Analysis>(),
    [error, fail] = useState<unknown>()
  useEffect(() => {
    call<Analysis>("analyze", { project }).then(set).catch(fail)
  }, [project])
  return (
    <Popup title={t("checks")} close={close} wide>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {report ? <IssueReport project={project} report={report} {...actions} /> : !error && <Spinner />}
    </Popup>
  )
}

export function Reading({ scene, project }: { scene: Scene; project: Project }) {
  return (
    <article className="screenplay reading">
      <strong>{scene.heading}</strong>
      {scene.blocks.map((b) => (
        <div key={b.id} className={"paragraph " + b.kind}>
          {b.kind === "dialogue" && b.speaker && (
            <b>{project.characters.find((c) => c.id === b.speaker)?.name}</b>
          )}
          <p>{b.text}</p>
        </div>
      ))}
    </article>
  )
}

export function Playback({
  project,
  start,
  close,
  read,
  example,
  go,
}: Props & {
  start: string
  read: (trail: string[]) => void
  example?: Reproduction
  go: (scene: string) => void
}) {
  const t = useT()
  const [path, setPath] = useState<string[]>(example?.path ?? []),
    [frame, show] = useState<Frame>(),
    [error, fail] = useState<unknown>()
  const [origin, begin] = useState(start)
  const [debug, toggle] = useState(!!example),
    [initial, setInitial] = useState<string[]>([])
  const [initialValues, setValues] = useState<Record<string, number>>({})
  useEffect(() => {
    let cancelled = false
    show(undefined)
    fail(null)
    call<Frame>("play", {
      project,
      path,
      start: origin,
      initial,
      ...(Object.keys(initialValues).length ? { initialValues } : {}),
    })
      .then((f) => {
        if (!cancelled) show(f)
      })
      .catch((e) => {
        if (!cancelled) fail(e)
      })
    return () => {
      cancelled = true
    }
  }, [project, path, origin, initial, initialValues])
  const scene = project.scenes.find((s) => s.id === frame?.sceneId)
  const atIssue =
    example &&
    scene?.id === example.issue.sceneId &&
    initial.length === 0 &&
    Object.keys(initialValues).length === 0 &&
    path.length === example.path.length &&
    path.every((id, i) => id === example.path[i])
  const available = useMemo(() => new Set(frame?.available), [frame])
  return (
    <div className="player">
      <div className="row player-tools">
        <Button size="sm" variant="ghost" aria-label={t("returnScript")} onPress={close}>
          <ArrowLeft />
          <span>{t("returnScript")}</span>
        </Button>
        <span className="spacer" />
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("read")}
          isDisabled={!frame}
          onPress={() => frame && read(frame.trail)}
        >
          <BookOpen />
          <span>{t("read")}</span>
        </Button>
        <Button
          size="sm"
          variant={debug ? "primary" : "ghost"}
          aria-label={t("debug")}
          aria-pressed={debug}
          onPress={() => toggle(!debug)}
        >
          <Flag />
          <span>{t("debug")}</span>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t("back")}
          isDisabled={!path.length}
          onPress={() => setPath(path.slice(0, -1))}
        >
          <ArrowLeft />
          <span>{t("back")}</span>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t("restart")}
          onPress={() => {
            begin(sceneStart(project))
            setPath([])
          }}
        >
          <RotateCcw />
          <span>{t("restart")}</span>
        </Button>
      </div>
      <div className="play-shell">
        <div className="page-scroll" key={origin + "-" + path.length}>
          <div className="manuscript">
            {!!error && <p role="alert">{failure(t, error)}</p>}
            {frame && scene ? (
              <>
                {example && (
                  <div className="row check-context">
                    {atIssue && <TriangleAlert size={16} />}
                    <span>
                      {atIssue
                        ? (t(example.issue.code as Key) ?? example.issue.message)
                        : t("checks") +
                          " · " +
                          project.scenes.find((s) => s.id === example.issue.sceneId)?.title}
                    </span>
                    {atIssue ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onPress={() => {
                          close()
                          go(scene.id)
                        }}
                      >
                        {t("issueScene")}
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onPress={() => {
                          begin(start)
                          setPath(example.path)
                          setInitial([])
                          setValues({})
                          toggle(true)
                        }}
                      >
                        <RotateCcw />
                        {t("returnToIssue")}
                      </Button>
                    )}
                  </div>
                )}
                <div className="row scene-no">
                  {t("scene")} {sceneLabel(scene, project.scenes.indexOf(scene))}
                  {frame.flags.length > 0 && (
                    <>
                      <Flag size={14} />
                      {frame.flags.join(", ")}
                    </>
                  )}
                </div>
                <h1>{scene.title}</h1>
                <Reading project={project} scene={scene} />
                {scene.choices
                  .filter((c) => available.has(c.id))
                  .map((c) => (
                    <Button
                      className="player-choice spread"
                      key={c.id}
                      variant="secondary"
                      onPress={() => setPath([...path, c.id])}
                    >
                      {c.label || t("continue")}
                      <ArrowRight />
                    </Button>
                  ))}
                {!frame.available.length && (
                  <p className="end">{t(scene.choices.length ? "noRoute" : "end")}</p>
                )}
              </>
            ) : (
              !error && <Spinner />
            )}
          </div>
        </div>
        {debug && (
          <PlayState
            project={project}
            frame={frame}
            scene={scene}
            initial={initial}
            initialValues={initialValues}
            path={path}
            highlight={atIssue ? example?.issue.choiceIds : undefined}
            rewind={(step) => setPath(path.slice(0, step))}
            flags={(next) => {
              setPath([])
              setInitial(next)
            }}
            apply={(next) => {
              setPath([])
              setValues(next)
            }}
          />
        )}
      </div>
    </div>
  )
}
