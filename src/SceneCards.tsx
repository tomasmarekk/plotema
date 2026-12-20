import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { Button, TextArea, TextField, Label, Spinner } from "@heroui/react"
import {
  ArrowUpRight,
  ArrowDownLeft,
  Bookmark,
  ClipboardList,
  Columns3,
  Download,
  FileText,
  GitBranch,
  Layers3,
  MapPin,
  Move,
  PanelRight,
  Pencil,
  Plus,
  Users,
  X,
} from "lucide-react"
import { failure, useT } from "./i18n"
import { call } from "./api"
import { Icon, StatusIcon } from "./ui"
import { number, type Project, type Scene } from "./model"
import { sceneCapacity } from "./outline"
import { Windowed } from "./Windowed"
import { AssetPicker } from "./Assets"
import { CardWall, type WallState } from "./CardWall"
import { CardTrial, PlanLibrary, type ApplyOrder, type CardGuard } from "./CardPlans"
import { CardEdit, CardExport, CardBatch } from "./CardForms"
import {
  cardData,
  cardDuration,
  noFilters,
  visibleCards,
  moveCards,
  type Order,
  type Plan,
  type SceneCard,
  type Stat,
} from "./cardModel"
import "./cards.css"

type Props = {
  project: Project
  scene: Scene
  choose: (id: string) => void
  go: (id: string) => void
  change: (v: Project, key?: string) => void
  assign: (ids: string[]) => void
  apply: ApplyOrder
  guard: CardGuard
  flush: () => Promise<Project>
  saved: boolean
  measures?: Map<string, Stat>
}
type Form = "edit" | "add" | "batch" | "library" | "export"
type Trial = { order: Order; plan?: Plan; initial: WallState; moving: boolean; project: Project }
function useStats(project: Project, saved: boolean) {
  const [state, set] = useState<{ revision: number; stats: Map<string, Stat> }>()
  const [error, fail] = useState<unknown>()
  const { id, revision } = project
  useEffect(() => {
    if (!saved) return
    let live = true
    fail(undefined)
    call<Stat[]>("cardStats", { id, revision })
      .then((stats) => {
        if (live) set({ revision, stats: new Map(stats.map((s) => [s.id, s])) })
      })
      .catch((e) => {
        if (live) fail(e)
      })
    return () => {
      live = false
    }
  }, [id, revision, saved])
  return { stats: state?.revision === revision ? state.stats : new Map<string, Stat>(), error }
}
export function SceneCards(props: Props) {
  const { project, scene, choose, go, change, guard, apply, flush, saved } = props
  const t = useT(),
    { stats: measured, error } = useStats(project, saved && !props.measures)
  const stats = props.measures ?? measured
  const data = useMemo(() => cardData(project), [project])
  const [trial, stage] = useState<Trial>()
  const [value, set] = useState<WallState>(() => ({
    current: scene.id,
    marked: new Set(),
    filters: noFilters,
  }))
  const [dialog, open] = useState<Form>()
  const [details, show] = useState(() => innerWidth > 960)
  const [busy, wait] = useState(false),
    [issue, fail] = useState<unknown>()
  const active = data.cards.get(scene.id)!
  const selection = useMemo(
    () => new Set([...value.marked].filter((id) => data.cards.has(id))),
    [value.marked, data],
  )
  const assignable = project.scenes
    .filter((s) => !s.omitted && (selection.size ? selection.has(s.id) : s.id === scene.id))
    .map((s) => s.id)
  const view = { ...value, marked: selection, current: scene.id }
  const rows = useMemo(
    () => visibleCards(data, data.index, value.filters, selection),
    [data, value.filters, selection],
  )
  const hidden = selection.size - rows.filter((r) => selection.has(r.id)).length
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    if (value.marked.size !== selection.size)
      set({ ...view, filters: { ...value.filters, only: !!selection.size && value.filters.only } })
  }, [selection])
  const update = (v: WallState) => {
    set(v)
    if (v.current !== scene.id) choose(v.current)
  }
  function reveal(id: string) {
    update({ current: id, marked: new Set(), filters: noFilters })
  }
  async function start(order: Order, marked = selection, moving = false, plan?: Plan) {
    if (busy) return
    fail(undefined)
    wait(true)
    try {
      const head = await flush()
      if (!live.current) return
      if (project.id !== head.id) throw { code: "conflict" }
      const current = marked.has(scene.id) || !marked.size ? scene.id : [...marked][0]
      const initial = {
        ...view,
        current,
        marked,
        filters: plan || order !== data.order ? noFilters : view.filters,
      }
      open(undefined)
      stage({ order, plan, initial, moving, project: head })
    } catch (e) {
      if (live.current) {
        fail(e)
        open(undefined)
      }
    } finally {
      if (live.current) wait(false)
    }
  }
  const close = () => open(undefined)
  const td = useMemo(() => (trial ? cardData(trial.project) : undefined), [trial?.project])
  const groups = data.groups.filter((g) => !g.parent && g.count)
  return (
    <section className="cb-base cb-desk" data-info={details} aria-label={t("cards")}>
      <div className="cb-toolbar row">
        <div className="cb-heading row">
          <Columns3 />
          <b>{t("cards")}</b>
        </div>
        <Button variant="tertiary" size="sm" isDisabled={busy} onPress={() => void start(data.order)}>
          <Layers3 />
          {t("cbArrange")}
        </Button>
        <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => open("library")}>
          <Bookmark />
          {t("cbPlans")}
        </Button>
        <span className="spacer" />
        {busy && <Spinner size="sm" />}
        <Icon label={t("cbReport")} run={() => open("export")}>
          <Download />
        </Icon>
        <Button
          size="sm"
          isIconOnly
          variant={details ? "secondary" : "ghost"}
          aria-label={t(details ? "cbHideInfo" : "cbShowInfo")}
          aria-pressed={details}
          onPress={() => show(!details)}
        >
          <PanelRight />
        </Button>
        <Button size="sm" isDisabled={project.scenes.length >= sceneCapacity(project)} onPress={() => open("add")}>
          <Plus />
          {t("cbInsert")}
        </Button>
      </div>
      {!trial && !!(issue || error) && (
        <p role="alert" className="cb-error">
          {failure(t, issue || error)}
        </p>
      )}
      <div className="cb-body">
        <div className="cb-content">
          {groups.length > 1 && groups.length <= 24 && (
            <div className="cb-acts row">
              {groups.map((g, i) => {
                const active = view.filters.group === g.group.id
                return (
                  <Button
                    key={g.group.id}
                    size="sm"
                    variant="ghost"
                    aria-pressed={active}
                    onPress={() =>
                      update({ ...view, filters: { ...view.filters, group: active ? "" : g.group.id } })
                    }
                    style={
                      {
                        "--cb-part": Math.max(1, g.count),
                        "--cb-progress":
                          (100 *
                            project.scenes
                              .slice(g.start, g.start + g.count)
                              .filter((s) => s.status === "final").length) /
                            g.count +
                          "%",
                      } as CSSProperties
                    }
                  >
                    <span className="cb-seq">{number(i)}</span>
                    <span className="ellipsis">{g.group.title}</span>
                    <small>{g.count}</small>
                  </Button>
                )
              })}
            </div>
          )}
          <CardWall
            {...{ data, project, stats, rows, update }}
            value={view}
            visit={go}
            move={(ids, to) => {
              const next = moveCards(data.order, ids, to)
              if (next !== data.order) void start(next, ids)
            }}
          />
          <div className="cb-actions row" data-batch={!!selection.size}>
            {selection.size ? (
              <>
                <Icon
                  label={t("cbClear")}
                  run={() =>
                    update({ ...view, marked: new Set(), filters: { ...view.filters, only: false } })
                  }
                >
                  <X />
                </Icon>
                <b>
                  {t("cbSelection")} · {selection.size}
                </b>
                {hidden > 0 && <small>{t("cbSelectedNote")}</small>}
                <span className="spacer" />
                <Button
                  size="sm"
                  variant={view.filters.only ? "secondary" : "ghost"}
                  aria-pressed={view.filters.only}
                  onPress={() =>
                    update({ ...view, filters: view.filters.only ? noFilters : { ...noFilters, only: true } })
                  }
                >
                  {t("cbOnly")}
                </Button>
                <Button size="sm" variant="tertiary" onPress={() => open("batch")}>
                  <Pencil />
                  {t("cbAdjust")}
                </Button>
              </>
            ) : (
              <>
                <small>{t("cbDrag")}</small>
                <span className="spacer" />
                <Button size="sm" variant="ghost" onPress={() => open("edit")}>
                  <Pencil />
                  {t("cbDetails")}
                </Button>
              </>
            )}
            <Icon
              label={t("axTitle")}
              disabled={busy || !assignable.length}
              run={() => props.assign(assignable)}
            >
              <ClipboardList />
            </Icon>
            <Button
              variant="secondary"
              size="sm"
              isDisabled={busy}
              onPress={() => void start(data.order, selection, true)}
            >
              <Move />
              {t("cbMove")}
            </Button>
          </div>
        </div>
        {details && (
          <CardDetails
            {...props}
            card={active}
            position={data.index.byId.get(scene.id)!.index}
            stats={stats.get(scene.id)}
            select={reveal}
            edit={() => open("edit")}
            hide={() => show(false)}
          />
        )}
      </div>
      {(dialog === "edit" || dialog === "add") && (
        <CardEdit {...{ project, scene, change, close, data }} add={dialog === "add"} select={reveal} />
      )}
      {dialog === "batch" && <CardBatch {...{ project, change, close }} ids={selection} />}
      {dialog === "export" && <CardExport {...{ project, rows, close, flush }} marked={selection} />}
      {dialog === "library" && (
        <PlanLibrary
          {...{ project, data, close }}
          choose={(plan) => void start(plan.order, new Set(), false, plan)}
        />
      )}
      {trial && td && (
        <CardTrial
          {...trial}
          data={td}
          {...{ apply, guard, stats, flush }}
          close={() => stage(undefined)}
          done={(id) => {
            stage(undefined)
            reveal(id)
          }}
        />
      )}
    </section>
  )
}

function CardDetails({
  project,
  scene,
  card,
  change,
  go,
  select,
  position,
  stats,
  edit,
  hide,
}: Props & {
  card: SceneCard
  position: number
  stats?: Stat
  select: (id: string) => void
  edit: () => void
  hide: () => void
}) {
  const t = useT()
  const patch = (p: Partial<Scene>, source = project, key = "") =>
    change({ ...source, scenes: source.scenes.map((s) => (s.id === scene.id ? { ...s, ...p } : s)) }, key)
  const targets = useMemo(
    () => new Map(project.scenes.map((s, i) => [s.id, number(i) + " · " + s.title])),
    [project.scenes],
  )
  const location = project.locations?.find((l) => l.id === scene.locationId)
  return (
    <aside className="cb-inspector" aria-label={t("cbDetails")}>
      <div className="cb-panel-head row">
        <b>{t("cbDetails")}</b>
        <span className="spacer" />
        <Icon label={t("edit")} run={edit}>
          <Pencil />
        </Icon>
        <Icon label={t("cbHideInfo")} run={hide}>
          <X />
        </Icon>
      </div>
      <div className="cb-inner">
        <div className="cb-sub row">
          <span>
            {t("scene")} {number(position)}
          </span>
          <span className="spacer" />
          <StatusIcon status={scene.status} />
          {t(scene.status)}
        </div>
        <h2>{scene.title}</h2>
        {!!scene.heading && <p className="cb-slug">{scene.heading}</p>}
        {stats && (
          <div className="cb-stats row">
            <span>
              {stats.words} {t("words")}
            </span>
            <span>
              {stats.lines} {t("lines")}
            </span>
            <span>
              {stats.estimated ? "≈ " : ""}
              {cardDuration(stats.durationMs)}
            </span>
          </div>
        )}
        <Button size="sm" variant="tertiary" fullWidth onPress={() => go(scene.id)}>
          <FileText />
          {t("cbOpen")}
          <ArrowUpRight />
        </Button>
        <TextField
          fullWidth
          value={scene.synopsis}
          onChange={(v) => patch({ synopsis: v }, project, scene.id + "/synopsis")}
        >
          <Label>{t("synopsis")}</Label>
          <TextArea rows={4} placeholder={t("cbNoSynopsis")} />
        </TextField>
        {location && (
          <div className="cb-credits row">
            <MapPin />
            {location.name}
          </div>
        )}
        {!!card.cast.length && (
          <div className="cb-credits row">
            <Users />
            {card.cast.join(", ")}
          </div>
        )}
        {!!card.stories.length && (
          <div className="cb-section">
            <h3>{t("storylines")}</h3>
            {card.stories.map(({ story, cell }) => (
              <div key={story.id} className="cb-plot">
                <b>
                  <i style={{ background: story.color }} />
                  {story.title}
                </b>
                {cell.beats.map((b) => (
                  <div key={b.beat.id}>{b.beat.title}</div>
                ))}
              </div>
            ))}
          </div>
        )}
        {!!card.incoming.length && (
          <div className="cb-section">
            <h3>
              {t("cbJoin")} · {card.incoming.length}
            </h3>
            <Windowed key={scene.id} items={card.incoming} label={t("cbJoin")} size={15}>
              {(item, i) => (
                <Button size="sm" variant="ghost" key={i} onPress={() => select(item.source.id)}>
                  <ArrowDownLeft />
                  <span>
                    {item.label || t("continue")}
                    <small>{targets.get(item.source.id)}</small>
                  </span>
                </Button>
              )}
            </Windowed>
          </div>
        )}
        {!!scene.choices.length && (
          <div className="cb-section">
            <h3>
              {t("choices")} · {scene.choices.length}
            </h3>
            <Windowed key={scene.id} items={scene.choices} label={t("choices")} size={15}>
              {(c) => (
                <Button variant="ghost" size="sm" key={c.id} onPress={() => select(c.target)}>
                  <GitBranch />
                  <span>
                    {c.label || t("continue")}
                    <small>{targets.get(c.target)}</small>
                  </span>
                </Button>
              )}
            </Windowed>
          </div>
        )}
        <div className="cb-section">
          <h3>{t("assets")}</h3>
          <AssetPicker
            {...{ project, change }}
            ids={scene.assetIds ?? []}
            apply={(p, assetIds) => patch({ assetIds }, p)}
          />
        </div>
      </div>
    </aside>
  )
}
