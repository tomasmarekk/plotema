import { useMemo, useState, type ReactNode } from "react"
import { Button, Input, Pagination } from "@heroui/react"
import { ArrowRight, Check, LockKeyhole, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react"
import { useT } from "./i18n"
import { number, type Choice, type Project, type Scene, type Variable } from "./model"
import { VariableValue } from "./RuleEditor"
import { testLabel, validValue, valueLabel, variableIndex } from "./stateModel"
import { Icon, Popup } from "./ui"
import { flagMap } from "./workflow"

type Values = Record<string, number>
type Blocked = { id: string; condition: string; failed?: number[]; flagBlocked?: boolean }
export type Frame = {
  trail: string[]
  blocked: Blocked[]
  sceneId: string
  flags: string[]
  available: string[]
  values: Values
  lastChanges: { variable: string; before: number; after: number }[]
}

// Keep long runs and large projects usable without mounting an editor for
// every variable or a button for every step in the entire replay.
function Windowed<T>({
  items,
  label,
  size,
  last,
  children,
}: {
  items: T[]
  label: string
  size: number
  last?: boolean
  children: (item: T, index: number) => ReactNode
}) {
  const maximum = Math.max(0, Math.ceil(items.length / size) - 1)
  const [offset, set] = useState(0)
  const page = last ? Math.max(0, maximum - offset) : Math.min(maximum, offset)
  const start = page * size
  const range = (n: number) => n * size + 1 + "–" + Math.min(items.length, (n + 1) * size)
  const go = (n: number) => set(last ? maximum - n : n)
  return (
    <>
      {maximum > 0 && (
        <Pagination aria-label={label} size="sm" className="play-pages">
          <Pagination.Summary aria-live="polite">
            {range(page)} / {items.length}
          </Pagination.Summary>
          <Pagination.Content>
            <Pagination.Item>
              <Pagination.Previous
                type="button"
                aria-label={label + " · " + range(Math.max(0, page - 1))}
                isDisabled={page === 0}
                onPress={() => go(page - 1)}
              >
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            <Pagination.Item>
              <Pagination.Next
                type="button"
                aria-label={label + " · " + range(Math.min(maximum, page + 1))}
                isDisabled={page === maximum}
                onPress={() => go(page + 1)}
              >
                <Pagination.NextIcon />
              </Pagination.Next>
            </Pagination.Item>
          </Pagination.Content>
        </Pagination>
      )}
      {items.slice(start, start + size).map((item, index) => children(item, start + index))}
    </>
  )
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

function BlockedChoice({
  reason,
  choice,
  variables,
  values,
  destination,
}: {
  reason: Blocked
  choice: Choice
  variables: Map<string, Variable>
  values: Values
  destination?: string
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

export function PlayState({
  project,
  scene,
  frame,
  initial,
  initialValues,
  rewind,
  flags,
  apply,
}: {
  project: Project
  scene?: Scene
  frame?: Frame
  initial: string[]
  initialValues: Values
  rewind: (index: number) => void
  flags: (next: string[]) => void
  apply: (next: Values) => void
}) {
  const t = useT()
  const [editing, edit] = useState(false)
  const variables = useMemo(() => variableIndex(project.variables), [project.variables])
  const names = useMemo(() => Array.from(flagMap(project).keys()), [project.scenes])
  const titles = useMemo(() => new Map(project.scenes.map((s) => [s.id, s.title])), [project.scenes])
  const choices = useMemo(() => new Map(scene?.choices.map((c) => [c.id, c])), [scene])
  const active = new Set(initial)
  return (
    <aside className="debug-pane play-state" aria-label={t("debug")}>
      {!!project.variables?.length && (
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
            <VariableList variables={project.variables}>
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
              variables={project.variables}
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
          <section>
            <h2>
              {t("blockedChoices")} · {frame.blocked.length}
            </h2>
            {!frame.blocked.length && <small>{t("none")}</small>}
            <Windowed items={frame.blocked} label={t("blockedChoices")} size={8}>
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
                    />
                  )
                )
              }}
            </Windowed>
          </section>
          <section className="play-trace">
            <h2>
              {t("trace")} · {frame.trail.length}
            </h2>
            <Windowed items={frame.trail} label={t("trace")} size={12} last>
              {(id, i) => {
                const current = i === frame.trail.length - 1
                const title = titles.get(id)
                return (
                  <Button
                    variant="ghost"
                    key={i}
                    size="sm"
                    aria-current={current ? "step" : undefined}
                    aria-label={
                      (current ? t("currentVersion") : t("playRewind")) + " " + number(i) + " · " + title
                    }
                    onPress={() => rewind(i)}
                  >
                    <span className="ordinal">{number(i)}</span>
                    <span className="ellipsis" title={title}>
                      {title}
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
