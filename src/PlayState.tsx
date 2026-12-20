import { ObjectiveJournal } from "./ObjectiveJournal"
import type { JournalEntry } from "./model"
import { OnPath } from "./RelationshipContext"
import { useMemo, useState, type ReactNode } from "react"
import { Windowed } from "./Windowed"
import { Button, Input } from "@heroui/react"
import { ArrowRight, Check, LockKeyhole, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react"
import { useT } from "./i18n"
import { number, type Choice, type Project, type Scene, type Variable } from "./model"
import { VariableValue } from "./RuleEditor"
import { testLabel, validValue, valueLabel, variableIndex } from "./stateModel"
import { Icon, Popup } from "./ui"
import { flagMap } from "./workflow"
import { PathChoices, PriorFailures, usePathChoices } from "./PathChoices"

type Values = Record<string, number>
type Blocked = {
  id: string
  condition: string
  failed?: number[]
  flagBlocked?: boolean
  consumed?: boolean
  priorFailed?: number[]
}
export type Frame = {
  taken?: string[]
  journal?: JournalEntry[]
  trail: string[]
  blocked: Blocked[]
  sceneId: string
  flags: string[]
  available: string[]
  values: Values
  lastChanges: { variable: string; before: number; after: number }[]
}

function VariableList({
  variables,
  children,
}: {
  variables: Variable[]
  children: (variable: Variable) => ReactNode
}) {
  const t = useT()
  const [query, search] = useState("")
  const q = query.trim().toLocaleLowerCase()
  const items = q ? variables.filter((v) => v.name.toLocaleLowerCase().includes(q)) : variables
  return (
    <>
      {variables.length > 6 && (
        <div className="row search play-filter">
          <Search size={14} />
          <Input
            aria-label={t("varFind")}
            placeholder={t("varFind")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <Icon label={t("clear")} run={() => search("")}>
              <X />
            </Icon>
          )}
        </div>
      )}
      <Windowed key={q} items={items} label={t("variables")} size={8}>
        {children}
      </Windowed>
      {!items.length && <small>{t("noResults")}</small>}
    </>
  )
}

function InitialValues({
  variables,
  initial,
  apply,
  close,
}: {
  variables: Variable[]
  initial: Values
  apply: (next: Values) => void
  close: () => void
}) {
  const t = useT()
  const [draft, set] = useState(initial)
  const value = (v: Variable) => (Object.hasOwn(draft, v.id) ? draft[v.id] : v.initial)
  const invalid = variables.some((v) => !validValue(v, value(v)))
  return (
    <Popup
      title={t("playInitialValues")}
      button={t("playApply")}
      close={close}
      disabled={invalid}
      submit={() => {
        const changes = variables.filter((v) => value(v) !== v.initial)
        apply(Object.fromEntries(changes.map((v) => [v.id, value(v)])))
        close()
      }}
    >
      <p className="play-hint">{t("playOverridesHint")}</p>
      <div className="play-overrides">
        <VariableList variables={variables}>
          {(v) => (
            <div className="play-input" key={v.id} data-variable={v.id}>
              <div>
                <bdi title={v.description}>{v.name}</bdi>
                {value(v) !== v.initial && (
                  <small>
                    {t("initialValue")} · {valueLabel(v, v.initial, t)}
                  </small>
                )}
              </div>
              <VariableValue
                variable={v}
                label={v.name}
                value={value(v)}
                change={(n) => set((prev) => ({ ...prev, [v.id]: n }))}
              />
            </div>
          )}
        </VariableList>
      </div>
      {invalid && <p role="alert">{t("varRange")}</p>}
      <Button type="button" variant="tertiary" size="sm" onPress={() => set({})}>
        <RotateCcw />
        {t("playDefaults")}
      </Button>
    </Popup>
  )
}

export function BlockedChoice({
  reason,
  choice,
  variables,
  values,
  destination,
  history,
  rewind,
}: {
  reason: Blocked
  choice: Choice
  variables: Map<string, Variable>
  values: Values
  destination?: string
  history: ReturnType<typeof usePathChoices>
  rewind: (index: number) => void
}) {
  const t = useT()
  const { condition, failed = [] } = reason
  const tests = choice.logic?.tests ?? []
  const any = choice.logic?.mode === "any"
  // A legacy flag may block a choice even when one of the alternatives passed.
  const satisfied = any && failed.length < tests.length
  const flagFailed = reason.flagBlocked ?? !!condition
  return (
    <div className="play-blocked" data-choice={reason.id}>
      <div className="row">
        <LockKeyhole size={13} />
        <strong>
          <bdi>{choice.label || t("continue")}</bdi>
        </strong>
      </div>
      {destination && (
        <small>
          → <bdi>{destination}</bdi>
        </small>
      )}
      <PriorFailures
        choice={choice}
        consumed={reason.consumed}
        failed={reason.priorFailed}
        history={history}
        rewind={rewind}
      />
      {flagFailed && (
        <div className="play-reason">
          <code>
            {t("condition")} {condition}
          </code>
          <small>
            {t("playActual")} · {t(condition.trim().startsWith("!") ? "onValue" : "offValue")}
          </small>
        </div>
      )}
      {failed.length > 0 && (
        <div className="play-tests" data-satisfied={satisfied}>
          <small className="row">
            {t(any ? "anyTests" : "allTests")}
            {satisfied && <Check size={14} />}
          </small>
          {failed.map((i) => {
            const test = tests[i]
            const v = test && variables.get(test.variable)
            if (!v) return null
            return (
              <div className="play-reason" key={i}>
                <code>{testLabel(v, test, t)}</code>
                <small>
                  {t("playActual")} · <bdi>{valueLabel(v, values[v.id], t)}</bdi>
                </small>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

type PlayControls = {
  scene?: Scene
  frame?: Frame
  initial: string[]
  initialValues: Values
  path: string[]
  highlight?: string[]
  stageId?: string
  rewind: (index: number) => void
  flags: (next: string[]) => void
  apply: (next: Values) => void
}

export function PlayState(props: PlayControls & { project: Project }) {
  const { project, initial, path, frame } = props
  const t = useT()
  const projectFlags = useMemo(() => Array.from(flagMap(project).keys()), [project.scenes])
  // Saved paths may still start with flags no longer referenced by a choice.
  const names = useMemo(() => [...new Set([...projectFlags, ...initial])], [projectFlags, initial])
  const titles = useMemo(() => new Map(project.scenes.map((s) => [s.id, s.title])), [project.scenes])
  const history = usePathChoices(project, path, frame?.taken)
  const fallback = t("continue")
  const captions = useMemo(() => {
    const labels = new Map<string, string>()
    for (const source of project.scenes)
      for (const choice of source.choices) labels.set(choice.id, choice.label || fallback)
    return labels
  }, [project.scenes, fallback])
  return (
    <PlayInspector
      {...props}
      definitions={project.variables}
      names={names}
      history={history}
      titles={titles}
      captions={captions}
    />
  )
}

export function PlayInspector({
  project,
  scene,
  frame,
  initial,
  initialValues,
  path,
  highlight,
  stageId,
  rewind,
  flags,
  apply,
  definitions,
  names,
  history,
  titles,
  captions,
  inlineLocks,
}: PlayControls & {
  project?: Project
  definitions?: Variable[]
  names: string[]
  history: ReturnType<typeof usePathChoices>
  titles: Map<string, string>
  captions: Map<string, string>
  inlineLocks?: boolean
}) {
  const t = useT()
  const [editing, edit] = useState(false)
  const variables = useMemo(() => variableIndex(definitions), [definitions])
  const choices = useMemo(() => new Map(scene?.choices.map((c) => [c.id, c])), [scene])
  const blocked = useMemo(() => {
    if (!frame) return []
    if (!highlight?.length) return frame.blocked
    const relevant = new Set(highlight)
    return [
      ...frame.blocked.filter((row) => relevant.has(row.id)),
      ...frame.blocked.filter((row) => !relevant.has(row.id)),
    ]
  }, [frame, highlight])
  const active = new Set(initial)
  return (
    <aside className="debug-pane play-state" aria-label={t("debug")}>
      {frame && scene && <PathChoices scene={scene} history={history} rewind={rewind} />}
      <ObjectiveJournal
        key={stageId}
        stageId={stageId}
        entries={frame?.journal}
        project={project}
        rewind={rewind}
      />
      {!!definitions?.length && (
        <section>
          <div className="row spread play-heading">
            <h2>
              {t("variables")} · {variables.size}
            </h2>
            <Button size="sm" variant="secondary" onPress={() => edit(true)}>
              <SlidersHorizontal />
              {t("playInitialValues")}
            </Button>
          </div>
          <div className="play-values">
            <VariableList variables={definitions}>
              {(v) => (
                <div key={v.id} className="play-variable" data-variable={v.id}>
                  <div>
                    <bdi title={v.description}>{v.name}</bdi>
                    {Object.hasOwn(initialValues, v.id) && (
                      <small>
                        {t("initialValue")} · {valueLabel(v, initialValues[v.id], t)}
                      </small>
                    )}
                  </div>
                  <strong>
                    <bdi>{frame ? valueLabel(v, frame.values[v.id], t) : "…"}</bdi>
                  </strong>
                </div>
              )}
            </VariableList>
          </div>
          {editing && (
            <InitialValues
              variables={definitions}
              initial={initialValues}
              apply={apply}
              close={() => edit(false)}
            />
          )}
        </section>
      )}
      {!!frame?.lastChanges?.length && (
        <section className="play-changes" aria-live="polite">
          <h2>
            {t("playLastStep")} · {frame.lastChanges.length}
          </h2>
          {frame.lastChanges.map(({ variable, before, after }) => {
            const v = variables.get(variable)
            if (!v) return null
            return (
              <div className="play-change" key={v.id} data-variable={v.id}>
                <bdi>{v.name}</bdi>
                <span className="row">
                  <bdi>{valueLabel(v, before, t)}</bdi>
                  <ArrowRight size={13} />
                  <strong>
                    <bdi>{valueLabel(v, after, t)}</bdi>
                  </strong>
                </span>
              </div>
            )
          })}
        </section>
      )}
      {frame && project && <OnPath project={project} trail={frame.trail} />}
      {(names.length > 0 || !variables.size) && (
        <section>
          <h2>{t("initial")}</h2>
          <div className="row wrap play-flags">
            <Windowed items={names} label={t("initial")} size={16}>
              {(flag) => (
                <Button
                  size="sm"
                  key={flag}
                  variant={active.has(flag) ? "primary" : "secondary"}
                  aria-pressed={active.has(flag)}
                  onPress={() =>
                    flags(active.has(flag) ? initial.filter((v) => v !== flag) : [...initial, flag])
                  }
                >
                  {flag}
                </Button>
              )}
            </Windowed>
            {!names.length && <small>{t("none")}</small>}
          </div>
          {frame && (
            <div className="play-current-flags">
              <h2>{t("flags")}</h2>
              <code>{frame.flags.join(", ") || "—"}</code>
            </div>
          )}
        </section>
      )}
      {frame && scene && (
        <>
          {!inlineLocks && (
            <section>
              <h2>
                {t("blockedChoices")} · {frame.blocked.length}
              </h2>
              {!frame.blocked.length && <small>{t("none")}</small>}
              <Windowed items={blocked} label={t("blockedChoices")} size={8}>
                {(reason) => {
                  const choice = choices.get(reason.id)
                  return (
                    choice && (
                      <BlockedChoice
                        key={reason.id}
                        reason={reason}
                        choice={choice}
                        values={frame.values}
                        variables={variables}
                        destination={titles.get(choice.target)}
                        history={history}
                        rewind={rewind}
                      />
                    )
                  )
                }}
              </Windowed>
            </section>
          )}
          <section className="play-trace">
            <h2>
              {t("trace")} · {frame.trail.length}
            </h2>
            <Windowed items={frame.trail} label={t("trace")} size={12} last>
              {(id, i) => {
                const current = i === frame.trail.length - 1
                const title = titles.get(id)
                const caption = i > 0 ? captions.get(path[i - 1]) : undefined
                return (
                  <Button
                    variant="ghost"
                    key={i}
                    size="sm"
                    aria-current={current ? "step" : undefined}
                    aria-label={
                      (current ? t("currentVersion") : t("playRewind")) + " " + number(i) + " · " + title +
                      (caption ? " " + caption : "")
                    }
                    onPress={() => rewind(i)}
                  >
                    <span className="ordinal">{number(i)} ·</span>
                    <span className="trace-step">
                      <span className="ellipsis" title={title}>
                        {title}
                      </span>
                      {caption && (
                        <small className="ellipsis" title={caption}>
                          {caption}
                        </small>
                      )}
                    </span>
                  </Button>
                )
              }}
            </Windowed>
          </section>
        </>
      )}
    </aside>
  )
}
