import { choiceLabels, choiceNames, variableIndex } from "./stateModel"
import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react"
import { Breadcrumbs, Button, Spinner, Tooltip } from "@heroui/react"
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  Search,
  Route,
  Flag,
  FolderTree,
  Folder,
  FileText,
  Focus,
  Layers3,
  ArrowRight,
  Link2,
  Maximize2,
  Minus,
  Network,
  PencilLine,
  Plus,
  X,
} from "lucide-react"
import { useGraphLabels, useGridLabels, useT } from "./i18n"

import { makeBlock, number, sceneLabel, type Block, type Choice, type Project, type Scene } from "./model"
import { groupIndex, outlineTree, type GroupEntry } from "./outline"
import { Field, Icon, Menu, Popup, StatusIcon, WritingArea } from "./ui"
import {
  bounds,
  centerView,
  choiceWindow,
  detailZoom,
  directLayout,
  fitView,
  graphLayoutKey,
  graphSlice,
  headerHeight,
  layoutScenes,
  linkPath,
  miniCenter,
  miniProjection,
  miniSize,
  miniViewport,
  nodeWidth,
  rowHeight,
  zoomAt,
  type Box,
  type Point,
  type SceneNode,
  type Size,
  type View,
} from "./layout"
import { detailView, groupLayoutKey, readPlacements, writePlacements, type GroupNode } from "./groupMap"
import { RouteBar, sceneResults, useMapDetails, type MapFocus } from "./MapDetails"
import { fold as searchText } from "./navigation"
import { Windowed } from "./Windowed"
import "./graph.css"

interface Props {
  project: Project
  selected: string
  select: (sceneId: string) => void
  open: (sceneId: string, blockId?: string) => void
  change: (project: Project, key?: string) => void
  add: () => void
  connect: (source: string, target: string) => void
  edit: (source: string, choice: Choice) => void
  compact?: boolean
  scope?: string
  setScope?: (id: string) => void
}

type Gesture = {
  type: "move" | "pan" | "connect"
  id: number
  start: Point
  view: View
  node?: SceneNode
  moved: boolean
}

function dragPosition(g: Gesture, node: SceneNode, event: PointerEvent): Point {
  return {
    x: Math.round(node.x + (event.clientX - g.start.x) / g.view.zoom),
    y: Math.round(node.y + (event.clientY - g.start.y) / g.view.zoom),
  }
}

function within(area: Box, viewport: Box) {
  return (
    area.x + area.width >= viewport.x &&
    area.x <= viewport.x + viewport.width &&
    area.y + area.height >= viewport.y &&
    area.y <= viewport.y + viewport.height
  )
}

// The canvas clips the overscan used for panning. A keyboard user can still
// reach those cards, and native focus scrolling cannot move a transformed world.
function focusPan(canvas: HTMLElement, target: HTMLElement) {
  const card = target.closest(".graph-node")
  if (!card || !canvas.contains(card) || !target.matches(":focus-visible")) return
  const frame = canvas.getBoundingClientRect()
  const tile = card.getBoundingClientRect()
  const control = target.getBoundingClientRect()
  const gap = 6
  const row = tile.width + 2 * gap <= frame.width ? tile : control
  const x = Math.max(frame.left + gap - row.left, Math.min(0, frame.right - gap - row.right))
  let bottom = frame.bottom
  for (const overlay of canvas.parentElement!.querySelectorAll(".graph-mini, .graph-hint, .graph-warning")) {
    const box = overlay.getBoundingClientRect()
    if (
      control.right + x > box.left &&
      control.left + x < box.right &&
      box.top > frame.top + control.height + 2 * gap
    )
      bottom = Math.min(bottom, box.top)
  }
  const y = Math.max(frame.top + gap - control.top, Math.min(0, bottom - gap - control.bottom))
  if (x || y) return { x, y }
}

function choiceRows(tile: SceneNode, visible: Box, render: (choice: Choice) => ReactNode) {
  const { choices, before, after } = choiceWindow(tile, visible)
  return (
    <>
      {before > 0 && <span aria-hidden style={{ display: "block", height: before }} />}
      {choices.map(render)}
      {after > 0 && <span aria-hidden style={{ display: "block", height: after }} />}
    </>
  )
}

function edge(from: SceneNode, index: number, to: SceneNode, area: Box, viewport: Box) {
  const start = { x: from.x + from.width, y: from.y + from.ports[index] }
  const end = { x: to.x - 7, y: to.y + headerHeight / 2 }
  const across = end.x - start.x >= nodeWidth + 72 || to.x < from.x
  const top = (across ? area.y : Math.min(from.y, to.y)) - 32 - (index % 4) * 6
  const left = Math.min(start.x, end.x),
    right = Math.max(start.x, end.x)
  if (
    left - 24 > viewport.x + viewport.width ||
    right + 24 < viewport.x ||
    top > viewport.y + viewport.height ||
    Math.max(start.y, end.y) < viewport.y
  )
    return
  return linkPath(start, end, top)
}

// On very large projects one path per layer avoids mounting thousands of interactive
// controls before the user has zoomed in far enough to read a scene.
const Overview = memo(function Overview({
  nodes,
  byId,
  active,
}: {
  nodes: SceneNode[]
  byId: Map<string, SceneNode>
  active: SceneNode
}) {
  let boxes = "",
    lines = ""
  for (const n of nodes) {
    boxes += `M${n.x},${n.y}h${n.width}v${n.height}h-${n.width}Z`
    for (const [i, choice] of n.scene.choices.entries()) {
      const target = byId.get(choice.target)
      if (target) lines += `M${n.x + n.width},${n.y + n.ports[i]}L${target.x},${target.y + headerHeight / 2}`
    }
  }
  return (
    <>
      <path d={lines} className="graph-wire" vectorEffect="non-scaling-stroke" />
      <path
        d={boxes}
        fill="var(--surface-secondary)"
        stroke="var(--muted)"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x={active.x}
        y={active.y}
        width={active.width}
        height={active.height}
        fill="var(--route)"
        stroke="var(--route)"
        strokeWidth="3"
        vectorEffect="non-scaling-stroke"
      />
    </>
  )
})

function MiniMap({
  nodes,
  byId,
  active,
  area,
  view,
  size,
  move,
}: {
  nodes: SceneNode[]
  byId: Map<string, SceneNode>
  active: SceneNode
  area: Box
  view: View
  size: Size
  move: (view: View) => void
}) {
  const t = useT(),
    labels = useGraphLabels()
  const map = miniProjection(area)
  const pan = (event: PointerEvent<SVGSVGElement>) => {
    const r = event.currentTarget.getBoundingClientRect()
    const x = ((event.clientX - r.left) * miniSize.width) / r.width
    const y = ((event.clientY - r.top) * miniSize.height) / r.height
    move(miniCenter(area, { x, y }, size, view.zoom < 0.4 ? 1 : view.zoom))
  }
  return (
    <svg
      className="graph-mini"
      role="group"
      tabIndex={0}
      aria-label={t("map") + " · " + labels("pan")}
      viewBox={"0 0 " + miniSize.width + " " + miniSize.height}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
        pan(e)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) pan(e)
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return
        const step = e.shiftKey ? 0.8 : 0.25
        const x = e.key === "ArrowRight" ? -step : e.key === "ArrowLeft" ? step : 0
        const y = e.key === "ArrowDown" ? -step : e.key === "ArrowUp" ? step : 0
        if (x || y) move({ ...view, x: view.x + x * size.width, y: view.y + y * size.height })
        else if (e.key === "Home" || e.key === "Enter") move(centerView(active, size, 1))
        else return
        e.preventDefault()
      }}
    >
      <g transform={`translate(${map.x},${map.y}) scale(${map.zoom})`}>
        <Overview nodes={nodes} byId={byId} active={active} />
      </g>
      <rect className="graph-window" {...miniViewport(map, view, size)} rx="2" />
    </svg>
  )
}

export function NodeScript({
  characters,
  scene,
  write,
  open,
  toggle,
  toggleRef,
  cancel,
  height,
  focus,
}: Pick<Props, "open"> & {
  characters: { id: string; name: string }[]
  scene: Scene
  write?: (blocks: Block[], key?: string) => void
  toggle: (blockId?: string) => void
  toggleRef?: (button: HTMLButtonElement | null) => void
  cancel?: () => void
  height: number
  focus?: string
}) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  const pending = useRef<string | undefined>(undefined)
  const names = useMemo(() => new Map(characters.map((c) => [c.id, c.name])), [characters])
  const cast = [{ id: "+", label: t("none") }, ...characters.map((c) => ({ id: c.id, label: c.name }))]
  const editing = !!write
  const initialIndex = focus ? scene.blocks.findIndex((b) => b.id === focus) : -1
  const [cursor, jump] = useState(Math.max(0, initialIndex))
  useLayoutEffect(() => {
    if (!list.current) return
    const block = list.current.querySelector<HTMLElement>("[data-current-line]")
    const pager = list.current.querySelector<HTMLElement>(".play-pages")
    list.current.scrollTop = block ? block.offsetTop - (pager?.offsetHeight ?? 0) : 0
  }, [initialIndex, cursor])
  const patch = (block: Block, fields: Partial<Block>) => {
    write?.(
      scene.blocks.map((b) => (b.id === block.id ? { ...b, ...fields } : b)),
      fields.text !== undefined ? scene.id + block.id : undefined,
    )
  }
  const add = (kind: "action" | "dialogue") => {
    const prev = scene.blocks.findLast((b) => b.kind === "dialogue")?.speaker
    const speaker = characters.find((c) => c.id !== prev) ?? characters[0]
    const block = makeBlock(kind, "", kind === "dialogue" ? speaker?.id : "")
    pending.current = block.id
    jump(scene.blocks.length)
    write?.([...scene.blocks, block])
  }
  useLayoutEffect(() => {
    if (!pending.current || !list.current) return
    const editor = document.getElementById("graph-text-" + pending.current)
    pending.current = undefined
    if (editor) {
      editor.focus({ preventScroll: true })
      list.current.scrollTop = list.current.scrollHeight
    }
  }, [scene.blocks])
  return (
    <div className="graph-script" style={{ height }}>
      <div className="graph-script-tools">
        <Button
          ref={toggleRef}
          size="sm"
          variant="tertiary"
          onPress={() => {
            if (cancel) return cancel()
            const viewport = list.current
            const pager = viewport?.querySelector(".play-pages")
            const top = pager?.getBoundingClientRect().bottom ?? viewport?.getBoundingClientRect().top ?? 0
            const first = Array.from(viewport?.querySelectorAll<HTMLElement>("[data-line]") ?? [])
              .find((row) => row.getBoundingClientRect().bottom > top)
            toggle(first?.dataset.line)
          }}
        >
          {cancel ? <Spinner size="sm" aria-hidden /> : editing ? <BookOpen /> : <PencilLine />}
          {t(cancel ? "cancel" : editing ? "read" : "edit")}
        </Button>
        <span className="spacer" />
        {editing ? (
          (["action", "dialogue"] as const).map((kind) => (
            <Button
              size="sm"
              variant="ghost"
              key={kind}
              aria-label={t("add") + " · " + t(kind)}
              onPress={() => add(kind)}
            >
              <Plus />
              {t(kind)}
            </Button>
          ))
        ) : (
          <small>
            {scene.blocks.length} {t("lines")}
          </small>
        )}
      </div>
      <div className="graph-script-lines" ref={list} inert={!!cancel}>
        {!scene.blocks.length && <small>{t("emptyScene")}</small>}
        <Windowed
          items={scene.blocks}
          label={t("lines")}
          size={32}
          cursor={{ index: cursor, select: (first) => jump(scene.blocks.indexOf(first)) }}
        >
          {(block, i) => {
            const label = t(block.kind) + " " + (i + 1)
            const speaker = names.get(block.speaker) || t("speaker")
            return (
              <div key={block.id} className="graph-block" data-line={block.id} data-current-line={i === initialIndex || undefined}>
                <div className="graph-block-head">
                  <span>{number(i)}</span>
                  {editing && block.kind === "dialogue" ? (
                    <Menu
                      label={t("speaker") + " " + (i + 1)}
                      items={cast}
                      style="graph-speaker"
                      select={(id) => patch(block, { speaker: id === "+" ? "" : id })}
                    >
                      <span className="ellipsis">{speaker}</span>
                      <ChevronDown />
                    </Menu>
                  ) : (
                    <span className="ellipsis">{block.kind === "dialogue" ? speaker : t(block.kind)}</span>
                  )}
                  <span className="spacer" />
                  <Icon label={t("open") + " · " + label} run={() => open(scene.id, block.id)}>
                    <ArrowUpRight />
                  </Icon>
                </div>
                {editing ? (
                  <WritingArea
                    id={"graph-text-" + block.id}
                    label={label}
                    value={block.text}
                    change={(text) => patch(block, { text })}
                    placeholder={t("write")}
                  />
                ) : (
                  <p dir="auto">{block.text || t("emptyBlock")}</p>
                )}
              </div>
            )
          }}
        </Windowed>
      </div>
    </div>
  )
}

type Slice = ReturnType<typeof graphSlice>

// Keep even very large outlines and high fan-in scenes cheap to browse.
function MapPicker<T>({
  title,
  filter,
  rows,
  text,
  render,
  close,
}: {
  title: string
  filter?: string
  rows: T[]
  text: (row: T) => string
  render: (row: T) => ReactNode
  close: () => void
}) {
  const t = useT(),
    pageLabel = useGridLabels()
  const [query, search] = useState("")
  const [page, jump] = useState(0)
  const token = searchText(query).trim()
  const matches = token ? rows.filter((row) => searchText(text(row)).includes(token)) : rows
  const size = 20
  const start = Math.min(page, Math.max(0, Math.ceil(matches.length / size) - 1)) * size
  return (
    <Popup title={title} close={close} wide>
      <Field
        label={filter ?? t("filter")}
        focus
        value={query}
        change={(value) => {
          search(value)
          jump(0)
        }}
      />
      {matches.length > size && (
        <div className="graph-pages">
          <span role="status">
            {start + 1}–{Math.min(start + size, matches.length)} / {matches.length}
          </span>
          <Icon label={pageLabel("previous")} disabled={!start} run={() => jump(start / size - 1)}>
            <ChevronLeft />
          </Icon>
          <Icon
            label={pageLabel("next")}
            disabled={start + size >= matches.length}
            run={() => jump(start / size + 1)}
          >
            <ChevronRight />
          </Icon>
        </div>
      )}
      <div key={start} className="graph-list">
        {matches.slice(start, start + size).map(render)}
        {!matches.length && <p role="status">{t("noResults")}</p>}
      </div>
    </Popup>
  )
}

export function Graph(props: Props) {
  return <ScopedGraph key={props.project.id} {...props} />
}

function ScopedGraph(props: Props) {
  const { compact, project, selected, select, edit, add } = props
  const t = useT()
  const vars = useMemo(() => variableIndex(project.variables), [project.variables])
  const fallback = t("continue")
  const names = useMemo(() => choiceNames(project, () => fallback), [project.scenes, fallback])
  const rules = (choice: Choice) => choiceLabels(choice, vars, t, names)
  const [local, setLocal] = useState("")
  const [fold, setFold] = useState(false)
  const [picker, show] = useState<
    | { kind: "find" }
    | { kind: "groups" }
    | { kind: "links"; target?: string }
    | { kind: "connections"; source: string; id: string }
  >()
  const close = () => show(undefined)
  const scope = compact ? "" : (props.scope ?? local)
  const setScope = props.setScope ?? setLocal
  const groups = useMemo(() => (compact ? [] : groupIndex(outlineTree(project))), [compact, project])
  const byGroup = useMemo(() => new Map(groups.map((g) => [g.group.id, g])), [groups])
  const current = byGroup.get(scope)
  const slice = useMemo(() => graphSlice(project, current), [project, current])
  const key = graphLayoutKey(project.id, current?.group.id)
  const hasGroups = groups.some((g) => g.parent === scope)
  const detail = useMapDetails(project, scope, groups, slice, fold && hasGroups, selected, select)
  const { map } = detail
  const finding = picker?.kind === "find"
  const results = useMemo(
    () => (finding ? sceneResults(project, slice, groups) : []),
    [finding, project, slice, groups],
  )
  function locate(scene: Scene, choice?: Choice, target?: Scene) {
    close()
    const at = detail.locate(scene, choice && target ? { source: scene, choice, target } : undefined)
    if (at !== scope) setScope(at)
    setFold(true)
  }
  const foldedSlice = useMemo(
    () =>
      map
        ? { ...graphSlice({ scenes: map.scenes }), start: map.start ?? "", entry: map.entry ?? "" }
        : undefined,
    [map],
  )
  const mapKey = groupLayoutKey(project.id, scope)
  const previous = useRef({ scope, selected })
  useLayoutEffect(() => {
    const prior = previous.current
    previous.current = { scope, selected }
    if (!scope) return
    if (!current) setScope("")
    else if (!slice.contains(selected)) {
      // An external outline selection should always be reachable, even
      // after opening an empty folder that kept the previous selection.
      if (scope === prior.scope && selected !== prior.selected) setScope("")
      else if (slice.scenes.length) select(slice.scenes[0].id)
    }
  }, [scope, current, slice, selected, select, setScope])
  function enter(id: string) {
    detail.clear()
    close()
    setScope(id)
    const entry = byGroup.get(id)
    const index = slice.lookup.get(selected)?.index ?? -1
    if (entry?.count && (index < entry.start || index >= entry.start + entry.count))
      select(project.scenes[entry.start].id)
  }
  function drill(id: string) {
    const node = map?.nodes.get(id)
    if (!node) return
    if (node.item.type === "group") enter(node.item.id)
    else props.open(node.item.id)
  }
  function focusNode(id: string) {
    const node = map?.nodes.get(id)
    if (!node) return
    if (!node.count) drill(id)
    else if (map?.owner.get(selected) !== id) select(project.scenes[node.start].id)
  }
  function reveal(id: string) {
    detail.clear()
    setFold(false)
    close()
    setScope("")
    select(id)
  }
  const path: GroupEntry[] = []
  for (let item = current; item; item = byGroup.get(item.parent)) path.unshift(item)
  const incoming = slice.links.reduce((n, link) => n + Number(link.direction === "incoming"), 0)
  const outgoing = slice.links.length - incoming
  const sceneName = (s: Scene) => sceneLabel(s, slice.lookup.get(s.id)!.index) + " · " + s.title
  const inspect = (target?: string) => show({ kind: "links", target })
  const nav = groups.length > 0 && (
    <div className="graph-scope">
      <Button
        variant="tertiary"
        size="sm"
        className="graph-scope-choose"
        aria-label={t("mapScope")}
        onPress={() => show({ kind: "groups" })}
      >
        <FolderTree />
        <span>{t("mapScope")}</span>
        <ChevronDown />
      </Button>
      <Breadcrumbs aria-label={t("outline")} className="graph-crumbs">
        <Breadcrumbs.Item onPress={() => enter("")}>
          <span className="ellipsis" title={t("mapAll")}>
            {t("mapAll")}
          </span>
        </Breadcrumbs.Item>
        {path.length > 2 && (
          <Breadcrumbs.Item aria-label={t("mapScope")} onPress={() => show({ kind: "groups" })}>
            …
          </Breadcrumbs.Item>
        )}
        {path.slice(-2).map(({ group }) => (
          <Breadcrumbs.Item key={group.id} onPress={() => enter(group.id)}>
            <span className="ellipsis" title={group.title}>
              {group.title}
            </span>
          </Breadcrumbs.Item>
        ))}
      </Breadcrumbs>
      {hasGroups && (
        <Button
          size="sm"
          variant={map ? "secondary" : "ghost"}
          className="graph-fold"
          aria-pressed={!!map}
          aria-label={t("mapGroups")}
          onPress={() => {
            detail.clear()
            setFold(!fold)
          }}
        >
          <Layers3 />
          <span>{t("mapGroups")}</span>
        </Button>
      )}
      <span className="graph-tally">
        {t("scenes")} {slice.scenes.length}
        {current && " / " + project.scenes.length}
      </span>
      {!!slice.links.length && (
        <ExternalLinks incoming={incoming} outgoing={outgoing} open={() => inspect()} />
      )}
    </div>
  )
  return (
    <>
      {map && foldedSlice ? (
        <SceneGraph
          key={mapKey}
          {...props}
          rules={rules}
          layoutKey={mapKey}
          slice={foldedSlice}
          folded={map.nodes}
          detail={{
            shape: map.opened.size ? JSON.stringify([...map.opened.keys()].sort()) : undefined,
            warning: detail.warning,
            focus: detail.focus,
            owner: map.owner,
            toggle: (id) => {
              const entry = byGroup.get(id)
              if (entry) detail.toggle(entry)
            },
            tools: (
              <>
                <Icon label={t("gmFind")} run={() => show({ kind: "find" })}>
                  <Search />
                </Icon>
                {map.opened.size > 0 && (
                  <Icon label={t("collapseAll")} run={detail.collapse}>
                    <ChevronsDownUp />
                  </Icon>
                )}
              </>
            ),
            trace:
              detail.route && "link/scene/" + detail.route.source.id + "/scene/" + detail.route.target.id,
            trail: detail.route && (
              <RouteBar
                route={detail.route}
                selected={selected}
                describe={sceneName}
                edit={edit}
                move={detail.endpoint}
                close={detail.clear}
              />
            ),
          }}
          nav={nav}
          selected={map.owner.get(selected) ?? ""}
          select={focusNode}
          open={drill}
          edit={(source, c) => show({ kind: "connections", source, id: c.id })}
          reveal={reveal}
          inspect={inspect}
        />
      ) : slice.scenes.length ? (
        <SceneGraph
          key={key}
          {...props}
          rules={rules}
          layoutKey={key}
          slice={slice}
          nav={nav}
          reveal={reveal}
          inspect={inspect}
        />
      ) : (
        <section className="story-graph" aria-label={t("map")}>
          {nav}
          <div className="graph-empty">
            <FolderTree />
            <p>{t("mapEmpty")}</p>
            <Button size="sm" onPress={add}>
              <Plus />
              {t("newScene")}
            </Button>
            <Button size="sm" variant="ghost" onPress={() => enter("")}>
              {t("mapAll")}
            </Button>
          </div>
        </section>
      )}
      {finding && map && (
        <MapPicker
          title={t("gmFind")}
          filter={t("gmFilter")}
          close={close}
          rows={results}
          text={({ scene, title, path }) => [title, scene.id, scene.heading, path].join(" ")}
          render={({ scene, title, path }) => (
            <Button
              key={scene.id}
              size="sm"
              variant="ghost"
              className="graph-option"
              aria-pressed={selected === scene.id}
              onPress={() => locate(scene)}
            >
              <FileText />
              <span className="graph-option-text">
                <span>{title}</span>
                {path && <small>{path}</small>}
                {scene.heading && <small>{scene.heading}</small>}
              </span>
              {selected === scene.id && <Check />}
            </Button>
          )}
        />
      )}
      {picker?.kind === "groups" && (
        <MapPicker
          title={t("mapScope")}
          close={close}
          rows={[undefined, ...groups]}
          text={(entry) => (entry ? [t(entry.group.kind), ...entry.path].join(" ") : t("mapAll"))}
          render={(entry) => {
            const id = entry?.group.id ?? ""
            return (
              <Button
                key={id}
                size="sm"
                variant="ghost"
                aria-pressed={id === scope}
                className="graph-option"
                onPress={() => enter(id)}
              >
                <span className="graph-option-text">
                  <span>{entry?.group.title ?? t("mapAll")}</span>
                  {entry && <small>{[t(entry.group.kind), ...entry.path.slice(0, -1)].join(" / ")}</small>}
                </span>
                <small>{entry?.count ?? project.scenes.length}</small>
                {id === scope && <Check />}
              </Button>
            )
          }}
        />
      )}
      {picker?.kind === "connections" && map && (
        <MapPicker
          title={t("mapConnections")}
          close={close}
          rows={map.nodes.get(picker.source)?.links.get(picker.id) ?? []}
          text={({ source, target, choice }) =>
            [
              sceneName(source),
              sceneName(target),
              choice.label,
              rules(choice).condition,
              rules(choice).effect,
            ].join(" ")
          }
          render={({ source, target, choice }) => (
            <div key={choice.id} className="graph-link-option">
              <Button
                size="sm"
                variant="ghost"
                className="graph-option"
                onPress={() => {
                  close()
                  detail.clear()
                  setFold(false)
                  select(source.id)
                }}
              >
                <span className="graph-option-text">
                  <span>
                    {sceneName(source)} → {sceneName(target)}
                  </span>
                  <small>
                    {[
                      choice.label || t("continue"),
                      rules(choice).condition && t("condition") + " " + rules(choice).condition,
                      rules(choice).effect && t("effect") + " " + rules(choice).effect,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
              </Button>
              <Icon
                label={t("gmTrace") + " · " + (choice.label || t("continue"))}
                run={() => locate(source, choice, target)}
              >
                <Route />
              </Icon>
              <Icon
                label={t("open") + " · " + target.title}
                run={() => {
                  close()
                  detail.clear()
                  setFold(false)
                  select(target.id)
                }}
              >
                <ArrowUpRight />
              </Icon>
              <Icon
                label={t("editChoice") + " · " + (choice.label || t("continue"))}
                run={() => {
                  close()
                  edit(source.id, choice)
                }}
              >
                <PencilLine />
              </Icon>
            </div>
          )}
        />
      )}
      {picker?.kind === "links" && (
        <MapPicker
          title={t("mapExternal")}
          close={close}
          rows={picker.target ? (slice.incoming.get(picker.target) ?? []) : slice.links}
          text={({ direction, source, target, choice }) =>
            [
              t(direction),
              sceneName(source),
              sceneName(target),
              choice.label,
              rules(choice).condition,
              rules(choice).effect,
            ].join(" ")
          }
          render={({ direction, source, target, choice }) => {
            const entry = direction === "incoming"
            const destination = entry ? source : target
            return (
              <div key={choice.id} className="graph-link-option">
                <Button
                  size="sm"
                  variant="ghost"
                  className="graph-option"
                  onPress={() => reveal(destination.id)}
                >
                  {entry ? <ArrowDownLeft /> : <ArrowUpRight />}
                  <span className="graph-option-text">
                    <span>
                      {sceneName(source)} → {sceneName(target)}
                    </span>
                    <small>
                      {[
                        t(direction),
                        choice.label || t("continue"),
                        rules(choice).condition && t("condition") + " " + rules(choice).condition,
                        rules(choice).effect && t("effect") + " " + rules(choice).effect,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                </Button>
                <Icon
                  label={t("gmTrace") + " · " + (choice.label || t("continue"))}
                  run={() => locate(source, choice, target)}
                >
                  <Route />
                </Icon>
                <Icon
                  label={t("editChoice") + " · " + (choice.label || t("continue"))}
                  run={() => {
                    close()
                    edit(source.id, choice)
                  }}
                >
                  <PencilLine />
                </Icon>
              </div>
            )
          }}
        />
      )}
    </>
  )
}

export function ExternalLinks({
  incoming,
  outgoing,
  open,
}: {
  incoming: number
  outgoing: number
  open: () => void
}) {
  const t = useT()
  return (
    <Button size="sm" variant="ghost" className="graph-external" onPress={open}>
      <span className="graph-external-title">{t("mapExternal")}</span>
      <ArrowDownLeft />
      <span className="sr-only">{t("incoming")} </span>
      {incoming}
      <ArrowUpRight />
      <span className="sr-only">{t("outgoing")} </span>
      {outgoing}
    </Button>
  )
}

// Paged projections carry route counts and a single prompt, never synthetic
// arrays of choices for all routes between two groups.
export type GroupPreview = Omit<GroupNode, "links"> & {
  links: Map<string, { count: number; label: string }>
}
type TileGroup = GroupNode | GroupPreview

type MapSource =
  | { project?: never; change?: never; add?: never; page?: never; folded: ReadonlyMap<string, GroupPreview> }
  | (Pick<Props, "project" | "change" | "add"> & { page?: never })
  | {
      project?: never
      change?: never
      add?: never
      page: {
        rows: ReadonlyMap<string, { position: number; choices: number }>
        trace?: { id: string; peer: string }
        trail?: ReactNode
        write: (id: string) => void
        script: (height: number) => ReactNode
        writing?: boolean
        more: (id: string) => void
      }
    }

export function SceneGraph({
  project,
  page,
  rules,
  selected,
  select,
  open,
  change,
  add,
  connect,
  edit,
  compact,
  layoutKey: key,
  external,
  folded,
  detail,
  slice,
  nav,
  reveal,
  inspect,
}: Omit<Props, "project" | "change" | "add"> &
  MapSource & {
    layoutKey: string
    rules: (choice: Choice) => ReturnType<typeof choiceLabels>
    folded?: ReadonlyMap<string, TileGroup>
    external?: ReadonlyMap<string, number>
    detail?: {
      shape?: string
      focus?: MapFocus
      owner: Map<string, string>
      trace?: string
      warning: boolean
      toggle: (id: string) => void
      tools: ReactNode
      trail: ReactNode
    }
    slice: Slice
    nav: ReactNode
    reveal: (id: string) => void
    inspect: (id: string) => void
  }) {
  const t = useT(),
    labels = useGraphLabels()
  const shape = detail?.shape
  const trail = detail?.trail ?? page?.trail
  const hasRouteBar = !!trail
  const peer = page?.trace?.peer
  const placementKey = shape ? "plotema.graph.detail/" + key : key
  const [manual, place] = useState<{ shape?: string; points: Map<string, Point> }>()
  const [isolated, isolate] = useState(false)
  const direct = !!page || (isolated && !compact && slice.contains(selected))
  const centerId = direct ? selected : undefined
  const [offsets, adjust] = useState<{ center: string; points: Map<string, Point> }>()
  const restored = useRef<{ selected: string; shape?: string; view: View; size: Size } | undefined>(undefined)
  const positions = useMemo(() => {
    if (centerId) return offsets?.center === centerId ? offsets.points : new Map<string, Point>()
    if (manual && manual.shape === shape) return manual.points
    try {
      return readPlacements(localStorage.getItem(placementKey), shape)
    } catch {
      return new Map<string, Point>()
    }
  }, [placementKey, shape, manual, centerId, offsets])
  const [lost, warn] = useState(false)
  const storageError = lost || detail?.warning
  const lastFocus = useRef<MapFocus | undefined>(undefined)
  const focus = detail?.focus
  const [source, link] = useState<string>()
  const [wire, point] = useState<Point>()
  const [hover, highlight] = useState<string>()
  const [moving, drag] = useState<{ id: string; pos: Point }>()
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 })
  const [overviewOrigin, setOverviewOrigin] = useState<{
    view: View
    id: string
    size: Size
    shape?: string
    direct: boolean
  }>()
  const pendingFocus = useRef<string | undefined>(undefined)
  const [size, resize] = useState<Size>({ width: 0, height: 0 })
  const [panel, showPanel] = useState<{ id: string; editing: boolean }>()
  // An active writer owns its undo stack and desktop journal. Never virtualize
  // it away, even if a resize briefly leaves the canvas without a viewport.
  const writing = !!page?.writing
  const expanded = writing || (!compact && panel?.id === selected) ? selected : undefined
  const scriptHeight = expanded
    ? writing
      ? Math.min(460, Math.max(180, size.height - 100))
      : Math.min(290, Math.max(164, size.height - (size.width < 610 ? 300 : 200)))
    : 0
  const canvas = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const previous = useRef<{
    size: Size
    selected: string
    compact?: boolean
    expanded?: string
    writing: boolean
    direct: boolean
  } | null>(null)
  const marker = useId().replace(/[^a-zA-Z0-9_-]/g, "")
  const auto = useMemo(() => {
    const editor = expanded ? { id: expanded, height: scriptHeight } : undefined
    return centerId
      ? directLayout(slice.scenes, centerId, editor, page?.rows, size.width)
      : layoutScenes(slice.scenes, editor, slice.entry, external)
  }, [slice.scenes, slice.entry, expanded, scriptHeight, centerId, page?.rows, size.width, external])
  const nodes = useMemo(
    () =>
      auto.map((n) => {
        const pos = n.scene.id === moving?.id ? moving.pos : positions.get(n.scene.id)
        return pos ? { ...n, ...pos } : n
      }),
    [auto, positions, moving],
  )
  const byId = useMemo(() => new Map(nodes.map((n) => [n.scene.id, n])), [nodes])
  const area = useMemo(() => bounds(nodes), [nodes])
  const active = byId.get(selected) ?? nodes[0]
  const connecting = source && byId.get(source)
  const overview = !writing && view.zoom < 0.4 && !moving
  const summary = !writing && view.zoom < detailZoom
  const midpoint = { x: size.width / 2, y: size.height / 2 }
  const centerZoom = compact ? 0.9 : 1
  const zoom = (factor: number) => setView((v) => zoomAt(v, midpoint, factor))
  const fit = () => setView(fitView(area, size))
  const center = () => setView(centerView(active ?? area, size, centerZoom))

  useEffect(() => {
    if (panel && panel.id !== selected) showPanel(undefined)
  }, [panel, selected])

  useLayoutEffect(() => {
    const el = canvas.current!
    // The route bar changes the canvas height. Fit before paint so a card
    // cannot move between pointer down and up when the route closes.
    function measure() {
      const width = el.clientWidth,
        height = el.clientHeight
      resize((old) => (old.width === width && old.height === height ? old : { width, height }))
    }
    measure()
    // A dock resize can deliver an intermediate width while the adjacent
    // panel is mounting. Read the settled size outside the observer cycle.
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    })
    observer.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [hasRouteBar])

  useLayoutEffect(() => {
    if (!size.width || !size.height || !active) return
    const prior = previous.current
    previous.current = { size, selected, compact, expanded, writing, direct }
    if (pendingFocus.current) return
    if (focus && lastFocus.current !== focus && detail) {
      lastFocus.current = focus
      const first = byId.get(focus.tile ?? detail.owner.get(focus.first) ?? "") ?? active
      const second = focus.second ? byId.get(detail.owner.get(focus.second) ?? "") : undefined
      setView(detailView(area, size, first, second))
      canvas.current?.focus({ preventScroll: true })
    } else if (prior && prior.direct && !direct) {
      const priorView = restored.current
      if (
        priorView &&
        priorView.selected === selected &&
        priorView.shape === shape &&
        priorView.size === size
      )
        setView(priorView.view)
      else setView(detailView(area, size, active))
    } else if (
      direct &&
      (!prior?.direct || prior.selected !== selected || prior.size !== size) &&
      !expanded
    ) {
      setView(detailView(area, size, active, peer ? byId.get(peer) : undefined))
    } else if (!prior || prior.compact !== compact) {
      const all = fitView(area, size)
      if (!compact && all.zoom >= detailZoom) setView(all)
      else {
        const view = centerView(active, size, centerZoom)
        // Give the opening scene room for its outgoing paths.
        if (active.scene.id === slice.entry && size.width > 400) view.x = 40 - active.x * view.zoom
        setView(view)
      }
    } else if (
      prior.expanded !== expanded ||
      prior.writing !== writing ||
      (expanded && (prior.size !== size || prior.direct !== direct))
    ) {
      const zoom = Math.min(1, (size.width - 16) / active.width)
      const next = centerView(active, size, Math.max(detailZoom, zoom))
      if (active.scene.id === slice.entry) next.x = Math.min(next.x, 40 - active.x * next.zoom)
      if (expanded) {
        const bottom = size.height - (size.width < 610 ? 86 : 14)
        next.y = Math.max(
          14 - active.y * next.zoom,
          Math.min(next.y, bottom - (active.y + active.height) * next.zoom),
        )
      }
      setView(next)
    } else if (selected !== prior.selected || prior.size !== size) {
      setView((v) => {
        const x = v.x + (size.width - prior.size.width) / 2
        const y = v.y + (size.height - prior.size.height) / 2
        if (
          x + active.x * v.zoom < 0 ||
          x + (active.x + active.width) * v.zoom > size.width ||
          y + active.y * v.zoom < 0 ||
          y + (active.y + active.height) * v.zoom > size.height
        ) {
          return centerView(active, size, v.zoom)
        }
        return { ...v, x, y }
      })
    }
  }, [
    active,
    area,
    size,
    selected,
    compact,
    centerZoom,
    expanded,
    writing,
    slice.entry,
    focus,
    peer,
    byId,
    detail,
    direct,
    shape,
  ])

  useEffect(() => {
    const el = canvas.current!
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && event.target instanceof Element && event.target.closest(".graph-script")) return
      event.preventDefault()
      if (gesture.current || writing) return
      const rect = el.getBoundingClientRect()
      const delta = event.deltaY * (event.deltaMode ? 16 : 1)
      const factor = Math.exp(Math.max(-0.45, Math.min(0.45, -delta * (event.ctrlKey ? 0.008 : 0.002))))
      setView((v) => zoomAt(v, { x: event.clientX - rect.left, y: event.clientY - rect.top }, factor))
    }
    el.addEventListener("wheel", wheel, { passive: false })
    return () => el.removeEventListener("wheel", wheel)
  }, [writing])

  function remember(next: Map<string, Point>) {
    if (direct) {
      adjust({ center: selected, points: next })
      return
    }
    place({ shape, points: next })
    try {
      if (next.size) localStorage.setItem(placementKey, writePlacements(next, shape))
      else localStorage.removeItem(placementKey)
      warn(false)
    } catch {
      warn(true)
    }
  }
  function cancel() {
    gesture.current = null
    drag(undefined)
    point(undefined)
    link(undefined)
  }
  function choose(id: string) {
    if (connecting) {
      cancel()
      connect(connecting.scene.id, id)
    } else select(id)
  }
  function showDetail(tile: SceneNode) {
    const id = tile.scene.id
    if (!connecting) {
      pendingFocus.current = id
      setOverviewOrigin({ view, id, size, shape, direct })
      // Keep the heading reachable even when one scene has hundreds of choices.
      const height = Math.min(tile.height, Math.max(headerHeight, size.height - 80))
      setView(centerView({ ...tile, height }, size, centerZoom))
    }
    choose(id)
  }
  function returnToOverview() {
    if (!overviewOrigin) return
    const { id, view, size: from } = overviewOrigin
    pendingFocus.current = id
    setView({
      ...view,
      x: view.x + (size.width - from.width) / 2,
      y: view.y + (size.height - from.height) / 2,
    })
    setOverviewOrigin(undefined)
  }
  useLayoutEffect(() => {
    if (overviewOrigin && (summary || shape !== overviewOrigin.shape || direct !== overviewOrigin.direct))
      setOverviewOrigin(undefined)
    const id = pendingFocus.current
    if (!id || !canvas.current) return
    pendingFocus.current = undefined
    const grip = canvas.current.querySelector<HTMLButtonElement>(
      '[data-scene="' + CSS.escape(id) + '"] [data-grip]',
    )
    ;(grip ?? canvas.current).focus({ preventScroll: true })
  }, [summary, overviewOrigin, shape, direct])
  function togglePanel(id: string, editing: boolean) {
    cancel()
    if (page && editing && id !== expanded) return page.write(id)
    if (id === expanded) showPanel(undefined)
    else {
      select(id)
      showPanel({ id, editing })
    }
  }
  function startLink(id: string) {
    // The toolbar button is replaced by the prompt. Keep Escape and pan keys active.
    canvas.current?.focus({ preventScroll: true })
    point(undefined)
    link(source === id ? undefined : id)
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (writing || event.button > 1 || gesture.current) return
    const el = event.target as Element
    // HeroUI menus use a portal. Their React events still reach this capture handler.
    if (!event.currentTarget.contains(el)) return
    const id = el.closest<HTMLElement>("[data-scene]")?.dataset.scene
    const node = id ? byId.get(id) : undefined
    const type =
      event.button === 1
        ? "pan"
        : el.closest("[data-output]")
          ? "connect"
          : el.closest("[data-grip]") && !connecting
            ? "move"
            : "pan"
    if (event.button !== 1 && type === "pan" && el.closest("button, [data-scene], [data-edge]")) return
    if (type === "pan") {
      event.preventDefault()
      event.currentTarget.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    gesture.current = {
      type,
      node,
      view,
      id: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      moved: false,
    }
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || g.id !== event.pointerId) return
    const dx = event.clientX - g.start.x,
      dy = event.clientY - g.start.y
    if (!g.moved && Math.hypot(dx, dy) < 4) return
    if (!g.moved) {
      event.currentTarget.setPointerCapture(g.id)
      g.moved = true
    }
    if (g.type === "pan") setView({ ...g.view, x: g.view.x + dx, y: g.view.y + dy })
    if (g.type === "move" && g.node) drag({ id: g.node.scene.id, pos: dragPosition(g, g.node, event) })
    if (g.type === "connect" && g.node) {
      const rect = event.currentTarget.getBoundingClientRect()
      link(g.node.scene.id)
      point({
        x: (event.clientX - rect.left - view.x) / view.zoom,
        y: (event.clientY - rect.top - view.y) / view.zoom,
      })
    }
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || g.id !== event.pointerId) return
    gesture.current = null
    if (!g.moved) {
      if (overview) {
        const rect = event.currentTarget.getBoundingClientRect()
        const x = (event.clientX - rect.left - view.x) / view.zoom
        const y = (event.clientY - rect.top - view.y) / view.zoom
        let hit: SceneNode | undefined,
          distance = 6 / view.zoom
        for (const n of nodes) {
          const d = Math.hypot(
            Math.max(n.x - x, x - n.x - n.width, 0),
            Math.max(n.y - y, y - n.y - n.height, 0),
          )
          if (d < distance) {
            hit = n
            distance = d
          }
        }
        if (hit) {
          showDetail(hit)
          return
        }
      }
      if (g.type === "pan") cancel()
      return
    }
    if (g.type === "move" && g.node) {
      // A release can arrive before React commits the last pointermove preview.
      remember(new Map(positions).set(g.node.scene.id, dragPosition(g, g.node, event)))
      drag(undefined)
    } else if (g.type === "connect" && g.node) {
      const target = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-scene]")
      cancel()
      if (target?.dataset.scene && event.currentTarget.contains(target))
        connect(g.node.scene.id, target.dataset.scene)
    }
  }

  const visible = {
    x: (-view.x - 60) / view.zoom,
    y: (-view.y - 60) / view.zoom,
    width: (size.width + 120) / view.zoom,
    height: (size.height + 120) / view.zoom,
  }
  const level = Math.round(view.zoom * 100)
  const grid = 20 * view.zoom * 2 ** Math.max(0, Math.ceil(-Math.log2(view.zoom)))
  return (
    <section
      className={"story-graph" + (compact ? " compact" : "")}
      aria-label={t("map")}
      onKeyDown={(e) => {
        if (writing) return
        if (e.key === "Escape" && (gesture.current || connecting)) {
          e.stopPropagation()
          cancel()
        } else if (
          e.key === "Escape" &&
          (expanded || overviewOrigin) &&
          e.currentTarget.contains(e.target as Node) &&
          !e.nativeEvent.isComposing &&
          !document.querySelector('[role="menu"]')
        ) {
          e.stopPropagation()
          if (expanded) {
            showPanel(undefined)
            canvas.current?.focus({ preventScroll: true })
          } else returnToOverview()
        }
      }}
    >
      {writing ? <div inert style={{ display: "contents" }}>{nav}</div> : nav}
      <div className="graph-tools" inert={writing}>
        {overviewOrigin && (
          <Icon label={t("back") + " · " + t("map")} run={returnToOverview}>
            <ArrowLeft />
          </Icon>
        )}
        <Icon label={t("zoomOut")} disabled={view.zoom <= 0.1} run={() => zoom(0.8)}>
          <Minus />
        </Icon>
        <Button
          variant="ghost"
          size="sm"
          className="graph-scale"
          aria-label={(level || "<1") + "% · " + t("zoom") + " 100%"}
          onPress={() => zoom(1 / view.zoom)}
        >
          {level || "<1"}%
        </Button>
        <Icon label={t("zoomIn")} disabled={view.zoom >= 2} run={() => zoom(1.25)}>
          <Plus />
        </Icon>
        <Icon label={t("fit")} run={fit}>
          <Maximize2 />
        </Icon>
        <Icon label={labels("center")} run={center}>
          <Crosshair />
        </Icon>
        <Icon
          label={labels("arrange")}
          run={() => {
            cancel()
            remember(new Map())
            setView(fitView(bounds(auto), size))
          }}
        >
          <Network />
        </Icon>
        {detail?.tools}
        {!compact && project && !connecting && !!selected && (
          <Tooltip delay={400}>
            <Button
              className="graph-direct"
              variant={direct ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={direct}
              aria-label={t("gmDirect")}
              onPress={() => {
                cancel()
                if (!direct) restored.current = { selected, shape, size, view }
                adjust(undefined)
                isolate(!direct)
              }}
            >
              <Focus />
              <span>{t("gmDirect")}</span>
            </Button>
            <Tooltip.Content>{t("gmDirect")}</Tooltip.Content>
          </Tooltip>
        )}
        <span className="spacer" />
        {folded ? (
          <Button
            variant="tertiary"
            size="sm"
            className="graph-drill"
            aria-label={t("open") + " · " + active.scene.title}
            onPress={() => open(active.scene.id)}
          >
            <ArrowUpRight />
            <span className="ellipsis">
              {t("open")} · {active.scene.title}
            </span>
          </Button>
        ) : connecting ? (
          <>
            <span className="graph-target ellipsis" role="status">
              {labels("link")}
            </span>
            <Icon label={t("cancel")} run={cancel}>
              <X />
            </Icon>
          </>
        ) : (
          <>
            {!compact && (
              <Button
                variant="ghost"
                size="sm"
                className="graph-read"
                aria-pressed={!!expanded}
                aria-label={t("script") + " · " + active.scene.title}
                onPress={() => togglePanel(active.scene.id, false)}
              >
                <BookOpen />
                <span>{t("script")}</span>
              </Button>
            )}
            <Icon label={t("newLink")} run={() => startLink(active.scene.id)}>
              <Link2 />
            </Icon>
            {add && (
              <Button
                size="sm"
                variant="tertiary"
                className="graph-add"
                aria-label={t("newScene")}
                onPress={add}
              >
                <Plus />
                <span>{t("newScene")}</span>
              </Button>
            )}
          </>
        )}
      </div>
      {writing ? <div inert style={{ display: "contents" }}>{trail}</div> : trail}
      <div
        ref={canvas}
        className={"graph-canvas" + (connecting ? " linking" : "")}
        role="group"
        tabIndex={writing ? -1 : 0}
        aria-label={labels("pan")}
        style={{
          backgroundSize: grid + "px " + grid + "px",
          backgroundPosition: view.x + "px " + view.y + "px",
        }}
        onPointerDownCapture={start}
        onPointerMove={move}
        onPointerUpCapture={finish}
        onPointerCancel={cancel}
        onFocusCapture={(event) => {
          if (writing || gesture.current || event.target.closest(".graph-script-lines")) return
          const delta = focusPan(event.currentTarget, event.target)
          if (delta) setView((v) => ({ ...v, x: v.x + delta.x, y: v.y + delta.y }))
        }}
        onPointerLeave={() => {
          if (!gesture.current?.moved) gesture.current = null
        }}
        onKeyDown={(e) => {
          if (writing || e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return
          const step = e.shiftKey ? 200 : 60
          const dx = e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0
          const dy = e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0
          if (dx || dy) setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }))
          else if (e.key === "+" || e.key === "=") zoom(1.25)
          else if (e.key === "-") zoom(0.8)
          else if (e.key === "Home") center()
          else if (e.key === "0") fit()
          else return
          e.preventDefault()
        }}
      >
        <div
          className="graph-world"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
        >
          <svg className="graph-edges" width="1" height="1" aria-hidden>
            <defs>
              <marker
                id={marker}
                markerWidth="7"
                markerHeight="7"
                refX="6"
                refY="3"
                orient="auto"
                markerUnits="userSpaceOnUse"
              >
                <path d="M0 0 L6 3 L0 6Z" fill="var(--muted)" />
              </marker>
            </defs>
            {overview ? (
              <Overview nodes={nodes} byId={byId} active={active} />
            ) : (
              nodes.map((n) =>
                n.scene.choices.map((choice, index) => {
                  const to = byId.get(choice.target)
                  if (!to) return null
                  const d = edge(n, index, to, area, visible)
                  if (!d) return null
                  const traced = choice.id === (detail?.trace ?? page?.trace?.id)
                  const focused = hover === choice.id || selected === n.scene.id || selected === choice.target
                  return (
                    <g
                      key={choice.id}
                      data-edge=""
                      className={traced ? "related traced" : focused ? "related" : ""}
                    >
                      <path
                        d={d}
                        className="graph-wire"
                        markerEnd={"url(#" + marker + ")"}
                        strokeDasharray={
                          choice.condition || choice.logic?.tests.length || choice.once || choice.prior
                            ? "5 4"
                            : undefined
                        }
                      />
                      <path
                        d={d}
                        className="graph-hit"
                        onClick={() => !writing && edit(n.scene.id, choice)}
                        onPointerEnter={() => highlight(choice.id)}
                        onPointerLeave={() => highlight(undefined)}
                      >
                        <title>
                          {folded
                            ? t("mapConnections") + " · " + n.scene.title
                            : t("editChoice") + " · " + (choice.label || t("continue"))}{" "}
                          → {to.scene.title}
                        </title>
                      </path>
                    </g>
                  )
                }),
              )
            )}
            {connecting && wire && (
              <path
                className="graph-preview"
                d={`M${connecting.x + connecting.width},${connecting.y + headerHeight / 2} L${wire.x},${wire.y}`}
              />
            )}
          </svg>
          {!overview &&
            (writing || (size.width > 0 && size.height > 0)) &&
            nodes
              .filter((n) => (writing && n.scene.id === selected) || within(n, visible))
              .map(({ scene: s, index, x, y, width, height, hidden }) => (
                <div
                  key={s.id}
                  data-scene={s.id}
                  inert={writing && selected !== s.id}
                  className={
                    "graph-node" +
                    (selected === s.id ? " current" : "") +
                    (s.id === source ? " source" : "") +
                    (s.id === moving?.id ? " moving" : "")
                  }
                  style={{ left: x, top: y, width, height }}
                >
                  {!summary && !folded && !compact && s.id === slice.start && (
                    <span className="graph-start">
                      <Flag size={12} />
                      {t("start")}
                    </span>
                  )}
                  {summary ? (
                    <SummaryTile
                      tile={byId.get(s.id)!}
                      node={folded?.get(s.id)}
                      index={index + slice.offset}
                      visible={visible}
                      zoom={view.zoom}
                      scriptHeight={expanded === s.id ? scriptHeight : 0}
                      selected={s.id === selected}
                      linking={!!connecting}
                      activate={() => showDetail(byId.get(s.id)!)}
                    />
                  ) : folded ? (
                    <GroupTile
                      node={folded.get(s.id)!}
                      toggle={detail?.toggle}
                      start={s.id === slice.start}
                      trace={detail?.trace}
                      hidden={hidden}
                      tile={byId.get(s.id)!}
                      visible={visible}
                      selected={s.id === selected}
                      choose={() => choose(s.id)}
                      open={() => open(s.id)}
                      edge={(choice) => edit(s.id, choice)}
                      hover={hover}
                      highlight={highlight}
                    />
                  ) : (
                    <>
                      {slice.incoming.has(s.id) && (
                        <Button
                          size="sm"
                          variant="tertiary"
                          className="graph-incoming"
                          isDisabled={writing}
                          aria-label={
                            t("incoming") + " · " + s.title + " · " + slice.incoming.get(s.id)!.length
                          }
                          onPress={() => inspect(s.id)}
                        >
                          <ArrowDownLeft />
                          {slice.incoming.get(s.id)!.length}
                        </Button>
                      )}
                      <div className="graph-heading" style={{ height: headerHeight }} inert={writing}>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="graph-name"
                          data-grip=""
                          aria-label={sceneLabel(s, index + slice.offset) + " " + s.title}
                          aria-pressed={s.id === selected}
                          onPress={() => choose(s.id)}
                          onDoubleClick={() => open(s.id)}
                        >
                          <StatusIcon status={s.status} />
                          <span className="graph-index">{sceneLabel(s, index + slice.offset)} </span>
                          <span className="ellipsis" title={s.title}>
                            {s.title}
                          </span>
                        </Button>
                        {!compact && (
                          <Button
                            isIconOnly
                            variant="ghost"
                            size="sm"
                            aria-expanded={expanded === s.id}
                            aria-label={t(expanded === s.id ? "close" : "edit") + " · " + s.title}
                            onPress={() => (connecting ? choose(s.id) : togglePanel(s.id, true))}
                          >
                            {expanded === s.id ? <X /> : <PencilLine />}
                          </Button>
                        )}
                        <Button
                          isIconOnly
                          variant="ghost"
                          size="sm"
                          aria-label={t("open") + " · " + s.title}
                          onPress={() => open(s.id)}
                        >
                          <ArrowUpRight />
                        </Button>
                        <Button
                          isIconOnly
                          variant="ghost"
                          size="sm"
                          data-output=""
                          aria-label={t("newLink") + " · " + s.title}
                          aria-pressed={s.id === source}
                          onPress={() => startLink(s.id)}
                        >
                          <Plus />
                        </Button>
                      </div>
                      {page && expanded === s.id && page.script(scriptHeight)}
                      {project && panel && expanded === s.id && (
                        <NodeScript
                          characters={project.characters}
                          scene={slice.scenes[index]}
                          write={
                            panel.editing
                              ? (blocks, key) =>
                                  change(
                                    {
                                      ...project,
                                      scenes: project.scenes.map((item) =>
                                        item.id === s.id ? { ...item, blocks } : item,
                                      ),
                                    },
                                    key,
                                  )
                              : undefined
                          }
                          open={open}
                          height={scriptHeight}
                          toggle={() => showPanel({ ...panel, editing: !panel.editing })}
                        />
                      )}
                      {choiceRows(byId.get(s.id)!, visible, (c) => {
                        const { condition, effect } = rules(c)
                        const destination = slice.lookup.get(c.target)
                        const external = destination && !byId.has(c.target)
                        const target = destination?.scene.title ?? c.target
                        const title =
                          (c.label || t("continue")) +
                          " → " +
                          target +
                          (condition ? " · " + t("condition") + " " + condition : "") +
                          (effect ? " · " + t("effect") + " " + effect : "")
                        const choice = (
                          <Button
                            key={c.id}
                            variant="ghost"
                            aria-current={page?.trace?.id === c.id ? "true" : undefined}
                            isDisabled={writing}
                            className={"graph-choice" + (hover === c.id ? " highlighted" : "")}
                            style={{ height: rowHeight(c) }}
                            aria-label={t("editChoice") + " · " + title}
                            onPress={() => (connecting ? choose(s.id) : edit(s.id, c))}
                            onHoverStart={() => highlight(c.id)}
                            onHoverEnd={() => highlight(undefined)}
                          >
                            <span className="ellipsis" title={title}>
                              {c.label || t("continue")}
                            </span>
                            {(condition || effect) && (
                              <span className="graph-rules ellipsis" title={title}>
                                {condition && (
                                  <span>
                                    {t("condition")} {condition}
                                  </span>
                                )}
                                {condition && effect && " · "}
                                {effect && (
                                  <span>
                                    {t("effect")} {effect}
                                  </span>
                                )}
                              </span>
                            )}
                          </Button>
                        )
                        return external ? (
                          <div key={c.id} className="graph-cross-choice">
                            {choice}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="graph-destination"
                              aria-label={t("outgoing") + " · " + target}
                              onPress={() => reveal(c.target)}
                            >
                              <span title={target}>{sceneLabel(destination.scene, destination.index)}</span>
                              <ArrowUpRight />
                            </Button>
                          </div>
                        ) : (
                          choice
                        )
                      })}
                      {!hidden && !s.choices.length && (
                        <span className="graph-end">
                          <Flag size={12} />
                          {t("ending")}
                        </span>
                      )}
                    </>
                  )}
                  {!summary && !!hidden && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="graph-more"
                      isDisabled={writing}
                      aria-label={t("gmMore") + " " + hidden + " · " + s.title}
                      onPress={() => {
                        if (external) inspect(s.id)
                        else if (page && !connecting) page.more(s.id)
                        else choose(s.id)
                      }}
                    >
                      <Focus />
                      <span className="ellipsis">{t("gmMore")} </span>
                      <small>{hidden}</small>
                    </Button>
                  )}
                </div>
              ))}
        </div>
        {storageError && (
          <span className="graph-warning" role="alert">
            {labels("local")}
          </span>
        )}
        {!compact && !storageError && !writing && <span className="graph-hint">{labels("pan")}</span>}
      </div>
      {!compact && !writing && size.width > 0 && size.height > 0 && (
        <MiniMap {...{ nodes, byId, active, area, size, view }} move={setView} />
      )}
    </section>
  )
}

function SummaryTile({
  tile,
  node,
  index,
  visible,
  zoom,
  scriptHeight,
  selected,
  linking,
  activate,
}: {
  tile: SceneNode
  node?: TileGroup
  index: number
  visible: Box
  zoom: number
  scriptHeight: number
  selected: boolean
  linking: boolean
  activate: () => void
}) {
  const t = useT()
  const { scene, hidden } = tile
  const group = node?.item.type === "group"
  const action = t(linking ? "newLink" : "zoomIn")
  return (
    <Button
      variant="ghost"
      className="graph-summary"
      data-grip=""
      aria-pressed={selected}
      style={{ fontSize: Math.min(26, 12.5 / zoom) }}
      onPress={activate}
    >
      <span className="graph-heading" style={{ height: headerHeight }}>
        {group ? <Folder /> : <span className="graph-index">{sceneLabel(scene, node?.start ?? index)}</span>}
        <span className="ellipsis" title={scene.title + " · " + action}>
          {scene.title}
        </span>
      </span>
      {scriptHeight > 0 && (
        <span className="graph-summary-script" style={{ height: scriptHeight }}>
          {scene.synopsis || scene.heading || t("script")}
        </span>
      )}
      {choiceRows(tile, visible, (choice) => (
        <span key={choice.id} className="graph-summary-port" style={{ height: rowHeight(choice) }}>
          <span className="ellipsis">{choice.label || t("continue")}</span>
        </span>
      ))}
      {!!hidden && (
        <span className="graph-end">
          {t("gmMore")} · {hidden}
        </span>
      )}
      {!hidden && !scene.choices.length && (
        <span className="graph-end">{node ? t("mapConnections") + " · 0" : t("ending")}</span>
      )}
      <span className="sr-only">{action}</span>
    </Button>
  )
}

function GroupTile({
  node,
  hidden,
  start,
  toggle,
  trace,
  tile,
  visible,
  selected,
  choose,
  open,
  edge,
  hover,
  highlight,
}: {
  node: TileGroup
  hidden?: number
  toggle?: (id: string) => void
  start: boolean
  trace?: string
  tile: SceneNode
  visible: Box
  selected: boolean
  choose: () => void
  open: () => void
  edge: (choice: Choice) => void
  hover?: string
  highlight: (id?: string) => void
}) {
  const t = useT()
  const { scene } = tile
  const group = node.item.type === "group" ? node.item : undefined
  const subtitle = group
    ? [t(group.kind), t("scenes") + " " + node.count].join(" · ")
    : t("scene") + " " + sceneLabel(scene, node.start)
  return (
    <>
      {(start || node.parent) && (
        <div className="graph-family">
          {start && (
            <span className="graph-start">
              <Flag size={12} />
              {t("start")}
            </span>
          )}
          {node.parent && toggle && (
            <Button
              variant="tertiary"
              size="sm"
              className="graph-parent"
              aria-label={t("gmCollapse") + " · " + node.parent.group.title}
              onPress={() => toggle(node.parent!.group.id)}
            >
              <ChevronsDownUp />
              <span className="ellipsis" title={node.parent.path.join(" / ")}>
                {node.parent.group.title}
              </span>
            </Button>
          )}
        </div>
      )}
      <div className="graph-heading graph-group-heading" style={{ height: headerHeight }}>
        <Button
          variant="ghost"
          size="sm"
          className="graph-name"
          data-grip=""
          aria-label={scene.title + " " + subtitle}
          aria-pressed={selected}
          onPress={choose}
          onDoubleClick={open}
        >
          {group ? <Folder /> : <FileText />}
          <span className="graph-group-name">
            <span className="ellipsis" title={scene.title}>
              {scene.title}
            </span>
            <small> {subtitle}</small>
          </span>
        </Button>
        {group && toggle && !!group.children.length && (
          <Icon
            className="graph-expand"
            label={t("gmExpand") + " · " + scene.title}
            run={() => toggle(group.id)}
          >
            <ChevronsUpDown />
          </Icon>
        )}
        <Button
          isIconOnly
          variant="ghost"
          size="sm"
          aria-label={t("open") + " · " + scene.title}
          onPress={open}
        >
          <ArrowUpRight />
        </Button>
      </div>
      {choiceRows(tile, visible, (c) => {
        const routes = node.links.get(c.id)!
        const count = Array.isArray(routes) ? routes.length : routes.count
        const prompt =
          count === 1 && !group ? (Array.isArray(routes) ? routes[0].choice.label : routes.label) : ""
        return (
          <Button
            key={c.id}
            variant="ghost"
            className={
              "graph-choice graph-aggregate" +
              (hover === c.id ? " highlighted" : "") +
              (trace === c.id ? " traced" : "")
            }
            style={{ height: rowHeight(c) }}
            aria-label={
              t("mapConnections") + " · " + scene.title + " → " + c.label + " · " +
              (prompt ? prompt + " " : "") + count
            }
            onPress={() => edge(c)}
            onHoverStart={() => highlight(c.id)}
            onHoverEnd={() => highlight()}
          >
            <ArrowRight />
            <span className="ellipsis" title={prompt ? prompt + " → " + c.label : c.label}>
              {prompt || c.label}
            </span>
            <small> {count}</small>
          </Button>
        )
      })}
      {!hidden && !scene.choices.length && <span className="graph-end">{t("mapConnections")} · 0</span>}
    </>
  )
}
