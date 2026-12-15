import { Button } from "@heroui/react"
import { ArrowUpRight, Crosshair, Pencil, Plus, UserRound } from "lucide-react"
import { useT } from "./i18n"
import { type Asset, type Character, type Relationship, type RelationshipTurn } from "./model"
import type { RelationshipEdit } from "./RelationshipEditor"
import {
  currentTurn,
  orderedTurns,
  pairName,
  toneKeys,
  type Moment,
  type Pair,
  type SceneOrder,
} from "./relationshipModel"
import { Windowed } from "./Windowed"
import { Icon } from "./ui"
import { Portrait } from "./CastPortrait"

type Props = {
  pair: Pair
  focus: Character
  focusOn: (id: string) => void
  assets: Map<string, Asset>
  at?: Moment
  order: SceneOrder
  ranks: Map<string, number>
  seek: (id: string) => void
  open: (id: string) => void
  go: (sceneId: string, blockId?: string) => void
  edit: (edit: RelationshipEdit) => void
}
function Events({ link, order, at, ranks, go, seek, edit, focus, pair }: Props & { link: Relationship }) {
  const t = useT()
  const turns = orderedTurns(link, order)
  const current = currentTurn(link, ranks, at?.index ?? -1)
  const hasHere = current && current.sceneId === at?.scene.id
  const names = new Map([focus, pair.character].map((c) => [c.id, c.name]))
  function entry(turn?: RelationshipTurn) {
    const item = turn ?? link
    const moment = turn?.sceneId ? order.get(turn.sceneId) : undefined
    const title = moment?.title ?? t(turn ? "relUnplaced" : "relInitial")
    const isCurrent = current === turn
    const tone = item.tone
    const label = turn ? t("relEditTurn") : t("relEdit")
    return (
      <div key={turn?.id ?? ""} className="rel-moment" data-tone={tone} aria-current={isCurrent || undefined}>
        <div className="row rel-moment-tools">
          {!!turn && !moment ? (
            <small>{title}</small>
          ) : (
            <Button variant="ghost" size="sm" aria-label={title} onPress={() => seek(turn?.sceneId ?? "")}>
              <span className="ellipsis">{title}</span>
            </Button>
          )}
          <span className="spacer" />
          {moment && (
            <Icon label={t("open") + " · " + moment.title} run={() => go(moment.scene.id)}>
              <ArrowUpRight />
            </Icon>
          )}
          <Icon
            label={label + " · " + item.label}
            run={() =>
              edit(
                turn
                  ? { kind: "turn", relationshipId: link.id, id: turn.id }
                  : { kind: "relationship", from: link.from, to: link.to, id: link.id },
              )
            }
          >
            <Pencil />
          </Icon>
        </div>
        <div className="rel-label">
          <strong dir="auto">{item.label}</strong>
          {tone && <small>{t(toneKeys[tone])}</small>}
        </div>
        {item.description && <p dir="auto">{item.description}</p>}
      </div>
    )
  }
  return (
    <section className="rel-events">
      <div className="row">
        <h3 dir="auto">{pairName(link, names)}</h3>
        <span className="spacer" />
        <small title={t("relTurns")}>{turns.length}</small>
      </div>
      {entry()}
      <Windowed
        key={current?.id ?? ""}
        items={turns}
        size={10}
        initialIndex={current ? turns.indexOf(current) : 0}
        label={t("relTurns")}
      >
        {(turn) => entry(turn)}
      </Windowed>
      <Button
        size="sm"
        variant="tertiary"
        onPress={() =>
          edit({ kind: "turn", relationshipId: link.id, sceneId: hasHere ? undefined : at?.scene.id })
        }
      >
        <Plus />
        {t("relAddTurn")}
      </Button>
    </section>
  )
}
export function RelationshipHistory(props: Props) {
  const { pair, assets, at, focus, go, open, focusOn, order, edit } = props
  const t = useT()
  const other = pair.character
  return (
    <>
      <div className="rel-partner row">
        <Portrait character={other} assets={assets} />
        <div className="rel-identity">
          <strong className="ellipsis" dir="auto">
            {other.name}
          </strong>
          <small className="ellipsis">
            {other.profile?.role || other.profile?.occupation || t("character")}
          </small>
        </div>
        <Icon label={t("relFocus") + " · " + other.name} run={() => focusOn(other.id)}>
          <Crosshair />
        </Icon>
        <Icon label={t("relOpen") + " · " + other.name} run={() => open(other.id)}>
          <UserRound />
        </Icon>
      </div>
      <Windowed items={pair.links} size={4} label={t("castRelationships")}>
        {(link) => <Events key={link.id} {...props} link={link} />}
      </Windowed>
      {!pair.links.length && (
        <div className="rel-missing">
          <Button
            variant="secondary"
            size="sm"
            onPress={() => edit({ kind: "relationship", from: focus.id, to: other.id })}
          >
            <Plus />
            {t("relNew")}
          </Button>
        </div>
      )}
      <section className="rel-shared">
        <h3>
          {t("relMapShared")} · {pair.shared}
        </h3>
        <Windowed items={pair.appearances} label={t("relMapShared")} size={12}>
          {({ scene, lines }) => (
            <Button
              variant="ghost"
              size="sm"
              key={scene.id}
              aria-current={at?.scene === scene || undefined}
              onPress={() => go(scene.id, lines.find((l) => l.spoken)?.block.id)}
            >
              <span className="ellipsis">{order.get(scene.id)?.title}</span>
              <ArrowUpRight />
            </Button>
          )}
        </Windowed>
      </section>
    </>
  )
}
