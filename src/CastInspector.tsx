import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Label, Popover, Tabs, TextField } from "@heroui/react"
import { ArrowUpRight, ChevronDown, Pin, PinOff, Route, Users } from "lucide-react"
import { Portrait } from "./CastPortrait"
import { AtScene } from "./RelationshipContext"
import { Lookup } from "./RelationshipEditor"
import { AssetPicker } from "./Assets"
import { patchCharacter, patchProfile } from "./castModel"
import { castAppearances, castHistory, type scenePeople, type CastPath } from "./castContext"
import { InspectorArcs } from "./InspectorArcs"
import { useT } from "./i18n"
import { sceneLabel, type Block, type Character, type Project, type Scene } from "./model"
import { Icon, WritingArea } from "./ui"
import { Windowed } from "./Windowed"
import "./cast.css"
import "./cast-context.css"

const CastKnowledge = lazy(() => import("./CastKnowledge"))

interface Props {
  project: Project
  scene: Scene
  block?: Block
  people: ReturnType<typeof scenePeople>
  ordered: Character[]
  selected?: Character
  path?: CastPath
  pinnedCast: string
  pinCast: (id: string) => void
  change: (next: Project, key?: string) => void
  go: (sceneId: string, blockId?: string) => void
  open: (person: Character) => void
  showArc: (id: string, arc: string) => void
}

export function CastInspector(props: Props) {
  const { project, scene, people, ordered, selected: c, pinnedCast, pinCast, open, path } = props
  const t = useT()
  const [knowledge, inspect] = useState(false)
  const [choosing, choose] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const pinned = !!c && c.id === pinnedCast
  const title = t("ciChoose")
  const items = () =>
    ordered.map((person) => ({
      id: person.id,
      name: person.name,
      color: person.color,
      detail: [t(people.get(person.id) ?? "ciOutside"), person.profile?.role, person.profile?.aliases]
        .filter(Boolean)
        .join(" · "),
    }))
  function select(id: string) {
    pinCast(id)
    choose(false)
  }
  useLayoutEffect(() => {
    const container = root.current?.closest(".property-scroll")
    if (container) container.scrollTop = 0
  }, [c?.id, scene.id, path?.at, knowledge])
  if (!c)
    return (
      <div ref={root} className="inspector cast-context ci-empty">
        <Users size={22} />
        <p>{t("ciNobody")}</p>
        <Lookup label={title} items={items()} selected="" change={select} />
      </div>
    )
  return (
    <div className="inspector cast-context" ref={root}>
      <header className="ci-head">
        <Popover isOpen={choosing} onOpenChange={choose}>
          <Button variant="ghost" className="ci-person" aria-label={title + " · " + c.name}>
            <Portrait character={c} assets={assets} />
            <span>
              <strong className="ellipsis" title={c.name}>
                {c.name}
              </strong>
              <small>{t(people.get(c.id) ?? "ciOutside")}</small>
            </span>
            <ChevronDown />
          </Button>
          <Popover.Content placement="bottom end" className="ci-people">
            <Popover.Dialog aria-label={title}>
              {choosing && (
                <>
                  <Lookup label={title} items={items()} selected={c.id} change={select} />
                  {ordered
                    .filter((person) => people.has(person.id) && person.id !== c.id)
                    .slice(0, 5)
                    .map((person) => (
                      <Button key={person.id} size="sm" variant="ghost" onPress={() => select(person.id)}>
                        <Portrait character={person} assets={assets} />
                        <span className="ellipsis">{person.name}</span>
                        <small>{t(people.get(person.id)!)}</small>
                      </Button>
                    ))}
                </>
              )}
            </Popover.Dialog>
          </Popover.Content>
        </Popover>
        <Icon
          label={t(pinned ? "ciFollow" : "ciPin") + " · " + c.name}
          className={pinned ? "ci-pinned" : ""}
          run={() => pinCast(pinned ? "" : c.id)}
        >
          {pinned ? <PinOff /> : <Pin />}
        </Icon>
        <Icon label={t("castProfile") + " · " + c.name} run={() => open(c)}>
          <ArrowUpRight />
        </Icon>
      </header>
      <Tabs
        className="ci-mode"
        selectedKey={knowledge ? "knowledge" : "castProfile"}
        onSelectionChange={(key) => inspect(key === "knowledge")}
      >
        <Tabs.ListContainer>
          <Tabs.List aria-label={t("character") + " · " + c.name}>
            {(["castProfile", "knowledge"] as const).map((id) => (
              <Tabs.Tab id={id} key={id}>
                {t(id)}
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
      </Tabs>
      {knowledge ? (
        <Suspense fallback={<small role="status">{t("loading")}</small>}>
          <CastKnowledge {...props} person={c} />
        </Suspense>
      ) : (
        <Details key={c.id} {...props} person={c} />
      )}
    </div>
  )
}

function Details({
  project,
  person: c,
  scene,
  path,
  change,
  go,
  showArc,
  pinCast,
}: Props & { person: Character }) {
  const t = useT()
  const sceneId = scene.id
  const { visits, blocks } = useMemo(
    () => castAppearances(project.scenes, c.id, path),
    [project.scenes, c.id, path?.present, path?.through],
  )
  const outline = path ? undefined : project.scenes
  const history = useMemo(
    () => castHistory(outline ?? [], sceneId, path),
    [outline, sceneId, path?.path, path?.at, path?.through],
  )
  const profile = c.profile ?? {}
  const prefix = "cast/" + c.id + "/"
  const edit = (key: "goals" | "conflict" | "role" | "actor" | "voice" | "arc", value: string) =>
    change(patchProfile(project, c.id, { [key]: value }), prefix + key)
  return (
    <>
      {path && (
        <Button
          size="sm"
          variant="ghost"
          className="ci-path"
          onPress={() => path.open(path.at)}
          aria-label={t("rpCheck")}
        >
          <Route />
          <span className="ellipsis" title={path.path.name}>
            {path.path.name}
          </span>
          <small>
            {t("cpStep")} {path.at + 1}
          </small>
        </Button>
      )}
      {history ? (
        <>
          <InspectorArcs
            change={change}
            project={project}
            person={c.id}
            history={history}
            path={path}
            show={(id) => showArc(c.id, id)}
            jump={(id, visit) => {
              pinCast(c.id)
              if (path) path.visit(visit)
              else go(id)
            }}
          />
          <AtScene project={project} person={c.id} history={history} onPath={!!path} change={change} />
        </>
      ) : (
        path && (
          <p role="status" className="ci-warning">
            {t(path.error ? "qaUnavailable" : path.report ? "rpBeyond" : "loading")}
          </p>
        )
      )}
      <section>
        <h3>{t("castGoals")}</h3>
        <WritingArea
          label={t("castGoals")}
          placeholder={t("write")}
          value={profile.goals ?? ""}
          change={(v) => edit("goals", v)}
        />
        <h3>{t("castConflict")}</h3>
        <WritingArea
          label={t("castConflict")}
          placeholder={t("write")}
          value={profile.conflict ?? ""}
          change={(v) => edit("conflict", v)}
        />
        <h3>{t("castVoiceDirection")}</h3>
        <WritingArea
          label={t("castVoiceDirection")}
          placeholder={t("write")}
          value={profile.voice ?? ""}
          change={(v) => edit("voice", v)}
        />
      </section>
      <section className="cast-context-fields">
        <TextField fullWidth value={profile.role ?? ""} onChange={(v) => edit("role", v)}>
          <Label>{t("castRole")}</Label>
          <Input dir="auto" placeholder={t("none")} />
        </TextField>
        <TextField fullWidth value={profile.actor ?? ""} onChange={(v) => edit("actor", v)}>
          <Label>{t("castActor")}</Label>
          <Input dir="auto" placeholder={t("none")} />
        </TextField>
      </section>
      <section>
        <h3>{t("description")}</h3>
        <WritingArea
          label={t("description")}
          placeholder={t("characterHint")}
          value={c.description}
          change={(description) =>
            change(patchCharacter(project, c.id, { description }), prefix + "description")
          }
        />
        <h3>{t("castArc")}</h3>
        <WritingArea
          label={t("castArc")}
          placeholder={t("write")}
          value={profile.arc ?? ""}
          change={(v) => edit("arc", v)}
        />
      </section>
      <section>
        <h3>{t("castMedia")}</h3>
        <AssetPicker
          project={project}
          change={change}
          ids={profile.assetIds ?? []}
          portrait={profile.portrait ?? ""}
          apply={(next, assetIds, portrait) => change(patchProfile(next, c.id, { assetIds, portrait }))}
        />
      </section>

      {!!visits.length && (
        <section className="cast-context-scenes">
          <h3>
            {t("castAppearances")} · {visits.length}
          </h3>
          <Windowed items={visits} size={6} label={t("castAppearances")}>
            {({ index, at }) => {
              const scene = project.scenes[index]
              const first = blocks.get(index)
              return (
                <Button
                  key={at ?? scene.id}
                  size="sm"
                  variant="ghost"
                  aria-current={(at === undefined ? scene.id === sceneId : at === path?.at) || undefined}
                  onPress={() => {
                    pinCast(c.id)
                    if (at !== undefined && path) path.visit(at, first)
                    else go(scene.id, first)
                  }}
                >
                  <span className="ordinal">
                    {at === undefined ? sceneLabel(scene, index) : t("cpStep") + " " + (at + 1)}
                  </span>
                  <span className="ellipsis" title={scene.title}>
                    {scene.title}
                  </span>
                  <ArrowUpRight />
                </Button>
              )
            }}
          </Windowed>
        </section>
      )}
    </>
  )
}
