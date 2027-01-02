import { useEffect, useMemo, useState } from "react"
import { Button, Input } from "@heroui/react"
import {
  ArrowUpRight,
  FileOutput,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  LibraryBig,
  MapPin,
  MapPinPlus,
  MapPinned,
  Pencil,
  Plus,
  Search,
  Trash2,
  Route,
  Pentagon,
  Layers,
  Ellipsis,
  PenTool,
  LocateFixed,
  Link2,
  X,
} from "lucide-react"
import {
  type Location,
  type Project,
  type Scene,
  type Floor,
  type MapMark,
  type MapPoint,
  sceneLabel,
  uid,
} from "./model"
import type { Hit } from "./findModel"
import { useT } from "./i18n"
import { Icon, Popup, Menu, WritingArea } from "./ui"
import { AssetPicker } from "./Assets"
import { NameDialog } from "./dialogs"
import { activeOverlay } from "./overlays"
import { useVisibleRecord } from "./useNavigation"
import { WorldReferences, useWorldRecords } from "./WorldLinks"
import { worldTargets, worldKindKeys } from "./worldModel"
import { removeLocation, setSceneLocation } from "./floorModel"
import { Windowed } from "./Windowed"
import {
  anchor,
  connections,
  sameFloor,
  storeMark,
  withoutFloor,
  markTypes,
  movePin,
  ink,
  type Shape,
} from "./atlasModel"
import { AtlasCanvas, type Plot, type Center } from "./AtlasCanvas"
import { AtlasList } from "./AtlasList"
import { FloorForm, MarkForm, PlotTools } from "./AtlasForms"
import { LocationPlans } from "./LocationPlans"
import "./locations.css"

type Props = {
  flush: (reload?: boolean) => Promise<Project>
  project: Project
  change: (p: Project, key?: string) => void
  selected: string
  select: (id: string) => void
  sceneId: string
  choose: (id: string) => void
  go: (id: string) => void
  jump?: Pick<Hit, "id" | "parentId" | "kind" | "field">
}
type Dialog =
  | "new"
  | "rename"
  | "delete"
  | "attach"
  | "deleteFloor"
  | "deleteMark"
  | "plans"
  | { floor: Floor }
  | { mark: MapMark }
  | { move: Scene; pin: MapPoint }
type Position = { floor?: string; mark?: string; center?: Center }
const types = { spot: MapPin, path: Route, zone: Pentagon }

export function Locations(props: Props) {
  const { project, selected } = props
  const location = project.locations?.find((l) => l.id === selected) ?? project.locations?.[0]
  useVisibleRecord("locations", "location", location?.id)
  return <Board {...props} key={location?.id} location={location} />
}
function Board({
  flush,
  project,
  change,
  select,
  sceneId,
  choose,
  go,
  jump,
  location,
}: Props & { location?: Location }) {
  const t = useT(),
    { open, library } = useWorldRecords()
  const { locations = [], scenes } = project
  const [dialog, set] = useState<Dialog>()
  const [query, filter] = useState(""),
    [search, find] = useState("")
  const [expanded, expand] = useState(false)
  const [editing, plot] = useState<Plot>()
  const [focused, point] = useState<Position>(() => {
    if (jump?.kind === "location" && jump.id === location?.id && jump.field === "mapId") return {}
    if (jump?.kind === "location" && jump.id === location?.id && jump.parentId) {
      if (jump.field === "floorName") return { floor: jump.parentId }
      const m = project.mapMarks?.find((m) => m.id === jump.parentId && m.locationId === location?.id)
      if (m) return { floor: m.floorId, mark: m.id, center: { point: anchor(m) } }
    }
    return { floor: scenes.find((s) => s.id === sceneId && s.locationId === location?.id)?.floorId }
  })
  const names = useMemo(() => worldTargets(project), [project])
  const indices = useMemo(() => new Map(scenes.map((s, i) => [s.id, i])), [scenes])
  const floors = (project.floors ?? []).filter((f) => f.locationId === location?.id)
  const floor = floors.find((f) => f.id === focused.floor)
  const floorId = floor?.id ?? ""
  const linked = useMemo(
    () => (location ? scenes.filter((s) => s.locationId === location.id) : []),
    [scenes, location?.id],
  )
  const here = useMemo(() => linked.filter((s) => sameFloor(s.floorId, floorId)), [linked, floorId])
  const local = useMemo(
    () => project.mapMarks?.filter((m) => m.locationId === location?.id) ?? [],
    [project.mapMarks, location?.id],
  )
  const marks = useMemo(() => local.filter((m) => sameFloor(m.floorId, floorId)), [local, floorId])
  const edges = useMemo(
    () => connections(scenes, location?.id ?? "", floorId),
    [scenes, location?.id, floorId],
  )
  const chosen = marks.find((m) => m.id === focused.mark)
  const active = here.find((s) => s.id === sceneId) ?? here[0]
  const draft =
    editing &&
    (!editing.mark || marks.includes(editing.mark)) &&
    (!editing.scene || scenes.includes(editing.scene))
      ? editing
      : undefined
  const key = floorId || ":"
  const close = () => set(undefined)
  const end = () => {
    plot(undefined)
    close()
  }
  useEffect(() => {
    if (!draft && !expanded) return
    function key(e: KeyboardEvent) {
      if (
        draft &&
        (e.ctrlKey || e.metaKey) &&
        ["z", "y"].includes(e.key.toLowerCase()) &&
        !document.querySelector('[role="dialog"]:not(.script-browser, .script-world)')
      ) {
        if (e.key.toLowerCase() === "z" && !e.shiftKey && draft.points.length && !draft.mark) {
          plot({ ...draft, points: draft.points.slice(0, -1), at: Math.max(0, draft.points.length - 2) })
        }
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (
        e.key !== "Escape" ||
        activeOverlay(
          '[role="dialog"]:not(.script-browser, .script-world), [role="menu"], [role="listbox"]:not([hidden] *, .workspace *, .script-browser *)',
        )
      )
        return
      if (draft) plot(undefined)
      else expand(false)
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener("keydown", key, true)
    return () => window.removeEventListener("keydown", key, true)
  }, [draft, expanded])
  function patch(data: Partial<Location>, group?: string, p = project) {
    if (!location) return
    change(
      { ...p, locations: p.locations?.map((l) => (l.id === location.id ? { ...l, ...data } : l)) },
      group && location.id + group,
    )
  }
  function show(s: Scene, center = false) {
    end()
    if (!s.locationId) {
      go(s.id)
      return
    }
    choose(s.id)
    if (s.locationId !== location?.id) select(s.locationId)
    point({ floor: s.floorId, center: center && s.pin ? { point: s.pin } : undefined })
  }
  function pick(m: MapMark, center = false) {
    end()
    point({ mark: m.id, floor: m.floorId, center: center ? { point: anchor(m) } : undefined })
  }
  function level(id?: string) {
    end()
    point({ floor: id })
  }
  const main = t("atMain")
  function storeFloor(value: Floor) {
    const rows = project.floors ?? []
    change({
      ...project,
      floors: rows.some((f) => f.id === value.id)
        ? rows.map((f) => (f.id === value.id ? value : f))
        : [...rows, value],
    })
    level(value.id)
  }
  function swap(delta: number) {
    if (!floor || !project.floors) return
    const to = floors[floors.indexOf(floor) + delta]
    if (!to) return
    change({ ...project, floors: project.floors.map((f) => (f === floor ? to : f === to ? floor : f)) })
  }
  function place(s: Scene) {
    close()
    point({ floor: floorId })
    plot({ kind: "pin", scene: s, points: [], at: 0 })
  }
  function commitPin(s: Scene, pin: MapPoint) {
    if (location && project.scenes.includes(s)) {
      change(movePin(project, s.id, location.id, floorId, pin))
      choose(s.id)
    }
    end()
  }
  function finish(next: Plot) {
    if (!location) return
    if (next.scene) {
      const s = next.scene,
        pin = next.points[0]
      if (s.locationId && (s.locationId !== location.id || !sameFloor(s.floorId, floorId)))
        set({ move: s, pin })
      else commitPin(s, pin)
    } else if (next.mark) {
      const mark = { ...next.mark, points: next.points }
      change(storeMark(project, mark))
      pick(mark)
    } else if (next.kind !== "pin") {
      plot(next)
      set({
        mark: {
          id: uid(),
          locationId: location.id,
          floorId: floor?.id,
          kind: next.kind,
          label: "",
          notes: "",
          color: ink[next.kind],
          points: next.points,
        },
      })
    }
  }
  function add(p: MapPoint) {
    if (!draft) return
    const { kind, points } = draft
    if (kind === "pin" || kind === "spot") {
      finish({ ...draft, points: [p] })
    } else if (points.length < 128 && !draft.mark) {
      plot({ ...draft, points: [...points, p], at: points.length })
    }
  }
  const image = floor ? floor.assetId : location?.mapId,
    plan = project.assets?.find((a) => a.id === image)
  const destination = chosen?.link && names.get(chosen.link.kind + ":" + chosen.link.target)
  const term = search.trim().toLowerCase()
  const candidates =
    dialog === "attach"
      ? scenes.filter(
          (s) =>
            (s.locationId !== location?.id || !sameFloor(s.floorId, floorId)) &&
            [s.title, s.heading, s.section, s.id].join(" ").toLowerCase().includes(term),
        )
      : []
  const filtered = locations.filter((l) => l.name.toLowerCase().includes(query.trim().toLowerCase()))
  const totals = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of scenes) if (s.locationId) counts.set(s.locationId, (counts.get(s.locationId) ?? 0) + 1)
    return counts
  }, [scenes])
  const levels = useMemo(() => {
    const counts = new Map<string, number>()
    for (const v of [...linked, ...local]) counts.set(v.floorId || "", (counts.get(v.floorId || "") ?? 0) + 1)
    return counts
  }, [linked, local])
  const unpin = (s: Scene, detach: boolean) => {
    change({
      ...project,
      scenes: scenes.map((scene) =>
        s === scene ? (detach ? setSceneLocation(s) : { ...s, pin: undefined }) : scene,
      ),
    })
    show(s)
  }
  const editMark = (m: MapMark) => set({ mark: m })
  const tools = (Object.keys(types) as Shape[]).map((k) => {
    const Mark = types[k]
    return (
      <Button key={k} variant="ghost" size="sm" onPress={() => plot({ kind: k, points: [], at: 0 })}>
        <Mark />
        {t(markTypes[k])}
      </Button>
    )
  })
  return (
    <section className="location-board" data-expanded={expanded}>
      <aside className="location-index" inert={!!draft}>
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
        <div className="at-directory">
          <Windowed label={t("locations")} items={filtered} size={48}>
            {(l) => (
              <Button
                key={l.id}
                variant="ghost"
                aria-pressed={location === l}
                onPress={() => {
                  if (l === location) level()
                  else select(l.id)
                }}
              >
                <MapPin />
                <span className="ellipsis" dir="auto">
                  {l.name}
                </span>
                <small>{totals.get(l.id) ?? 0}</small>
              </Button>
            )}
          </Windowed>
          {!filtered.length && query && <small>{t("noResults")}</small>}
        </div>
        {location && (
          <>
            <div className="at-section row spread">
              <h2>
                {t("atFloors")} · {floors.length + 1}
              </h2>
              <Icon
                label={t("atNew")}
                run={() => set({ floor: { id: uid(), locationId: location.id, name: "" } })}
              >
                <Plus />
              </Icon>
            </div>
            <div className="at-floors">
              {[{ name: main, id: "" }, ...floors].map((f) => (
                <Button
                  key={f.id}
                  variant="ghost"
                  aria-pressed={floorId === f.id}
                  onPress={() => level(f.id)}
                >
                  <Layers />
                  <span className="ellipsis" dir="auto">
                    {f.name}
                  </span>
                  <small>{levels.get(f.id) ?? 0}</small>
                </Button>
              ))}
            </div>
          </>
        )}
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
            <div className="location-tools">
              <div className="row at-heading">
                <strong className="ellipsis" dir="auto">
                  {location.name}
                </strong>
                <span className="at-crumb">/</span>
                {draft ? (
                  <span className="ellipsis">{floor?.name ?? main}</span>
                ) : (
                  <Menu
                    style="at-floor-menu"
                    valueLabel={floor?.name ?? main}
                    label={t("atFloor")}
                    items={[{ id: ":", label: main }, ...floors.map((f) => ({ id: f.id, label: f.name }))]}
                    select={(id) => level(id === ":" ? "" : id)}
                  >
                    <Layers />
                    <span className="ellipsis" dir="auto">
                      {floor?.name ?? main}
                    </span>
                    <ChevronDown />
                  </Menu>
                )}
                <span className="spacer" />
                {!draft && (
                  <Icon label={t("lpTitle")} run={() => set("plans")}>
                    <FileOutput />
                  </Icon>
                )}
                {!draft && (
                  <Menu
                    label={t("more") + " · " + location.name}
                    style="tool"
                    items={[
                      { id: "new", label: t("atNew"), icon: <Plus /> },
                      { id: "plans", label: t("lpTitle"), icon: <FileOutput /> },
                      ...(floor
                        ? [
                            { id: "floor", label: t("atRename"), icon: <Pencil /> },
                            { id: "up", label: t("atUp"), icon: <ArrowUp />, disabled: floor === floors[0] },
                            {
                              id: "down",
                              label: t("atDown"),
                              icon: <ArrowDown />,
                              disabled: floor === floors[floors.length - 1],
                            },
                            { id: "remove", label: t("atDelete"), icon: <Trash2 />, danger: true },
                          ]
                        : []),
                      { id: "rename", label: t("rename") + " · " + location.name },
                      { id: "delete", label: t("delete") + " · " + location.name, danger: true },
                    ]}
                    select={(id) => {
                      if (id === "plans") set("plans")
                      if (id === "new") set({ floor: { id: uid(), locationId: location.id, name: "" } })
                      if (id === "floor" && floor) set({ floor })
                      if (id === "remove") set("deleteFloor")
                      if (id === "up" || id === "down") swap(id === "up" ? -1 : 1)
                      if (id === "rename" || id === "delete") set(id)
                    }}
                  >
                    <Ellipsis />
                  </Menu>
                )}
              </div>
              {!draft && (
                <div className="at-toolbox">
                  {tools}
                  <Button
                    variant="secondary"
                    size="sm"
                    isDisabled={!active}
                    onPress={() => active && place(active)}
                  >
                    <MapPinPlus />
                    {t("placeScene")}
                  </Button>
                </div>
              )}
            </div>
            {draft && <PlotTools project={project} draft={draft} adjust={plot} finish={finish} close={end} />}
            <AtlasCanvas
              key={key + ":" + (image ?? "")}
              plan={plan}
              sample={!floor && location.id === "north-point"}
              scenes={here}
              numbers={indices}
              marks={marks}
              edges={edges}
              active={active}
              chosen={chosen}
              select={(s) => show(s)}
              selectMark={(m) => {
                pick(m)
                expand(false)
              }}
              draft={draft}
              add={add}
              adjust={plot}
              center={focused.center}
              expanded={expanded}
              expand={() => expand(!expanded)}
            />
            {!expanded && (
              <div className="at-bottom" inert={!!draft}>
                <AtlasList
                  key={key}
                  initial={chosen ? "marks" : "scenes"}
                  project={project}
                  scenes={here}
                  numbers={indices}
                  marks={marks}
                  edges={edges}
                  targets={names}
                  active={active}
                  chosen={chosen}
                  select={(s) => show(s, true)}
                  selectMark={(m) => pick(m, true)}
                  go={go}
                  place={place}
                  unpin={unpin}
                  attach={() => {
                    find("")
                    set("attach")
                  }}
                />
              </div>
            )}
          </div>

          {!expanded && (
            <aside className="location-properties" key={key + ":" + (chosen?.id ?? "")} inert={!!draft}>
              {chosen ? (
                <div className="at-selected">
                  <div className="row spread">
                    <h2>
                      <i style={{ background: chosen.color }} />
                      {t(markTypes[chosen.kind])}
                    </h2>
                    <Icon label={t("close")} run={() => level(floorId)}>
                      <X />
                    </Icon>
                  </div>
                  <strong dir="auto">{chosen.label}</strong>
                  <div className="row at-actions">
                    <Button size="sm" variant="secondary" onPress={() => editMark(chosen)}>
                      <Pencil />
                      {t("edit")}
                    </Button>
                    <Icon
                      label={t(chosen.kind === "spot" ? "moveItem" : "atReshape")}
                      run={() => plot({ kind: chosen.kind, points: chosen.points, mark: chosen, at: 0 })}
                    >
                      <PenTool />
                    </Icon>
                    <Icon label={t("atLook")} run={() => pick(chosen, true)}>
                      <LocateFixed />
                    </Icon>
                    <Icon label={t("delete") + " · " + chosen.label} run={() => set("deleteMark")}>
                      <Trash2 />
                    </Icon>
                  </div>
                  {chosen.notes && <p dir="auto">{chosen.notes}</p>}
                  {destination && (
                    <>
                      <h3>{t(worldKindKeys[destination.kind])}</h3>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="at-open"
                        onPress={() => open(destination.kind, destination.target)}
                      >
                        <Link2 />
                        <span dir="auto">{destination.name}</span>
                        <ArrowUpRight />
                      </Button>
                      {destination.detail && <small>{destination.detail}</small>}
                    </>
                  )}
                  <h3>
                    {t("atCoordinates")} · {chosen.points.length}
                  </h3>
                  <div className="at-values">
                    {chosen.points.map(({ x, y }, i) => (
                      <div key={i}>
                        <small>{i + 1}</small>
                        <span>{(x * 100).toFixed(2)}</span>
                        <span>{(y * 100).toFixed(2)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  <div className="row spread">
                    <h2>{t("location")}</h2>
                    <Icon label={t("rename")} run={() => set("rename")}>
                      <Pencil />
                    </Icon>
                  </div>
                  <h3>{t("description")}</h3>
                  <WritingArea
                    label={t("description")}
                    placeholder={t("write")}
                    value={location.description}
                    change={(description) => patch({ description }, "description")}
                  />
                  <h3>
                    {t("floorplan")} · {floor?.name ?? main}
                  </h3>
                  <AssetPicker
                    project={project}
                    change={change}
                    map
                    ids={location.assetIds ?? []}
                    portrait={image ?? ""}
                    apply={(p, assetIds, mapId) => {
                      const next = floor
                        ? {
                            ...p,
                            floors: p.floors?.map((f) =>
                              f.id === floor.id ? { ...f, assetId: mapId || undefined } : f,
                            ),
                          }
                        : p
                      patch({ assetIds, ...(floor ? {} : { mapId: mapId || undefined }) }, undefined, next)
                    }}
                  />
                  {(marks.length > 0 || here.some((s) => s.pin)) && (
                    <small className="at-muted">{t("atImageHint")}</small>
                  )}
                  <WorldReferences kind="location" id={location.id} key={location.id} />
                  {active && (
                    <>
                      <h3>
                        {t("scene")} {sceneLabel(active, indices.get(active.id)!)}
                      </h3>
                      <Button size="sm" variant="ghost" className="at-open" onPress={() => go(active.id)}>
                        <span dir="auto">{active.title}</span>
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
                          <Button
                            variant="ghost"
                            size="sm"
                            key={c.id}
                            onPress={() => open("character", c.id)}
                          >
                            {c.name}
                          </Button>
                        ))}
                    </>
                  )}
                </>
              )}
            </aside>
          )}
          {dialog === "plans" && (
            <LocationPlans flush={flush} paged={project.paged} close={close} locationId={location.id} floorId={floorId} />
          )}
          {dialog === "attach" && (
            <Popup title={t("attach") + " · " + (floor?.name ?? location.name)} close={close}>
              <Input
                aria-label={t("filterScenes")}
                value={search}
                onChange={(e) => find(e.target.value)}
                placeholder={t("filterScenes")}
              />
              <Windowed items={candidates} size={40} label={t("scenes")}>
                {(s) => (
                  <Button variant="secondary" key={s.id} onPress={() => place(s)}>
                    <Plus />
                    <span className="ellipsis">{s.title}</span>
                    <span className="spacer" />
                    <small className="ellipsis">
                      {[
                        locations.find((l) => l.id === s.locationId)?.name,
                        project.floors?.find((f) => f.id === s.floorId)?.name,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </Button>
                )}
              </Windowed>
              {!candidates.length && <small>{t("noResults")}</small>}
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
                change(removeLocation(project, location.id))
                end()
              }}
            >
              <p>{t("removeReference")}</p>
              <p>
                {t("scenes")} · {linked.length} / {t("atFloors")} · {floors.length + 1} / {t("atMarks")} ·{" "}
                {local.length}
              </p>
            </Popup>
          )}
          {dialog === "deleteFloor" && floor && (
            <Popup
              title={t("atDelete") + " · " + floor.name}
              close={close}
              danger
              button={t("delete")}
              submit={() => {
                change(withoutFloor(project, floor.id))
                level()
              }}
            >
              <p>
                {t("scenes")} · {here.length} / {t("atMarks")} · {marks.length}
              </p>
              <p>{t("atMoveToMain")}</p>
            </Popup>
          )}
          {dialog === "deleteMark" && chosen && (
            <Popup
              title={t("delete") + " · " + chosen.label}
              close={close}
              danger
              button={t("delete")}
              submit={() => {
                change({ ...project, mapMarks: project.mapMarks?.filter((m) => m.id !== chosen.id) })
                level(floorId)
              }}
            >
              <p>{t("atKeepTarget")}</p>
            </Popup>
          )}
          {dialog &&
            typeof dialog === "object" &&
            ("floor" in dialog ? (
              <FloorForm project={project} row={dialog.floor} close={close} save={storeFloor} />
            ) : "move" in dialog ? (
              <Popup
                title={t("moveItem") + " · " + dialog.move.title}
                close={end}
                button={t("moveItem")}
                submit={() => commitPin(dialog.move, dialog.pin)}
              >
                <p>{t("atMoveScene")}</p>
                <strong>
                  {location.name} · {floor?.name ?? main}
                </strong>
              </Popup>
            ) : (
              <MarkForm
                project={project}
                mark={dialog.mark}
                save={(m) => {
                  change(storeMark(project, m))
                  pick(m)
                  expand(false)
                }}
                close={() => (draft?.kind === "spot" ? end() : close())}
              />
            ))}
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
            filter("")
            end()
          }}
        />
      )}
    </section>
  )
}
