import { useEffect, useMemo, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowDown,
  Check,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Flag,
  GitBranch,
  ListChecks,
  LockKeyhole,
  MapPin,
  Play,
  Plus,
  RefreshCw,
  Route,
  ShieldCheck,
  X,
} from "lucide-react"
import { call } from "./api"
import { ruleIndex, ruleKey, ruleKinds } from "./suiteContinuity"
import { failure, useT, type Key, type Translate } from "./i18n"
import { sceneLabel, type Project } from "./model"
import { Bar } from "./Panels"
import { Field, Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { outcomes, type TestIndex, type StoryTest, type Run, type TestPlay } from "./storyTests"
import {
  focuses,
  focusRule,
  type Target,
  targetStates,
  projectSelection,
  testNames,
  routeScenes,
  proposedRoute,
  describeTarget,
  targetsByVisit,
  type TargetState,
  type Focus,
  type TestPlan,
} from "./testPlan"
import "./testPlanner.css"

type Props = {
  project: Project
  index: TestIndex
  reference: { id: string; revision: number }
  tests: StoryTest[]
  initial: { continuity?: boolean; rule?: string }
  playing: boolean
  launch: (play: TestPlay) => void
  close: () => void
  complete: (tests: StoryTest[], run: Run) => void
}
const labels = {
  choices: "choices",
  scenes: "scenes",
  endings: "endings",
  guards: "tcvGuards",
  continuity: "continuity",
} as const
const icons = {
  choices: GitBranch,
  scenes: MapPin,
  endings: Flag,
  guards: LockKeyhole,
  continuity: ShieldCheck,
}
const targetLabels = {
  scene: "scene",
  taken: "qaTaken",
  allowed: "qaAllowed",
  denied: "qaDenied",
  met: "rplMatch",
  mismatch: "rplMismatch",
} as const
const statusIcons = { covered: CircleCheck, added: Plus, remaining: Circle, missing: CircleDashed }
function label(state: TargetState, complete: boolean): Key {
  return state === "covered"
    ? "tcvCovered"
    : state === "added"
      ? "tcvAdded"
      : state === "remaining"
        ? "tcvRemaining"
        : complete
          ? "tcvMissing"
          : "tcvUnknown"
}
type Draft = {
  plan: TestPlan
  requested?: string
  names: string[]
  selected: Set<number>
  active: number
  visit?: number
  target?: number
  jump?: number
}
type Selection = ReturnType<typeof projectSelection>

type Description = {
  title: string
  caption: string
  search: string[]
  rule?: string
  expected?: string
  subject?: string
  unplaced?: boolean
  slot: number
  format?: (value: string | number | boolean) => string
  origin?: (id: string) => { position: string }
  location?: string
}
type Descriptions = Map<Target, Description>

function describePlan(plan: TestPlan | undefined, project: Project, index: TestIndex, t: Translate) {
  const rows: Descriptions = new Map()
  if (!plan) return rows
  const lookup = plan.focus === "continuity" ? ruleIndex(project, index, t) : undefined
  for (const [slot, target] of plan.targets.entries()) {
    if (target.rule) {
      const { name, at, subject, expected, value, origin } = lookup!(target.rule)
      const category = t(ruleKinds[target.rule.kind])
      rows.set(target, {
        title: name,
        slot,
        format: value,
        origin,
        location: at.line ? t("line") + " " + at.line : at.turn,
        caption: at.position,
        subject,
        expected,
        rule: ruleKey(target.rule),
        unplaced: !at.scene,
        search: [category, target.rule.id, target.rule.eventId, subject, expected, at.position],
      })
    } else {
      const { title, scene } = describeTarget(index, target, t("continue"))
      const caption =
        target.kind === "scene"
          ? scene.heading || t("scene")
          : scene.title + " · " + t(target.kind === "taken" ? "objChoice" : targetLabels[target.kind])
      rows.set(target, { slot, title, caption, search: [scene.title, target.id] })
    }
  }
  return rows
}

function Targets({
  draft,
  selection,
  descriptions,
  requested,
  inspect,
}: {
  draft: Draft
  selection: Selection
  descriptions: Descriptions
  requested?: string
  inspect: (i: number, at: number, slot: number) => void
}) {
  const t = useT()
  const { plan, active } = draft
  const [scope, filter] = useState<TargetState | "all">("all")
  const [query, search] = useState("")
  const [only, setOnly] = useState(requested)
  const rows = useMemo(
    () => plan.targets.map((target) => ({ target, ...descriptions.get(target)! })),
    [plan, descriptions],
  )
  const term = query.toLocaleLowerCase().trim()
  const visible = rows.filter(
    ({ target, slot, title, search, rule }) =>
      (!only || rule === only) &&
      (scope === "all" || selection.states[slot] === scope) &&
      (!term ||
        [...search, title, t(targetLabels[target.kind])].some((text) =>
          text.toLocaleLowerCase().includes(term),
        )),
  )
  return (
    <section className="tcv-targets">
      <div className="tcv-tools">
        <div className="row">
          <strong>
            {t("qaCoverage")} · {visible.length}
          </strong>
          <span className="spacer" />
          {(only || scope !== "all") && (
            <Button
              variant="ghost"
              size="sm"
              onPress={() => {
                filter("all")
                setOnly(undefined)
                search("")
              }}
            >
              {t("all")} · {rows.length}
            </Button>
          )}
        </div>
        <div className="tcv-counts">
          {targetStates.map((state) => {
            const Mark = statusIcons[state]
            return (
              <Button
                key={state}
                variant={scope === state ? "secondary" : "ghost"}
                size="sm"
                data-state={state}
                aria-pressed={scope === state}
                aria-label={t(label(state, plan.complete))}
                onPress={() => {
                  setOnly(undefined)
                  filter(state === scope ? "all" : state)
                }}
              >
                <Mark />
                <span>{t(label(state, plan.complete))}</span>
                <b>{selection.totals[state]}</b>
              </Button>
            )
          })}
        </div>
        <WorldSearch
          value={query}
          update={(q) => {
            setOnly(undefined)
            search(q)
          }}
          label={t(plan.focus === "continuity" ? "pvFind" : "plPrompt")}
        />
      </div>
      <div className="tcv-scroll" key={JSON.stringify([scope, query, only])}>
        {!visible.length && <p className="tcv-empty">{t("noResults")}</p>}
        <Windowed items={visible} size={30} label={t("qaCoverage")}>
          {({ target, slot, caption, title, subject, expected, unplaced }) => {
            const state = selection.states[slot],
              Mark = statusIcons[state]
            const paths = selection.owners[slot]
            return (
              <div className="tcv-target" key={slot} data-state={state} data-current={paths.includes(active)}>
                <Mark size={16} aria-label={t(label(state, plan.complete))} />
                <div>
                  <small>{caption}</small>
                  <strong dir="auto">{title}</strong>
                  {target.rule && (
                    <>
                      <small>
                        <bdi>{subject}</bdi> · {t("qaExpected")} {expected}
                      </small>
                      <div className="tcv-outcome" data-kind={target.kind}>
                        {target.kind === "met" ? <CircleCheck /> : <CircleAlert />}
                        {t(targetLabels[target.kind])}
                        {unplaced
                          ? null
                          : state === "missing" && <small> · {t(label(state, plan.complete))}</small>}
                      </div>
                    </>
                  )}
                  {paths.length > 0 ? (
                    <div className="tcv-links">
                      {paths.map((i) => (
                        <Button
                          key={i}
                          size="sm"
                          variant={active === i ? "secondary" : "ghost"}
                          aria-pressed={active === i}
                          aria-label={t("relRoute") + " " + (i + 1) + " · " + title}
                          onPress={() => {
                            const row = plan.rows[i]
                            inspect(i, row.visits[row.hits.indexOf(slot)], slot)
                          }}
                        >
                          <Route />
                          {i + 1}
                        </Button>
                      ))}
                    </div>
                  ) : (
                    state === "remaining" && <small>{t("tcvOutside")}</small>
                  )}
                </div>
              </div>
            )
          }}
        </Windowed>
      </div>
    </section>
  )
}

function PathDetail({
  draft,
  index,
  start,
  rename,
  launch,
  descriptions,
}: {
  draft: Draft
  index: TestIndex
  start: string
  descriptions: Descriptions
  rename: (s: string) => void
  launch: Props["launch"]
}) {
  const t = useT()
  const { plan, names, active } = draft
  const row = plan.rows[active]
  if (!row && active < 0) {
    const relevant = plan.targets.filter((t) => descriptions.get(t)?.rule === draft.requested)
    const found = relevant.filter((t) => t.found)
    return (
      <div className="tcv-empty">
        <ShieldCheck />
        <h2>{relevant.length ? descriptions.get(relevant[0])?.title : t("tcvNone")}</h2>
        <p>
          {t(
            !plan.complete
              ? "qaBudget"
              : !found.length
                ? "qaNoPath"
                : found.every((t) => t.covered)
                  ? "rplExisting"
                  : "tcvOutside",
          )}
        </p>
      </div>
    )
  }
  if (!row)
    return (
      <div className="tcv-empty">
        <ListChecks size={30} />
        <h2>{t("tcvNone")}</h2>
        <p>{t(plan.complete ? "tcvScope" : "qaBudget")}</p>
      </div>
    )
  const visits = routeScenes(index, start, row)
  const name = names[active]
  const play = (step?: number) =>
    launch({ name: name.trim() || t("qrDetails"), route: proposedRoute(row, step) })
  const byStep = targetsByVisit(plan, row)
  return (
    <article className="tcv-preview tcv-scroll">
      <div className="row tcv-top">
        <strong>
          {t("relRoute")} {active + 1} / {plan.rows.length}
        </strong>
        <span className="spacer" />
        <Button size="sm" variant="secondary" onPress={() => play()}>
          <Play />
          {t("qrPlay")}
        </Button>
      </div>
      <Field label={t("qaName")} required value={name} change={rename} />
      {(!name.trim() || [...name.trim()].length > 120 || /\p{Cc}/u.test(name.trim())) && (
        <p role="alert">{t("qaNameHint")}</p>
      )}
      <div className="row tcv-meta">
        <small>
          {t("qaSteps")} · {row.path.length}
        </small>
        <small>
          {t("tcvCovers")} · {row.hits.length}
        </small>
        <small>{t(outcomes[row.status])}</small>
      </div>
      <div className="tcv-journey">
        <Windowed items={visits} size={30} initialIndex={draft.visit} label={t("qrDetails")}>
          {({ scene, index: ordinal }, step) => {
            const action = index.choices.get(row.path[step])?.choice
            const hits = byStep.get(step) ?? []
            return (
              <section
                className="tcv-visit"
                key={step}
                data-focus={draft.visit === step}
                ref={(node) => {
                  if (node && draft.visit === step && node.dataset.located !== "true") {
                    node.dataset.located = "true"
                    node.scrollIntoView({ block: "nearest" })
                  }
                }}
              >
                <span className="tcv-step" data-new={hits.some((t) => t.kind === "scene" || t.rule)}>
                  {step + 1}
                </span>
                <div className="tcv-stop">
                  <small>
                    {t("scene")} {sceneLabel(scene, ordinal)}
                    {step === 0 ? " · " + t("qaAuto") : ""}
                  </small>
                  <h3 dir="auto">{scene.title}</h3>
                  {scene.heading && <small dir="auto">{scene.heading}</small>}
                  {plan.focus === "guards" && !!hits.length && (
                    <div className="tcv-guards">
                      <Windowed
                        items={hits.filter((hit) => "id" in hit)}
                        size={8}
                        initialIndex={
                          draft.target === undefined ? 0 : hits.indexOf(plan.targets[draft.target])
                        }
                        label={t("tcvGuards")}
                      >
                        {(hit) => (
                          <div
                            className="row"
                            key={hit.id}
                            data-kind={hit.kind}
                            data-match={draft.target !== undefined && plan.targets[draft.target] === hit}
                          >
                            {hit.kind === "denied" ? <LockKeyhole /> : <CircleCheck />}
                            <strong>{t(targetLabels[hit.kind])}</strong>
                            <bdi>{index.choices.get(hit.id)?.choice.label || t("continue")}</bdi>
                          </div>
                        )}
                      </Windowed>
                    </div>
                  )}
                  {plan.focus === "continuity" && !!hits.length && (
                    <div className="tcv-guards">
                      <Windowed
                        items={hits}
                        size={8}
                        initialIndex={
                          draft.target === undefined ? 0 : hits.indexOf(plan.targets[draft.target])
                        }
                        label={t("continuity")}
                      >
                        {(hit) => {
                          const info = descriptions.get(hit)!
                          const issue = row.mismatches?.[info.slot]
                          const from = issue?.origin
                          return (
                            <div
                              className="tcv-rule"
                              data-kind={hit.kind}
                              key={info.rule + hit.kind}
                              data-match={draft.target !== undefined && plan.targets[draft.target] === hit}
                            >
                              {hit.kind === "mismatch" ? <CircleAlert /> : <CircleCheck />}
                              <div>
                                <strong>{t(targetLabels[hit.kind])}</strong> · <bdi>{info.title}</bdi>
                                <small>
                                  {info.subject} · {info.location} · {t("qaExpected")} {info.expected}
                                  {issue && (
                                    <>
                                      {" "}
                                      · {t("qaActual")} <b>{info.format!(issue.actual)}</b>
                                    </>
                                  )}
                                </small>
                                {issue &&
                                  (from ? (
                                    <Button
                                      className="tcv-source"
                                      size="sm"
                                      variant="ghost"
                                      onPress={() => play(from.step)}
                                    >
                                      <Play />
                                      {t("caVia")} · {t("cpStep")} {from.step + 1} ·{" "}
                                      {info.origin!(from.id).position}
                                    </Button>
                                  ) : (
                                    <small>{t("wctInitial")}</small>
                                  ))}
                              </div>
                            </div>
                          )
                        }}
                      </Windowed>
                    </div>
                  )}
                  {action ? (
                    <div className="tcv-link" data-new={plan.focus === "choices" && !!hits.length}>
                      <ArrowDown size={14} />
                      <bdi>{action.label || t("continue")}</bdi>
                    </div>
                  ) : (
                    <div className="tcv-link" data-end={row.status}>
                      <Flag size={14} />
                      {t(outcomes[row.status])}
                    </div>
                  )}
                </div>
                <Icon label={t("qaJump") + " · " + (step + 1)} run={() => play(step)}>
                  <Play />
                </Icon>
              </section>
            )
          }}
        </Windowed>
      </div>
    </article>
  )
}

export function TestPlanner({
  project,
  index,
  reference,
  tests,
  launch,
  playing,
  close,
  complete,
  initial,
}: Props) {
  const t = useT()
  const start = project.startSceneId || project.scenes[0].id
  const [focus, set] = useState<Focus>(initial.continuity ? "continuity" : "choices")
  const [drafts, keep] = useState<Partial<Record<Focus, Draft>>>({})
  const [error, warn] = useState<unknown>()
  const [saving, wait] = useState(false)
  const [retry, refresh] = useState(0)
  const draft = drafts[focus]
  const plan = draft?.plan
  const descriptions = useMemo(() => describePlan(plan, project, index, t), [plan, project, index, t])
  const summary = useMemo(
    () => (draft ? projectSelection(draft.plan, draft.selected, draft.names) : undefined),
    [draft],
  )
  const stale = (error as { code?: string })?.code === "conflict"
  const found = plan && summary ? plan.targets.length - summary.totals.missing : 0
  const selected = summary?.picks.length ?? 0
  const disabled = !selected || saving || summary?.badName || summary?.full || stale
  const update = (patch: Partial<Draft>) => {
    if (draft) keep((old) => ({ ...old, [focus]: { ...draft, ...patch } }))
  }
  const inspect = (active: number, visit?: number, target?: number) =>
    update({ active, visit, target, jump: (draft?.jump ?? 0) + 1 })
  useEffect(() => {
    if (draft) return
    let live = true
    call<TestPlan>("storyTestPlan", { ...reference, focus })
      .then((plan) => {
        if (live)
          keep((old) => ({
            ...old,
            [focus]: {
              plan,
              names: testNames(plan, index, start, tests),
              requested: initial.rule,
              ...focusRule(plan, initial.rule),
              selected: new Set<number>(),
            },
          }))
      })
      .catch((e) => {
        if (live) warn(e)
      })
    return () => {
      live = false
    }
  }, [draft, reference, focus, retry, tests, index, start, initial.rule])
  async function save() {
    if (disabled || !summary || !plan) return
    wait(true)
    warn(undefined)
    try {
      const result = await call<{ tests: StoryTest[]; run: Run }>("storyTestPlanSave", {
        ...reference,
        focus,
        stamp: plan.stamp,
        picks: summary.picks,
      })
      complete(result.tests, result.run)
    } catch (e) {
      warn(e)
      wait(false)
    }
  }
  if (playing) return null
  return (
    <Modal.Backdrop
      className="proof-layer"
      isOpen
      isDismissable={!saving}
      isKeyboardDismissDisabled={saving}
      onOpenChange={(open) => {
        if (!open && !saving) close()
      }}
    >
      <Modal.Container placement="center" size="full">
        <Modal.Dialog className="tcv-desk" aria-label={t("tcvPlan")}>
          <header className="row tcv-bar">
            <Icon label={t("close")} disabled={saving} run={close}>
              <X />
            </Icon>
            <strong>{t("tcvPlan")}</strong>
            <small className="ellipsis">
              {project.title} · {t("revision")} {reference.revision}
            </small>
            <span className="spacer" />
            <Button size="sm" isDisabled={disabled} aria-label={t("tcvAdd")} onPress={() => void save()}>
              {saving ? <Spinner size="sm" /> : <Check />}
              {t("tcvAdd")} <b>{selected}</b>
            </Button>
          </header>
          <div className="tcv-body" inert={saving}>
            <div className="row tcv-controls">
              <Bar
                label={t("tcvFocus")}
                value={labels[focus]}
                tabs={focuses.map((id) => {
                  const Mark = icons[id]
                  return [labels[id], <Mark />]
                })}
                set={(key) => {
                  const next = focuses.find((id) => labels[id] === key)
                  if (next && next !== focus) {
                    if (!stale) warn(undefined)
                    set(next)
                  }
                }}
              />
              {plan && (
                <small>
                  {t("qaAuto")} · {plan.existing - plan.custom} / {plan.existing} {t("qaCases")}
                </small>
              )}
            </div>
            {!!error && (
              <div className="tcv-warning row" role="alert">
                <CircleAlert size={16} />
                <span>{stale ? t("qsStale") : failure(t, error)}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    warn(undefined)
                    keep({})
                    refresh((i) => i + 1)
                  }}
                >
                  <RefreshCw />
                  {t("qaRefresh")}
                </Button>
              </div>
            )}
            {plan && draft && summary ? (
              <div className="tcv-layout">
                <aside className="tcv-rail">
                  <div className="tcv-tools">
                    <div className="row tcv-score">
                      <span>{t(plan.complete ? "tcvReach" : "tcvProven")}</span>
                      <strong>
                        {summary.totals.covered + summary.totals.added} <small>/ {found}</small>
                      </strong>
                    </div>
                    <div className="tcv-meter" aria-hidden="true">
                      <i style={{ width: (found ? (100 * summary.totals.covered) / found : 0) + "%" }} />
                      <i style={{ width: (found ? (100 * summary.totals.added) / found : 0) + "%" }} />
                    </div>
                    <small>
                      {t("tcvCovered")} · {summary.totals.covered} <b> + {summary.totals.added}</b>
                    </small>
                    {focus === "guards" && <p>{t("tcvEach")}</p>}
                    {focus === "continuity" && <p>{t(plan.targets.length ? "rplHint" : "acEmpty")}</p>}
                    {!plan.complete && (
                      <p className="tcv-warning">
                        <CircleAlert size={15} /> {t("cxPartial")}
                      </p>
                    )}
                    {(!!plan.custom || !!plan.failed) && (
                      <div className="tcv-warning">
                        <strong>
                          {t("qaFailed")} · {plan.failed}　{t("qaManual")} · {plan.custom}
                        </strong>
                        <p>{t("tcvScope")}</p>
                      </div>
                    )}
                  </div>
                  <div className="row tcv-caption">
                    {!!plan.rows.length && (
                      <SelectionMark
                        label={t("tcvSelect")}
                        checked={selected === plan.rows.length}
                        partial={!!selected && selected < plan.rows.length}
                        set={(v) => update({ selected: v ? new Set(plan.rows.map((_, i) => i)) : new Set() })}
                      />
                    )}
                    <strong>
                      {t("tcvProposals")} · {plan.rows.length}
                    </strong>
                  </div>
                  <nav className="tcv-scroll" aria-label={t("tcvProposals")}>
                    {plan.rows.map((row, i) => (
                      <div key={i} className="tcv-row" data-active={draft.active === i}>
                        <SelectionMark
                          label={t("qaPick") + " " + (i + 1)}
                          checked={draft.selected.has(i)}
                          set={(checked) => {
                            const next = new Set(draft.selected)
                            if (checked) next.add(i)
                            else next.delete(i)
                            update(
                              draft.active === i
                                ? { selected: next }
                                : { selected: next, active: i, visit: undefined, target: undefined },
                            )
                          }}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-current={draft.active === i}
                          aria-label={t("relRoute") + " " + (i + 1)}
                          onPress={() => inspect(i)}
                        >
                          <small className="row">
                            <Route />
                            {t("relRoute")} {i + 1}
                            <span className="spacer" />
                            {t("qaSteps")} · {row.path.length}
                          </small>
                          <strong>{draft.names[i] || t("qaName")}</strong>
                          <small>
                            {t(outcomes[row.status])} · {t("tcvCovers")} {row.hits.length}
                          </small>
                        </Button>
                      </div>
                    ))}
                  </nav>
                  <div className="tcv-foot">
                    <strong>
                      {t("qsSpace")} · {plan.remaining.count}
                    </strong>
                    <p>{t("tcvHint")}</p>
                    {(summary.full || summary.badName) && (
                      <span role="alert">{t(summary.full ? "qsLimit" : "qaNameHint")}</span>
                    )}
                  </div>
                </aside>
                <PathDetail
                  key={focus + draft.active + "/" + draft.visit + "/" + draft.jump}
                  {...{ draft, index, start, launch, descriptions }}
                  rename={(value) => {
                    const names = draft.names.slice()
                    names[draft.active] = value
                    update({ names })
                  }}
                />
                <Targets
                  key={focus}
                  {...{ draft, descriptions, inspect }}
                  requested={focus === "continuity" ? initial.rule : undefined}
                  selection={summary}
                />
              </div>
            ) : (
              !error && (
                <div className="tcv-empty">
                  <Spinner aria-label={t("loading")} />
                </div>
              )
            )}
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
