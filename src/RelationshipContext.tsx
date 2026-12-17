import { useMemo, useState } from "react"
import { Button } from "@heroui/react"
import { Pencil, Plus } from "lucide-react"
import type { CastHistory } from "./castContext"
import { connections } from "./castModel"
import { useT } from "./i18n"
import type { Project } from "./model"
import { castNames, currentTurn, pairName, toneKeys } from "./relationshipModel"
import { RelationshipEditor, type RelationshipEdit } from "./RelationshipEditor"
import { Windowed } from "./Windowed"
import { Icon } from "./ui"
import "./relationshipContext.css"

interface ContextProps {
  project: Project
  history: CastHistory
  onPath: boolean
  person: string
  change: (next: Project) => void
}
export function AtScene({ project, history, onPath, person, change }: ContextProps) {
  const t = useT()
  const [edit, write] = useState<RelationshipEdit>()
  const links = useMemo(() => connections(project, person), [project.relationships, person])
  const names = useMemo(() => castNames(project.characters), [project.characters])
  const { sceneId, prior } = history
  if (names.size < 2) return null
  return (
    <section className="rel-scene">
      <div className="row">
        <h3>
          {t("castRelationships")} · {links.length}
        </h3>
        <span className="spacer" />
        <Icon label={t("relNew")} run={() => write({ kind: "relationship", from: person })}>
          <Plus />
        </Icon>
      </div>
      {!!links.length && <small>{t(onPath ? "ciPathHelp" : "relSceneHelp")}</small>}
      <Windowed items={links} label={t("castRelationships")} size={4}>
        {(link) => {
          const incoming = currentTurn(link, prior) ?? link
          const here = link.turns?.find((turn) => turn.sceneId === sceneId)
          const state = here ?? incoming
          const pair = pairName(link, names)
          return (
            <article key={link.id}>
              <small>{pair}</small>
              <div>
                {here && <small>{incoming.label} → </small>}
                <strong>{state.label}</strong>
                {state.tone && <small>{t(toneKeys[state.tone])}</small>}
              </div>
              {state.description && <p>{state.description}</p>}
              <Button
                variant="ghost"
                size="sm"
                aria-label={t(here ? "relEditTurn" : "relAddTurn") + " · " + pair}
                onPress={() => write({ kind: "turn", relationshipId: link.id, id: here?.id, sceneId })}
              >
                {here ? <Pencil /> : <Plus />}
                {t(here ? "relEditTurn" : "relAddTurn")}
              </Button>
            </article>
          )
        }}
      </Windowed>
      {edit && (
        <RelationshipEditor
          project={project}
          edit={edit}
          close={() => write(undefined)}
          save={(next) => {
            change(next)
            write(undefined)
          }}
        />
      )}
    </section>
  )
}

export function OnPath({ project, trail }: { project: Project; trail: string[] }) {
  const t = useT()
  const names = useMemo(() => castNames(project.characters), [project.characters])
  const changes = useMemo(() => {
    const order = new Map(trail.map((id, i) => [id, i]))
    const prior = new Map(trail.slice(0, -1).map((id, i) => [id, i]))
    return (project.relationships ?? [])
      .flatMap((link) => {
        if (!link.turns?.length) return []
        const state = currentTurn(link, order)
        const index = state?.sceneId ? order.get(state.sceneId)! : -1
        const previous = index === trail.length - 1 ? (currentTurn(link, prior) ?? link) : undefined
        return [{ link, state: state ?? link, index, previous }]
      })
      .sort((a, b) => b.index - a.index)
  }, [project.relationships, trail])
  if (!changes.length) return null
  return (
    <section className="rel-played">
      <h2>
        {t("castRelationships")} · {t("relPlayed")}
      </h2>
      <Windowed items={changes} label={t("castRelationships")} size={6}>
        {({ link, state, previous }) => (
          <article key={link.id}>
            <small>{pairName(link, names)}</small>
            <div>
              {previous && <span>{previous.label} → </span>}
              <strong>{state.label}</strong>
              {state.tone && <small>{t(toneKeys[state.tone])}</small>}
            </div>
            {state.description && <p>{state.description}</p>}
          </article>
        )}
      </Windowed>
    </section>
  )
}
