import { useEffect, useLayoutEffect, useMemo, useState } from "react"
import { Button, Chip, Spinner } from "@heroui/react"
import { ArrowUpRight, GitBranch, ChevronDown, LockKeyhole, Play } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import type { Choice, Project, Relationship } from "./model"
import { choiceLabels, choiceNames, variableIndex } from "./stateModel"
import { Lookup } from "./RelationshipEditor"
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

type ChoiceIndex = Map<string, { choice: Choice; sceneId: string }>
type Rules = { names: ReturnType<typeof choiceNames>; variables: ReturnType<typeof variableIndex> }
const readings = { playable: "raPlayable", locked: "qaDenied", unknown: "cxPartial" } as const

function Witness({
  state,
  link,
  choices,
  rules,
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
  choices: ChoiceIndex
  rules: Rules
}) {
  const t = useT()
  const [open, show] = useState(false)
  const [original, inspect] = useState(false)
  const value = link.turns?.find((item) => item.id === state.turnId)
  const from = value?.sceneId && order.get(value.sceneId)
  const path = original ? state.path : (state.alternative ?? state.path)
  const stop = original || !state.alternative ? state.blockedAt : undefined
  const locked = path && stop !== undefined ? choices.get(path[stop]) : undefined
  const start = sceneStart(project)
  const trail = useMemo(
    () =>
      path && stop === undefined && state.status === "playable"
        ? [start, ...path.map((id) => choices.get(id)!.choice.target)]
        : undefined,
    [choices, path, start, state.status, stop],
  )
  const name = t("relRoute") + " · " + at.scene.title
  const activePath =
    !!active && !!trail && trail.length === active.length && trail.every((scene, i) => scene === active[i])
  const reached = state.status === "playable"
  return (
    <div className="rel-witness" data-tone={(value ?? link).tone}>
      <div className="row rel-origin">
        <small>{from ? from.title : t("relInitial")}</small>
        <Chip
          variant="soft"
          color={reached ? "success" : state.status === "locked" ? "warning" : "default"}
          size="sm"
        >
          {t(readings[state.status])}
        </Chip>
      </div>
      <div className="row">
        <strong>{(value ?? link).label}</strong>
        {path && (
          <Button variant="ghost" size="sm" onPress={() => show(!open)} aria-expanded={open}>
            {t("relChoices")} · {path.length}
            <ChevronDown size={13} />
          </Button>
        )}
      </div>
      {(value ?? link).description && <p>{(value ?? link).description}</p>}
      {state.alternative && (
        <small className="rel-recovered">
          <GitBranch size={13} />
          {t("raDetour")}
        </small>
      )}
      {open && path && (
        <div className="rel-steps">
          {state.alternative && (
            <div className="rel-switch row">
              <Button
                size="sm"
                variant={!original ? "secondary" : "ghost"}
                aria-pressed={!original}
                onPress={() => inspect(false)}
              >
                {t("raPlayable")} · {state.alternative.length}
              </Button>
              <Button
                size="sm"
                variant={original ? "secondary" : "ghost"}
                aria-pressed={original}
                onPress={() => inspect(true)}
              >
                {t("qaDenied")} · {state.path?.length}
              </Button>
            </div>
          )}
          {locked && stop !== undefined && (
            <div className="rel-blocked">
              <small className="row">
                <LockKeyhole size={12} />
                {t("qaLocked")} · {stop + 1}
              </small>
              <b>{locked.choice.label || t("continue")}</b>
              <p>{choiceLabels(locked.choice, rules.variables, t, rules.names).condition}</p>
              <div className="rel-witness-actions row">
                <Button
                  variant="secondary"
                  size="sm"
                  onPress={() =>
                    launch(
                      path.slice(0, stop),
                      t("relRoute") + " · " + order.get(locked.sceneId)!.scene.title,
                    )
                  }
                >
                  <Play />
                  {t("raBefore")}
                </Button>
                <Button size="sm" variant="ghost" onPress={() => go(locked.sceneId)}>
                  {t("knScene")}
                  <ArrowUpRight />
                </Button>
              </div>
            </div>
          )}
          <Windowed
            key={original ? "original" : "primary"}
            label={t("relRoute")}
            items={["", ...path]}
            size={10}
            initialIndex={stop ?? 0}
          >
            {(id, i) => {
              const choice = choices.get(id)?.choice
              const moment = order.get(choice?.target ?? start)
              return (
                moment && (
                  <Button
                    variant="ghost"
                    size="sm"
                    key={i}
                    data-beyond={(stop !== undefined && i > stop) || undefined}
                    onPress={() => go(moment.scene.id)}
                  >
                    <span className="ordinal">{i + 1}</span>
                    <span>
                      {choice && <small>{choice.label || t("continue")}</small>}
                      {moment.title}
                    </span>
                    {stop !== undefined && i === stop + 1 ? <LockKeyhole /> : <ArrowUpRight />}
                  </Button>
                )
              )
            }}
          </Windowed>
          {trail && (
            <div className="rel-witness-actions row">
              <Button
                size="sm"
                variant={activePath ? "primary" : "secondary"}
                aria-pressed={activePath}
                onPress={() => preview(link, activePath ? active! : trail)}
              >
                {t("relShow")}
              </Button>
              <Button size="sm" variant="secondary" onPress={() => launch(path, name)}>
                <Play size={14} />
                {t("play")}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function PathsView(
  props: Props & {
    show: (link: Relationship) => void
    onReady: () => void
    focusLink: (link?: Relationship) => void
  },
) {
  const { at, project } = props
  const t = useT()
  const sceneId = at.scene.id
  const [focus, select] = useState("")
  const relationshipId = project.relationships?.some((r) => r.id === focus) ? focus : undefined
  const [response, receive] = useState<{
    project: Project
    sceneId: string
    relationshipId?: string
    data?: RelationshipPaths
    error?: unknown
  }>()
  const result =
    response?.project === project &&
    response.sceneId === sceneId &&
    response.relationshipId === relationshipId
      ? response
      : undefined
  useEffect(() => {
    let active = true
    const timer = setTimeout(
      () =>
        call<RelationshipPaths>("relationshipPaths", {
          project,
          sceneId,
          relationshipId,
          playable: true,
        }).then(
          (data) => {
            if (active) receive({ project, sceneId, relationshipId, data })
          },
          (error) => {
            if (active) receive({ project, sceneId, relationshipId, error })
          },
        ),
      110,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [project, sceneId, relationshipId])
  const { links, names, choices, rules, options } = useMemo(() => {
    const names = castNames(project.characters)
    const links = new Map(project.relationships?.map((link) => [link.id, link]))
    const choices: ChoiceIndex = new Map()
    for (const scene of project.scenes)
      for (const choice of scene.choices) choices.set(choice.id, { choice, sceneId: scene.id })
    const options = [
      { id: "all", name: t("raChanges") },
      ...Array.from(links.values(), (link) => ({
        id: "link/" + link.id,
        name: pairName(link, names),
        detail: link.label,
      })),
    ]
    return {
      links,
      names,
      choices,
      options,
      rules: { variables: variableIndex(project.variables), names: choiceNames(project, t) },
    }
  }, [project, t])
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
      {links.size > 0 && (
        <Lookup
          label={t("castRelation")}
          items={options}
          selected={relationshipId ? "link/" + relationshipId : "all"}
          change={(key) => {
            const id = key === "all" ? "" : key.slice("link/".length)
            select(id)
            props.focusLink(links.get(id))
          }}
        />
      )}
      {!result ? (
        <Spinner aria-label={t("loading")} size="sm" />
      ) : data ? (
        <>
          {data.truncated && <p role="status">{t("relCut")}</p>}
          {!data.truncated && !data.variants.length && <p>{t(relationshipId ? "tcvMissing" : "relSame")}</p>}
          <Windowed items={data.variants} label={t("castRelationships")} size={10} key={sceneId}>
            {(row) => {
              const link = links.get(row.relationshipId)
              const exit = link?.turns?.find((turn) => turn.sceneId === sceneId)
              return (
                link && (
                  <section key={row.relationshipId} className="rel-variant">
                    <div className="row">
                      <strong>{pairName(link, names)}</strong>
                      <Icon
                        run={() => props.show(link)}
                        label={t("relHistory") + " · " + pairName(link, names)}
                      >
                        <ArrowUpRight />
                      </Icon>
                    </div>
                    <Windowed items={row.states} label={t("relRoute")} size={6}>
                      {(state) => (
                        <Witness
                          key={state.turnId ?? ""}
                          state={state}
                          choices={choices}
                          rules={rules}
                          link={link}
                          {...props}
                        />
                      )}
                    </Windowed>
                    {exit && (
                      <div className="rel-exit" data-tone={exit.tone}>
                        <small>
                          {t("relAfter")} · {at.title}
                        </small>
                        <strong>{exit.label}</strong>
                        {exit.description && <p>{exit.description}</p>}
                      </div>
                    )}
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
