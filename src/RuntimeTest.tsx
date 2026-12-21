import { ObjectiveJournal } from "./ObjectiveJournal"
import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  GitBranch,
  Languages,
  LockKeyhole,
  RotateCcw,
  TriangleAlert,
  Upload,
} from "lucide-react"
import { call } from "./api"
import { readRoute, type Context, type Note } from "./reader/offline"
import { PlaytestFeedback, type ReturnedPlaytest, type StartDiscussion } from "./PlaytestFeedback"
import { useT, failure } from "./i18n"
import { Icon, Menu, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { choiceLabels, unmetPrior, valueLabel, variableIndex } from "./stateModel"
import { PathChoices, PriorFailures, usePathChoices } from "./PathChoices"
import { sceneStart } from "./outline"
import { type Project, sceneLabel } from "./model"
import { CopyText } from "./BuildReport"
import { cueTime, runtimeInput, type BuildOptions, type DeliveryIndex, type Step } from "./deliveryModel"

export function RuntimeTest({
  project,
  index,
  options,
  initial,
  sha256,
  go,
  localize,
  playtest,
  keepPlaytest,
  draft,
  failed,
}: {
  failed?: (error: unknown) => void
  playtest?: ReturnedPlaytest
  keepPlaytest: (playtest?: ReturnedPlaytest) => void
  draft?: StartDiscussion
  project: Project
  index: DeliveryIndex
  options: BuildOptions
  initial: string
  sha256: string
  go: (scene: string, id?: string) => void
  localize: (locale: string, id: string, sceneId?: string) => void
}) {
  const t = useT(),
    [locale, set] = useState(
      playtest?.locale ?? (options.locales.includes(initial.toLowerCase()) ? initial.toLowerCase() : ""),
    )
  const [path, travel] = useState<string[]>(playtest?.path ?? []),
    [conditions, show] = useState(true)
  const input = useRef<HTMLInputElement>(null)
  const [file, selectFile] = useState<File>()
  const [routeError, warn] = useState("")
  const [retry, again] = useState(0)
  const [result, display] = useState<{
    path: string[]
    locale: string
    retry: number
    step?: Step
    error?: unknown
  }>()
  const valid = result?.path === path && result.locale === locale && result.retry === retry
  const step = valid ? result.step : undefined
  const ready = new Set(step?.available)
  const history = usePathChoices(project, path, step?.taken, locale, options.requireFinal, step?.choiceLabels)
  const vars = useMemo(() => variableIndex(project.variables), [project.variables])
  const trail = useMemo(
    () => [options.startSceneId || sceneStart(project), ...path.map((id) => index.choices.get(id)!.target)],
    [project, options.startSceneId, index, path],
  )
  const active = index.scenes.get(trail.at(-1)!)!
  const back = (n: number) => travel(path.slice(0, n))
  const selected = playtest?.notes.find((n) => n.path === path && n.locale === locale)
  const focus = useRef<HTMLDivElement>(null)
  const requestFocus = useRef(false)
  const [visitNumber, markVisit] = useState(0)
  const [reportNumber, markReport] = useState(0)
  function replay(visit: Pick<Note, "path" | "locale">) {
    warn("")
    set(visit.locale)
    travel(visit.path)
    // Revisiting the same note must also restore its page after manual paging.
    requestFocus.current = true
    markVisit((n) => n + 1)
  }
  useEffect(() => {
    if (!requestFocus.current || !step) return
    const container = focus.current
    const mark = container?.querySelector("[data-note]") ?? container?.querySelector("h2")
    mark?.scrollIntoView({ block: "center" })
    requestFocus.current = false
  }, [step, visitNumber])
  // Never show an untrusted route in the inspector. Replay into a separate
  // result, and leave the current path intact on failure or renewed navigation.
  useEffect(() => {
    if (!file) return
    let active = true
    readRoute(file, sha256, options.locales)
      .then(async ({ path, locale, notes }) => {
        const feedback = notes ? { sha256, notes } : undefined
        const step = await call<Step & { contexts?: Context[] }>(
          project.paged ? "scriptRuntimePlay" : "runtimePlay",
          {
            ...runtimeInput(project),
            options,
            path,
            locale,
            feedback,
          },
        )
        const contexts = step.contexts
        if (notes && contexts?.length !== notes.length) throw Error("invalid")
        if (active) {
          markReport((n) => n + 1)
          keepPlaytest(notes && contexts ? { sha256, path, locale, notes, contexts } : undefined)
          display({ path, locale, retry, step })
          set(locale)
          travel(path)
        }
      })
      .catch((e) => {
        if (active) failed?.(e)
        if (active) warn(t(e instanceof Error && e.message === "mismatch" ? "rdWrong" : "rdInvalid"))
      })
      .finally(() => {
        if (active) selectFile(undefined)
      })
    return () => {
      active = false
    }
  }, [file, project, options, sha256, retry, t, keepPlaytest])
  useEffect(() => {
    if (valid) return
    let active = true
    call<Step>(project.paged ? "scriptRuntimePlay" : "runtimePlay", {
      ...runtimeInput(project),
      options,
      path,
      locale,
    })
      .then((step) => {
        if (active) display({ path, locale, retry, step })
      })
      .catch((error) => {
        if (!active) return
        failed?.(error)
        display({ path, locale, retry, error })
      })
    return () => {
      active = false
    }
  }, [project, options, path, locale, retry, valid])
  return (
    <div className="dl-test" aria-busy={!!file}>
      <article inert={!!file}>
        <div className="dl-row dl-test-tools">
          <Icon label={t("rtRestart")} disabled={!path.length} run={() => back(0)}>
            <RotateCcw />
          </Icon>
          <Icon label={t("back")} disabled={!path.length} run={() => back(path.length - 1)}>
            <ArrowLeft />
          </Icon>
          <Menu
            label={t("language")}
            select={(v) => set(v === "-" ? "" : v)}
            items={[{ id: "-", label: t("revSource") }, ...options.locales.map((id) => ({ id, label: id }))]}
          >
            <Languages />
            {locale || t("revSource")}
            <ChevronDown />
          </Menu>
          <span className="spacer" />
          <SelectionMark label={t("rtShow")} caption checked={conditions} set={show} />
          <Icon label={t("issueScene")} run={() => go(active.scene.id)}>
            <ArrowUpRight />
          </Icon>
        </div>
        <div className="dl-transcript" ref={focus} key={path.length + "-" + visitNumber}>
          <div>
            <div className="dl-row">
              <small>
                {t("scene")} {sceneLabel(active.scene, active.index)}
              </small>
              <code className="ellipsis">{active.scene.id}</code>
            </div>
            <h2 data-note={selected?.kind === "scene" || undefined}>{active.scene.title}</h2>
            {valid && result.error ? (
              <p role="alert">
                {failure(t, result.error)}
                <Button onPress={() => again(retry + 1)}>{t("retry")}</Button>
              </p>
            ) : !step ? (
              <Spinner aria-label={t("loading")} />
            ) : (
              <>
                {!step.lines.length && <p>{t("rtNoSpeech")}</p>}
                <Windowed
                  label={t("lines")}
                  items={step.lines}
                  size={80}
                  initialIndex={step.lines.findIndex((l) => l.id === selected?.target)}
                >
                  {(line) => {
                    const speaker = index.cast.get(line.speaker),
                      listener = index.cast.get(line.listener ?? "")
                    return (
                      <div
                        className="dl-cue"
                        key={line.id}
                        data-note={(selected?.kind === "line" && line.id === selected.target) || undefined}
                      >
                        <time title={line.id}>{cueTime(line.startMs)}</time>
                        <div>
                          <b>
                            {speaker && <i style={{ background: speaker.color }} />}
                            {speaker?.name || t(line.kind)}
                            {listener && " → " + listener.name}
                          </b>
                          <p dir="auto">{line.text || t("emptyBlock")}</p>
                          {line.fallback && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="dl-warn"
                              onPress={() => localize(locale, line.id, active.scene.id)}
                            >
                              <TriangleAlert />
                              {t("revSource")} · {t("runtimeText")}
                            </Button>
                          )}
                        </div>
                        <Icon label={t("edit") + " · " + line.id} run={() => go(step.sceneId, line.id)}>
                          <ArrowUpRight />
                        </Icon>
                      </div>
                    )
                  }}
                </Windowed>
                <div className="dl-branches">
                  {step.status === "ending" ? (
                    <h3>
                      <CheckCircle2 />
                      {t("ending")}
                    </h3>
                  ) : step.status === "blocked" ? (
                    <h3 className="dl-warn">
                      <LockKeyhole />
                      {t("rtNoMore")}
                    </h3>
                  ) : (
                    <h3>{t("choices")}</h3>
                  )}
                  <Windowed
                    label={t("choices")}
                    size={36}
                    items={step.choices}
                    initialIndex={step.choices.findIndex((c) => c.id === selected?.target)}
                  >
                    {(choice) => {
                      const source = index.choices.get(choice.id)!
                      const locked = !ready.has(choice.id)
                      const failures = locked && conditions ? unmetPrior(source, history.first) : []
                      const consumed = source.once && history.first.has(choice.id)
                      const { condition, effect } = choiceLabels(
                        failures.length || consumed
                          ? {
                              ...source,
                              once: source.once && !consumed,
                              prior: failures.length ? undefined : source.prior,
                            }
                          : source,
                        vars,
                        t,
                        history.names,
                      )
                      const caption = choice.text || t("continue")
                      return (
                        <div
                          key={choice.id}
                          data-choice={choice.id}
                          className="dl-option"
                          data-note={
                            (selected?.kind === "choice" && choice.id === selected.target) || undefined
                          }
                        >
                          <div className="dl-row">
                            <Button
                              variant="secondary"
                              aria-label={caption}
                              isDisabled={locked || path.length >= 100000}
                              onPress={() => travel([...path, choice.id])}
                            >
                              {locked ? <LockKeyhole /> : <GitBranch />}
                              <span dir="auto">{caption}</span>
                            </Button>
                            <Icon
                              label={t("editChoice") + " · " + caption}
                              run={() => go(step.sceneId, choice.id)}
                            >
                              <ArrowUpRight />
                            </Icon>
                          </div>
                          {conditions && (
                            <PriorFailures
                              history={history}
                              rewind={back}
                              choice={source}
                              consumed={consumed}
                              failed={failures}
                            />
                          )}
                          {conditions && (
                            <small>
                              {[
                                condition && t("condition") + " " + condition,
                                effect && t("effect") + " " + effect,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </small>
                          )}
                          {choice.fallback && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="dl-warn"
                              onPress={() => localize(locale, choice.id, active.scene.id)}
                            >
                              <TriangleAlert />
                              {t("revSource")} · {t("runtimeText")}
                            </Button>
                          )}
                        </div>
                      )
                    }}
                  </Windowed>
                </div>
              </>
            )}
          </div>
        </div>
      </article>
      <aside className="dl-debug" inert={!!file}>
        <section>
          <div className="dl-row">
            <h3>
              {t("rtTrace")} · {trail.length}
            </h3>
            <span className="spacer" />
            <CopyText label={t("rtRoute")} text={path.length ? JSON.stringify(path) : ""} />
          </div>
          <input
            type="file"
            ref={input}
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              warn("")
              selectFile(e.target.files?.[0])
              e.target.value = ""
            }}
          />
          <Button
            size="sm"
            variant="secondary"
            isDisabled={!!file || !step}
            onPress={() => input.current?.click()}
          >
            {file ? <Spinner size="sm" /> : <Upload />}
            {t("rdLoad")}
          </Button>
          {routeError ? (
            <p role="alert" className="dl-danger">
              {routeError}
            </p>
          ) : (
            <p>{t("rdRestore")}</p>
          )}
          <Windowed items={trail} size={12} label={t("rtTrace")} last>
            {(id, i) => (
              <Button
                key={i}
                size="sm"
                variant={i === path.length ? "secondary" : "ghost"}
                onPress={() => back(i)}
              >
                <small>{i + 1}</small>
                <span className="ellipsis">{index.scenes.get(id)?.scene.title}</span>
              </Button>
            )}
          </Windowed>
        </section>
        {playtest && (
          <PlaytestFeedback
            key={reportNumber}
            report={playtest}
            revision={project.revision}
            active={selected}
            replay={replay}
            draft={draft}
          />
        )}
        {!!step && (
          <>
            <PathChoices scene={active.scene} history={history} rewind={back} />
            <ObjectiveJournal entries={step.journal} rewind={back} />
            <section>
              <h3>{t("variables")}</h3>
              {!vars.size && <p>{t("none")}</p>}
              <Windowed items={[...vars.values()]} size={24} label={t("variables")}>
                {(v) => (
                  <div key={v.id} className="dl-state" data-changed={step.values[v.id] !== v.initial}>
                    <span>{v.name}</span>
                    <b>{valueLabel(v, step.values[v.id], t)}</b>
                  </div>
                )}
              </Windowed>
            </section>
            <section>
              <h3>{t("flags")}</h3>
              {!step.flags.length && <p>{t("none")}</p>}
              <Windowed label={t("flags")} size={24} items={step.flags}>
                {(f) => <code key={f}>{f}</code>}
              </Windowed>
            </section>
          </>
        )}
      </aside>
    </div>
  )
}
