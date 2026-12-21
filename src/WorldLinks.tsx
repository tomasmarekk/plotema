import { type ObjectiveFocus, objectiveIndex, describes } from "./objectiveModel"
import { createContext, useContext, useId, useMemo, useState } from "react"
import { Button, Input, Label } from "@heroui/react"
import {
  Target as Goal,
  CalendarRange,
  ArrowUpRight,
  BookOpen,
  Check,
  Link2,
  Pencil,
  Plus,
  Search,
  Unlink,
  X,
} from "lucide-react"
import { useT } from "./i18n"
import { Field, Icon, Menu, Popup } from "./ui"
import { Windowed } from "./Windowed"
import type { Project, WorldKind, WorldLink, WorldEntry } from "./model"
import {
  worldKindKeys,
  worldTargets,
  worldBacklinks,
  setWorldLink,
  type Target,
  type Incoming,
} from "./worldModel"
import "./world-links.css"

export type OpenWorldTarget = (kind: WorldKind, id: string, block?: string, choice?: string) => void
export type EventLink = {
  field: "character" | "location" | "arc" | "scene"
  id: string
  first: string
  count: number
}
export function eventLink(
  records: Project["events"],
  kind: Exclude<WorldKind, "entry">,
  id: string,
): EventLink | undefined {
  if (kind === "variable" || !records?.length) return
  const events = records.filter((e) =>
    kind === "character"
      ? e.characterIds.includes(id)
      : kind === "storyline"
        ? e.storylineIds.includes(id)
        : kind === "location"
          ? e.locationId === id
          : e.sceneId === id,
  )
  const first = events.find((e) => e.start !== undefined) ?? events[0]
  if (first)
    return { field: kind === "storyline" ? "arc" : kind, id, first: first.id, count: events.length }
}

type Connections = {
  paged?: undefined
  library: () => void
  continuity: (entryId?: string, trackId?: string, blockId?: string) => void
  objectives: (focus: ObjectiveFocus) => void
  chronology: (link: EventLink) => void
  project: Project
  change: (p: Project, key?: string) => void
  open: OpenWorldTarget
}
export type WorldReferences = { states: number; marks: number; elements: number }
type PagedConnections = Pick<Connections, "project" | "change" | "open" | "library"> & {
  paged: {
    protected: ReadonlySet<string>
    references: ReadonlyMap<string, WorldReferences>
    locationEvents: ReadonlyMap<string, EventLink>
    locales: string[]
    dirty: boolean
    scanFailed: (error: unknown) => void
  }
  continuity?: Connections["continuity"]
  objectives?: never
  chronology?: Connections["chronology"]
}
export const WorldContext = createContext<Connections | PagedConnections | null>(null)
export const useWorldRecords = () => useContext(WorldContext)!
export function useWorld() {
  const value = useWorldRecords()
  if (value.paged) throw new Error("Expected a complete workspace")
  return value
}

export function WorldSearch({
  label,
  value,
  update,
}: {
  label: string
  value: string
  update: (s: string) => void
}) {
  const t = useT()
  const id = useId()
  return (
    <div className="row search world-search">
      <Label htmlFor={id} aria-hidden="true">
        <Search size={14} />
      </Label>
      <Input
        id={id}
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(event) => update(event.target.value)}
      />
      {value && (
        <Icon label={t("clear")} run={() => update("")}>
          <X />
        </Icon>
      )}
    </div>
  )
}

type Destination = Pick<WorldLink, "kind" | "target">
export function WorldLinkDialog({
  source,
  edge,
  reverse,
  close,
}: {
  source?: WorldEntry
  edge?: WorldLink
  reverse?: Destination
  close: () => void
}) {
  const { project, change } = useWorldRecords()
  const t = useT()
  const [kind, pick] = useState<WorldKind | "all">(reverse ? "entry" : "all")
  const [label, write] = useState(edge?.label ?? "")
  const [q, search] = useState("")
  const [selected, select] = useState<Target>()
  const targets = useMemo(() => worldTargets(project), [project])
  const excluded = useMemo(() => {
    if (reverse) {
      const ids = worldBacklinks(project.world?.entries ?? []).get(reverse.kind + ":" + reverse.target) ?? []
      return new Set(ids.map(({ source }) => "entry:" + source.id))
    }
    return new Set(["entry:" + source!.id, ...source!.links.map((l) => l.kind + ":" + l.target)])
  }, [project, source, reverse])
  const term = q.trim().toLowerCase()
  const candidates = edge
    ? []
    : Array.from(targets).filter(
        ([id, item]) =>
          (kind === "all" || item.kind === kind) &&
          !excluded.has(id) &&
          (!term || [item.name, item.detail, item.target].some((s) => s.toLowerCase().includes(term))),
      )
  const fixed = reverse ?? edge
  const destination = fixed ? targets.get(fixed.kind + ":" + fixed.target) : selected
  const origin = source ?? (selected && project.world?.entries.find((e) => e.id === selected.target))
  const submit = () => {
    if (!origin || !destination) return
    const next = setWorldLink(project, origin, {
      kind: destination.kind,
      target: destination.target,
      label: label.trim(),
    })
    if (next === project) throw { code: "worldLimit" }
    change(next)
    close()
  }
  return (
    <Popup
      title={t(edge ? "worldEditLink" : reverse ? "worldLink" : "worldAddLink")}
      close={close}
      submit={submit}
      disabled={!origin || !destination}
      button={t(edge ? "save" : "attach")}
      wide
    >
      <div className="row world-link-summary">
        <b className="ellipsis">{origin?.name ?? t("worldEntry")}</b>
        <Link2 size={15} />
        <span className="ellipsis">{destination?.name ?? t("choose")}</span>
      </div>
      {!edge && (
        <>
          <div className="row world-target-filter">
            {!reverse && (
              <Menu
                label={t("type")}
                select={(id) => {
                  pick(id as WorldKind | "all")
                  select(undefined)
                }}
                items={[
                  { id: "all", label: t("all") },
                  ...Object.entries(worldKindKeys).map(([id, k]) => ({ id, label: t(k) })),
                ]}
              >
                {t(kind === "all" ? "all" : worldKindKeys[kind])}
              </Menu>
            )}
            <WorldSearch
              label={t("worldFindLink")}
              value={q}
              update={(v) => {
                select(undefined)
                search(v)
              }}
            />
          </div>
          <div className="world-candidates">
            {!candidates.length && <small>{t("noResults")}</small>}
            <Windowed key={kind + "-" + term} items={candidates} label={t("worldLinks")} size={20}>
              {([key, item]) => (
                <Button
                  variant="ghost"
                  size="sm"
                  key={key}
                  className="world-candidate"
                  data-selected={selected === item}
                  aria-label={
                    t(worldKindKeys[item.kind]) + " · " + item.name + (item.detail ? " · " + item.detail : "")
                  }
                  onPress={() => select(item)}
                >
                  <small>{t(worldKindKeys[item.kind])}</small>
                  <span className="ellipsis" title={item.target}>
                    {item.name}
                  </span>
                  <small className="ellipsis">{item.detail}</small>
                  {selected === item && <Check />}
                </Button>
              )}
            </Windowed>
          </div>
        </>
      )}
      <Field label={t("worldRelation")} value={label} change={write} />
    </Popup>
  )
}

export function WorldEdge({
  source,
  edge,
  name,
  detail,
  reverse = false,
  edit,
}: {
  source: WorldEntry
  edge: WorldLink
  name: string
  detail: string
  reverse?: boolean
  edit: () => void
}) {
  const { project, change, open } = useWorldRecords()
  return (
    <WorldEdgeRow
      name={name}
      label={edge.label}
      detail={detail}
      visit={() => (reverse ? open("entry", source.id) : open(edge.kind, edge.target))}
      edit={edit}
      detach={() => change(setWorldLink(project, source, edge, true))}
    />
  )
}

export function WorldEdgeRow({ name, label, detail, visit, edit, detach }: {
  name: string
  label: string
  detail: string
  visit: () => void
  edit: () => void
  detach: () => void
}) {
  const t = useT()
  return (
    <div className="row world-edge">
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("open") + " · " + name}
        onPress={visit}
      >
        <span>
          <span className="ellipsis" title={name}>
            {name}
          </span>
          <small className="ellipsis" title={label}>
            {[detail, label].filter(Boolean).join(" · ")}
          </small>
        </span>
        <ArrowUpRight />
      </Button>
      <Icon label={t("worldEditLink") + " · " + name} run={edit}>
        <Pencil />
      </Icon>
      <Icon label={t("detach") + " · " + name} run={detach}>
        <Unlink />
      </Icon>
    </div>
  )
}

// Backlinks are derived from the owning entry. A scene and a character may share the same identifier.
export function WorldReferences({
  kind,
  id,
  compact = false,
}: {
  kind: Exclude<WorldKind, "entry">
  id: string
  compact?: boolean
}) {
  const { project, open, chronology, objectives, paged } = useWorldRecords()
  const t = useT()
  const [active, show] = useState(false)
  const [dialog, set] = useState<"new" | Incoming>()
  const rows = useMemo(
    () => worldBacklinks(project.world?.entries ?? []).get(kind + ":" + id) ?? [],
    [project.world, kind, id],
  )
  const templates = useMemo(
    () => new Map(project.world?.templates.map((t) => [t.id, t.name])),
    [project.world],
  )
  const entries = project.world?.entries ?? []
  const linked = useMemo(() => {
    if (kind === "variable" || !project.objectives?.length) return
    const index = objectiveIndex(project)
    const link = { kind, id }
    const matches = project.objectives.filter((o) => describes(index, o, link))
    if (matches.length) return { link, count: matches.length, id: matches[0].id }
  }, [project, kind, id])
  const link = useMemo<EventLink | undefined>(() => {
    if (kind === "location" && paged) return paged.locationEvents.get(id)
    return eventLink(project.events, kind, id)
  }, [project.events, paged, kind, id])
  const content = (
    <section className="world-refs">
      <div className="row spread">
        <h3>
          {t("world")} · {rows.length}
        </h3>
        {entries.length ? (
          <Icon label={t("worldLink")} run={() => set("new")} disabled={entries.length === rows.length}>
            <Plus />
          </Icon>
        ) : (
          <Icon label={t("open") + " · " + t("world")} run={() => open("entry", "")}>
            <ArrowUpRight />
          </Icon>
        )}
      </div>
      {!rows.length && <small>{t("worldNoLinks")}</small>}
      <Windowed key={kind + id} items={rows} label={t("worldLinks")} size={6}>
        {({ source, edge }) => (
          <WorldEdge
            key={source.id}
            source={source}
            edge={edge}
            name={source.name}
            reverse
            detail={templates.get(source.templateId) ?? ""}
            edit={() => set({ source, edge })}
          />
        )}
      </Windowed>
    </section>
  )
  return (
    <>
      {linked && objectives && (
        <Button
          variant="ghost"
          size="sm"
          className={compact ? "world-compact" : "entry"}
          aria-label={t("objectives") + " · " + linked.count}
          onPress={() => objectives({ link: linked.link, id: linked.id })}
        >
          <Goal size={15} />
          {!compact && t("objectives") + " · "}
          {linked.count}
        </Button>
      )}
      {link && chronology && (
        <Button
          variant="ghost"
          size="sm"
          className={compact ? "world-compact" : "entry"}
          aria-label={t("chronology") + " · " + link.count}
          onPress={() => chronology(link)}
        >
          <CalendarRange size={15} />
          {!compact && t("chronology") + " · "}
          {link.count}
        </Button>
      )}
      {compact ? (
        <Button
          variant="ghost"
          size="sm"
          className="world-compact"
          aria-label={t("world") + " · " + rows.length}
          onPress={() => show(true)}
        >
          <BookOpen />
          {rows.length}
        </Button>
      ) : (
        content
      )}
      {compact && active && (
        <Popup title={t("worldLinks")} close={() => show(false)}>
          {content}
        </Popup>
      )}
      {dialog === "new" ? (
        <WorldLinkDialog reverse={{ kind, target: id }} close={() => set(undefined)} />
      ) : (
        dialog && <WorldLinkDialog {...dialog} close={() => set(undefined)} />
      )}
    </>
  )
}
