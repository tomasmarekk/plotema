import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Button, Spinner } from "@heroui/react"
import { Check, ChevronLeft, ChevronRight, CircleMinus, Play, UnlockKeyhole } from "lucide-react"
import { call } from "./api"
import {
  releaseRequirements,
  withChoice,
  type ChoiceReport,
  type RequirementEdit,
  type Resolution,
} from "./choicePathModel"
import { failure, useT } from "./i18n"
import { routeChoices } from "./issueRoutes"
import type { Choice, Project } from "./model"
import type { Frame } from "./PlayState"
import type { HistoryIndex } from "./priorChoices"
import { SelectionMark } from "./ui"
import "./choiceDiagnosis.css"

type Rule = { id: string; title: string; detail?: string; group?: boolean }
export type Investigation = {
  data: ChoiceReport
  rows: Rule[]
  history: HistoryIndex
  trigger: Element
}
type Props = {
  item: Investigation
  version: { choice: Choice; project: Project }
  source: string
  trail: (path: string[]) => ReactNode
  play: (preview: { project: Project; path: string[]; name: string; trigger: Element }) => void
  apply?: (changes: RequirementEdit) => void
}

function RuleText({ id, rows }: { id: string; rows: Rule[] }) {
  const rule = rows.find((r) => r.id === id)!
  const children = id === "prior" ? /^p\d+$/ : /^t\d+$/
  return (
    <div className="lk-text">
      <bdi>{rule.title}</bdi>
      {rule.detail && <small>{rule.detail}</small>}
      {rule.group && (
        <ul>
          {rows
            .filter((row) => children.test(row.id))
            .map((row) => (
              <li key={row.id}>
                <bdi>{row.title}</bdi>
                {row.detail && <small>{row.detail}</small>}
              </li>
            ))}
        </ul>
      )}
    </div>
  )
}

function Failed({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useT()
  return (
    <div className="cx-warning" role="alert">
      {failure(t, error)}{" "}
      <Button size="sm" variant="secondary" onPress={retry}>
        {t("retry")}
      </Button>
    </div>
  )
}

// Confirm this exact path with playback before allowing an edit. A new
// option remounts the trial, so no old result can enable its actions.
function Trial({
  item,
  version,
  source,
  trail,
  play,
  apply,
  report,
  option,
}: Props & {
  report: ChoiceReport
  option: Resolution
}) {
  const t = useT()
  const { choice, project } = version
  const [retry, attempt] = useState(0)
  const [result, receive] = useState<
    { error: unknown } | { project: Project; changes: RequirementEdit; path: string[] }
  >()
  useEffect(() => {
    let live = true
    async function verify() {
      const path = routeChoices(report.routes, option.witness)
      const scene = project.scenes.find((s) => s.id === source)
      if (!path || !scene) throw { code: "invalid" }
      const changes = releaseRequirements(choice, option.remove)
      const trial = withChoice(project, scene, choice, { ...choice, ...changes })
      const frame = await call<Frame>("play", { project: trial, path })
      if (frame.sceneId !== source || !frame.available.includes(choice.id)) throw { code: "invalid" }
      if (live) receive({ project: trial, changes, path })
    }
    verify().catch((error) => {
      if (live) receive({ error })
    })
    return () => {
      live = false
    }
  }, [project, choice, source, option, report, retry])
  return (
    <>
      <h4>{t("lkRemove")}</h4>
      <ul className="lk-remove">
        {option.remove.map((id) => (
          <li key={id}>
            <CircleMinus />
            <RuleText rows={item.rows} id={id} />
          </li>
        ))}
      </ul>
      {!result ? (
        <Spinner aria-label={t("loading")} />
      ) : "error" in result ? (
        <Failed
          error={result.error}
          retry={() => {
            receive(undefined)
            attempt(retry + 1)
          }}
        />
      ) : (
        <>
          <div className="lk-verified" role="status">
            <UnlockKeyhole />
            {t("lkOpened")}{" "}
            <b>
              {option.opened} / {report.locked}
            </b>
          </div>
          <div className="lk-actions">
            <Button
              size="sm"
              variant="secondary"
              onPress={({ target }) =>
                play({
                  project: result.project,
                  path: result.path,
                  name: t("lkPlay"),
                  trigger: target,
                })
              }
            >
              <Play />
              {t("lkPlay")}
            </Button>
            {apply && (
              <Button size="sm" onPress={() => apply(result.changes)}>
                <Check />
                {t("lkUse")}
              </Button>
            )}
          </div>
          {trail(result.path)}
        </>
      )}
    </>
  )
}

function Options(props: Props & { report: ChoiceReport; reset: () => void }) {
  const t = useT()
  const [index, choose] = useState(0)
  const { options, more } = props.report.diagnosis!
  if (!options.length)
    return (
      <div className="lk-empty">
        <p role="status">{t("lkNone")}</p>
        <Button size="sm" variant="secondary" onPress={props.reset}>
          {t("lkReset")}
        </Button>
      </div>
    )
  return (
    <>
      <div className="lk-nav">
        <h3 aria-live="polite">
          {t("lkOption")} {index + 1} / {options.length}
        </h3>
        {options.length > 1 && (
          <>
            <Button
              isIconOnly
              size="sm"
              variant="secondary"
              aria-label={t("lkPrev")}
              isDisabled={!index}
              onPress={() => choose(index - 1)}
            >
              <ChevronLeft />
            </Button>
            <Button
              isIconOnly
              size="sm"
              variant="secondary"
              aria-label={t("lkNext")}
              isDisabled={index + 1 === options.length}
              onPress={() => choose(index + 1)}
            >
              <ChevronRight />
            </Button>
          </>
        )}
      </div>
      {more && <p className="cx-info">{t("lkMore")}</p>}
      <Trial key={index} {...props} option={options[index]} />
    </>
  )
}

function Filtered(props: Props & { keep: string[]; reset: () => void }) {
  const t = useT()
  const {
    keep,
    version: { project, choice },
  } = props
  const [result, receive] = useState<{ report: ChoiceReport } | { error: unknown }>()
  const [retry, attempt] = useState(0)
  useEffect(() => {
    if (!keep.length) return
    let live = true
    const timer = setTimeout(() => {
      call<ChoiceReport>("choicePaths", { project, choiceId: choice.id, keep }).then(
        (report) => {
          if (live) receive(report.diagnosis ? { report } : { error: { code: "invalid" } })
        },
        (error) => {
          if (live) receive({ error })
        },
      )
    }, 120)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [project, choice.id, keep, retry])
  if (!keep.length) return <Options {...props} report={props.item.data} />
  if (!result) return <Spinner aria-label={t("loading")} />
  if ("error" in result)
    return (
      <Failed
        error={result.error}
        retry={() => {
          receive(undefined)
          attempt(retry + 1)
        }}
      />
    )
  return <Options {...props} report={result.report} />
}

export function ChoiceDiagnosis(props: Props) {
  const t = useT()
  const {
    item: { rows, data, history },
    version: { choice },
    source,
    apply,
  } = props
  const [keep, protect] = useState<string[]>([])
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  const { never, conflict, clauses } = data.diagnosis!
  const other = clauses.filter((id) => !never.includes(id) && !conflict.includes(id))
  const reset = () => protect([])
  const group = (ids: string[], title: string, warning = true) =>
    !!ids.length && (
      <section>
        <h3 data-warning={warning}>{title}</h3>
        {ids.map((id) => {
          const row = rows.find((r) => r.id === id)!
          return (
            <div key={id} className="lk-rule">
              <RuleText rows={rows} id={id} />
              <SelectionMark
                label={t("lkKeep") + " · " + row.title}
                checked={keep.includes(id)}
                set={(value) => protect((prev) => (value ? [...prev, id] : prev.filter((x) => x !== id)))}
              />
            </div>
          )
        })}
      </section>
    )
  return (
    <div className="lk-desk">
      <div className="cx-summary">
        <h2 ref={heading} tabIndex={-1} dir="auto">
          {choice.label || t("continue")}
        </h2>
        <div>
          {history.names.get(source)} · {t(apply ? "draft" : "cxOriginal")}
        </div>
      </div>
      <div className="lk-grid">
        <div className="lk-rules">
          <div className="lk-nav">
            <h3>{t("tests")}</h3>
            <span>{t("lkKeep")}</span>
          </div>
          {group(never, t("cxUnmet"))}
          {group(conflict, t("lkConflict"))}
          {group(other, t("lkOther"), false)}
          <p className="cx-info">{t("lkHint")}</p>
        </div>
        <section className="lk-panel">
          <Filtered key={keep.join(",")} {...props} keep={keep} reset={reset} />
        </section>
      </div>
    </div>
  )
}
