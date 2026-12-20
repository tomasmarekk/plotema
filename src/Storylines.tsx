import { validTitle } from "./outline"
import { Lookup } from "./KnowledgeEditor"
import { anchorKey, beatOptions, beatCaptions, unplaceBeat } from "./beatAnchors"
import { useVisibleRecord } from "./useNavigation"
import { WorldReferences } from "./WorldLinks"
import { Continuity } from "./Continuity"
import type { Reading } from "./continuityModel"
import { PayoffEditor } from "./PayoffEditor"
import { dependentPayoffs } from "./payoffModel"
import {
  lazy,
  Suspense,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import type { ScriptPath } from "./scriptPathModel"
import {
  Button,
  Checkbox,
  ColorSwatchPicker,
  Input,
  Label,
  NumberField,
  Spinner,
  Tooltip,
} from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChartNoAxesGantt,
  ChartSpline,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  GitCompareArrows,
  Ellipsis,
  FilePlus2,
  Filter,
  Layers3,
  ListPlus,
  LibraryBig,
  Link2,
  ListOrdered,
  MapPin,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Unlink,
  Users,
  Waypoints,
  X,
} from "lucide-react"
import { useT } from "./i18n"
import {
  move,
  number,
  sceneLabel,
  palette,
  uid,
  type Beat,
  type Project,
  type Scene,
  type Status,
  type Storyline,
} from "./model"
import { Field, Icon, Menu, Picker, Popup, StatusIcon } from "./ui"
import {
  assignStorylines,
  boardWindow,
  removeStoryline,
  setBeat,
  setStoryline,
  storylineBoard,
  traceGroups,
  visibleColumns,
  type Appearance,
  type Column,
  type Track,
} from "./storylineBoard"
import { useStorylineSource } from "./StorylineSource"
import "./storylines.css"

const BeatSequence = lazy(() => import("./BeatSequence"))
const BeatCoverage = lazy(() => import("./BeatCoverage"))
const StorylineArcs = lazy(() => import("./StorylineArcs"))
const StorylineCompare = lazy(() => import("./StorylineCompare"))
const StoryPacing = lazy(() => import("./StoryPacing"))

type Props = {
  flush: () => Promise<Project>
  applySequence: import("./beatSequenceModel").ApplySequence
  current: string
  session?: { path: ScriptPath; at: number }
  write: (path: ScriptPath, at: number, person?: string) => void
  beat?: string
  contentId: symbol
  project: Project
  change: (project: Project, key?: string) => void
  selected: string
  select: (id: string) => void
  go: (sceneId: string, blockId?: string, choiceId?: string) => void
  play: (sceneId: string) => void
  create: (storylineId: string) => void
  collections: (storyline: string) => void
  replay: (path: string[], name: string, storyReturn?: "ctReturn" | "btcReturn") => void
}
type Dialog =
  | { kind: "sequence"; story: Storyline }
  | { kind: "story"; value?: Storyline }
  | { kind: "beat"; story: Storyline; value?: Beat; sceneId?: string }
  | { kind: "assign"; scene: Scene }
  | { kind: "payoff"; story: Storyline; value: Beat; reading: Reading }
type Close = { close: () => void }
const color = (value: string) => ({ "--arc": value }) as CSSProperties
const pageSize = 32
const columnWidth = 218
const rowHeight = 154

function StatusField({ status, change }: { status: Status; change: (v: Status) => void }) {
  const t = useT()
  return (
    <Picker
      label={t("status")}
      value={status}
      options={{ draft: t("draft"), review: t("review"), final: t("final") }}
      change={(v) => change(v as Status)}
    />
  )
}

function PayoffWarning({ project, story, beat }: { project: Project; story: Storyline; beat?: Beat }) {
  const t = useT()
  const removed = new Set(beat ? [beat.id] : story.beats.map((b) => b.id))
  const affected = project.storylines?.flatMap((owner) =>
    !beat && story.id === owner.id
      ? []
      : dependentPayoffs(owner, removed).map((b) => b.title + " · " + owner.title),
  )
  if (!affected?.length) return null
  return (
    <p>
      {t(beat ? "peDeleteWarning" : "peDeleteStory")} {affected.join(", ")}
    </p>
  )
}

function StoryForm({
  project,
  value,
  initialColor,
  close,
  save,
  remove,
}: Close & {
  project: Project
  value?: Storyline
  initialColor: string
  save: (story: Storyline) => void
  remove: (story: Storyline) => void
}) {
  const t = useT()
  const [draft, set] = useState<Storyline>(
    () => value ?? { id: uid(), title: "", status: "draft", color: initialColor, summary: "", beats: [] },
  )
  const [confirm, ask] = useState(false)
  if (confirm && value)
    return (
      <Popup
        title={value.title}
        close={() => ask(false)}
        submit={() => remove(value)}
        danger
        button={t("delete")}
      >
        {t("arcDelete")}
        <PayoffWarning project={project} story={value} />
      </Popup>
    )
  return (
    <Popup
      title={t(value ? "arcEdit" : "arcNew")}
      button={t(value ? "save" : "create")}
      close={close}
      disabled={!draft.title.trim()}
      submit={() => save({ ...draft, title: draft.title.trim() })}
    >
      <Field
        label={t("title")}
        focus
        required
        value={draft.title}
        change={(title) => set({ ...draft, title })}
      />
      <Field
        label={t("synopsis")}
        multi
        value={draft.summary}
        change={(summary) => set({ ...draft, summary })}
      />
      <StatusField status={draft.status} change={(status) => set({ ...draft, status })} />
      <ColorSwatchPicker
        value={draft.color}
        aria-label={t("color")}
        onChange={(v) => set({ ...draft, color: v.toString("hex") })}
      >
        {[...new Set([...palette, draft.color.toLowerCase()])].map((c) => (
          <ColorSwatchPicker.Item color={c} key={c}>
            <ColorSwatchPicker.Swatch />
            <ColorSwatchPicker.Indicator />
          </ColorSwatchPicker.Item>
        ))}
      </ColorSwatchPicker>
      {value && (
        <Button variant="ghost" className="danger" onPress={() => ask(true)}>
          <Trash2 />
          {t("delete")}
        </Button>
      )}
    </Popup>
  )
}

export function BeatForm({
  project,
  story,
  value,
  sceneId,
  at,
  columns,
  save,
  close,
}: Close & {
  project: Project
  story: Storyline
  value?: Beat
  sceneId?: string
  at?: { anchor?: Beat["anchor"]; context: ReactNode; newStory: boolean }
  columns: Pick<Column, "scene" | "index">[]
  save: (s: Storyline) => void
}) {
  const t = useT()
  const [draft, set] = useState<Beat>(
    () =>
      value ?? {
        id: uid(),
        title: "",
        status: "draft",
        description: "",
        sceneId,
        ...(at?.anchor && { anchor: at.anchor }),
      },
  )
  const limit = story.beats.length + (value ? 0 : 1)
  const [order, setOrder] = useState({
    story: story.id,
    position: value ? story.beats.indexOf(value) + 1 : limit,
  })
  const position = order.story === story.id ? order.position : limit
  const place = (position: number) => setOrder({ story: story.id, position })
  const [confirm, ask] = useState(false)
  const unplaced = t("arcUnplaced")
  const items = useMemo(
    () => [
      { id: "+", label: unplaced },
      ...columns.map(({ scene, index }) => ({
        id: scene.id,
        label: sceneLabel(scene, index) + " · " + scene.title,
      })),
    ],
    [columns, unplaced],
  )
  const moments = useMemo(() => {
    if (at) return []
    const scene = project.scenes.find((s) => s.id === draft.sceneId)
    if (!scene) return []
    const cast = new Map(project.characters.map((c) => [c.id, c.name]))
    return [
      { id: "+", label: t("bdScene"), anchor: undefined, detail: undefined },
      ...beatOptions(scene, cast, t).map((option) => ({
        id: anchorKey(option.anchor),
        ...option,
      })),
    ]
  }, [draft.sceneId, project, t, at])
  if (value && confirm) {
    return (
      <Popup
        title={value.title}
        close={() => ask(false)}
        danger
        button={t("delete")}
        submit={() => save({ ...story, beats: story.beats.filter((b) => b.id !== value.id) })}
      >
        {t("arcDeleteBeat")}
        <PayoffWarning project={project} story={story} beat={value} />
      </Popup>
    )
  }
  return (
    <Popup
      title={t(value ? "arcEditBeat" : "arcAddBeat")}
      button={t(value ? "save" : "create")}
      close={close}
      disabled={
        !validTitle(draft.title.trim()) ||
        (at && !validTitle(story.title.trim())) ||
        !Number.isInteger(position) ||
        position < 1 ||
        position > limit
      }
      submit={() => save(setBeat(story, { ...draft, title: draft.title.trim() }, position))}
    >
      {at ? (
        at.context
      ) : (
        <div className="arc-form-track">
          <i style={color(story.color)} />
          {story.title}
        </div>
      )}
      <Field
        label={t("title")}
        focus={!at?.newStory}
        required
        value={draft.title}
        change={(title) => set({ ...draft, title })}
      />
      <Field
        label={t("description")}
        multi
        value={draft.description}
        change={(description) => set({ ...draft, description })}
      />
      {!at && (
        <>
          <Lookup
            label={t("arcLinked")}
            rows={items}
            selected={draft.sceneId || "+"}
            popoverClassName="arc-options"
            choose={(id) => {
              const sceneId = id !== "+" ? id : undefined
              if (sceneId !== draft.sceneId) set({ ...draft, sceneId, anchor: undefined })
            }}
          />
          {moments.length > 1 && (
            <Lookup
              key={draft.sceneId}
              label={t("baAt")}
              rows={moments}
              selected={anchorKey(draft.anchor)}
              popoverClassName="arc-options"
              choose={(id) => {
                const entry = moments.find((m) => m.id === id)
                if (entry) set({ ...draft, anchor: entry.anchor })
              }}
            />
          )}
          {draft.anchor && (
            <div className="arc-anchor-hint">
              <span dir="auto">{moments.find((m) => m.id === anchorKey(draft.anchor))?.detail}</span>
              <small>{t(draft.anchor.kind === "choice" ? "baExit" : "baOrder")}</small>
            </div>
          )}
          {draft.sceneId && (
            <Button size="sm" variant="ghost" onPress={() => set(unplaceBeat(draft))}>
              <Unlink />
              {t("arcUnlink")}
            </Button>
          )}
        </>
      )}
      <div className="pair">
        <StatusField status={draft.status} change={(status) => set({ ...draft, status })} />
        <NumberField fullWidth minValue={1} maxValue={limit} value={position} onChange={place}>
          <Label>{t("arcPosition")}</Label>
          <NumberField.Group>
            <NumberField.DecrementButton />
            <NumberField.Input />
            <NumberField.IncrementButton />
          </NumberField.Group>
        </NumberField>
      </div>
      {value && (
        <Button variant="ghost" className="danger" onPress={() => ask(true)}>
          <Trash2 />
          {t("delete")}
        </Button>
      )}
    </Popup>
  )
}

function AssignForm({
  scene,
  tracks,
  close,
  save,
}: Close & {
  scene: Scene
  tracks: Track[]
  save: (ids: Set<string>) => void
}) {
  const t = useT()
  const [ids, set] = useState(new Set(scene.storylineIds))
  return (
    <Popup title={t("arcAssign")} close={close} submit={() => save(ids)}>
      <strong>{scene.title}</strong>
      <small>{t("scxKeepBeat")}</small>
      {tracks.map(({ story, appearances }) => {
        const fromBeat = !!appearances.get(scene.id)?.beats.length
        return (
          <Checkbox
            key={story.id}
            isSelected={ids.has(story.id)}
            onChange={(checked) => {
              const next = new Set(ids)
              if (checked) next.add(story.id)
              else next.delete(story.id)
              set(next)
            }}
          >
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              <span className="arc-form-track">
                <i style={color(story.color)} />
                {story.title}
              </span>
              {fromBeat && <small>{t("arcBeatLink")}</small>}
            </Checkbox.Content>
          </Checkbox>
        )
      })}
    </Popup>
  )
}

function AppearanceCard({
  track,
  column,
  cell,
  edit,
  toggle,
  order,
  open,
}: {
  track: Track
  column?: Column
  cell?: Appearance
  edit: (beat?: Beat) => void
  toggle: () => void
  order: (index: number) => void
  open: () => void
}) {
  const t = useT()
  const scene = column?.scene
  const label = track.story.title + " · " + (scene?.title ?? t("arcUnplaced"))
  if (!cell || (!scene && !cell.beats.length))
    return (
      <div className="arc-slot arc-empty-slot">
        {scene && (
          <Icon label={t("arcLink") + " · " + label} run={toggle}>
            <Link2 />
          </Icon>
        )}
        <Icon label={t("arcAddBeat") + " · " + label} run={() => edit()}>
          <Plus />
        </Icon>
      </div>
    )
  const first = cell.beats[0]
  const detail = first
    ? first.beat.description
    : scene?.synopsis || scene?.blocks.find((b) => b.text.trim())?.text
  return (
    <div className="arc-slot">
      <div className="arc-card">
        <Button
          variant="ghost"
          className="arc-card-body"
          onPress={() => (first ? edit(first.beat) : open())}
          aria-label={(first ? t("arcEditBeat") : t("open")) + " · " + (first?.beat.title ?? label)}
        >
          <span className="arc-card-title">
            <StatusIcon status={first?.beat.status ?? scene!.status} />
            {first && <small>{String(first.order).padStart(2, "0")}</small>}
            <span className="ellipsis" dir="auto">
              {first?.beat.title ?? scene?.title}
            </span>
          </span>
          <span className="arc-card-copy" dir="auto">
            {detail}
          </span>
        </Button>
        <div className="arc-tools">
          {cell.beats.length > 1 ? (
            <Button size="sm" variant="ghost" className="arc-extra" onPress={() => order(first.order)}>
              {t("arcBeats")} +{cell.beats.length - 1}
            </Button>
          ) : (
            <span className="ellipsis" title={column?.cast.join(", ")}>
              {column?.cast.length ? (
                <>
                  <Users />
                  {column.cast.join(", ")}
                </>
              ) : (
                t(first?.beat.status ?? scene!.status)
              )}
            </span>
          )}
          {scene && !first && (
            <Icon label={t("arcUnlink") + " · " + label} run={toggle}>
              <Unlink />
            </Icon>
          )}
          {scene && first && (
            <Icon label={t("open") + " · " + label} run={open}>
              <ArrowUpRight />
            </Icon>
          )}
          <Icon label={t("arcAddBeat") + " · " + label} run={() => edit()}>
            <Plus />
          </Icon>
        </div>
      </div>
    </div>
  )
}

function BeatOrder({
  project,
  active,
  inspect,
  columns,
  edit,
  save,
  go,
  play,
  page,
  setPage,
}: Pick<Props, "go" | "play" | "project"> & {
  active: Track
  inspect: (beat: Beat) => void
  columns: Map<string, Column>
  edit: (b?: Beat) => void
  save: (story: Storyline) => void
  page: number
  setPage: (n: number) => void
}) {
  const t = useT()
  const captions = useMemo(() => beatCaptions(project, t), [project, t])
  const { story } = active
  const total = story.beats.length
  const start = Math.min(page, Math.max(0, Math.ceil(total / pageSize) - 1)) * pageSize
  function reposition(index: number, delta: number) {
    save({ ...story, beats: move(story.beats, index, delta) })
    setPage(Math.floor((index + delta) / pageSize))
  }
  return (
    <section className="arc-order" style={color(story.color)}>
      <div className="arc-order-head">
        <span>{t("arcReorderHint")}</span>
        {total > pageSize && (
          <div>
            <Icon label={t("back")} disabled={!start} run={() => setPage(page - 1)}>
              <ChevronLeft />
            </Icon>
            {start + 1}–{Math.min(total, start + pageSize)} / {total}
            <Icon label={t("continue")} disabled={start + pageSize >= total} run={() => setPage(page + 1)}>
              <ChevronRight />
            </Icon>
          </div>
        )}
      </div>
      <div key={start} className="arc-order-items">
        {story.beats.slice(start, start + pageSize).map((beat, i) => {
          const col = columns.get(beat.sceneId ?? "")
          const index = i + start
          return (
            <div key={beat.id} className="arc-order-row">
              <small>{number(index)}</small>
              <div className="arc-sort">
                <Icon
                  label={t("up") + " · " + beat.title}
                  run={() => reposition(index, -1)}
                  disabled={!index}
                >
                  <ArrowUp />
                </Icon>
                <Icon
                  label={t("down") + " · " + beat.title}
                  run={() => reposition(index, 1)}
                  disabled={index === total - 1}
                >
                  <ArrowDown />
                </Icon>
              </div>
              <Button
                className="arc-order-beat"
                variant="ghost"
                onPress={() => edit(beat)}
                aria-label={t("arcEditBeat") + " · " + beat.title}
              >
                <span className="arc-card-title">
                  <StatusIcon status={beat.status} />
                  <span dir="auto">{beat.title}</span>
                </span>
                {beat.description && <span dir="auto">{beat.description}</span>}
              </Button>
              <div className="arc-order-scene">
                {col ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      onPress={() =>
                        go(
                          col.scene.id,
                          beat.anchor?.kind === "line" ? beat.anchor.id : undefined,
                          beat.anchor?.kind === "choice" ? beat.anchor.id : undefined,
                        )
                      }
                    >
                      <span className="ellipsis">
                        {sceneLabel(col.scene, col.index)} · {col.scene.title}
                      </span>
                      <ArrowUpRight />
                    </Button>
                    <small>
                      {captions.get(anchorKey(beat.anchor)) ??
                        [col.location, ...col.cast].filter(Boolean).join(" · ")}
                    </small>
                  </>
                ) : (
                  <small>{t("arcUnplaced")}</small>
                )}
              </div>
              <Icon label={t("ctPayHint") + " · " + beat.title} run={() => inspect(beat)}>
                <Waypoints style={beat.payoff ? { color: story.color } : undefined} />
              </Icon>
              {col && (
                <Icon label={t("current") + " · " + col.scene.title} run={() => play(col.scene.id)}>
                  <Play />
                </Icon>
              )}
            </div>
          )
        })}
        {!total && <p className="arc-order-add">{t("empty")}</p>}
      </div>
    </section>
  )
}

export function Storylines({
  flush,
  applySequence,
  current,
  session,
  write,
  beat,
  contentId,
  project,
  change,
  selected,
  select,
  go,
  play,
  create,
  replay,
  collections,
}: Props) {
  const t = useT()
  // A save acknowledgement updates revision metadata only. Keep the report
  // and its controls mounted until the author actually changes the draft.
  const content = useMemo(() => project, [contentId])
  const board = useMemo(() => storylineBoard(content), [content])
  const active = board.byId.get(selected) ?? board.tracks[0]
  useVisibleRecord("storylines", "storyline", active?.story.id)
  const [dialog, show] = useState<Dialog | undefined>(() => {
    const story = active?.story
    const value = story?.beats.find((b) => b.id === beat)
    return story && value ? { kind: "beat", story, value } : undefined
  })
  const [query, search] = useState("")
  const [only, limit] = useState(false)
  const [view, switchView] = useState<
    "board" | "order" | "continuity" | "coverage" | "pacing" | "compare" | "arcs"
  >("board")
  const source = useStorylineSource(
    project,
    content,
    session,
    active && (view === "pacing" || view === "compare" || view === "arcs") ? view : undefined,
  )
  const [inspect, setInspect] = useState<string>()
  const order = view === "order"
  const continuity = view === "continuity"
  function inOrder(enabled: boolean) {
    switchView(enabled ? "order" : "board")
  }
  const [page, setPage] = useState(0)
  const scroll = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState({ x: 0, y: 0, width: 900, height: 600 })
  const left = frame.width < 820 ? 171 : 211
  const width = frame.width < 820 ? 190 : columnWidth
  const columns = useMemo(
    () => visibleColumns(board.columns, query, only ? active : undefined),
    [board, query, only, active],
  )
  const loose = !query.trim() && !only && board.tracks.some((track) => track.loose.beats.length)
  const offset = loose ? 1 : 0
  const groups = useMemo(() => (active ? traceGroups(columns, active) : []), [columns, active])
  const row = boardWindow(board.tracks.length, frame.y, rowHeight, frame.height)
  const col = boardWindow(columns.length + offset, frame.x, width, frame.width - left)
  const indexes = Array.from({ length: Math.max(0, col.end - col.start) }, (_, i) => i + col.start)
  const visible = indexes.map((i) => columns[i - offset])

  useLayoutEffect(() => {
    const node = scroll.current
    if (!node) return
    const resize = () =>
      setFrame({ x: node.scrollLeft, y: node.scrollTop, width: node.clientWidth, height: node.clientHeight })
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    node.addEventListener("scroll", resize, { passive: true })
    return () => {
      node.removeEventListener("scroll", resize)
      observer.disconnect()
    }
  }, [view, !!active])
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollLeft = 0
  }, [query, only])
  function choose(id: string) {
    select(id)
    setPage(0)
  }
  function save(story: Storyline) {
    change(setStoryline(project, story))
    if (continuity && dialog?.kind === "beat" && !dialog.value) {
      const old = new Set(dialog.story.beats.map((b) => b.id))
      setInspect(story.beats.find((b) => !old.has(b.id))?.id)
    }
    if (!board.byId.has(story.id)) {
      search("")
      limit(false)
      if (!active) inOrder(false)
    }
    if (view !== "compare" || !board.byId.has(story.id)) {
      if (active?.story.id !== story.id) choose(story.id)
    }
    show(undefined)
  }
  function editBeat(track: Track, value?: Beat, sceneId?: string) {
    if (view !== "compare" && active?.story.id !== track.story.id) choose(track.story.id)
    show({ kind: "beat", story: track.story, value, sceneId })
  }
  function editTrack(track: Track, action: string) {
    const { story, index } = track
    choose(story.id)
    if (action === "edit") show({ kind: "story", value: story })
    if (action === "beat") editBeat(track)
    if (action === "scene") create(story.id)
    if (action === "sequence") show({ kind: "sequence", story })
    if (action === "up" || action === "down")
      change({ ...project, storylines: move(project.storylines!, index, action === "up" ? -1 : 1) })
  }
  function jump(index: number) {
    if (scroll.current) scroll.current.scrollLeft = index * width
  }
  return (
    <section
      className="arc-board"
      aria-label={t("arcTitle")}
      style={color(active?.story.color ?? palette[0])}
    >
      {!!active && (
        <div className="arc-toolbar">
          <Button size="sm" variant="secondary" onPress={() => show({ kind: "story" })}>
            <Plus />
            {t("arcNew")}
          </Button>
          <span className="divider" />
          <Tooltip delay={400}>
            <Button
              size="sm"
              variant={view === "board" ? "tertiary" : "ghost"}
              aria-pressed={view === "board"}
              onPress={() => inOrder(false)}
              aria-label={t("arcBoard")}
            >
              <Columns3 />
              <span className="arc-view-label">{t("arcBoard")}</span>
            </Button>
            <Tooltip.Content>{t("arcBoard")}</Tooltip.Content>
          </Tooltip>
          <Tooltip delay={400}>
            <Button
              size="sm"
              variant={order ? "tertiary" : "ghost"}
              aria-pressed={order}
              onPress={() => inOrder(true)}
              aria-label={t("arcOrder")}
            >
              <ListOrdered />
              <span className="arc-view-label">{t("arcOrder")}</span>
            </Button>
            <Tooltip.Content>{t("arcOrder")}</Tooltip.Content>
          </Tooltip>
          <Tooltip delay={400}>
            <Button
              size="sm"
              variant={continuity ? "tertiary" : "ghost"}
              aria-pressed={continuity}
              onPress={() => {
                if (!continuity) {
                  setInspect(undefined)
                  switchView("continuity")
                }
              }}
              aria-label={t("ctTitle")}
            >
              <Waypoints />
              <span className="arc-view-label">{t("ctTitle")}</span>
            </Button>
            <Tooltip.Content>{t("ctTitle")}</Tooltip.Content>
          </Tooltip>
          <Tooltip delay={400}>
            <Button
              size="sm"
              variant={view === "coverage" ? "tertiary" : "ghost"}
              aria-pressed={view === "coverage"}
              onPress={() => switchView("coverage")}
              aria-label={t("btcTitle")}
            >
              <ChartNoAxesColumnIncreasing />
              <span className="arc-view-label">{t("btcTitle")}</span>
            </Button>
            <Tooltip.Content>{t("btcTitle")}</Tooltip.Content>
          </Tooltip>
          <Tooltip delay={400}>
            <Button
              size="sm"
              variant={view === "pacing" ? "tertiary" : "ghost"}
              aria-pressed={view === "pacing"}
              onPress={() => switchView("pacing")}
              aria-label={t("pcTitle")}
            >
              <ChartNoAxesGantt />
              <span className="arc-view-label">{t("pcTitle")}</span>
            </Button>
            <Tooltip.Content>{t("pcTitle")}</Tooltip.Content>
          </Tooltip>
          <Tooltip delay={400}>
            <Button
              size="sm"
              variant={view === "compare" ? "tertiary" : "ghost"}
              aria-pressed={view === "compare"}
              onPress={() => switchView("compare")}
              aria-label={t("compare")}
            >
              <GitCompareArrows />
              <span className="arc-view-label">{t("compare")}</span>
            </Button>
            <Tooltip.Content>{t("compare")}</Tooltip.Content>
          </Tooltip>
          <Tooltip delay={400}>
            <Button
              size="sm"
              variant={view === "arcs" ? "tertiary" : "ghost"}
              aria-pressed={view === "arcs"}
              onPress={() => switchView("arcs")}
              aria-label={t("caTitle")}
            >
              <ChartSpline />
              <span className="arc-view-label">{t("caTitle")}</span>
            </Button>
            <Tooltip.Content>{t("caTitle")}</Tooltip.Content>
          </Tooltip>
          <span className="spacer" />
          {view === "board" && (
            <>
              <div className="arc-search">
                <Search size={14} />
                <Input
                  placeholder={t("arcFind")}
                  aria-label={t("arcFind")}
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation()
                      search("")
                    }
                  }}
                />
                {query && (
                  <Icon label={t("clear")} run={() => search("")}>
                    <X />
                  </Icon>
                )}
              </div>
              <Tooltip delay={400}>
                <Button
                  size="sm"
                  isIconOnly
                  variant={only ? "tertiary" : "ghost"}
                  className="tool"
                  aria-pressed={only}
                  aria-label={t("arcOnly")}
                  onPress={() => limit(!only)}
                >
                  <Filter />
                </Button>
                <Tooltip.Content>{t("arcOnly")}</Tooltip.Content>
              </Tooltip>
            </>
          )}
          <Tooltip delay={400}>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t("newScene")}
              onPress={() => create(active.story.id)}
            >
              <FilePlus2 />
              <span className="arc-new-scene">{t("newScene")}</span>
            </Button>
            <Tooltip.Content>{t("newScene")}</Tooltip.Content>
          </Tooltip>
          <Button size="sm" onPress={() => editBeat(active)}>
            <Plus />
            {t("arcAddBeat")}
          </Button>
        </div>
      )}
      {!active ? (
        <div className="arc-intro">
          <Layers3 size={28} />
          <strong>{t("arcTitle")}</strong>
          <p>{t("arcIntro")}</p>
          <Button onPress={() => show({ kind: "story" })}>
            <Plus />
            {t("arcNew")}
          </Button>
        </div>
      ) : view === "coverage" ? (
        <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
          <BeatCoverage
            project={content}
            edit={({ story, beat }) => editBeat(board.byId.get(story.id)!, beat)}
            replay={(path, name) => replay(path, name, "btcReturn")}
            {...{ go, write }}
          />
        </Suspense>
      ) : view === "arcs" ? (
        <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
          <StorylineArcs
            key={active.story.id}
            {...{ project, board, active, choose, source, write, change, current, go }}
            beat={editBeat}
            assign={(scene) => show({ kind: "assign", scene })}
          />
        </Suspense>
      ) : view === "compare" ? (
        <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
          <StorylineCompare
            source={source}
            write={write}
            project={project}
            board={board}
            active={active}
            choose={choose}
            change={change}
            open={go}
            assign={(scene) => show({ kind: "assign", scene })}
            edit={editBeat}
          />
        </Suspense>
      ) : view === "pacing" ? (
        <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
          <StoryPacing
            project={project}
            board={board}
            active={active}
            current={current}
            source={source}
            choose={choose}
            assign={(scene) => show({ kind: "assign", scene })}
            beat={editBeat}
            open={go}
            write={write}
          />
        </Suspense>
      ) : continuity ? (
        <Continuity
          key={inspect}
          project={content}
          selected={active.story.id}
          initial={inspect}
          select={choose}
          go={go}
          replay={replay}
          setup={({ story, beat }, reading) => show({ kind: "payoff", story, value: beat, reading })}
          edit={({ story, beat }) => editBeat(board.byId.get(story.id)!, beat)}
          add={(story) => editBeat(board.byId.get(story.id)!)}
        />
      ) : (
        <>
          <div className="arc-focus">
            <Menu
              style="arc-selector"
              valueLabel={active.story.title}
              label={t("arcOne")}
              items={board.tracks.map(({ story }) => ({
                id: story.id,
                label: story.title,
                icon: <i className="arc-dot" style={color(story.color)} />,
              }))}
              select={(id) => {
                choose(id)
                if (scroll.current) scroll.current.scrollTop = (board.byId.get(id)?.index ?? 0) * rowHeight
              }}
            >
              <i className="arc-dot" />
              <span className="ellipsis">{active.story.title}</span>
              <ChevronDown />
            </Menu>
            <Icon label={t("clTitle")} run={() => collections(active.story.id)}>
              <LibraryBig />
            </Icon>
            <Icon label={t("arcEdit")} run={() => show({ kind: "story", value: active.story })}>
              <Pencil />
            </Icon>
            <Button
              className="arc-build"
              size="sm"
              variant="ghost"
              onPress={() => show({ kind: "sequence", story: active.story })}
              aria-label={t("bsTitle")}
            >
              <ListPlus />
              <span>{t("bsTitle")}</span>
            </Button>
            <span className="arc-focus-stats">
              {t("scenes")} {active.appearances.size} · {t("arcBeats")} {active.story.beats.length}
            </span>
            {!order && (
              <div className="arc-trace" aria-label={t("arcTrace")}>
                {groups.map((g) => {
                  const first = columns[g.start],
                    last = columns[g.end - 1]
                  const text =
                    sceneLabel(first.scene, first.index) +
                    (first === last ? " · " + first.scene.title : "–" + sceneLabel(last.scene, last.index))
                  return (
                    <Button
                      key={first.scene.id}
                      variant="ghost"
                      isIconOnly
                      size="sm"
                      aria-label={t("arcTrace") + " · " + text}
                      data-present={!!g.linked}
                      data-visible={
                        (g.end + offset) * width > frame.x &&
                        (g.start + offset) * width < frame.x + frame.width - left
                      }
                      onPress={() => jump(g.target + offset)}
                    >
                      <span title={text} />
                    </Button>
                  )
                })}
              </div>
            )}
            <WorldReferences compact kind="storyline" id={active.story.id} key={active.story.id} />
            {order ? (
              <span className="arc-summary ellipsis">{active.story.summary}</span>
            ) : (
              <>
                <Icon
                  label={t("previous")}
                  run={() => jump(Math.ceil(frame.x / width) - 1)}
                  disabled={frame.x <= 0}
                >
                  <ChevronLeft />
                </Icon>
                <Icon
                  label={t("next")}
                  run={() => jump(Math.floor(frame.x / width) + 1)}
                  disabled={Math.ceil(frame.x + frame.width) >= (columns.length + offset) * width + left}
                >
                  <ChevronRight />
                </Icon>
              </>
            )}
          </div>
          {order ? (
            <BeatOrder
              project={project}
              active={active}
              inspect={(b) => {
                setInspect(b.id)
                switchView("continuity")
              }}
              columns={board.scenes}
              edit={(value) => editBeat(active, value)}
              save={save}
              go={go}
              play={play}
              page={page}
              setPage={setPage}
            />
          ) : (
            <div className="arc-scroll" ref={scroll} role="region" aria-label={t("arcBoard")} tabIndex={0}>
              <div
                className="arc-matrix"
                style={
                  {
                    width: left + (columns.length + offset) * width,
                    "--label": left + "px",
                    "--col": width + "px",
                    "--track": rowHeight + "px",
                  } as CSSProperties
                }
              >
                <div className="arc-head">
                  <div className="arc-corner">
                    <strong>
                      {t("arcTitle")} · {board.tracks.length}
                    </strong>
                    <span>
                      {t("scenes")} {columns.length} / {board.columns.length}
                    </span>
                  </div>
                  <div className="arc-cells" style={{ left: left + col.start * width }}>
                    {visible.map((column) =>
                      column ? (
                        <div key={column.scene.id} className="arc-heading">
                          <div className="arc-head-tools">
                            <small>{sceneLabel(column.scene, column.index)}</small>
                            <StatusIcon status={column.scene.status} />
                            <span className="ellipsis">{column.scene.section}</span>
                            <Icon
                              label={t("arcAssign") + " · " + column.scene.title}
                              run={() => show({ kind: "assign", scene: column.scene })}
                            >
                              <Layers3 />
                            </Icon>
                            <Icon
                              label={t("current") + " · " + column.scene.title}
                              run={() => play(column.scene.id)}
                            >
                              <Play />
                            </Icon>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            onPress={() => go(column.scene.id)}
                            aria-label={t("open") + " · " + column.scene.title}
                          >
                            <span className="ellipsis" title={column.scene.title} dir="auto">
                              {column.scene.title}
                            </span>
                            <ArrowUpRight />
                          </Button>
                          <div className="arc-where">
                            {column.location ? <MapPin /> : <Users />}
                            <span className="ellipsis" title={column.location || column.cast.join(", ")}>
                              {column.location || column.cast.join(", ") || t("noCast")}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div key="+" className="arc-heading arc-unplaced">
                          {t("arcUnplaced")}
                        </div>
                      ),
                    )}
                  </div>
                  {!columns.length && !loose && <span className="arc-no-results">{t("noResults")}</span>}
                </div>
                <div style={{ height: rowHeight * board.tracks.length, paddingTop: row.start * rowHeight }}>
                  {board.tracks.slice(row.start, row.end).map((track) => {
                    const { story, index } = track
                    return (
                      <div
                        className="arc-track"
                        key={story.id}
                        data-active={active === track}
                        style={color(story.color)}
                      >
                        <div className="arc-caption">
                          <div className="arc-head-tools">
                            <span className="arc-track-no">{number(index)}</span>
                            <StatusIcon status={story.status} />
                            <span className="ellipsis">{t(story.status)}</span>
                            <Menu
                              style="arc-more"
                              label={t("more") + " · " + story.title}
                              select={(key) => editTrack(track, key)}
                              items={[
                                { id: "edit", label: t("arcEdit"), icon: <Pencil size={14} /> },
                                { id: "beat", label: t("arcAddBeat"), icon: <Plus size={14} /> },
                                { id: "scene", label: t("newScene"), icon: <FilePlus2 size={14} /> },
                                { id: "sequence", label: t("bsTitle"), icon: <ListPlus size={14} /> },
                                {
                                  id: "up",
                                  label: t("up"),
                                  disabled: index === 0,
                                  icon: <ArrowUp size={14} />,
                                },
                                {
                                  id: "down",
                                  label: t("down"),
                                  disabled: index === board.tracks.length - 1,
                                  icon: <ArrowDown size={14} />,
                                },
                              ]}
                            >
                              <Ellipsis />
                            </Menu>
                          </div>
                          <Button
                            className="arc-select"
                            variant="ghost"
                            aria-pressed={active === track}
                            onPress={() => choose(story.id)}
                          >
                            <strong className="ellipsis" title={story.title} dir="auto">
                              {story.title}
                            </strong>
                            <span title={story.summary} dir="auto">
                              {story.summary}
                            </span>
                          </Button>
                          <div className="arc-tools">
                            <span className="ellipsis" title={t("final") + " · " + track.complete}>
                              {t("arcBeats")}{" "}
                              {story.beats.length ? track.complete + "/" + story.beats.length : 0}
                            </span>
                            <Icon label={t("arcAddBeat") + " · " + story.title} run={() => editBeat(track)}>
                              <Plus />
                            </Icon>
                          </div>
                        </div>
                        <div className="arc-cells" style={{ left: left + col.start * width }}>
                          {visible.map((column) => {
                            const scene = column?.scene
                            return (
                              <AppearanceCard
                                key={scene?.id ?? "+"}
                                track={track}
                                column={column}
                                cell={scene ? track.appearances.get(scene.id) : track.loose}
                                edit={(beat) => editBeat(track, beat, scene?.id)}
                                open={() => go(scene.id)}
                                order={(index) => {
                                  choose(story.id)
                                  setPage(Math.floor((index - 1) / pageSize))
                                  inOrder(true)
                                }}
                                toggle={() => {
                                  const ids = new Set(scene.storylineIds)
                                  if (ids.has(story.id)) ids.delete(story.id)
                                  else ids.add(story.id)
                                  choose(story.id)
                                  change(assignStorylines(project, scene.id, ids))
                                }}
                              />
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          )}
        </>
      )}
      {dialog?.kind === "story" && (
        <StoryForm
          project={project}
          value={dialog.value}
          initialColor={palette[board.tracks.length % palette.length]}
          close={() => show(undefined)}
          save={save}
          remove={(story) => {
            const next = removeStoryline(project, story.id)
            change(next)
            choose(next.storylines?.[0]?.id ?? "")
            show(undefined)
          }}
        />
      )}
      {dialog?.kind === "sequence" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <BeatSequence
            project={project}
            current={current}
            initial={dialog.story.id}
            flush={flush}
            apply={applySequence}
            close={() => show(undefined)}
            open={go}
          />
        </Suspense>
      )}
      {dialog?.kind === "beat" && (
        <BeatForm
          {...dialog}
          project={project}
          columns={board.columns}
          save={save}
          close={() => show(undefined)}
        />
      )}
      {dialog?.kind === "payoff" && (
        <PayoffEditor
          reading={dialog.reading}
          project={project}
          story={dialog.story}
          beat={dialog.value}
          save={save}
          close={() => show(undefined)}
        />
      )}
      {dialog?.kind === "assign" && (
        <AssignForm
          scene={dialog.scene}
          tracks={board.tracks}
          close={() => show(undefined)}
          save={(ids) => {
            change(assignStorylines(project, dialog.scene.id, ids))
            show(undefined)
          }}
        />
      )}
    </section>
  )
}
