import { useMemo } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowUpRight,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Ear,
  Mic,
  Pencil,
  Play,
  TriangleAlert,
  Users,
} from "lucide-react"
import { failure, useT } from "./i18n"
import { usePresenceScene } from "./usePresenceScene"
import { sceneLabel, type Project } from "./model"
import { appearances, roleLines, type Scope, type Role } from "./presenceModel"
import { evidence } from "./PresenceGrid"
import { formatClock } from "./timing"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import { routeTo, type TestPlay, type StoryTest } from "./storyTests"

// For an overlap confirmed by the core, show the matching roles only.
const actorKey = (actor?: string) =>
  actor
    ?.split(/\p{White_Space}+/u)
    .filter(Boolean)
    .join(" ")
    .normalize("NFC")
    .toLowerCase()

export function PresenceDetail({
  project,
  scope,
  role,
  column,
  test,
  choose,
  open,
  go,
  launch,
  edit,
}: {
  project: Project
  scope: Scope
  role: Role
  column: number
  test?: StoryTest
  choose: (index: number) => void
  open: () => void
  go: (scene: string, block?: string) => void
  launch: (test: TestPlay) => void
  edit: (dialog: "actor" | "cast" | "compare") => void
}) {
  const t = useT(),
    { character: person } = role,
    visits = scope.visits
  const visit = visits[column],
    { scene, step, index } = visit,
    c = visit.cast.get(role.person)
  const { before, after, gap, from, to } = appearances(visits, role.person, column)
  const names = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const source = usePresenceScene(project, index)
  const lines = useMemo(() => source.scene ? roleLines(source.scene, person.id) : [], [source.scene, person.id])
  const others = useMemo(() => {
    if (!c?.paired) return []
    const key = actorKey(person.profile?.actor)
    return visit.data.cast
      .filter((x) => x.paired && x.person !== role.person)
      .map((x) => project.characters[x.person])
      .filter((x) => actorKey(x.profile?.actor) === key)
  }, [c, person, role.person, visit.data, project.characters])
  const jump = (i: number, label: string) => (
    <Button size="sm" variant="ghost" aria-label={label} isDisabled={i < 0} onPress={() => choose(i)}>
      {i < 0 ? "—" : (test ? visits[i].step + 1 + " · " : "") + sceneLabel(visits[i].scene, visits[i].index)}
    </Button>
  )
  return (
    <section className="cp-details" aria-label={t("details")}>
      <section className="cp-role">
        <div className="row">
          <Button
            className="cp-link"
            size="sm"
            variant="ghost"
            onPress={open}
            aria-label={t("editCharacter") + " · " + person.name}
          >
            <b dir="auto" className="ellipsis">
              {person.name}
            </b>
            <ArrowUpRight />
          </Button>
          <span className="spacer" />
          {scope.roles.length > 1 && (
            <Icon label={t("cpCompare")} run={() => edit("compare")}>
              <ArrowLeftRight />
            </Icon>
          )}
        </div>
        <Button
          className="cp-actor"
          size="sm"
          variant="ghost"
          aria-label={t("cpActorEdit")}
          onPress={() => edit("actor")}
        >
          <Mic />
          <span className="ellipsis" dir="auto">
            {person.profile?.actor || t("castUnassigned")}
          </span>
          <Pencil />
        </Button>
        <dl className="cp-summary">
          <dt>{t("castAppearances")}</dt>
          <dd>
            {role.visits} / {visits.length}
          </dd>
          {test && (
            <>
              <dt>{t("cpScenes")}</dt>
              <dd>
                {role.scenes} / {scope.distinct.length}
              </dd>
            </>
          )}
          <dt>{t("cpShare")}</dt>
          <dd>{scope.lines ? Math.round((role.lines * 1000) / scope.lines) / 10 + "%" : "—"}</dd>
          <dt>{t("cpTime")}</dt>
          <dd title={role.estimated ? t("tmEstimate") : undefined}>
            {role.estimated && "≈ "}
            {formatClock(role.speechMs)}
          </dd>
          <dt>
            {t("lines")} · {t("words")}
          </dt>
          <dd>
            {role.lines} · {role.words}
          </dd>
        </dl>
      </section>
      <section className="cp-path">
        <div className="row">
          <Icon label={t("cpBefore")} disabled={before < 0} run={() => choose(before)}>
            <ChevronLeft />
          </Icon>
          <b>{t("castAppearances")}</b>
          <Icon label={t("cpAfter")} disabled={after < 0} run={() => choose(after)}>
            <ChevronRight />
          </Icon>
        </div>
        <dl className="cp-summary">
          <dt>{t("cpFirst")}</dt>
          <dd>{jump(role.first, t("cpFirst"))}</dd>
          <dt>{t("cpLast")}</dt>
          <dd>{jump(role.last, t("cpLast"))}</dd>
          <dt title={t("cpGapHint")}>{t("cpGap")}</dt>
          <dd>{gap || "—"}</dd>
        </dl>
        {gap > 0 && (
          <div className="row cp-gap">
            {jump(from, t("cpGap") + " · " + t("tmStart"))}
            <span />
            <b>{gap}</b>
            <span />
            {jump(to, t("cpGap") + " · " + t("tmEnd"))}
          </div>
        )}
      </section>
      <section className="cp-scene">
        <div className="row">
          <Button
            className="cp-link"
            variant="ghost"
            size="sm"
            onPress={() => go(scene.id)}
            aria-label={t("issueScene") + " · " + scene.title}
          >
            <span>{sceneLabel(scene, index)}</span>
            <b className="ellipsis" dir="auto">
              {scene.title}
            </b>
            <ArrowUpRight />
          </Button>
          <span className="spacer" />
          {test && (
            <Icon label={t("qaJump")} run={() => launch(routeTo(test, step))}>
              <Play />
            </Icon>
          )}
          <Icon label={t("cpChange")} run={() => edit("cast")}>
            <Users />
          </Icon>
        </div>
        <p className="cp-context">
          {[
            test && t("cpStep") + " " + (step + 1),
            visit.data.omitted && t("spOmitted"),
            evidence(t, c),
            visit.data.unassigned && t("cpUnknown") + " " + visit.data.unassigned,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {c?.paired && (
          <p className="cp-warn">
            <TriangleAlert />
            <span>
              {t("cpActorHint")}{" "}
              <b>
                {others
                  .slice(0, 8)
                  .map((x) => x.name)
                  .join(", ")}
                {others.length > 8 && " …"}
              </b>
            </span>
          </p>
        )}
        {!!source.error ? (
          <div role="alert">
            {failure(t, source.error)}
            <Button size="sm" onPress={source.reload}>{t("retry")}</Button>
          </div>
        ) : !source.scene ? (
          <Spinner size="sm" aria-label={t("loading")} />
        ) : !lines.length && (
          <p className="cp-synopsis" dir="auto">
            {source.scene.synopsis || scene.heading}
          </p>
        )}
        <div key={JSON.stringify([scene.id, person.id])} className="cp-lines">
          <Windowed items={lines} label={t("lines")} size={15}>
            {(line) => {
              const speaking = line.speaker === person.id,
                Mark = speaking ? Mic : Ear
              return (
                <Button key={line.id} size="sm" variant="ghost" onPress={() => go(scene.id, line.id)}>
                  <Mark aria-label={t(speaking ? "cpSpoken" : "cpHeard")} />
                  <span>
                    <small dir="auto">
                      {names.get(line.speaker) ?? t("rtSpeaker")}
                      {line.meta?.listener && " → " + (names.get(line.meta.listener) ?? t("listener"))}
                    </small>
                    <span dir="auto">{line.text}</span>
                  </span>
                  <ArrowUpRight />
                </Button>
              )
            }}
          </Windowed>
        </div>
      </section>
    </section>
  )
}
