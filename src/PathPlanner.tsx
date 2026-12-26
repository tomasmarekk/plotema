import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleSlash,
  Flag,
  FlaskConical,
  GitBranch,
  ListOrdered,
  MapPin,
  Pencil,
  Play,
  Route,
  TriangleAlert,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT, type Translate } from "./i18n"
import { number, sceneLabel, type Project } from "./model"
import type { ScriptPath } from "./scriptPathModel"
import { customStart, testIndex } from "./storyTests"
import { throughVisit } from "./scriptPathModel"
import { choiceLabels } from "./stateModel"
import { Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { Lookup } from "./KnowledgeEditor"
import {
  crossedExclusions,
  extendPlan,
  markedVisits,
  moveStop,
  startingPlan,
  stopKey,
  stopLimit,
  stopValue,
  type Answer,
  type Plan,
} from "./pathPlan"
import "./knowledge-editor.css"
import "./path-planner.css"

type Props = {
  project: Project
  paged?: {
    plan?: Plan
    saved: boolean
    busy: boolean
    latest: () => void
    change: (plan: Plan) => void
  }
  target?: string
  prefix?: ScriptPath
  replaces?: boolean
  preview: (path: ScriptPath) => void
  write: (path: ScriptPath) => void
  close: () => void
}

function options(project: Project, t: Translate) {
  const names = new Map(project.scenes.map((s, i) => [s.id, sceneLabel(s, i) + " · " + s.title]))
  const rows = project.scenes.flatMap((s) => {
    const label = names.get(s.id)!
    return [
      { id: stopKey({ scene: s.id }), label, detail: s.heading || t("scene") },
      ...s.choices.map((choice, j) => ({
        id: stopKey({ choice: choice.id }),
        label: choice.label || t("continue"),
        detail: label + "  →  " + names.get(choice.target) + " · " + t("objChoice") + "\u00a0" + (j + 1),
      })),
    ]
  })
  return { rows, byId: new Map(rows.map((row) => [row.id, row])) }
}

type Query = { project: Project; prefix?: { route: ScriptPath["route"]; scenes: string[] } } & Plan
function useAnswer(project: Project, prefix: ScriptPath | undefined, plan: Plan) {
  const query = useMemo<Query | undefined>(
    () =>
      plan.stops.length || plan.ending
        ? {
            project,
            ...plan,
            prefix: prefix && { route: prefix.route, scenes: prefix.scenes },
          }
        : undefined,
    [project, prefix, plan],
  )
  const [round, retry] = useState(0)
  const [result, receive] = useState<{ query: Query; answer?: Answer; error?: unknown }>()
  useEffect(() => {
    if (!query) return
    let stale = false
    const timer = setTimeout(() => {
      const task = project.paged
        ? call<Answer & { revision: number }>("scriptPlanPath", {
            id: project.id,
            revision: project.revision,
            stops: query.stops,
            avoid: query.avoid,
            ending: query.ending,
          }).then((answer) => {
            if (answer.revision !== project.revision) throw { code: "conflict" }
            return answer
          })
        : call<Answer>("planPath", query)
      task
        .then((answer) => {
          if (!stale) receive({ query, answer })
        })
        .catch((error) => {
          if (!stale) receive({ query, error })
        })
    }, 180)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [query, project, round])
  const current = result?.query === query ? result : undefined
  return {
    ...current,
    waiting: !!query && !current,
    retry: () => {
      receive(undefined)
      retry((n) => n + 1)
    },
  }
}

function Exclusions({
  project,
  paged,
  prefix,
  plan,
  byId,
  apply,
}: Pick<Props, "project" | "prefix" | "paged"> & {
  plan: Plan
  byId: ReturnType<typeof options>["byId"]
  apply: (plan: Plan) => void
}) {
  const t = useT()
  const [inspect, check] = useState(false)
  const relaxed = useMemo<Plan>(
    () => (inspect ? { ...plan, avoid: [] } : { stops: [], avoid: [], ending: false }),
    [inspect, plan],
  )
  const { answer, error, retry } = useAnswer(project, prefix, relaxed)
  const exceptions = useMemo(
    () =>
      answer?.outcome === "found"
        ? crossedExclusions(plan.avoid, extendPlan(project, prefix, answer, ""), prefix)
        : [],
    [project, prefix, answer, plan],
  )
  const stale = paged && (error as Failure)?.code === "conflict"
  if (!inspect)
    return (
      <Button variant="secondary" size="sm" onPress={() => check(true)}>
        {t("plCheck")}
      </Button>
    )
  if (error)
    return (
      <div role="alert">
        {stale ? t("pgChanged") : failure(t, error)}{" "}
        <Button size="sm" variant="secondary" onPress={stale ? paged.latest : retry}>
          {t(stale ? "latest" : "retry")}
        </Button>
      </div>
    )
  if (!answer) return <Spinner size="sm" aria-label={t("loading")} />
  if (answer.outcome !== "found")
    return <p role="status">{t(answer.outcome === "limit" ? "plLimited" : "plStill")}</p>
  return (
    <section className="pl-fix" aria-live="polite">
      <strong>{t("plSolution")}</strong>
      <ul>
        {exceptions.map((item) => {
          const row = byId.get(stopKey(item))!
          return (
            <li key={row.id}>
              <bdi>{row.label}</bdi>
              {"choice" in item && <small dir="auto">{row.detail}</small>}
            </li>
          )
        })}
      </ul>
      <Button
        size="sm"
        variant="secondary"
        onPress={() => apply({ ...plan, avoid: plan.avoid.filter((item) => !exceptions.includes(item)) })}
      >
        {t("plAllow")}
      </Button>
    </section>
  )
}

export default function PathPlanner({
  project,
  target,
  prefix,
  replaces,
  close,
  preview,
  write,
  paged,
}: Props) {
  const t = useT()
  const [plan, change] = useState(() => paged?.plan ?? startingPlan(project, target))
  const { stops, avoid, ending } = plan
  const { rows, byId } = useMemo(() => options(project, t), [project, t])
  const pool = useMemo(() => {
    const excluded = new Set(avoid.map(stopKey)),
      used = new Set(stops.map(stopKey))
    const include = rows.filter((row) => !excluded.has(row.id))
    return { stops: include, avoid: include.filter((row) => !used.has(row.id)) }
  }, [rows, avoid, stops])
  const { answer, waiting, error, retry } = useAnswer(project, prefix, plan)
  const stale = paged && (error as Failure)?.code === "conflict"
  const offset = prefix?.route.path.length ?? 0
  const origin = prefix?.scenes[offset] ?? (project.startSceneId || project.scenes[0].id)
  const name = byId.get(stopKey({ scene: origin }))!.label
  const success = answer?.outcome === "found"
  const partial = !!answer && !success && !!answer.steps.length
  const next = answer?.steps.length ?? 0
  const path = useMemo(
    () =>
      answer && (success || partial)
        ? extendPlan(project, prefix, answer, prefix?.name || t("trace"))
        : undefined,
    [project, prefix, answer, success, partial, t],
  )
  const limited = !!paged && (path?.route.path.length ?? 0) > 10_000
  const visits = useMemo(
    () => path?.scenes.slice(offset).map((id, index) => ({ id, index })) ?? [],
    [path, offset],
  )
  const marks = useMemo(() => markedVisits(answer?.steps ?? []), [answer])
  const meta = useMemo(() => testIndex(project, t("continue")), [project, t])
  const [cursor, go] = useState(0)
  const [focus, show] = useState<number>()
  const routeList = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (focus !== undefined)
      routeList.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" })
  }, [focus, cursor])
  const reset = (next: Plan) => {
    go(0)
    show(undefined)
    change(next)
    paged?.change(next)
  }
  function inputs(kind: "stops" | "avoid") {
    const list = plan[kind]
    const ordered = kind === "stops"
    return (
      <section className="pl-inputs">
        <div className="pl-label">
          {ordered ? <ListOrdered /> : <CircleSlash />}
          <h3>{t(ordered ? "plStops" : "plAvoid")}</h3>
          <span>
            {list.length} / {stopLimit}
          </span>
        </div>
        {list.map((stop, i) => {
          const id = stopKey(stop)
          const row = byId.get(id) ?? { id, label: t("locMissing"), detail: id }
          const match = ordered ? answer?.steps[i] : undefined
          const title = number(i) + " · " + row.label
          return (
            <div
              key={id + "/" + i}
              className="pl-requirement"
              data-missing={ordered && !!answer && i === next}
            >
              <div className="pl-rank">{ordered ? number(i) : <CircleSlash />}</div>
              <div className="pl-text">
                <strong dir="auto">{row.label}</strong>
                {("choice" in stop || !byId.has(id)) && <small dir="auto">{row.detail}</small>}
              </div>
              {match !== undefined && (
                <Button
                  className="pl-match"
                  size="sm"
                  variant="ghost"
                  aria-label={t("cpStep") + " " + (match + 1) + " · " + title}
                  onPress={() => {
                    go(match - offset)
                    show(match - offset)
                  }}
                >
                  <Check />
                  {match + 1}
                </Button>
              )}
              {ordered && list.length > 1 && (
                <>
                  <Icon
                    label={t("up") + " · " + title}
                    disabled={!i}
                    run={() => reset(moveStop(plan, i, -1))}
                  >
                    <ArrowUp />
                  </Icon>
                  <Icon
                    label={t("down") + " · " + title}
                    disabled={i + 1 === list.length}
                    run={() => reset(moveStop(plan, i, 1))}
                  >
                    <ArrowDown />
                  </Icon>
                </>
              )}
              <Icon
                label={t("accessRemove") + " · " + title}
                run={() => reset({ ...plan, [kind]: list.filter((_, idx) => idx !== i) })}
              >
                <X />
              </Icon>
            </div>
          )
        })}
        {list.length < stopLimit && (
          <Lookup
            key={kind + list.length}
            label={t(ordered ? "plAdd" : "plExclude")}
            placeholder={t("plPrompt")}
            selected=""
            rows={pool[kind]}
            choose={(id) => reset({ ...plan, [kind]: [...list, stopValue(id)] })}
          />
        )}
      </section>
    )
  }
  return (
    <Modal.Backdrop
      isOpen
      isKeyboardDismissDisabled={paged?.busy}
      onOpenChange={(v) => {
        if (!v && !paged?.busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="pl-shell">
        <Modal.Dialog className="pl-dialog" aria-label={t("plPath")}>
          <Modal.CloseTrigger aria-label={t("close")} />
          <Modal.Header>
            <Route />
            <Modal.Heading>{t("plPath")}</Modal.Heading>
            <span className="ellipsis">{project.title}</span>
            {paged && (
              <small>
                {t("revision")} {project.revision}
              </small>
            )}
          </Modal.Header>
          <Modal.Body>
            <div className="pl-plan">
              <div className="pl-from">
                <MapPin />
                <div className="pl-text">
                  <small>
                    {prefix
                      ? t("cpStep") + " " + (offset + 1) + (customStart(prefix) ? " · " + t("qaManual") : "")
                      : t("start")}
                  </small>
                  <strong dir="auto">{name}</strong>
                </div>
              </div>
              {prefix && <p>{t("plAfter")}</p>}
              {inputs("stops")}
              <SelectionMark
                label={t("plEnding")}
                checked={ending}
                set={(v) => reset({ ...plan, ending: v })}
                caption
              />
              {inputs("avoid")}
              {replaces && <p className="pl-warning">{t("plReplace")}</p>}
            </div>
            <div className="pl-preview" aria-busy={waiting}>
              <div className="pl-summary" role="status">
                {waiting ? (
                  <Spinner size="sm" aria-label={t("loading")} />
                ) : error ? (
                  <>
                    <TriangleAlert />
                    <span role="alert">{stale ? t("pgChanged") : failure(t, error)}</span>
                    <Button variant="secondary" size="sm" onPress={stale ? paged.latest : retry}>
                      {t(stale ? "latest" : "retry")}
                    </Button>
                  </>
                ) : answer ? (
                  <>
                    {success ? <Check className="pl-good" /> : <TriangleAlert className="pl-warning" />}
                    <div className="pl-text">
                      <h3>{t(success ? "plFound" : answer.outcome === "limit" ? "plLimited" : "plMiss")}</h3>
                      <small>
                        {t("qaSteps")} · {answer.path.length}　 {t("plStates")} ·{" "}
                        {answer.states.toLocaleString()}
                      </small>
                    </div>
                  </>
                ) : (
                  <span>{t("plEmpty")}</span>
                )}
              </div>
              {limited && (
                <p role="alert" className="pl-warning">
                  {t("qaLimit")}
                </p>
              )}
              {paged?.saved && (
                <p role="status" className="pl-good">
                  {t("qaSaved")}
                </p>
              )}
              {answer && !success && (
                <div className="pl-problem">
                  <small>{t("plPending")}</small>
                  <strong dir="auto">
                    {next < stops.length ? byId.get(stopKey(stops[next]))!.label : t("plEnding")}
                  </strong>
                  {partial && <small>{t("plPartial")}</small>}
                  {next < stops.length && "choice" in stops[next] && (
                    <small dir="auto">{byId.get(stopKey(stops[next]))!.detail}</small>
                  )}
                  {answer.outcome === "unreachable" && avoid.length > 0 && (
                    <Exclusions {...{ project, paged, prefix, plan, byId, apply: reset }} />
                  )}
                </div>
              )}
              {path && (
                <div
                  className="pl-scroll"
                  ref={routeList}
                  key={JSON.stringify([Math.floor(cursor / 10), plan])}
                >
                  <Windowed
                    items={visits}
                    label={t("vpRoute")}
                    size={10}
                    cursor={{
                      index: cursor,
                      select: (item) => {
                        show(undefined)
                        go(item.index)
                      },
                    }}
                  >
                    {({ id, index }) => {
                      const at = offset + index
                      const via = path.route.path[at]
                      const choice = meta.choices.get(via)?.choice
                      const rule = choice && choiceLabels(choice, meta.variables, t, meta.names)
                      const matched = marks.get(at)
                      const fixed = stops.some((stop) => "choice" in stop && stop.choice === via)
                      const last = index === visits.length - 1
                      return (
                        <div
                          className="pl-node"
                          key={at}
                          data-match={!!matched || (last && success && ending)}
                          data-active={index === focus}
                        >
                          <span className="pl-number">{number(at)}</span>
                          <div className="pl-text">
                            <strong dir="auto">{byId.get(stopKey({ scene: id }))!.label}</strong>
                            {via && (
                              <small>
                                <GitBranch />
                                <bdi>{byId.get(stopKey({ choice: via }))!.label}</bdi>
                              </small>
                            )}
                            {rule?.condition && (
                              <small className="pl-rule">
                                {t("condition")} {rule.condition}
                              </small>
                            )}
                            {rule?.effect && (
                              <small className="pl-rule">
                                {t("effect")} {rule.effect}
                              </small>
                            )}
                          </div>
                          {matched && <span className="pl-tag">{matched.map(number).join(" · ")}</span>}
                          {!last && (
                            <div className="pl-tools">
                              {choice && !fixed && avoid.length < stopLimit && (
                                <Icon
                                  label={
                                    t("plExclude") +
                                    " · " +
                                    number(at) +
                                    " · " +
                                    (choice.label || t("continue"))
                                  }
                                  run={() => reset({ ...plan, avoid: [...avoid, { choice: via }] })}
                                >
                                  <CircleSlash />
                                </Icon>
                              )}
                              <Icon
                                label={
                                  t("rpPlay") + " · " + number(at) + " · " + meta.scenes.get(id)!.scene.title
                                }
                                disabled={!!paged && at > 10_000}
                                run={() => preview(throughVisit(path, at))}
                              >
                                <Play />
                              </Icon>
                            </div>
                          )}
                          {last && (success && ending ? <Flag aria-label={t("ending")} /> : <MapPin />)}
                        </div>
                      )
                    }}
                  </Windowed>
                </div>
              )}
            </div>
          </Modal.Body>
          <Modal.Footer>
            <Button size="sm" variant="ghost" onPress={close}>
              {t("cancel")}
            </Button>
            <div className="spacer" />
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!path || limited}
              onPress={() => path && preview(path)}
            >
              <Play />
              {t(partial ? "plPlayPart" : "play")}
            </Button>
            <Button size="sm" isDisabled={!success || !path || limited} onPress={() => path && write(path)}>
              {paged ? <FlaskConical /> : <Pencil />}
              {t(paged ? "qaCapture" : "rpEdit")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
