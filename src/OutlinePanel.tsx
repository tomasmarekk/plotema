import {
  lazy,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react"
import { Button, Input, Spinner } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ClipboardList,
  Clock3,
  Columns2,
  Ellipsis,
  Flag,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GitFork,
  GripVertical,
  ListFilter,
  MessageSquare,
  Move,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Ungroup,
  Table2,
  Workflow,
  X,
} from "lucide-react"
import { useStructureSearch } from "./useStructureSearch"
import { Language, failure, useT, type Key } from "./i18n"
import { Icon, Menu, StatusIcon, WritingArea, type Item } from "./ui"
import { Initials, type ScriptProps } from "./Script"
import { sceneLabel, search, type Project, type Scene, type OutlineItem, type Character } from "./model"
import {
  destinations,
  flattenOutline,
  groupIndex,
  identify,
  maxGroupDepth,
  metrics,
  outlineTree,
  pathToScene,
  relocate,
  sceneStart,
  type Position,
  type OutlineRow,
  type Counts,
} from "./outline"
import type { OutlineDialog } from "./GroupDialogs"
import "./outline.css"

const SceneTable = lazy(() => import("./SceneTable"))

export type OutlineActions = {
  assign: (ids: string[]) => void
  edit: (dialog: OutlineDialog) => void
  map: (id: string) => void
  read: (id: string) => void
  play: (id: string) => void
  inspect: (id: string) => void
  go: (id: string) => void
}
type Props = OutlineActions & {
  alongside: (tab: import("./referenceModel").ReferenceTab) => void
  project: Project
  scene: Scene
  change: ScriptProps["change"]
  flush: () => Promise<Project>
  choose: (id: string) => void
  groupId: string
  selectGroup: (id: string) => void
  filterSource?: Project
  onFilterError?: (error: unknown) => void
  measured?: ReadonlyMap<string, Pick<Counts, "words" | "lines">>
  canReference?: boolean
  cellDraft?: (draft?: import("./SceneTable").CellDraft) => void
} & ({ wide: true } | { wide?: false; actions: (id: string) => void; character: ScriptProps["character"] })
type Drop = { key: string; edge: "before" | "after" | "in"; position: Position }
const sceneKey = (id: string) => "scene/" + id

const CastLinks = memo(
  function CastLinks({
    cast,
    character,
    alongside,
  }: {
    cast: Character[]
    character: ScriptProps["character"]
    alongside: Props["alongside"]
  }) {
    const t = useT(),
      [open, show] = useState(true)
    const [cap, more] = useState(40)
    return (
      <div className="nav-cast">
        <div className="nav-title row">
          <Button size="sm" variant="ghost" aria-expanded={open} onPress={() => show(!open)}>
            {open ? <ChevronDown /> : <ChevronRight />}
            {t("characters")}
          </Button>
          <span>{cast.length}</span>
          <span className="spacer" />
          <Icon label={t("newCharacter")} run={() => character()}>
            <Plus />
          </Icon>
        </div>
        {open && (
          <div>
            {cast.slice(0, cap).map((c) => (
              <div className="row ref-cast" key={c.id}>
                <Button variant="ghost" onPress={() => character(c)}>
                  <Initials c={c} />
                  <span className="ellipsis">{c.name}</span>
                </Button>
                <Icon
                  label={t("refAlongside") + " · " + c.name}
                  run={() => alongside({ kind: "character", targetId: c.id, title: c.name })}
                >
                  <Columns2 />
                </Icon>
              </div>
            ))}
            {cap < cast.length && (
              <Button variant="tertiary" onPress={() => more(cap + 40)}>
                + {cast.length - cap}
              </Button>
            )}
          </div>
        )}
      </div>
    )
  },
  (a, b) => a.cast === b.cast,
)

function Details({
  row,
  project,
  stats,
  actions,
  change,
}: {
  row: OutlineRow
  project: Project
  stats: Counts
  actions: OutlineActions
  change: Props["change"]
}) {
  const t = useT()
  const { scene, node, count, index } = row
  const group = node.type === "group" ? node : undefined
  const range = project.scenes.slice(index, index + count)
  const ids = new Set(range.map((s) => s.id))
  const assignable = range.filter((s) => !s.omitted).map((s) => s.id)
  const incoming = new Set<string>(),
    outgoing = new Set<string>(),
    people = new Set<string>()
  for (const s of project.scenes) {
    const inside = ids.has(s.id)
    if (inside) {
      for (const id of s.castIds ?? []) people.add(id)
      for (const b of s.blocks) {
        if (b.speaker) people.add(b.speaker)
        if (b.meta?.listener) people.add(b.meta.listener)
      }
    }
    for (const c of s.choices) {
      if (inside && !ids.has(c.target)) outgoing.add(c.target)
      if (!inside && ids.has(c.target)) incoming.add(s.id)
    }
  }
  const jumpList = (key: "incoming" | "outgoing", keys: Set<string>) => (
    <section>
      <h3>
        {t(key)} · {keys.size}
      </h3>
      {project.scenes
        .filter((s) => keys.has(s.id))
        .map((s) => (
          <Button variant="ghost" size="sm" key={s.id} onPress={() => actions.go(s.id)}>
            <span className="ellipsis">{s.title}</span>
            <ArrowUpRight />
          </Button>
        ))}
    </section>
  )
  return (
    <aside className="structure-info">
      <div className="row spread">
        <span className="structure-kind">{group ? t(group.kind) : t("scene")}</span>
        <div className="row">
          <Icon label={t("moveTo")} run={() => actions.edit({ mode: "moveTo", item: node })}>
            <Move />
          </Icon>
          {group && (
            <Icon label={t("editGroup")} run={() => actions.edit({ mode: "editGroup", group })}>
              <Pencil />
            </Icon>
          )}
        </div>
      </div>
      <h2>{row.title}</h2>
      <div className="row structure-open">
        {group ? (
          <>
            <Button size="sm" isDisabled={!count} variant="secondary" onPress={() => actions.read(group.id)}>
              <BookOpen />
              {t("read")}
            </Button>
            <Button size="sm" variant="secondary" onPress={() => actions.map(group.id)}>
              <Workflow />
              {t("map")}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="secondary" onPress={() => actions.go(node.id)}>
            <ArrowUpRight />
            {t("script")}
          </Button>
        )}
        <Icon disabled={!assignable.length} label={t("axTitle")} run={() => actions.assign(assignable)}>
          <ClipboardList />
        </Icon>
        <Icon disabled={!count || !!range[0]?.omitted} label={t("current")} run={() => actions.play(range[0].id)}>
          <Play />
        </Icon>
      </div>
      <section>
        <h3>{t("synopsis")}</h3>
        {group ? (
          <p>{group.summary || t("none")}</p>
        ) : (
          scene && (
            <WritingArea
              label={t("synopsis")}
              value={scene.synopsis}
              placeholder={t("synopsisHint")}
              change={(synopsis) =>
                change(
                  { ...project, scenes: project.scenes.map((s) => (s === scene ? { ...s, synopsis } : s)) },
                  scene.id + "synopsis",
                )
              }
            />
          )
        )}
      </section>
      <section className="structure-stats">
        <div>
          <h3>{t("scenes")}</h3>
          {count}
        </div>
        <div>
          <h3>{t("lines")}</h3>
          {stats.lines}
        </div>
        <div>
          <h3>{t("words")}</h3>
          {stats.words}
        </div>
        <div>
          <h3>{t("choices")}</h3>
          {stats.choices}
        </div>
      </section>
      <section>
        <h3>
          {t(group ? "characters" : "cast")} · {people.size}
        </h3>
        {project.characters
          .filter((c) => people.has(c.id))
          .map((c) => (
            <Button key={c.id} variant="ghost" size="sm" onPress={() => actions.inspect(c.id)}>
              <Initials c={c} />
              <span className="ellipsis">{c.name}</span>
              <ArrowUpRight />
            </Button>
          ))}
      </section>
      {jumpList("incoming", incoming)}
      {jumpList("outgoing", outgoing)}
      {scene && scene.id !== sceneStart(project) && (
        <Button size="sm" variant="tertiary" onPress={() => change({ ...project, startSceneId: scene.id })}>
          <Flag />
          {t("setStart")}
        </Button>
      )}
    </aside>
  )
}

// Keep HeroUI menus and scene buttons mounted while the author edits dialogue.
// Callbacks resolve the current row on the latest committed project.
type RowAction = (index: number, key: string) => void
const RowMenu = memo(function RowMenu({
  persistent,
  title,
  index,
  group,
  deep,
  empty,
  pinned,
  start,
  up,
  down,
  run,
}: {
  persistent: boolean
  title: string
  index: number
  group: boolean
  deep: boolean
  empty: boolean
  pinned: boolean
  start: boolean
  up: boolean
  down: boolean
  run: RowAction
}) {
  const t = useT()
  const option = (id: Key, icon: React.ReactNode, disabled = false): Item => ({
    id,
    label: t(id),
    icon,
    disabled,
  })
  const contents = group
    ? [
        option("newScene", <Plus />),
        option("newGroup", <FolderPlus />, deep),
        option("editGroup", <Pencil />),
        option("read", <BookOpen />, empty),
        option("map", <Workflow />),
      ]
    : [
        option("open", <ArrowUpRight />),
        option("pin", pinned ? <PinOff /> : <Pin />),
        option("setStart", <Flag />, start),
      ]
  return (
    <Menu
      style="tree-more tool"
      label={t("more") + " · " + title}
      select={(key) => run(index, key)}
      items={[
        ...contents,
        ...(persistent ? [option("refAlongside", <Columns2 />)] : []),
        option("current", <Play />, empty),
        option("moveTo", <Move />),
        option("up", <ArrowUp />, !up),
        option("down", <ArrowDown />, !down),
        ...(group ? [{ ...option("ungroup", <Ungroup />), danger: true }] : []),
      ]}
    >
      <Ellipsis />
    </Menu>
  )
})

const SceneButton = memo(function SceneButton({
  index,
  active,
  sceneIndex,
  title,
  start,
  branch,
  pinned,
  status,
  wide,
  run,
}: {
  index: number
  active: boolean
  sceneIndex: string
  title: string
  start: boolean
  branch: boolean
  pinned: boolean
  status: Scene["status"]
  wide: boolean
  run: RowAction
}) {
  const t = useT()
  return (
    <Button
      variant="ghost"
      data-node-action
      className="scene-link"
      aria-current={active ? "step" : undefined}
      onPress={() => run(index, "select")}
    >
      <span className="ordinal">{sceneIndex}</span>
      <span className="ellipsis" title={title}>
        {title}
      </span>
      {start && <Flag aria-label={t("start")} className="start-marker" />}
      {branch && <GitFork />}
      {pinned ? <Pin /> : !wide && <StatusIcon status={status} />}
    </Button>
  )
})

export function Outline(props: Props) {
  const {
    project,
    scene,
    change,
    choose,
    measured,
    groupId,
    selectGroup,
    wide = false,
    edit,
  } = props
  const t = useT()
  const [table, openTable] = useState<string>()
  const editing = table !== undefined
  const [query, filter] = useState(""),
    [status, setStatus] = useState("all")
  const [details, show] = useState(() => innerWidth > 850)
  const [closed, setClosed] = useState(() => new Set<string>())
  const [pins, setPins] = useState<string[]>(() =>
    JSON.parse(localStorage.getItem("pins/" + project.id) || "[]"),
  )
  const [drop, preview] = useState<Drop>()
  const drag = useRef<(() => void) | null>(null)
  const pin = (id: string) => {
    const next = pins.includes(id) ? pins.filter((x) => x !== id) : [...pins, id]
    setPins(next)
    localStorage.setItem("pins/" + project.id, JSON.stringify(next))
  }
  const tree = useMemo(() => outlineTree(project), [project])
  const entries = useMemo(() => groupIndex(tree), [tree])
  const byGroup = useMemo(() => new Map(entries.map((e) => [e.group.id, e])), [entries])
  const selectedGroup = wide ? byGroup.get(groupId) : undefined
  const activeKey = selectedGroup ? identify(selectedGroup.group) : sceneKey(scene.id)
  const filtered = !!query.trim() || status !== "all"
  const language = useContext(Language)
  const hits = useStructureSearch(props.filterSource, query, props.onFilterError)
  const unavailable = hits.pending || !!hits.error
  const matches = useMemo(
    () =>
      unavailable ? new Set<string>() : filtered
        ? new Set(
            search(project, query, t, hits.ids)
              .filter(
                (s) => status === "all" || s.status === status || (status === "pin" && pins.includes(s.id)),
              )
              .map((s) => s.id),
          )
        : undefined,
    [project, query, status, pins, filtered, language, unavailable, hits.ids],
  )
  const rows = useMemo(
    () => unavailable ? [] : flattenOutline(project, tree, closed, matches, query),
    [project, tree, closed, matches, query, unavailable],
  )
  useLayoutEffect(() => () => drag.current?.(), [rows, project])
  const stats = useMemo(
    () => (wide && !editing ? metrics(project, tree, measured) : null),
    [project, tree, wide, editing, measured],
  )
  const nav = useRef<HTMLElement>(null)
  const [offset, scroll] = useState(0),
    [height, resize] = useState(800)
  const selectedIndex = rows.findIndex((r) => r.key === activeKey)
  const row = wide ? 54 : 32
  const first = Math.max(0, Math.floor(offset / row) - 6)
  const last = Math.ceil((offset + height) / row) + 6
  const toggle = (id: string) => {
    const next = new Set(closed)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setClosed(next)
  }
  const clear = () => {
    filter("")
    setStatus("all")
  }
  useLayoutEffect(() => {
    if (editing) return
    const node = nav.current!
    const ro = new ResizeObserver(() => resize(node.clientHeight))
    ro.observe(node)
    return () => ro.disconnect()
  }, [editing])
  useLayoutEffect(() => {
    if (editing) return
    const node = nav.current!
    if (selectedIndex >= 0) {
      if (selectedIndex * row < node.scrollTop) node.scrollTop = selectedIndex * row
      if ((selectedIndex + 1) * row > node.scrollTop + node.clientHeight)
        node.scrollTop = (selectedIndex + 1) * row - node.clientHeight
    } else if (filtered) node.scrollTop = 0
    scroll(node.scrollTop)
  }, [selectedIndex, query, status, filtered, row, editing])
  // Reveal the same selection after a move, even if its new parent was closed.
  // A deliberate collapse without a change of ancestry stays collapsed.
  const path = useMemo(() => {
    if (!closed.size) return []
    if (!selectedGroup) return pathToScene(tree, scene.id).map((g) => g.id)
    const parents: string[] = []
    for (let id = selectedGroup.parent; id; id = byGroup.get(id)?.parent ?? "") parents.unshift(id)
    return parents
  }, [selectedGroup, tree, scene.id, byGroup, closed.size])
  const ancestry = path.join("/")
  const prev = useRef({ activeKey, ancestry, tree })
  useEffect(() => {
    if (editing) return
    const prior = prev.current
    prev.current = { activeKey, ancestry, tree }
    if (
      selectedIndex >= 0 ||
      (activeKey === prior.activeKey && (prior.tree === tree || ancestry === prior.ancestry))
    )
      return
    clear()
    if (path.length)
      setClosed((current) => {
        const next = new Set(current)
        for (const id of path) next.delete(id)
        return next
      })
  }, [activeKey, selectedIndex, ancestry, tree, path, editing])

  function activate(n: OutlineItem) {
    if (n.type === "group") selectGroup(n.id)
    else choose(n.id)
  }
  function perform(r: OutlineRow, key: string) {
    const node = r.node
    switch (key) {
      case "newGroup":
      case "newScene":
        clear()
        edit({ mode: key, parent: node.type === "group" ? node.id : r.parent })
        break
      case "editGroup":
      case "ungroup":
        if (node.type === "group") edit({ mode: key, group: node })
        break
      case "read":
        props.read(node.id)
        break
      case "map":
        props.map(node.id)
        break
      case "current":
        if (r.count) props.play(project.scenes[r.index].id)
        break
      case "open":
        props.go(node.id)
        break
      case "refAlongside":
        props.alongside({ kind: node.type, targetId: node.id, title: r.title })
        break
      case "setStart":
        change({ ...project, startSceneId: node.id })
        break
      case "pin":
        pin(node.id)
        break
      case "moveTo":
        edit({ mode: "moveTo", item: node })
        break
      case "up":
      case "down": {
        if (filtered) return
        const next = relocate(project, node, {
          parent: r.parent,
          index: r.position + (key === "up" ? -1 : 2),
        })
        if (next !== project) {
          change(next)
          if (wide) activate(node)
        }
        break
      }
    }
  }
  const latest = useRef({ rows, perform, choose })
  useLayoutEffect(() => {
    latest.current = { rows, perform, choose }
  })
  const run = useCallback<RowAction>((index, key) => {
    const current = latest.current
    const row = current.rows[index]
    if (!row) return
    if (key === "select" && row.scene) current.choose(row.scene.id)
    else current.perform(row, key)
  }, [])
  // WebKit may omit the next pointerdown after a native HTML drop. Keep the
  // gesture on the list, which also stays mounted when rows scroll out of view.
  function beginDrag(e: React.PointerEvent<HTMLDivElement>, source: OutlineRow) {
    const list = nav.current
    const el = e.target as Element
    if (!list || filtered || !e.isPrimary || e.button !== 0 || drag.current) return
    if (el.closest("button:not([data-node-action])") || !list.contains(el)) return
    if (e.pointerType === "touch" && !el.closest(".structure-grip")) return
    const { pointerId, clientX, clientY } = e
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    const item = source.node
    let allowed: Set<string> | undefined
    let frame = 0
    const stop = () => {
      controller.abort()
      cancelAnimationFrame(frame)
      drag.current = null
      preview(undefined)
    }
    const target = (x: number, y: number): Drop | undefined => {
      const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>(".outline-item")
      if (!hit || !list.contains(hit)) return
      const row = rows[Number(hit.dataset.index)]
      if (!row || row.key === source.key || row.key !== hit.dataset.key) return
      const bounds = hit.getBoundingClientRect()
      const rel = (y - bounds.top) / bounds.height
      const edge =
        row.node.type === "group" && rel > 0.22 && rel < 0.78 ? "in" : rel < 0.5 ? "before" : "after"
      const position: Position =
        edge === "in" && row.node.type === "group"
          ? { parent: row.node.id, index: row.node.children.length }
          : { parent: row.parent, index: row.position + (edge === "after" ? 1 : 0) }
      if (position.parent && !allowed?.has(position.parent)) return
      return { key: row.key, edge, position }
    }
    const track = (x: number, y: number) => {
      const { top, bottom, left, right } = list.getBoundingClientRect()
      const step = y < top + 24 ? -8 : y > bottom - 24 ? 8 : 0
      if (step && x >= left && x <= right && y >= top && y <= bottom) {
        const prior = list.scrollTop
        list.scrollTop += step
        if (list.scrollTop !== prior) frame = requestAnimationFrame(() => track(x, y))
      }
      const next = target(x, y)
      preview((old) => (old?.key === next?.key && old?.edge === next?.edge ? old : next))
    }
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      if (!allowed) {
        if (Math.hypot(event.clientX - clientX, event.clientY - clientY) < 4) return
        allowed = new Set(destinations(tree, item).map((entry) => entry.group.id))
        list.setPointerCapture(pointerId)
      }
      cancelAnimationFrame(frame)
      track(event.clientX, event.clientY)
    }
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      stop()
      if (event.type !== "pointerup" || !allowed) return
      const to = target(event.clientX, event.clientY)?.position
      if (!to) return
      const next = relocate(project, item, to)
      if (next === project) return
      change(next)
      if (to.parent && closed.has(to.parent)) toggle(to.parent)
      if (wide) activate(item)
    }
    drag.current = stop
    window.addEventListener("pointermove", move, options)
    window.addEventListener("pointerup", finish, options)
    window.addEventListener("pointercancel", finish, options)
    window.addEventListener("blur", stop, { signal: controller.signal })
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return
        event.preventDefault()
        event.stopPropagation()
        stop()
      },
      options,
    )
  }
  function onKey(e: KeyboardEvent, r: OutlineRow, i: number) {
    if (e.target !== e.currentTarget.querySelector("[data-node-action]")) return
    const key = e.key
    if (e.altKey && (key === "ArrowUp" || key === "ArrowDown")) {
      e.preventDefault()
      perform(r, key === "ArrowUp" ? "up" : "down")
      return
    }
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return
    e.preventDefault()
    if (
      !filtered &&
      r.node.type === "group" &&
      ((key === "ArrowRight" && closed.has(r.node.id)) || (key === "ArrowLeft" && !closed.has(r.node.id)))
    ) {
      toggle(r.node.id)
      return
    }
    // Filtering reveals matching paths temporarily. Only descend into a visible child.
    if (key === "ArrowRight" && (r.node.type !== "group" || rows[i + 1]?.parent !== r.node.id)) return
    const idx =
      key === "Home"
        ? 0
        : key === "End"
          ? rows.length - 1
          : key === "ArrowLeft"
            ? rows.findIndex((item) => item.node.type === "group" && item.node.id === r.parent)
            : i + (key === "ArrowUp" ? -1 : 1)
    if (idx < 0 || idx >= rows.length) return
    const node = nav.current!
    if (idx * row < node.scrollTop || (idx + 1) * row > node.scrollTop + node.clientHeight) {
      node.scrollTop = idx * row
      scroll(node.scrollTop)
    }
    requestAnimationFrame(() =>
      node.querySelector<HTMLElement>('[data-index="' + idx + '"] [data-node-action]')?.focus(),
    )
  }
  const label = t("outline")
  const renderRow = (r: OutlineRow, index: number) => {
    const { node, scene: s } = r
    const group = node.type === "group" ? node : undefined
    const hidden = group && !filtered && closed.has(group.id)
    const active = r.key === activeKey
    const m = stats?.get(r.key)
    const selected = s && scene.id === s.id
    return (
      <div
        key={r.key}
        data-key={r.key}
        data-index={index}
        data-drop={drop?.key === r.key ? drop.edge : undefined}
        className={"outline-item " + (s ? "scene-entry" : "group-entry") + (active ? " active" : "")}
        style={{ "--level": Math.min(wide ? 12 : 5, r.depth) } as CSSProperties}
        data-filtered={filtered || undefined}
        onKeyDown={(e) => onKey(e, r, index)}
        onPointerDownCapture={(e) => beginDrag(e, r)}
      >
        {wide && (
          <div className="structure-grip">
            <GripVertical size={15} />
          </div>
        )}
        {group && wide && (
          <Icon
            label={(hidden ? t("expandAll") : t("collapseAll")) + " · " + r.title}
            run={() => toggle(group.id)}
            disabled={filtered}
          >
            {hidden ? <ChevronRight /> : <ChevronDown />}
          </Icon>
        )}
        {group ? (
          <Button
            variant="ghost"
            data-node-action
            className="tree-group"
            aria-label={wide ? r.title : r.title + " · " + r.count + " " + t(r.count === 1 ? "scene" : "scenes")}
            aria-expanded={wide || filtered ? undefined : !hidden}
            aria-pressed={wide ? active : undefined}
            onPress={() =>
              wide
                ? selectGroup(group.id)
                : !filtered
                  ? toggle(group.id)
                  : r.count
                    ? props.read(group.id)
                    : selectGroup(group.id)
            }
          >
            {!wide && (hidden ? <ChevronRight /> : <ChevronDown />)}
            {hidden ? <Folder /> : <FolderOpen />}
            <span className="ellipsis" title={r.title}>
              {r.title}
            </span>
            {!wide && <small> {r.count}</small>}
          </Button>
        ) : (
          s && (
            <SceneButton
              index={index}
              active={!!selected}
              sceneIndex={sceneLabel(s, r.index)}
              title={r.title}
              start={sceneStart(project) === s.id}
              branch={s.choices.length > 1}
              pinned={pins.includes(s.id)}
              status={s.status}
              wide={wide}
              run={run}
            />
          )
        )}
        {wide && m && (
          <>
            <span className="outline-type">{group ? t(group.kind) : t("scene")}</span>
            <span className="outline-summary ellipsis" title={group?.summary ?? s?.synopsis}>
              {group?.summary ?? s?.synopsis}
            </span>
            <span className="outline-lines">{m.lines}</span>
            <span className="outline-words">{m.words}</span>
            <span className="outline-status">
              {s ? (
                <>
                  <StatusIcon status={s.status} />
                  {t(s.status)}
                </>
              ) : r.count ? (
                <>
                  {m.approved} / {r.count}
                </>
              ) : (
                "—"
              )}
            </span>
          </>
        )}
        <RowMenu
          persistent={props.canReference !== false && (!group || !!project.outline)}
          index={index}
          run={run}
          title={r.title}
          group={!!group}
          deep={r.depth + 1 >= maxGroupDepth}
          empty={!r.count}
          pinned={!!s && pins.includes(s.id)}
          start={sceneStart(project) === node.id}
          up={!filtered && r.position > 0}
          down={
            !filtered &&
            r.position + 1 < (r.parent ? (byGroup.get(r.parent)?.group.children.length ?? 0) : tree.length)
          }
        />
      </div>
    )
  }
  const startGroup = selectedGroup?.group.id ?? ""
  const empty = hits.pending ? (
    <p role="status"><Spinner size="sm" aria-label={t("loading")} /></p>
  ) : hits.error ? (
    <div role="alert" className="row wrap">
      {failure(t, hits.error)}
      <Button size="sm" variant="secondary" onPress={hits.retry}>{t("retry")}</Button>
    </div>
  ) : (
    <p>{t("noResults")}</p>
  )
  const list = (
    <nav ref={nav} aria-busy={hits.pending} aria-label={label} onScroll={(e) => scroll(e.currentTarget.scrollTop)}>
      <div style={{ height: rows.length * row, paddingTop: first * row }}>
        {rows.slice(first, last).map((r, i) => renderRow(r, first + i))}
      </div>
      {!rows.length && empty}
    </nav>
  )
  const searchTools = (
    <div className="nav-tools row">
      <div className="search row">
        <Search size={14} />
        <Input
          aria-label={t("filterScenes")}
          placeholder={t("filterScenes")}
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        {query && (
          <Icon label={t("clear")} run={() => filter("")}>
            <X />
          </Icon>
        )}
      </div>
      <Menu
        style={"tool " + (status !== "all" ? "chosen" : "")}
        label={t("filter")}
        select={setStatus}
        items={(["all", "draft", "review", "final", "pin"] as const).map((id) => ({
          id,
          label: t(id),
          icon: id === "all" ? undefined : id === "pin" ? <Pin /> : <StatusIcon status={id} />,
        }))}
      >
        <ListFilter />
      </Menu>
    </div>
  )
  const collapse = (
    <Icon
      label={t(closed.size ? "expandAll" : "collapseAll")}
      disabled={filtered || !entries.length}
      run={() => setClosed(new Set(closed.size ? [] : entries.map((e) => e.group.id)))}
    >
      {closed.size ? <ChevronsUpDown /> : <ChevronsDownUp />}
    </Icon>
  )
  if (!props.wide)
    return (
      <aside className="outline" aria-label={t("outline")}>
        {searchTools}
        <div className="row nav-title">
          <h2>{label}</h2>
          <span>{matches?.size ?? project.scenes.length}</span>
          <span className="spacer" />
          {collapse}
          <Icon
            label={t("newGroup")}
            run={() => {
              clear()
              edit({ mode: "newGroup", parent: "" })
            }}
          >
            <FolderPlus />
          </Icon>
          <Icon
            label={t("newScene")}
            run={() => {
              clear()
              setClosed(new Set())
              props.actions("newScene")
            }}
          >
            <Plus />
          </Icon>
        </div>
        {list}
        <CastLinks cast={project.characters} character={props.character} alongside={props.alongside} />
        <div className="outline-foot">
          <Button variant="ghost" onPress={() => props.actions("history")}>
            <Clock3 />
            {t("history")}
          </Button>
        </div>
      </aside>
    )
  if (table !== undefined)
    return (
      <SceneTable
        cellDraft={props.cellDraft}
        project={project}
        scene={scene}
        choose={choose}
        go={props.go}
        change={change}
        groups={entries}
        scope={table}
        group={openTable}
        matches={matches}
        empty={empty}
        search={searchTools}
        clear={clear}
        flush={props.flush}
        close={() => openTable(undefined)}
      />
    )
  const current = rows[selectedIndex]
  return (
    <section className="structure-view">
      <div className="structure-bar row">
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            clear()
            edit({ mode: "newGroup", parent: startGroup })
          }}
        >
          <FolderPlus />
          {t("newGroup")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            clear()
            edit({ mode: "newScene", parent: startGroup })
          }}
        >
          <Plus />
          {t("newScene")}
        </Button>
        {collapse}
        <Button size="sm" variant="ghost" onPress={() => openTable(selectedGroup?.group.id ?? "")}>
          <Table2 />
          {t("stTable")}
        </Button>
        <span className="spacer" />
        {searchTools}
        <Icon label={t("toggleInspector")} className={details ? "chosen" : ""} run={() => show(!details)}>
          <PanelRight />
        </Icon>
      </div>
      <div className="structure-body">
        <div className="structure-sheet">
          <div className="structure-header">
            <span>
              {label} · {unavailable ? "…" : matches?.size ?? project.scenes.length}
            </span>
            <span className="outline-type">{t("type")}</span>
            <span className="outline-summary">{t("synopsis")}</span>
            <span className="outline-lines">{t("lines")}</span>
            <span className="outline-words">{t("words")}</span>
            <span className="outline-status">{t("status")}</span>
            <span />
          </div>
          {list}
          <div className="row structure-summary">
            <FolderTree size={15} />
            <span>
              {t("structure")} · {entries.length}
            </span>
            <span className="spacer" />
            <span>{t("structHint")}</span>
            <span className="spacer" />
            <MessageSquare size={14} />
            {stats?.get("")?.lines}
            <span>
              {stats?.get("")?.words} {t("words")}
            </span>
          </div>
        </div>
        {details && current && stats && (
          <Details
            key={current.key}
            row={current}
            project={project}
            stats={stats.get(current.key)!}
            actions={props}
            change={change}
          />
        )}
      </div>
    </section>
  )
}
