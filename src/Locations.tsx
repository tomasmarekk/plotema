import { useVisibleRecord } from "./useNavigation"
import { withoutTarget } from "./worldModel.ts"
import { WorldReferences, useWorld } from "./WorldLinks"
import { useState, type PointerEvent } from "react"
import { Button, Input } from "@heroui/react"
import {
  ArrowUpRight,
  ChevronDown,
  LibraryBig,
  MapPin,
  MapPinPlus,
  MapPinned,
  Pencil,
  Plus,
  Search,
  Trash2,
  Unlink,
} from "lucide-react"
import { type Location, type Project, type Scene, sceneLabel, uid } from "./model"
import { useT } from "./i18n"
import { Icon, Popup, Menu, StatusIcon, WritingArea } from "./ui"
import { AssetMedia, AssetPicker } from "./Assets"
import { NameDialog } from "./dialogs"
import "./locations.css"

type Props = {
  project: Project
  change: (p: Project, key?: string) => void
  selected: string
  select: (id: string) => void
  sceneId: string
  choose: (id: string) => void
  go: (id: string) => void
}
export function Locations({ project, change, selected, select, sceneId, choose, go }: Props) {
  const { library } = useWorld()
  const t = useT(),
    { locations = [], scenes } = project
  const [dialog, set] = useState<"new" | "rename" | "delete" | "attach">()
  const [query, filter] = useState("")
  const [placing, place] = useState<string>()
  const location = locations.find((l) => l.id === selected) ?? locations[0]
  useVisibleRecord("locations", "location", location?.id)
  const matches = (s: string) => s.toLowerCase().includes(query.toLowerCase())
  const close = () => set(undefined)
  function patch(data: Partial<Location>, key?: string, p = project) {
    change(
      { ...p, locations: locations.map((l) => (l === location ? { ...l, ...data } : l)) },
      key && location.id + key,
    )
  }
  function update(sceneId: string, fields: Partial<Scene>) {
    change({ ...project, scenes: scenes.map((s) => (s.id === sceneId ? { ...s, ...fields } : s)) })
    choose(sceneId)
  }
  const plan = project.assets?.find((a) => a.id === location?.mapId)
  const indexes = new Map(scenes.map((s, i) => [s.id, i]))
  const linked = location ? scenes.filter((s) => s.locationId === location.id) : []
  const byId = new Map(linked.map((s) => [s.id, s]))
  const active = linked.find((s) => s.id === sceneId) ?? linked[0]
  function point(e: PointerEvent<HTMLDivElement>) {
    if (!placing || !byId.has(placing) || !e.isPrimary || e.button !== 0) return
    const box = e.currentTarget.getBoundingClientRect()
    const ratio = (n: number) => Math.min(0.99, Math.max(0.01, n))
    update(placing, {
      pin: { x: ratio((e.clientX - box.left) / box.width), y: ratio((e.clientY - box.top) / box.height) },
    })
    place(undefined)
  }
  const [search, find] = useState("")
  const unassigned = scenes.filter(
    (s) =>
      s.locationId !== location?.id &&
      [s.title, s.heading, s.section].join(" ").toLowerCase().includes(search.toLowerCase()),
  )
  return (
    <section className="location-board">
      <aside className="location-index">
        <div className="row spread">
          <h2>
            {t("locations")} · {locations.length}
          </h2>
          <div className="row">
            <Icon label={t("wlibOpen")} run={library}>
              <LibraryBig />
            </Icon>
            <Icon label={t("newLocation")} run={() => set("new")}>
              <Plus />
            </Icon>
          </div>
        </div>
        <div className="row search">
          <Search size={14} />
          <Input
            aria-label={t("filter")}
            value={query}
            onChange={(e) => filter(e.target.value)}
            placeholder={t("filter")}
          />
        </div>
        {locations
          .filter((l) => matches(l.name))
          .map((l) => (
            <Button
              key={l.id}
              variant="ghost"
              aria-pressed={location.id === l.id}
              onPress={() => {
                place(undefined)
                select(l.id)
              }}
            >
              <MapPin />
              <span className="ellipsis">{l.name}</span>
            </Button>
          ))}
      </aside>
      {!location ? (
        <div className="media-empty">
          <MapPinned size={30} />
          <Button onPress={() => set("new")}>
            <Plus />
            {t("newLocation")}
          </Button>
        </div>
      ) : (
        <>
          <div className="location-sheet">
            <div className="row location-tools">
              <MapPinned size={16} />
              <strong className="ellipsis">{location.name}</strong>
              <Icon label={t("rename")} run={() => set("rename")}>
                <Pencil />
              </Icon>
              <span className="spacer" />
              {active && (
                <Button
                  size="sm"
                  isDisabled={!active}
                  variant={placing ? "primary" : "secondary"}
                  onPress={() => place(placing ? undefined : active.id)}
                >
                  <MapPinPlus />
                  {t(placing ? "cancel" : "placeScene")}
                </Button>
              )}
              <Icon label={t("delete")} run={() => set("delete")}>
                <Trash2 />
              </Icon>
            </div>
            <div className="location-stage">
              <div className={"location-plane" + (placing ? " placing" : "")} onPointerDown={point}>
                {plan ? (
                  <AssetMedia asset={plan} className="floor-plan" />
                ) : location.id === "north-point" ? (
                  <img src="/north-point.svg" draggable={false} alt={t("floorplan")} />
                ) : (
                  <div className="location-grid" aria-label={t("floorplan")} />
                )}
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="map-trails" aria-hidden>
                  {linked
                    .filter((s) => s.pin)
                    .flatMap((s) =>
                      s.choices.map((c) => {
                        const target = byId.get(c.target)
                        return (
                          target?.pin && (
                            <line
                              key={c.id}
                              x1={s.pin!.x * 100}
                              y1={s.pin!.y * 100}
                              x2={target.pin.x * 100}
                              y2={target.pin.y * 100}
                              className={s === active || target === active ? "active" : ""}
                              strokeDasharray={c.condition || c.logic?.tests.length ? "3 4" : undefined}
                              vectorEffect="non-scaling-stroke"
                            />
                          )
                        )
                      }),
                    )}
                </svg>
                {linked.map(
                  (s) =>
                    s.pin && (
                      <Button
                        key={s.id}
                        aria-label={s.title}
                        className="location-pin"
                        size="sm"
                        style={{ left: s.pin.x * 100 + "%", top: s.pin.y * 100 + "%" }}
                        aria-pressed={s === active}
                        onPress={() => choose(s.id)}
                      >
                        {sceneLabel(s, indexes.get(s.id)!)}
                        <span className="location-caption">{s.title}</span>
                      </Button>
                    ),
                )}
              </div>
            </div>
            <div className="location-summary">
              <div className="row spread">
                <h2>
                  {t("scenes")} · {linked.length}
                </h2>
                <Button
                  size="sm"
                  variant="tertiary"
                  onPress={() => {
                    find("")
                    set("attach")
                  }}
                >
                  <Plus />
                  {t("attach")}
                </Button>
              </div>
              {linked.map((s) => (
                <div key={s.id} className="row location-row" data-current={active === s}>
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => {
                      choose(s.id)
                      place(undefined)
                    }}
                  >
                    <StatusIcon status={s.status} />
                    <span className="ordinal">{sceneLabel(s, indexes.get(s.id)!)}</span>
                    {s.title}
                    <span className="spacer" />
                    <small className="ellipsis">{s.heading}</small>
                  </Button>
                  <Icon
                    label={t("placeScene") + " · " + s.title}
                    run={() => {
                      choose(s.id)
                      place(s.id)
                    }}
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
                    select={(key) => {
                      place(undefined)
                      update(s.id, { pin: undefined, ...(key === "detach" ? { locationId: undefined } : {}) })
                    }}
                  >
                    <ChevronDown />
                  </Menu>
                </div>
              ))}
            </div>
          </div>
          <aside className="location-properties">
            <h2>{t("location")}</h2>
            <h3>{t("description")}</h3>
            <WritingArea
              label={t("description")}
              placeholder={t("write")}
              value={location.description}
              change={(description) => patch({ description }, "description")}
            />
            <h3>
              {t("floorplan")} · {t("assets")}
            </h3>
            <AssetPicker
              project={project}
              change={change}
              map
              ids={location.assetIds ?? []}
              portrait={location.mapId ?? ""}
              apply={(p, assetIds, mapId) => patch({ assetIds, mapId }, undefined, p)}
            />
            <WorldReferences kind="location" id={location.id} key={location.id} />
            {active && (
              <>
                <h3>
                  {t("scene")} {sceneLabel(active, indexes.get(active.id)!)}
                </h3>
                <Button size="sm" variant="ghost" onPress={() => go(active.id)}>
                  {active.title}
                  <ArrowUpRight />
                </Button>
                <p>{active.synopsis}</p>
                <h3>{t("sceneCast")}</h3>
                {project.characters
                  .filter(
                    (c) =>
                      active.castIds?.includes(c.id) ||
                      active.blocks.some((b) => b.speaker === c.id || b.meta?.listener === c.id),
                  )
                  .map((c) => (
                    <p key={c.id}>{c.name}</p>
                  ))}
              </>
            )}
          </aside>
          {dialog === "attach" && (
            <Popup title={t("attach") + " · " + location.name} close={close}>
              <Input
                aria-label={t("filterScenes")}
                value={search}
                onChange={(e) => find(e.target.value)}
                placeholder={t("filterScenes")}
              />
              {unassigned.slice(0, 100).map((s) => (
                <Button
                  variant="secondary"
                  key={s.id}
                  onPress={() => {
                    update(s.id, { locationId: location.id, pin: undefined })
                    place(s.id)
                    close()
                  }}
                >
                  <Plus />
                  {s.title}
                  <span className="spacer" />
                  <small>{locations.find((l) => l.id === s.locationId)?.name}</small>
                </Button>
              ))}
              {!unassigned.length && <small>{t("noResults")}</small>}
            </Popup>
          )}
          {dialog === "rename" && (
            <NameDialog
              title={t("rename")}
              value={location.name}
              close={close}
              save={(name) => {
                patch({ name })
                close()
              }}
            />
          )}
          {dialog === "delete" && (
            <Popup
              title={t("delete") + " · " + location.name}
              close={close}
              danger
              button={t("delete")}
              submit={() => {
                change({
                  ...withoutTarget(project, "location", location.id),
                  locations: locations.filter((l) => l !== location),
                  scenes: scenes.map((s) =>
                    s.locationId === location.id ? { ...s, locationId: undefined, pin: undefined } : s,
                  ),
                })
                place(undefined)
                close()
              }}
            >
              {t("removeReference")}
            </Popup>
          )}
        </>
      )}
      {dialog === "new" && (
        <NameDialog
          title={t("newLocation")}
          close={close}
          save={(name) => {
            const id = uid()
            change({ ...project, locations: [...locations, { id, name, description: "" }] })
            select(id)
            place(undefined)
            filter("")
            close()
          }}
        />
      )}
    </section>
  )
}
