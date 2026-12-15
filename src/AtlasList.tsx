import { useState } from "react"
import { Button } from "@heroui/react"
import {
  ArrowUpRight,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  MapPinPlus,
  Unlink,
  Plus,
  Route,
  MapPin,
  Pentagon,
  LockKeyhole,
  Layers,
  Filter,
} from "lucide-react"
import { type Scene, sceneLabel, type MapMark, type Project } from "./model"
import type { Target } from "./worldModel"
import { WorldSearch } from "./WorldLinks"
import { useT, type Key } from "./i18n"
import { Icon, Menu, StatusIcon } from "./ui"
import { Windowed } from "./Windowed"
import { type connections, markTypes } from "./atlasModel"
type View = "scenes" | "marks" | "exits"
type Props = {
  project: Project
  scenes: Scene[]
  marks: MapMark[]
  edges: ReturnType<typeof connections>
  active?: Scene
  chosen?: MapMark
  targets: Map<string, Target>
  numbers: Map<string, number>
  select: (s: Scene) => void
  selectMark: (m: MapMark) => void
  place: (s: Scene) => void
  unpin: (s: Scene, detach: boolean) => void
  go: (id: string) => void
  attach: () => void
  initial: View
}
const keys: Record<View, Key> = { scenes: "scenes", marks: "atMarks", exits: "atTrails" }
const shapes = { path: Route, zone: Pentagon, spot: MapPin }
export function AtlasList({
  project,
  scenes,
  marks,
  edges,
  active,
  chosen,
  targets,
  numbers,
  select,
  selectMark,
  place,
  unpin,
  go,
  attach,
  initial,
}: Props) {
  const t = useT(),
    [tab, pick] = useState(initial),
    [query, filter] = useState(""),
    [narrow, limit] = useState(false),
    [folded, fold] = useState(false)
  const term = query.trim().toLowerCase()
  const match = (...v: (string | undefined)[]) => !term || v.some((x) => x?.toLowerCase().includes(term))
  const title = (m: MapMark) => m.link && targets.get(m.link.kind + ":" + m.link.target)?.name
  const floors = new Map(project.floors?.map((f) => [f.id, f.name])),
    places = new Map(project.locations?.map((l) => [l.id, l.name]))
  const where = (s: Scene) =>
    s.locationId
      ? [places.get(s.locationId), floors.get(s.floorId ?? "") || t("atMain")].join(" · ")
      : t("noteUnassigned")
  const rows = scenes.filter(
    (s) =>
      (!narrow || tab !== "scenes" || !s.pin) &&
      match(s.title, s.heading, s.section, s.synopsis, sceneLabel(s, numbers.get(s.id)!)),
  )
  const notes = marks.filter((m) => match(m.label, m.notes, title(m), t(markTypes[m.kind])))
  const links = edges.filter(
    (r) =>
      (!narrow || tab !== "exits" || r.outside) &&
      match(r.source.title, r.target.title, r.choice.label, where(r.source), where(r.target)),
  )
  const totals = { scenes: scenes.length, marks: marks.length, exits: edges.length }
  const current = { scenes: rows.length, marks: notes.length, exits: links.length }
  return (
    <div className="location-summary" data-folded={folded}>
      <div className="at-tabs">
        {(Object.keys(keys) as View[]).map((k) => (
          <Button
            variant="ghost"
            size="sm"
            key={k}
            aria-pressed={tab === k && !folded}
            onPress={() => {
              if (k !== tab) {
                limit(false)
                filter("")
                pick(k)
              }
              fold(false)
            }}
          >
            {t(keys[k])}
            <small>{totals[k]}</small>
          </Button>
        ))}
        <span className="spacer" />
        {tab === "scenes" && (
          <Button size="sm" variant="tertiary" onPress={attach}>
            <Plus />
            {t("attach")}
          </Button>
        )}
        <Icon label={t(folded ? "atShow" : "atHide") + " · " + t(keys[tab])} run={() => fold(!folded)}>
          {folded ? <ChevronUp /> : <ChevronDown />}
        </Icon>
      </div>
      {!folded && (
        <>
          <div className="row at-bar">
            <WorldSearch label={t("filter") + " · " + t(keys[tab])} value={query} update={filter} />
            {tab !== "marks" && (
              <Button size="sm" variant="ghost" aria-pressed={narrow} onPress={() => limit(!narrow)}>
                <Filter />
                {t(tab === "scenes" ? "atUnplaced" : "atCrossings")}
              </Button>
            )}
          </div>
          <div className="at-rows" key={tab + term + narrow}>
            {!current[tab] && (
              <p>
                {t(
                  query || narrow
                    ? "noResults"
                    : tab === "marks"
                      ? "atEmptyMarks"
                      : tab === "scenes"
                        ? "atEmptyScenes"
                        : "noResults",
                )}
              </p>
            )}
            {tab === "scenes" && (
              <Windowed label={t("scenes")} items={rows} size={40}>
                {(s) => (
                  <div key={s.id} className="row location-row" data-current={!chosen && active === s}>
                    <Button size="sm" variant="ghost" onPress={() => select(s)}>
                      <StatusIcon status={s.status} />
                      <span className="ordinal">{sceneLabel(s, numbers.get(s.id)!)}</span>
                      <span className="ellipsis" dir="auto">
                        {s.title}
                      </span>
                      <span className="spacer" />
                      <small className="ellipsis" dir="auto">
                        {s.heading}
                      </small>
                    </Button>
                    <Icon
                      label={t("placeScene") + " · " + s.title}
                      run={() => place(s)}
                      className={s.pin ? "has-pin" : ""}
                    >
                      <MapPinPlus />
                    </Icon>
                    <Icon label={t("open") + " · " + s.title} run={() => go(s.id)}>
                      <ArrowUpRight />
                    </Icon>
                    <Menu
                      label={t("more") + " · " + s.title}
                      style="tool"
                      items={[
                        { id: "pin", label: t("removePin"), disabled: !s.pin },
                        { id: "detach", label: t("detach"), icon: <Unlink /> },
                      ]}
                      select={(key) => unpin(s, key === "detach")}
                    >
                      <ChevronDown />
                    </Menu>
                  </div>
                )}
              </Windowed>
            )}
            {tab === "marks" && (
              <Windowed label={t("atMarks")} items={notes} size={40}>
                {(m) => {
                  const Shape = shapes[m.kind]
                  return (
                    <div className="row location-row" key={m.id} data-current={m === chosen}>
                      <Button size="sm" variant="ghost" onPress={() => selectMark(m)}>
                        <Shape style={{ color: m.color }} />
                        <span dir="auto" className="ellipsis">
                          {m.label}
                        </span>
                        <small>{t(markTypes[m.kind])}</small>
                        <span className="spacer" />
                        <small className="ellipsis">{title(m)}</small>
                      </Button>
                    </div>
                  )
                }}
              </Windowed>
            )}
            {tab === "exits" && (
              <Windowed label={t("atTrails")} items={links} size={24}>
                {({ source, target, from, to, choice, conditional, outside }) => (
                  <div className="at-edge" key={choice.id}>
                    <Button variant="ghost" size="sm" onPress={() => select(source)}>
                      <span className="ellipsis">
                        {sceneLabel(source, from)} · {source.title}
                        <small>{where(source)}</small>
                      </span>
                    </Button>
                    <span className="at-connection" title={choice.label}>
                      {conditional && <LockKeyhole />}
                      <span className="ellipsis">{choice.label || t("continue")}</span>
                      <ArrowRight />
                    </span>
                    <Button variant="ghost" size="sm" onPress={() => select(target)}>
                      {outside && <Layers />}
                      <span className="ellipsis">
                        {sceneLabel(target, to)} · {target.title}
                        <small>{where(target)}</small>
                      </span>
                    </Button>
                  </div>
                )}
              </Windowed>
            )}
          </div>
        </>
      )}
    </div>
  )
}
