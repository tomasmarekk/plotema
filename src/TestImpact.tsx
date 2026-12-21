import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner, Label, NumberField } from "@heroui/react"
import { ArrowRight, Check, CircleCheck, CircleX, GitFork, ListChecks, Play, RefreshCw } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { sceneStart } from "./outline"
import { excerpt } from "./leadInModel"
import { sceneLabel, type Project } from "./model"
import { validValue, valueLabel } from "./stateModel"
import { Playback } from "./Review"
import {
  customStart,
  differenceText,
  outcomes,
  reasons,
  testIndex,
  type TestIndex,
  type TestPlay,
} from "./storyTests"
import {
  focusStep,
  groups,
  impactList,
  replayAt,
  verdict,
  type Comparison,
  type Group,
  type Impact,
  type Journey,
} from "./testImpactModel"
import type { ApplyInsert } from "./sceneInsert"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import "./choicePaths.css"
import "./testImpact.css"

const ScriptPlayback = lazy(() => import("./ScriptPlayback"))

export type CheckDraft = { original: Project; choiceId: string } & (
  | { draft: Project; remove?: boolean }
  | { comparison: Comparison }
  | { insertion: Parameters<ApplyInsert>[1]; staleTests: () => void }
)
type Side = "original" | "draft"
type Preview = { project: Project; test: TestPlay; trigger: HTMLElement; side: Side }
const sides = ["original", "draft"] as const

type Report = Comparison & { original?: Project }

async function compare(check: CheckDraft): Promise<Report> {
  if ("comparison" in check) return check.comparison
  const { id, revision } = check.original
  if ("insertion" in check)
    return call<Report>(check.original.paged ? "scriptRouteImpact" : "sceneInsertImpact", { id, revision, ...check.insertion })
  const tests = await call<Impact[]>("storyTestImpact", { id, revision, draft: check.draft })
  return { tests, draft: check.draft }
}

function Reading({
  journey,
  index,
  total,
  label,
  recorded,
  jump,
}: {
  journey: Journey
  index: TestIndex
  total: number
  label: string
  recorded: TestIndex
  jump: (step: number, trigger: HTMLElement) => void
}) {
  const t = useT()
  const { first, passed } = journey
  const diff = first && differenceText(first, index, t)
  const Icon = passed ? CircleCheck : CircleX
  const last = index.scenes.get(journey.sceneId)
  const missing =
    first && !index.choices.has(first.key) && ["choice", "available", "blocked"].includes(first.code)
      ? recorded.choices.get(first.key)?.choice
      : undefined
  return (
    <section className="ix-reading" aria-label={label} data-passed={passed}>
      <div className="ix-verdict">
        <h4>{label}</h4>
        <strong>
          <Icon />
          {t(passed ? "qaPassed" : "qaFailed")}
        </strong>
      </div>
      <span>
        {t("qaSteps")} · {journey.steps} / {total}
      </span>
      {last && journey.status !== "invalid" ? (
        <Button
          type="button"
          size="sm"
          className="ix-last"
          variant="ghost"
          aria-label={[label, t("qaStop"), last.scene.title].join(" · ")}
          onPress={(event) => jump(journey.steps, event.target as HTMLElement)}
        >
          <Play />
          <span>
            <small>
              {t(journey.steps < total ? "qaStop" : outcomes[journey.status])} · {journey.steps}
            </small>
            <bdi>{last.scene.title}</bdi>
          </span>
        </Button>
      ) : (
        <span>{t(outcomes[journey.status])}</span>
      )}
      {passed && (
        <div className="ix-diff">
          <small>{t("qaNoTest")}</small>
        </div>
      )}
      {first && diff && (
        <div className="ix-diff">
          <small>
            {t("qaChanged")} · {t("qaStep")} {first.at}
          </small>
          <b>{t(reasons[first.code])}</b>
          {diff.subject && <bdi>{missing ? missing.label || t("continue") : diff.subject}</bdi>}
          <div>
            <span>{t("qaExpected")}</span>
            <bdi>{diff.expected}</bdi>
          </div>
          <div>
            <span>{t("qaActual")}</span>
            <bdi>{diff.actual}</bdi>
          </div>
        </div>
      )}
    </section>
  )
}

function Details({
  item,
  check,
  draft,
  play,
}: {
  item: Impact
  check: CheckDraft
  draft: Project
  play: (view: Preview) => void
}) {
  const t = useT()
  const { original } = check
  const projects = { original, draft }
  const indices = useMemo(
    () => ({ original: testIndex(original, t("continue")), draft: testIndex(draft, t("continue")) }),
    [original, draft, t],
  )
  const labels = {
    original: t("cxOriginal"),
    draft: t("remove" in check && check.remove ? "ixDeleted" : "draft"),
  }
  const steps = useMemo(() => Array.from({ length: item.route.path.length + 1 }, (_, n) => n), [item])
  const [position, move] = useState<{ id: string; step: number }>()
  const focus = position?.id === item.testId ? position.step : focusStep(item)
  function seek(step: number) {
    if (Number.isInteger(step) && step >= 0 && step < steps.length) move({ id: item.testId, step })
  }
  const recorded = (id: string) =>
    indices.original.choices.get(id)?.choice ?? indices.draft.choices.get(id)?.choice
  function jump(side: Side, step: number, trigger: HTMLElement) {
    const test = replayAt(item, side, step)
    if (test) play({ project: projects[side], test, side, trigger })
  }
  const overrides = [
    ...item.route.initial,
    ...Object.entries(item.route.initialValues).map(([id, value]) => {
      const variable = indices.original.variables.get(id)
      return (
        (variable?.name || id) +
        " = " +
        (variable && validValue(variable, value) ? valueLabel(variable, value, t) : value)
      )
    }),
  ]
  return (
    <section className="ix-detail" aria-label={item.name}>
      <div className="ix-caption">
        <span>
          {t(customStart(item) ? "qaManual" : "qaAuto")} · {t("qaSteps")} {item.route.path.length}
        </span>
        <h3 dir="auto">{item.name}</h3>
        {!!overrides.length && (
          <p>
            {t("qaOverrides")} · <bdi>{overrides.join(" · ")}</bdi>
          </p>
        )}
        {item.notes && <p dir="auto">{item.notes}</p>}
      </div>
      <div className="ix-sides">
        {sides.map((side) => (
          <Reading
            key={side}
            journey={item[side]}
            total={item.route.path.length}
            label={labels[side]}
            index={indices[side]}
            recorded={indices.original}
            jump={(step, trigger) => jump(side, step, trigger)}
          />
        ))}
      </div>
      <div className="ix-track">
        <div className="ix-path-controls">
          <h4>{t("qaTrace")}</h4>
          {steps.length > 6 && (
            <NumberField
              key={item.testId}
              minValue={0}
              maxValue={steps.length - 1}
              value={focus}
              onChange={seek}
              formatOptions={{ useGrouping: false }}
            >
              <Label>{t("qaStep")}</Label>
              <NumberField.Group>
                <NumberField.DecrementButton />
                <NumberField.Input />
                <NumberField.IncrementButton />
              </NumberField.Group>
            </NumberField>
          )}
        </div>
        <p>{t("ixTip")}</p>
        <div className="ix-columns">
          <span>{t("qaStep")}</span>
          <span>{labels.original}</span>
          <span>{labels.draft}</span>
        </div>
        <Windowed
          key={item.testId}
          items={steps}
          size={6}
          cursor={{ index: focus, select: seek }}
          label={t("qaTrace")}
        >
          {(step) => {
            const id = item.route.path[step - 1]
            const decision = id && recorded(id)
            return (
              <div
                key={step}
                className="ix-step"
                aria-current={steps.length > 6 && focus === step ? "step" : undefined}
              >
                <div className="ix-decision">
                  <span>{step}</span>
                  {step > 0 ? (
                    <>
                      <ArrowRight />
                      <bdi>{decision ? decision.label || t("continue") : id}</bdi>
                    </>
                  ) : (
                    t("qaOrigin")
                  )}
                </div>
                <div className="ix-sides">
                  {sides.map((side) => {
                    const run = item[side],
                      project = projects[side]
                    const position = run.visits[step],
                      scene = project.scenes[position]
                    if (!scene)
                      return (
                        <span key={side} className="ix-missed">
                          {t("ixMiss")}
                        </span>
                      )
                    const name = sceneLabel(scene, position) + " · " + scene.title
                    return (
                      <Button
                        key={side}
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="ix-visit"
                        data-first={run.first?.at === step}
                        aria-label={[labels[side], t("qaStep") + " " + step, name, t("qaJump")].join(" · ")}
                        onPress={(e) => jump(side, step, e.target as HTMLElement)}
                      >
                        <Play />
                        <bdi>{name}</bdi>
                      </Button>
                    )
                  })}
                </div>
              </div>
            )
          }}
        </Windowed>
      </div>
    </section>
  )
}

function ForkReads({
  draft,
  path,
  keep,
  play,
}: {
  draft: Project
  path: string[]
  keep: string[]
  play: (view: Preview) => void
}) {
  const t = useT()
  const index = useMemo(() => testIndex(draft, t("continue")), [draft, t])
  const names = useMemo(() => new Map(draft.characters.map((c) => [c.id, c.name])), [draft])
  const start = sceneStart(draft)
  return (
    <div className="bf-reads">
      {[keep, path].map((steps, i) => {
        const journey = steps.map((id) => index.choices.get(id)!)
        const entrance = journey.at(-1)!
        let from = journey.length - 1
        while (from > 0 && !excerpt(journey[from].scene, true).cues.length) from--
        const cue = journey[from].scene
        const lead = excerpt(cue, true).cues
        const choices = journey.slice(from)
        const scene = index.scenes.get(entrance.choice.target)!.scene
        const name = t(i === 0 ? "liPinned" : "liSelected")
        const route = { start, path: steps, initial: [], initialValues: {} }
        const blocks = excerpt(scene, false).blocks
        return (
          <section key={scene.id}>
            <small>
              <CircleCheck />
              {name} · <bdi>{cue.title}</bdi>
            </small>
            <div className="bf-cue">
              {lead.length ? (
                lead.map((b) => (
                  <p key={b.id} dir="auto">
                    <bdi>{names.get(b.speaker) || t("noteUnassigned")}</bdi>
                    {b.meta?.direction && <em>{b.meta.direction}</em>}
                    {b.text}
                  </p>
                ))
              ) : (
                <small>{t("liQuiet")}</small>
              )}
            </div>
            <div className="bf-turns">
              <Windowed items={choices} size={4} label={t("ctPaths")}>
                {({ scene, choice }, offset) => (
                  <div key={offset}>
                    <GitFork />
                    <span>
                      <bdi>{scene.title}</bdi> <ArrowRight /> <bdi>{choice.label || t("continue")}</bdi>
                    </span>
                  </div>
                )}
              </Windowed>
            </div>
            <h3 dir="auto">{scene.title}</h3>
            <div className="bf-answer">
              <Windowed items={blocks} size={5} label={scene.title}>
                {(b) => (
                  <p key={b.id} dir="auto">
                    {b.kind === "dialogue" && <bdi>{names.get(b.speaker) || t("noteUnassigned")}</bdi>}
                    {b.meta?.direction && <em>{b.meta.direction}</em>}
                    {b.text}
                  </p>
                )}
              </Windowed>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onPress={(e) =>
                play({
                  project: draft,
                  side: "draft",
                  trigger: e.target as HTMLElement,
                  test: { name, route },
                })
              }
            >
              <Play />
              {t(i === 0 ? "bfPlayKeep" : "bfPlayNew")}
            </Button>
          </section>
        )
      })}
    </div>
  )
}

export default function TestImpact({ check, close }: { check: CheckDraft; close: () => void }) {
  const t = useT()
  const [version, reload] = useState(0)
  const [report, setReport] = useState<Report>()
  const [error, fail] = useState<unknown>()
  const [query, search] = useState("")
  const [group, filter] = useState<Group>("navAll")
  const [selected, choose] = useState("")
  const [preview, play] = useState<Preview>()
  const previous = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (preview) previous.current = preview.trigger
    else if (previous.current) {
      previous.current.focus({ preventScroll: true })
      previous.current = null
    }
  }, [preview])
  useEffect(() => {
    let live = true
    compare(check).then(
      (value) => {
        if (live) setReport(value)
      },
      (err) => {
        if (!live) return
        if ("insertion" in check && err?.code === "conflict") check.staleTests()
        else fail(err)
      },
    )
    return () => {
      live = false
    }
  }, [check, version])
  const { rows, counts } = useMemo(
    () => impactList(report?.tests ?? [], query, group),
    [report, query, group],
  )
  const active = rows.find((r) => r.testId === selected) ?? rows[0]
  const pair = "insertion" in check && check.insertion.fork
  const title = t(pair ? "bfCheck" : "remove" in check && check.remove ? "ixRemove" : "ixTitle")
  const back = () => (preview ? play(undefined) : close())
  return (
    <Modal.Backdrop
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) back()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="cx-shell">
        <Modal.Dialog
          className="cx-dialog ix-dialog"
          data-compact={!!pair && !preview && !report?.tests.length}
          aria-label={title}
        >
          <Modal.CloseTrigger aria-label={t("close")} />
          <Modal.Header>
            <ListChecks />
            <Modal.Heading>{title}</Modal.Heading>
            {preview ? (
              <span className="ix-playing">
                {t(preview.side === "original" ? "cxOriginal" : "draft")} · <bdi>{preview.test.name}</bdi>
              </span>
            ) : "comparison" in check ? null : (
              <Button
                size="sm"
                variant="ghost"
                isDisabled={!error && !report}
                onPress={() => {
                  fail(undefined)
                  setReport(undefined)
                  reload((n) => n + 1)
                }}
              >
                <RefreshCw />
                {t("qaRefresh")}
              </Button>
            )}
          </Modal.Header>
          <Modal.Body hidden={!!preview} inert={!!preview || undefined}>
            {pair && report?.path && (
              <ForkReads draft={report.draft} path={report.path} keep={pair.keep} play={play} />
            )}
            {error ? (
              <p className="ix-blank" role="alert">
                {failure(t, error)}
              </p>
            ) : !report ? (
              <Spinner aria-label={t("loading")} />
            ) : !report.tests.length ? (
              <div className="ix-blank">
                <h3>{t("qaEmpty")}</h3>
                <p>{t("qaHow")}</p>
              </div>
            ) : (
              <>
                <div className="ix-filters">
                  {(["navAll", ...groups] as Group[]).map((key) => (
                    <Button
                      key={key}
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-pressed={group === key}
                      data-group={key}
                      data-empty={!counts.get(key)}
                      onPress={() => {
                        filter(key)
                        choose("")
                      }}
                    >
                      <b>{counts.get(key)}</b>
                      <span>{t(key)}</span>
                    </Button>
                  ))}
                </div>
                <div className="ix-desk">
                  <section className="ix-list" aria-label={t("qaCases")}>
                    <WorldSearch
                      label={t("qaSearch")}
                      value={query}
                      update={(v) => {
                        search(v)
                        choose("")
                      }}
                    />
                    <Windowed
                      items={rows}
                      size={6}
                      cursor={{ index: rows.indexOf(active), select: (row) => choose(row.testId) }}
                      label={t("qaCases")}
                    >
                      {(item) => (
                        <Button
                          key={item.testId}
                          type="button"
                          variant="ghost"
                          aria-pressed={item === active}
                          className="ix-case"
                          onPress={() => choose(item.testId)}
                        >
                          <span>
                            <bdi>{item.name}</bdi>
                            <small data-group={verdict(item)}>
                              {t(item.original.passed ? "qaPassed" : "qaFailed")} <ArrowRight />{" "}
                              {t(item.draft.passed ? "qaPassed" : "qaFailed")}
                            </small>
                          </span>
                          {item === active && <Check />}
                        </Button>
                      )}
                    </Windowed>
                  </section>
                  {active ? (
                    <Details item={active} check={report.original ? { ...check, original: report.original } : check}
                      draft={report.draft} play={play} />
                  ) : (
                    <p className="ix-blank">{t("noResults")}</p>
                  )}
                </div>
              </>
            )}
          </Modal.Body>
          {preview && check.original.paged && "insertion" in check ? (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptPlayback id={check.original.id} revision={check.original.revision}
                projectTitle={check.original.title} start={preview.test.route.start}
                initialRoute={preview.test.route}
                comparison={{ side: preview.side, insertion: preview.side === "draft" ? check.insertion : undefined }}
                close={back} denied={back} locate={back} />
            </Suspense>
          ) : preview ? (
            <div className="cx-player">
              <Playback
                project={preview.project}
                start={preview.test.route.start}
                test={preview.test}
                close={back}
                previewChoice={check.choiceId}
                previewReturn="cxReturn"
              />
            </div>
          ) : (
            <Modal.Footer>
              <span>{t("ixHint")}</span>
              <Button size="sm" variant="secondary" onPress={close}>
                {t("back")}
              </Button>
            </Modal.Footer>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
