import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  Brain,
  Waypoints,
  ArrowRight,
  BookOpen,
  BookOpenText,
  Captions,
  Check,
  CornerDownRight,
  FlaskConical,
  ListEnd,
  PanelRight,
  Play,
  RotateCcw,
  Undo2,
} from "lucide-react"
import { call, type Failure } from "./api"
import type { SceneContent } from "./draftJournal"
import { failure, useT } from "./i18n"
import { number, type Choice, type Project, type Variable } from "./model"
import { indexPathChoices } from "./PathChoices"
import { BlockedChoice, PlayInspector, type Frame } from "./PlayState"
import { Chapter } from "./ReadingChapter"
import { pathLimit } from "./scriptPathModel"
import { effectLabel, testLabel, variableIndex } from "./stateModel"
import type { TestRoute } from "./storyTests"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import "./play-state.css"
import "./script-playback.css"

const ScriptReadthrough = lazy(() => import("./ScriptReadthrough"))
const ScriptReading = lazy(() => import("./ScriptReading"))
const ScriptSubtitles = lazy(() => import("./ScriptSubtitles"))
const ScriptTests = lazy(() => import("./ScriptTests"))

type Result = Pick<SceneContent, "scene" | "speakers"> & {
  position: number
  frame: Frame
  prior: Record<string, string>
  history?: { titles: Record<string, string>; prompts: Record<string, string> }
  variables?: Variable[]
}
type Step = { scene: string; title: string; choice: string; caption: string }
type Run = Omit<TestRoute, "path"> & { steps: Step[] }
type Source = Run | TestRoute
type View = {
  source: Source
  result: Result
  run: Run
  definitions: Variable[]
  flags: string[]
}
type Props = {
  id: string
  projectTitle: string
  revision: number
  start: string
  initialRoute?: TestRoute
  initialTests?: boolean
  comparison?: { side: "original" | "draft"; insertion?: Parameters<import("./sceneInsert").ApplyInsert>[1] }
  reader?: React.ComponentProps<typeof ScriptReadthrough>
  objective?: { project: Project; path: string[]; stageId?: string }
  witness?: { project: Project; path: string[]; blockId?: string; knowledge: boolean }
  close: () => void
  denied: () => void
  locate: (scene: string, latest?: boolean, block?: string) => void
}

function toRoute(source: Source): TestRoute {
  if ("path" in source) return source
  const { steps, ...selection } = source
  return { ...selection, path: steps.map((s) => s.choice) }
}

// Only keep names for the trace. Scene text, translations and previous
// variable snapshots never accumulate in the client during a run.
function arrived(source: Source, result: Result, previous?: View): View {
  const run: Run =
    "steps" in source
      ? source
      : {
          start: source.start,
          initial: source.initial,
          initialValues: source.initialValues,
          steps: source.path.map((choice, i) => {
            const scene = result.frame.trail[i]
            return {
              scene,
              choice,
              title: result.history?.titles[scene] ?? scene,
              caption: result.history?.prompts[choice] ?? "",
            }
          }),
        }
  const flags = new Set([...(previous?.flags ?? []), ...run.initial, ...result.frame.flags])
  for (const choice of result.scene.choices) {
    for (const field of [choice.condition, choice.effect]) {
      const name = field.trim().replace(/^!/, "")
      if (name) flags.add(name)
    }
  }
  return {
    run,
    source,
    result,
    definitions: result.variables ?? previous?.definitions ?? [],
    flags: Array.from(flags),
  }
}

export default function ScriptPlayback({ id, projectTitle, revision, start, initialRoute, initialTests, comparison, reader, witness, objective, close, locate, denied }: Props) {
  const t = useT()
  const [view, present] = useState<View>()
  const [tests, testing] = useState(!!initialTests)
  const [reading, openReader] = useState(false)
  const [subtitles, caption] = useState(false)
  const [ledger, read] = useState<"knowledge" | "world">()
  const rehearsal = objective ?? witness
  const [next, send] = useState<Source>(initialRoute ?? (rehearsal ? {
    start, path: rehearsal.path, initial: [], initialValues: {},
  } : {
    start,
    initial: [],
    initialValues: {},
    steps: [],
  }))
  const [issue, fail] = useState<unknown>()
  const [inspect, toggle] = useState(() => !!objective || window.matchMedia("(min-width: 821px)").matches)
  const paper = useRef<HTMLDivElement>(null)
  const controls = useRef<HTMLElement>(null)
  const reject = useEffectEvent(denied)
  const leave = useEffectEvent(close)
  useEffect(() => {
    if (tests || subtitles || ledger || reading) return
    // A tooltip can briefly own Escape after focus returns to the page.
    // Keep nested dialogs in control of their own keyboard interaction.
    function escape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        !(event.target instanceof Element) ||
        !event.target.closest('[role="dialog"]')?.classList.contains("script-playback")
      )
        return
      event.preventDefault()
      event.stopPropagation()
      leave()
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [tests, subtitles, ledger, reading])
  const insertion = comparison?.insertion
  const setup = !view
  const ready = view?.source === next && !issue
  useEffect(() => {
    // The empty project entry is resolved to a concrete scene ID by Rust.
    if (ready) return
    let active = true
    let timer: number | undefined
    const route = toRoute(next)
    async function load(attempt: number) {
      try {
        const result = await call<Result | { pending: true }>(insertion ? "scriptRoutePlay" : "scriptPlay", {
          ...(insertion && { insertion: { id, revision, ...insertion } }),
          id,
          revision,
          route,
          history: "path" in next ? true : undefined,
          setup,
          background: attempt < 20,
        })
        if (!active) return
        if ("pending" in result) {
          timer = window.setTimeout(() => void load(attempt + 1), Math.min(250, 80 + 40 * attempt))
          return
        }
        present((previous) => arrived(next, result, previous))
      } catch (error) {
        if (!active) return
        if ((error as Failure)?.code === "forbidden") reject()
        else fail(error)
      }
    }
    void load(0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [id, revision, next, setup, ready, insertion])

  useLayoutEffect(() => {
    if (!ready) return
    paper.current?.scrollTo(0, 0)
    paper.current?.focus({ preventScroll: true })
  }, [view, ready])

  const run = view?.run
  const scene = view?.result.scene
  const stale = (issue as Failure)?.code === "conflict"
  const play = (attempt: Source) => {
    fail(undefined)
    send(attempt)
    if (window.matchMedia("(max-width: 820px)").matches) toggle(false)
  }
  const rewind = (index: number) => {
    if (run && ready && index < run.steps.length) play({ ...run, steps: run.steps.slice(0, index) })
  }
  const reset = (changes: Partial<Omit<Run, "steps">>) => {
    if (run && ready) play({ ...run, ...changes, steps: [] })
  }
  const choose = (choice: Choice) => {
    if (
      !ready ||
      !run ||
      !scene ||
      !view.result.frame.available.includes(choice.id) ||
      run.steps.length >= pathLimit
    )
      return
    const step = {
      scene: scene.id,
      title: scene.title,
      choice: choice.id,
      caption: choice.label,
    }
    play({ ...run, steps: [...run.steps, step] })
  }
  return (
    <Modal.Backdrop
      isOpen
      isKeyboardDismissDisabled={tests || subtitles || !!ledger || reading}
      onOpenChange={(visible) => {
        if (!visible && !tests && !subtitles && !ledger && !reading) close()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="script-playback" aria-label={t("playback")}>
          <header className="row">
            <Icon label={t(comparison ? "cxReturn" : objective ? "objReturn" : witness ? witness.knowledge ? "knReturn" : "wctReturn" : "back")} run={close}>
              <ArrowLeft />
            </Icon>
            {comparison && <small>{t(comparison.side === "draft" ? "draft" : "cxOriginal")}</small>}
            <strong className="ellipsis">{scene?.title ?? t("playback")}</strong>
            {run && (
              <small aria-live="polite">
                {t("qaStep")} {number(run.steps.length)}
              </small>
            )}
            <span className="spacer" />
            <Icon label={t("first")} disabled={!ready} run={() => reset({ start: "" })}>
              <Play />
            </Icon>
            <Icon label={t("restart")} disabled={!ready || !run?.steps.length} run={() => reset({})}>
              <RotateCcw />
            </Icon>
            <Icon
              label={t("undo")}
              disabled={!ready || !run?.steps.length}
              run={() => rewind(run!.steps.length - 1)}
            >
              <Undo2 />
            </Icon>
            {!comparison && (
              <>
                <Icon label={t("knInspect")} disabled={!ready || !scene?.blocks.length} run={() => read("knowledge")}>
                  <Brain />
                </Icon>
                <Icon label={t("wctInspect")} disabled={!ready || !scene?.blocks.length} run={() => read("world")}>
                  <Waypoints />
                </Icon>
                {reader && (
                  <Icon label={t("read") + " · " + t("trace")} disabled={!ready} run={() => openReader(true)}>
                    <BookOpenText />
                  </Icon>
                )}
                <Icon label={t("tmSubtitles")} disabled={!ready} run={() => caption(true)}>
                  <Captions />
                </Icon>
                <Button
                  size="sm"
                  variant="tertiary"
                  aria-label={t("storyTests")}
                  isDisabled={!ready}
                  onPress={() => testing(true)}
                >
                  <FlaskConical size={15} />
                  <span>{t("storyTests")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={t("spToScript")}
                  isDisabled={!ready}
                  onPress={() => scene && locate(scene.id)}
                >
                  <BookOpen size={15} />
                  <span>{t("spToScript")}</span>
                </Button>
              </>
            )}
            <Button
              size="sm"
              isIconOnly
              variant={inspect ? "tertiary" : "ghost"}
              aria-label={t("debug")}
              aria-pressed={inspect}
              isDisabled={!ready}
              onPress={() => toggle(!inspect)}
            >
              <PanelRight size={16} />
            </Button>
          </header>
          {issue ? (
            <div className="pg-message" role="alert">
              <p>{stale ? t("pgChanged") : failure(t, issue)}</p>
              <Button
                variant="secondary"
                onPress={() => (stale ? locate(scene?.id ?? start, true) : play({ ...next }))}
              >
                {t(stale ? comparison ? "cxReturn" : "latest" : "retry")}
              </Button>
            </div>
          ) : !view ? (
            <div className="pg-message" role="status">
              <Spinner aria-label={t("loading")} />
              {t("loading")}
            </div>
          ) : (
            <>
              {!ready && (
                <div className="pp-wait" role="status">
                  <Spinner size="sm" aria-label={t("loading")} />
                </div>
              )}
              <div className="pp-layout" data-inspect={inspect} aria-busy={!ready} inert={!ready}>
                <Page
                  view={view}
                  objective={objective}
                  inspect={inspect}
                  paper={paper}
                  controls={controls}
                  choose={choose}
                  rewind={rewind}
                  reset={reset}
                />
              </div>
              {ledger && (
                <Suspense fallback={<Spinner className="pp-wait" aria-label={t("loading")} />}>
                  <ScriptReading
                    id={id} title={projectTitle} revision={revision}
                    scene={view.result.scene} route={toRoute(view.run)}
                    draft={witness?.project} blockId={witness?.blockId} world={ledger === "world"}
                    denied={denied} close={() => read(undefined)}
                  />
                </Suspense>
              )}
              {reading && reader && (
                <Suspense fallback={<Spinner className="pp-wait" aria-label={t("loading")} />}>
                  <ScriptReadthrough
                    {...reader}
                    trail={view.result.frame.trail}
                    denied={denied}
                    close={(reload) => {
                      openReader(false)
                      if (reload) locate(view.result.scene.id, true)
                    }}
                    jump={(target, block) => {
                      close()
                      reader.jump(target, block)
                    }}
                  />
                </Suspense>
              )}
              {subtitles && (
                <Suspense fallback={<Spinner className="pp-wait" aria-label={t("loading")} />}>
                  <ScriptSubtitles
                    id={id}
                    title={projectTitle}
                    revision={revision}
                    trail={view.result.frame.trail}
                    close={() => caption(false)}
                    denied={denied}
                  />
                </Suspense>
              )}
              {tests && (
                <Suspense fallback={<Spinner className="pp-wait" aria-label={t("loading")} />}>
                  <ScriptTests
                    id={id}
                    projectTitle={projectTitle}
                    revision={revision}
                    route={toRoute(view.run)}
                    definitions={view.definitions}
                    close={() => testing(false)}
                    denied={denied}
                    latest={() => locate(scene?.id ?? start, true)}
                    locate={(target, block) => locate(target, false, block)}
                    restore={(route) => {
                      testing(false)
                      play(route)
                    }}
                  />
                </Suspense>
              )}
            </>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function Page({
  view,
  objective,
  inspect,
  paper,
  controls,
  choose,
  rewind,
  reset,
}: {
  view: View
  objective?: Props["objective"]
  inspect: boolean
  paper: React.RefObject<HTMLDivElement | null>
  controls: React.RefObject<HTMLElement | null>
  choose: (choice: Choice) => void
  rewind: (index: number) => void
  reset: (changes: Partial<Omit<Run, "steps">>) => void
}) {
  const t = useT()
  const { run, result, definitions, flags } = view
  const { scene, speakers, frame, prior, position } = result
  const path = run.steps.map((s) => s.choice)
  const titles = new Map(run.steps.map((s) => [s.scene, s.title]))
  titles.set(scene.id, scene.title)
  const captions = new Map(run.steps.map((s) => [s.choice, s.caption || t("continue")]))
  const names = new Map(Object.entries(prior).map(([id, name]) => [id, name || t("continue")]))
  for (const s of run.steps) names.set(s.choice, s.title + " · " + captions.get(s.choice))
  const history = indexPathChoices(names, path, frame.taken)
  const variables = variableIndex(definitions)
  const locks = new Map(frame.blocked.map((r) => [r.id, r]))
  const limit = path.length >= pathLimit
  return (
    <>
      <div className="pg-scroll" ref={paper} role="region" aria-label={t("playback") + " · " + scene.title} tabIndex={0}>
        <div className="read-page">
          {scene.blocks.length > 12 && !!scene.choices.length && (
            <Button
              size="sm"
              variant="ghost"
              className="pp-skip"
              onPress={() => {
                controls.current?.focus()
                controls.current?.scrollIntoView({ block: "start" })
              }}
            >
              <ListEnd size={15} />
              {t("choices")} · {scene.choices.length}
            </Button>
          )}
          <Chapter
            scene={scene}
            index={position}
            cast={new Map(Object.entries(speakers))}
            numbered={false}
            visits={false}
          />
          <section
            className="pp-menu"
            ref={controls}
            tabIndex={-1}
            aria-label={t("choices")}
            key={path.length}
          >
            <div className="row spread">
              <h2>{t(!scene.choices.length ? "end" : !frame.available.length ? "noRoute" : "choices")}</h2>
              {!!scene.choices.length && (
                <small>
                  {frame.available.length} / {scene.choices.length}
                </small>
              )}
            </div>
            {limit && <p role="alert">{t("rpLimit")}</p>}
            <Windowed items={scene.choices} size={12} label={t("choices")}>
              {(choice) => {
                const blocked = locks.get(choice.id)
                if (blocked)
                  return (
                    <BlockedChoice
                      key={choice.id}
                      reason={blocked}
                      choice={choice}
                      variables={variables}
                      values={frame.values}
                      history={history}
                      rewind={rewind}
                    />
                  )
                const tests =
                  choice.logic?.tests.map((rule) => testLabel(variables.get(rule.variable)!, rule, t)) ?? []
                const effects =
                  choice.logic?.effects.map((rule) => effectLabel(variables.get(rule.variable)!, rule, t)) ??
                  []
                const conditions = [
                  choice.once && t("hpOnce"),
                  choice.condition,
                  tests.length
                    ? (tests.length > 1
                        ? t(choice.logic?.mode === "any" ? "anyTests" : "allTests") + " · "
                        : "") + tests.join(" · ")
                    : "",
                  choice.prior &&
                    t(choice.prior.mode === "any" ? "hcAny" : "hcAll") +
                      " · " +
                      choice.prior.tests
                        .map(
                          (test) =>
                            (names.get(test.choice) ?? test.choice) +
                            " (" +
                            t(test.taken ? "hcTaken" : "hcUntaken") +
                            ")",
                        )
                        .join(" · "),
                ].filter(Boolean)
                if (choice.effect) effects.unshift(choice.effect)
                return (
                  <div className="pp-action" key={choice.id}>
                    <Button variant="secondary" isDisabled={limit} onPress={() => choose(choice)}>
                      <bdi>{choice.label || t("continue")}</bdi>
                      <ArrowRight size={16} />
                    </Button>
                    {conditions.length > 0 && (
                      <small>
                        <Check size={13} aria-label={t("condition")} />
                        <bdi>{conditions.join(" · ")}</bdi>
                      </small>
                    )}
                    {effects.length > 0 && (
                      <small>
                        <CornerDownRight size={13} aria-label={t("effect")} />
                        <bdi>{effects.join(" · ")}</bdi>
                      </small>
                    )}
                  </div>
                )
              }}
            </Windowed>
          </section>
        </div>
      </div>
      {inspect && (
        <PlayInspector
          project={objective?.project}
          stageId={objective?.stageId}
          inlineLocks
          scene={scene}
          frame={frame}
          definitions={definitions}
          names={flags}
          history={history}
          titles={titles}
          captions={captions}
          initial={run.initial}
          initialValues={run.initialValues}
          path={path}
          rewind={rewind}
          flags={(initial) => reset({ initial })}
          apply={(initialValues) => reset({ initialValues })}
        />
      )}
    </>
  )
}
