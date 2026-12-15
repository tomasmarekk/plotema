import { useEffect, useLayoutEffect, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowUpRight, Check, ChevronDown, LockKeyhole, Play } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { type Project, type Relationship } from "./model"
import { sceneStart } from "./outline"
import {
  castNames,
  pairName,
  type Moment,
  type PathState,
  type RelationshipPaths,
  type SceneOrder,
} from "./relationshipModel"
import { Windowed } from "./Windowed"
import { Icon } from "./ui"

interface Props {
  project: Project
  order: SceneOrder
  at: Moment
  go: (sceneId: string) => void
  preview: (link: Relationship, trail: string[]) => void
  active?: string[]
  launch: (path: string[], name: string) => void
}

function Witness({
  state,
  link,
  choices,
  at,
  order,
  project,
  go,
  launch,
  preview,
  active,
}: Props & {
  state: PathState
  link: Relationship
  choices: Map<string, { label: string; target: string }>
}) {
  const t = useT()
  const [open, show] = useState(false)
  const [outcome, set] = useState<{ project: Project; state: PathState; trail?: string[]; error?: unknown }>()
  const { path } = state
  const value = link.turns?.find((item) => item.id === state.turnId)
  const from = value?.sceneId && order.get(value.sceneId)
  const start = sceneStart(project)
  const result = outcome?.project === project && outcome.state === state ? outcome : undefined
  useEffect(() => {
    if (!open || !path) return
    let active = true
    call<{ sceneId: string; trail: string[] }>("play", { project, path, start, initial: [] }).then(
      (frame) => {
        if (active) set({ project, state, trail: frame.sceneId === at.scene.id ? frame.trail : undefined })
      },
      (error) => {
        if (active)
          set(
            error?.code === "invalid" && error.message === "Choice unavailable on this path"
              ? { project, state }
              : { project, state, error },
          )
      },
    )
    return () => {
      active = false
    }
  }, [open, state, project, at.scene.id, start, path])
  return (
    <div className="rel-witness" data-tone={(value ?? link).tone}>
      <small>{from ? from.title : t("relInitial")}</small>
      <div className="row">
        <strong>{(value ?? link).label}</strong>
        {path && (
          <Button variant="ghost" size="sm" onPress={() => show(!open)} aria-expanded={open}>
            {t("relChoices")} · {path.length} <ChevronDown size={13} />
          </Button>
        )}
      </div>
      {(value ?? link).description && <p>{(value ?? link).description}</p>}
      {open && path && (
        <div className="rel-steps">
          <Windowed label={t("relRoute")} items={["", ...path]} size={10}>
            {(id, i) => {
              const choice = choices.get(id)
              const moment = order.get(choice?.target ?? start)
              return (
                moment && (
                  <Button variant="ghost" size="sm" key={i} onPress={() => go(moment.scene.id)}>
                    <span className="ordinal">{i + 1}</span>
                    <span>
                      {choice && <small>{choice.label || t("continue")}</small>}
                      {moment.title}
                    </span>
                    <ArrowUpRight />
                  </Button>
                )
              )
            }}
          </Windowed>
          {!result ? (
            <Spinner size="sm" aria-label={t("loading")} />
          ) : result.error ? (
            <p role="alert">{failure(t, result.error)}</p>
          ) : result.trail ? (
            <div className="rel-witness-actions row">
              <Button
                size="sm"
                variant={active === result.trail ? "primary" : "secondary"}
                aria-pressed={active === result.trail}
                onPress={() => preview(link, result.trail!)}
              >
                {t("relShow")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onPress={() => launch(path, t("relRoute") + " · " + at.scene.title)}
              >
                <Check size={14} />
                {t("play")}
                <Play size={14} />
              </Button>
            </div>
          ) : (
            <p className="row">
              <LockKeyhole size={13} />
              {t("qaLocked")}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export function PathsView(props: Props & { show: (link: Relationship) => void; onReady: () => void }) {
  const { at, project } = props
  const t = useT()
  const sceneId = at.scene.id
  const [response, receive] = useState<{
    project: Project
    sceneId: string
    data?: RelationshipPaths
    error?: unknown
  }>()
  const result = response?.project === project && response.sceneId === sceneId ? response : undefined
  useEffect(() => {
    let active = true
    const timer = setTimeout(
      () =>
        call<RelationshipPaths>("relationshipPaths", { project, sceneId }).then(
          (data) => {
            if (active) receive({ project, sceneId, data })
          },
          (error) => {
            if (active) receive({ project, sceneId, error })
          },
        ),
      110,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [project, sceneId])
  const { links, names, choices } = useMemo(
    () => ({
      links: new Map(project.relationships?.map((link) => [link.id, link])),
      names: castNames(project.characters),
      choices: new Map(project.scenes.flatMap((scene) => scene.choices.map((c) => [c.id, c] as const))),
    }),
    [project],
  )
  useLayoutEffect(() => {
    if (result) props.onReady()
  }, [result])
  const data = result?.data
  return (
    <div className="rel-paths">
      <h3>
        {t("relArrival")} · {at.title}
      </h3>
      <p>{t("relPathHint")}</p>
      {!result ? (
        <Spinner aria-label={t("loading")} size="sm" />
      ) : data ? (
        <>
          {data.truncated && <p role="status">{t("relCut")}</p>}
          {!data.truncated && !data.variants.length && <p>{t("relSame")}</p>}
          <Windowed items={data.variants} label={t("castRelationships")} size={10} key={sceneId}>
            {(row) => {
              const link = links.get(row.relationshipId)
              return (
                link && (
                  <section key={row.relationshipId} className="rel-variant">
                    <div className="row">
                      <strong>{pairName(link, names)}</strong>
                      <Icon run={() => props.show(link)} label={t("relShow")}>
                        <ArrowUpRight />
                      </Icon>
                    </div>
                    <Windowed items={row.states} label={t("relRoute")} size={6}>
                      {(state) => (
                        <Witness
                          key={state.turnId ?? ""}
                          state={state}
                          choices={choices}
                          link={link}
                          {...props}
                        />
                      )}
                    </Windowed>
                  </section>
                )
              )
            }}
          </Windowed>
        </>
      ) : (
        <p role="alert">{failure(t, result.error)}</p>
      )}
    </div>
  )
}
