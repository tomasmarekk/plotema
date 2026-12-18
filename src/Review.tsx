import type { ScriptPath } from "./scriptPathModel"
import { Emphasized } from "./Emphasized"
import { ObjectiveJournal } from "./ObjectiveJournal"
import { IssueReport, type CheckActions } from "./IssueReport"
import type { Reproduction } from "./issueRoutes"
import { sceneStart } from "./outline"
import { lazy, Suspense, useState, useEffect, useMemo, useLayoutEffect, useRef } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  BookOpen,
  FilePenLine,
  Brain,
  Waypoints,
  ArrowRight,
  ArrowLeft,
  RotateCcw,
  Flag,
  TriangleAlert,
  ListChecks,
  StepForward,
} from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { sceneLabel, type Analysis, type Project, type Scene } from "./model"
import { Popup } from "./ui"
import { PlayState, type Frame } from "./PlayState"
import type { TestPlay, TestRoute } from "./storyTests"
import { CaptureTest, type Capture } from "./CaptureTest"
import "./play-state.css"

const WorldAtLine = lazy(() => import("./WorldAtLine"))
const KnowledgeLedger = lazy(() => import("./KnowledgeLedger"))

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
          <p>
            <Emphasized text={b.text} emphasis={b.emphasis} />
          </p>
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
  write,
  example,
  test,
  flush,
  onTests,
  fromTests,
  fromPath,
  fromMap,
  fromObjectives,
  fromKnowledge,
  worldBlock,
  storyReturn,
  fromConversations,
  previewChoice,
  previewReturn,
  onCaptured,
  go,
}: Props & {
  start: string
  read?: (trail: string[]) => void
  write?: (path: ScriptPath) => void
  previewChoice?: string
  previewReturn?: Key
  example?: Reproduction
  test?: TestPlay
  flush?: () => Promise<Project>
  onTests?: (id?: string) => void
  fromTests?: boolean
  fromPath?: boolean
  fromMap?: boolean
  fromObjectives?: boolean
  fromKnowledge?: boolean
  worldBlock?: string
  storyReturn?: "ctReturn" | "btcReturn"
  fromConversations?: boolean
  onCaptured?: (id: string) => void
  go?: (scene: string) => void
}) {
  const t = useT()
  const [inspect, setInspect] = useState(false)
  const [showWorld, inspectWorld] = useState(false)
  const [route, setRoute] = useState<TestRoute>(
    () => test?.route ?? { start, path: example?.path ?? [], initial: [], initialValues: {} },
  )
  const { path, initial, initialValues } = route
  const origin = route.start || sceneStart(project)
  const setPath = (path: string[]) => setRoute({ ...route, path })
  const [debug, toggle] = useState(!!example || !!test)
  const [capture, record] = useState<Capture>()
  // Associate a frame with the exact request that produced it. A route change
  // must immediately stop Read and Save from using the preceding response.
  const [result, receive] = useState<{ project: Project; route: TestRoute; frame?: Frame; error?: unknown }>()
  const valid = result?.project === project && result.route === route
  const frame = valid ? result.frame : undefined
  const error = valid ? result.error : undefined
  useEffect(() => {
    let cancelled = false
    call<Frame>("play", {
      project,
      path,
      start: origin,
      initial,
      ...(Object.keys(initialValues).length ? { initialValues } : {}),
    })
      .then((f) => {
        if (!cancelled) receive({ project, route, frame: f })
      })
      .catch((e) => {
        if (!cancelled) receive({ project, route, error: e })
      })
    return () => {
      cancelled = true
    }
  }, [project, route])
  const scene = project.scenes.find((s) => s.id === frame?.sceneId)
  const page = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (!previewChoice) return
    // A turn removes the focused choice before the next scene arrives.
    // Keep keyboard events in the preview even while loading a new frame.
    const target = heading.current ?? page.current
    if (!frame || document.activeElement === page.current) target?.focus({ preventScroll: true })
  }, [previewChoice, route, frame])
  const atIssue =
    example &&
    scene?.id === example.issue.sceneId &&
    initial.length === 0 &&
    Object.keys(initialValues).length === 0 &&
    path.length === example.path.length &&
    path.every((id, i) => id === example.path[i])
  const available = useMemo(() => new Set(frame?.available), [frame])
  const limited = frame?.blocked.some((b) => b.consumed || b.priorFailed?.length)
  const inspecting =
    !!worldBlock ||
    fromPath ||
    !!previewChoice ||
    fromKnowledge ||
    fromMap ||
    fromObjectives ||
    !!storyReturn ||
    fromConversations
  const backToTests = !inspecting && (test || fromTests) && onTests
  const backLabel = t(
    previewChoice || previewReturn
      ? previewReturn ?? "cxReturn"
      : backToTests
        ? "qaReturn"
        : fromObjectives
          ? "objReturn"
          : fromMap
            ? "relReturn"
            : worldBlock
              ? "wctReturn"
              : fromKnowledge
                ? "knReturn"
                : storyReturn
                  ? storyReturn
                  : fromConversations
                    ? "conversations"
                    : "returnScript",
  )
  const samePrefix =
    test &&
    route.start === test.route.start &&
    initial === test.route.initial &&
    initialValues === test.route.initialValues &&
    path.every((id, i) => id === test.route.path[i])
  const next = samePrefix && test.route.path[path.length]
  const returned = samePrefix && path.length === test.route.path.length
  return (
    <div className="player">
      <div className="row player-tools">
        <Button
          size="sm"
          variant="ghost"
          aria-label={backLabel}
          onPress={() => (backToTests ? backToTests() : close())}
        >
          {previewReturn && !previewChoice ? <ListChecks /> : <ArrowLeft />}
          <span>{backLabel}</span>
        </Button>
        <span className="spacer" />
        {flush && onTests && (
          <Button
            size="sm"
            variant="ghost"
            className="capture-action"
            aria-label={t("qaCapture")}
            isDisabled={!frame || !scene || !!capture}
            onPress={() => frame && scene && record({ project, route, frame })}
          >
            <ListChecks />
            <span>{t("qaCapture")}</span>
          </Button>
        )}
        {write && (
          <Button
            size="sm"
            variant="ghost"
            className="rp-launch"
            aria-label={t("rpEdit")}
            isDisabled={!frame}
            onPress={() =>
              frame && write({ name: returned ? test!.name : t("trace"), route, scenes: frame.trail })
            }
          >
            <FilePenLine />
            <span>{t("rpEdit")}</span>
          </Button>
        )}
        {read && (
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
        )}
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
          onPress={() => setRoute({ ...route, start: test?.route.start ?? "", path: [] })}
        >
          <RotateCcw />
          <span>{t("restart")}</span>
        </Button>
      </div>
      {test && (
        <div className="replay-tools">
          <ListChecks size={16} />
          <strong className="ellipsis" title={test.name}>
            {test.name}
          </strong>
          <small>
            {t("qaSteps")} · {path.length}
          </small>
          {!!next && (
            <Button
              size="sm"
              variant="secondary"
              aria-label={t("qaNextStep")}
              isDisabled={!available.has(next)}
              onPress={() => setPath([...path, next])}
            >
              <StepForward />
              <span>{t("qaNextStep")}</span>
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-label={t(inspecting ? "returnToIssue" : "qaReplay")}
            isDisabled={!!returned}
            onPress={() => {
              setRoute(test.route)
              toggle(true)
            }}
          >
            <RotateCcw />
            <span>{t(inspecting ? "returnToIssue" : "qaReplay")}</span>
          </Button>
        </div>
      )}
      <div className="play-shell">
        <div
          ref={page}
          tabIndex={previewChoice ? -1 : undefined}
          className="page-scroll"
          key={origin + "-" + path.length}
        >
          <div className="manuscript">
            {!!error && <p role="alert">{failure(t, error)}</p>}
            {frame && scene ? (
              <>
                {example && go && (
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
                          setRoute({ start, path: example.path, initial: [], initialValues: {} })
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
                <h1 ref={heading} tabIndex={previewChoice ? -1 : undefined}>
                  {scene.title}
                </h1>
                {Boolean(project.facts?.length && scene.blocks.length) && (
                  <Button variant="secondary" size="sm" onPress={() => setInspect(true)}>
                    <Brain />
                    {t("knInspect")}
                  </Button>
                )}
                {Boolean(project.worldTracks?.length && scene.blocks.length) && (
                  <Button size="sm" variant="secondary" onPress={() => inspectWorld(true)}>
                    <Waypoints />
                    {t("wctInspect")}
                  </Button>
                )}
                <Reading project={project} scene={scene} />
                <ObjectiveJournal entries={frame.journal} project={project} />
                {scene.choices
                  .filter((c) => available.has(c.id))
                  .map((c) => (
                    <Button
                      className="player-choice spread"
                      data-tested={previewChoice === c.id || undefined}
                      key={c.id}
                      variant="secondary"
                      aria-label={c.label || t("continue")}
                      onPress={() => setPath([...path, c.id])}
                    >
                      <bdi>{c.label || t("continue")}</bdi>
                      {debug && c.once && <small>{t("hpOnce")}</small>}
                      <ArrowRight />
                    </Button>
                  ))}
                {!frame.available.length &&
                  (limited ? (
                    <div className="hp-end">
                      <p role="status">{t("hpUnavailable")}</p>
                      {!debug && (
                        <Button variant="secondary" size="sm" onPress={() => toggle(true)}>
                          <Flag size={14} />
                          {t("blockedChoices")}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <p className="end">{t(scene.choices.length ? "noRoute" : "end")}</p>
                  ))}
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
            stageId={returned ? test?.stageId : undefined}
            scene={scene}
            initial={initial}
            initialValues={initialValues}
            path={path}
            highlight={previewChoice ? [previewChoice] : atIssue ? example?.issue.choiceIds : undefined}
            rewind={(step) => setPath(path.slice(0, step))}
            flags={(next) => setRoute({ ...route, path: [], initial: next })}
            apply={(next) => setRoute({ ...route, path: [], initialValues: next })}
          />
        )}
      </div>
      {showWorld && scene && frame && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <WorldAtLine
            project={project}
            scene={scene}
            initialBlock={returned ? worldBlock : undefined}
            route={route}
            close={() => inspectWorld(false)}
          />
        </Suspense>
      )}
      {inspect && scene && frame && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <KnowledgeLedger project={project} scene={scene} route={route} close={() => setInspect(false)} />
        </Suspense>
      )}
      {capture && flush && onTests && (
        <CaptureTest
          capture={capture}
          current={project}
          flush={flush}
          savedTest={fromTests ? onCaptured : undefined}
          view={fromTests && onCaptured ? () => onTests() : onTests}
          close={() => record(undefined)}
        />
      )}
    </div>
  )
}
