import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  type PointerEvent,
  type CSSProperties,
  type KeyboardEvent,
} from "react"
import { Button, Tooltip } from "@heroui/react"
import {
  Focus,
  Grid2X2,
  LocateFixed,
  Minus,
  Plus,
  MapPin,
  UserRound,
  BookOpen,
  Clapperboard,
  MapPinned,
  Route,
  Pentagon,
  Maximize,
  Minimize,
  Layers,
  Check,
} from "lucide-react"
import { type MapPoint, type MapMark, type Asset, type Scene, sceneLabel } from "./model"
import { AssetMedia } from "./Assets"
import { Icon, Menu } from "./ui"
import { useT, type Key } from "./i18n"
import {
  anchor,
  frame,
  home,
  markTypes,
  plane,
  pointIn,
  snapped,
  positionVertex,
  magnify,
  bound,
  ink,
  type Shape,
  type Camera,
  type connections,
} from "./atlasModel"

export type Plot = {
  kind: Shape | "pin"
  points: MapPoint[]
  at: number
  all?: boolean
  mark?: MapMark
  scene?: Scene
}
export type Center = { point: MapPoint }
type Props = {
  plan?: Asset
  sample: boolean
  scenes: Scene[]
  numbers: Map<string, number>
  marks: MapMark[]
  edges: ReturnType<typeof connections>
  active?: Scene
  chosen?: MapMark
  select: (s: Scene) => void
  selectMark: (m: MapMark) => void
  draft?: Plot
  add: (point: MapPoint) => void
  adjust: (next: Plot) => void
  center?: Center
  expanded: boolean
  expand: () => void
}
type Gesture = {
  origin: MapPoint
  view: Camera
  pointer: number
  drag: boolean
  handle?: number
  start?: Plot
  inside: boolean
  shape?: string
}
const layers = {
  pins: "scenes",
  choices: "atTrails",
  spot: "atSpot",
  zone: "atZone",
  path: "atPath",
  labels: "atLabels",
} as const satisfies Record<string, Key>
type Layer = keyof typeof layers
const targetIcons = { character: UserRound, entry: BookOpen, location: MapPinned, scene: Clapperboard }
const shapeIcons = { spot: MapPin, zone: Pentagon, path: Route }
const location = (p: MapPoint) => ({ left: p.x * 100 + "%", top: p.y * 100 + "%" })
const svgPoints = (p: MapPoint[]) => p.map((a) => [a.x * 1000, a.y * 1000].join(",")).join(" ")
function Diagram({
  id,
  kind,
  points,
  color,
  active,
}: {
  id?: string
  kind: Shape
  points: MapPoint[]
  color: string
  active?: boolean
}) {
  if (points.length < 2 || kind === "spot") return null
  const common = {
    "data-shape": id,
    className: "at-shape" + (active ? " is-active" : ""),
    points: svgPoints(points),
    stroke: color,
    vectorEffect: "non-scaling-stroke",
  }
  return kind === "zone" ? (
    <polygon {...common} fill={color} />
  ) : (
    <polyline {...common} fill="none" markerEnd="url(#atlas-route)" />
  )
}
export function AtlasCanvas({
  plan,
  sample,
  scenes,
  numbers,
  marks,
  edges,
  active,
  chosen,
  select,
  selectMark,
  draft,
  add,
  adjust,
  center,
  expanded,
  expand,
}: Props) {
  const t = useT(),
    ref = useRef<HTMLDivElement>(null)
  const [size, measure] = useState({ width: 800, height: 500 }),
    [ratio, aspect] = useState(16 / 9)
  const [snap, magnet] = useState(false)
  const [camera, move] = useState(home),
    gesture = useRef<Gesture | undefined>(undefined)
  const [hidden, hide] = useState<Partial<Record<Layer, boolean>>>({})
  useEffect(() => {
    const layer = chosen?.kind ?? "pins"
    hide((prev) => (prev[layer] ? { ...prev, [layer]: false } : prev))
  }, [chosen?.id, active?.id, center])
  const [cursor, hover] = useState<MapPoint>()
  const [dragging, drag] = useState(false)
  const fit = plane(size, ratio),
    view = bound(size, fit, camera),
    box = frame(size, fit, view)
  const last = useRef<{ center: Center; camera: Camera } | undefined>(undefined)
  useEffect(() => hover(undefined), [draft?.kind])
  useLayoutEffect(() => {
    const el = ref.current!
    const resize = () => measure({ width: el.clientWidth, height: el.clientHeight })
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    // Switching tools can add or remove a full toolbar before the next observer delivery.
    const el = ref.current!
    if (el.clientWidth !== size.width || el.clientHeight !== size.height)
      measure({ width: el.clientWidth, height: el.clientHeight })
  }, [draft?.kind, draft?.points.length, expanded, chosen?.id])
  useLayoutEffect(() => {
    // Follow a search result while the stage and its image acquire their final dimensions.
    // Once the author moves the camera, resizing should preserve that manual framing.
    if (!center || (center === last.current?.center && camera !== last.current.camera)) return
    const zoom = Math.max(camera.zoom, 1.8)
    const p = center.point
    const next = bound(size, fit, {
      zoom,
      x: (0.5 - p.x) * fit.width * zoom,
      y: (0.5 - p.y) * fit.height * zoom,
    })
    last.current = { center, camera: next }
    move(next)
  }, [center, size.width, size.height, fit.width, fit.height])
  useEffect(() => {
    const el = ref.current!
    function wheel(e: WheelEvent) {
      if (!(
        el.clientWidth >= 580 ||
        e.ctrlKey ||
        e.metaKey ||
        el === document.activeElement ||
        expanded ||
        e.altKey ||
        el.contains(document.activeElement)
      ))
        return
      if ((e.target as Element).closest(".at-camera")) return
      e.preventDefault()
      if (gesture.current) return
      const rect = el.getBoundingClientRect()
      const pivot = { x: e.clientX - rect.left - rect.width / 2, y: e.clientY - rect.top - rect.height / 2 }
      const exponent = -e.deltaY * (e.deltaMode ? 16 : 1) * (e.ctrlKey ? 0.009 : 0.002)
      move((old) =>
        magnify(size, fit, bound(size, fit, old), Math.exp(Math.max(-0.55, Math.min(0.55, exponent))), pivot),
      )
    }
    el.addEventListener("wheel", wheel, { passive: false })
    return () => el.removeEventListener("wheel", wheel)
  }, [size, fit.width, fit.height, expanded])
  function zoom(factor: number) {
    move(magnify(size, fit, view, factor))
  }
  function point(e: PointerEvent<HTMLDivElement>) {
    const area = e.currentTarget.getBoundingClientRect()
    const p = pointIn(box, e.clientX - area.left, e.clientY - area.top)
    return snap ? snapped(p) : p
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    const el = e.target as Element
    if (
      gesture.current ||
      !e.isPrimary ||
      e.button > 1 ||
      !e.currentTarget.contains(el) ||
      el.closest(".at-camera")
    )
      return
    const handle = el.closest<HTMLElement>("[data-vertex]")?.dataset.vertex
    if (el.closest("button") && handle === undefined && e.button === 0) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current = {
      pointer: e.pointerId,
      origin: { x: e.clientX, y: e.clientY },
      view,
      drag: false,
      handle: handle !== undefined && e.button === 0 ? Number(handle) : undefined,
      start: draft,
      shape: e.button === 0 ? el.closest<SVGElement>("[data-shape]")?.dataset.shape : undefined,
      inside: e.button === 0 && !!el.closest(".location-plane"),
    }
  }
  function update(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g) {
      if (draft && (draft.kind === "path" || draft.kind === "zone") && !draft.mark)
        hover((e.target as Element).closest(".location-plane") ? point(e) : undefined)
      return
    }
    if (e.pointerId !== g.pointer) return
    const x = e.clientX - g.origin.x,
      y = e.clientY - g.origin.y
    if (!g.drag && Math.hypot(x, y) < 4) return
    g.drag = true
    if (g.handle !== undefined && g.start && draft) {
      const p = point(e)
      adjust({ ...g.start, at: g.handle, points: positionVertex(g.start.points, g.handle, p, g.start.all) })
    } else {
      drag(true)
      move(bound(size, fit, { ...g.view, x: g.view.x + x, y: g.view.y + y }))
    }
  }
  function end(e: PointerEvent<HTMLDivElement>, cancel = false) {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    gesture.current = undefined
    drag(false)
    if (cancel) {
      if (g.handle !== undefined && g.start && draft) adjust(g.start)
      else move(g.view)
      return
    }
    if (g.drag) return
    if (!draft) {
      const mark = g.shape && marks.find((m) => m.id === g.shape)
      if (mark) selectMark(mark)
      return
    }
    if (g.handle !== undefined) adjust({ ...draft, at: g.handle })
    else if (g.inside) add(point(e))
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return
    const dx = e.key === "ArrowLeft" ? 1 : e.key === "ArrowRight" ? -1 : 0,
      dy = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0
    if (dx || dy) move(bound(size, fit, { ...view, x: view.x + dx * 64, y: view.y + dy * 64 }))
    else if (["+", "="].includes(e.key)) zoom(1.3)
    else if (e.key === "-") zoom(1 / 1.3)
    else if (e.key === "0") move(home)
    else if (e.key === "Enter" && draft) {
      const p = pointIn(box, size.width / 2, size.height / 2)
      add(snap ? snapped(p) : p)
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  const visible = (p: MapPoint) =>
    box.left + box.width * p.x >= -65 &&
    box.left + box.width * p.x <= size.width + 65 &&
    box.top + box.height * p.y >= -42 &&
    box.top + box.height * p.y <= size.height + 42
  const { pins, shapes, trails, dense } = useMemo(() => {
    const onPlane = scenes.filter((s) => s.pin && !hidden.pins && visible(s.pin))
    const pins = onPlane.slice(0, 200)
    if (active?.pin && onPlane.includes(active) && !pins.includes(active)) pins.push(active)
    const matching = marks.filter(
      (m) =>
        draft?.mark?.id !== m.id &&
        !hidden[m.kind] &&
        (m.points.some(visible) || visible(anchor(m)) || m.kind !== "spot"),
    )
    const shapes = matching.slice(0, 200)
    if (chosen && matching.includes(chosen) && !shapes.includes(chosen)) shapes.push(chosen)
    const runs = hidden.choices ? [] : edges.filter((x) => !x.outside && x.source.pin && x.target.pin)
    const trails =
      runs.length > 500
        ? runs.filter((x) => active && (x.source === active || x.target === active)).slice(0, 500)
        : runs
    return { pins, shapes, trails, dense: onPlane.length > 200 || matching.length > 200 || runs.length > 500 }
  }, [
    scenes,
    marks,
    active,
    hidden,
    edges,
    chosen,
    draft?.mark?.id,
    box.left,
    box.top,
    box.width,
    box.height,
    size,
  ])
  const previewColor = draft?.mark?.color ?? (draft && draft.kind !== "pin" ? ink[draft.kind] : "#ffcd8b")
  return (
    <div
      ref={ref}
      className="location-stage"
      tabIndex={0}
      role="group"
      aria-label={t("floorplan")}
      data-pan={dragging}
      onKeyDown={keys}
      onPointerDown={begin}
      onPointerMove={update}
      onPointerUp={(e) => end(e)}
      onPointerCancel={(e) => end(e, true)}
      onLostPointerCapture={(e) => end(e, true)}
      onPointerLeave={() => hover(undefined)}
      onLoadCapture={(e) => {
        const img = e.target
        if (img instanceof HTMLImageElement && img.naturalHeight) aspect(img.naturalWidth / img.naturalHeight)
      }}
    >
      <div className={"location-plane" + (draft ? " placing" : "")} style={box}>
        {plan ? (
          <AssetMedia asset={plan} className="floor-plan" />
        ) : sample ? (
          <img src="/north-point.svg" draggable={false} alt={t("floorplan")} />
        ) : (
          <div className="location-grid" aria-label={t("floorplan")} />
        )}
        {snap && (plan || sample) && <div className="location-grid at-snap" aria-hidden />}
        <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="map-trails" aria-hidden>
          <defs>
            <marker
              id="atlas-route"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="4"
              markerHeight="4"
              orient="auto-start-reverse"
            >
              <path fill="context-stroke" d="M0 0L8 4L0 8L2 4Z" />
            </marker>
          </defs>
          {shapes.map((m) => (
            <Diagram key={m.id} {...m} active={chosen === m} />
          ))}
          {trails.map(({ source: s, target: d, choice: c, conditional }) => (
            <line
              key={c.id}
              x1={s.pin!.x * 1000}
              y1={s.pin!.y * 1000}
              x2={d.pin!.x * 1000}
              y2={d.pin!.y * 1000}
              className={s === active || d === active ? "active" : ""}
              strokeDasharray={conditional ? "4 5" : undefined}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {draft && draft.kind !== "pin" && (
            <Diagram kind={draft.kind} points={draft.points} color={previewColor} active />
          )}
          {draft &&
            draft.points.length > 0 &&
            draft.kind !== "spot" &&
            draft.kind !== "pin" &&
            !draft.mark &&
            cursor &&
            !gesture.current && (
              <polyline
                points={svgPoints([
                  draft.points[draft.points.length - 1],
                  cursor,
                  ...(draft.kind === "zone" ? [draft.points[0]] : []),
                ])}
                fill="none"
                stroke={previewColor}
                strokeWidth={2}
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />
            )}
        </svg>
        {shapes.map((m) => {
          const Mark = m.link ? targetIcons[m.link.kind] : shapeIcons[m.kind]
          return (
            <Button
              key={m.id}
              size="sm"
              isDisabled={!!draft}
              className="at-mark"
              excludeFromTabOrder={chosen !== m}
              aria-pressed={m === chosen}
              aria-label={t(markTypes[m.kind]) + " · " + m.label}
              style={{ ...location(anchor(m)), "--hue": m.color } as CSSProperties}
              onPress={() => selectMark(m)}
            >
              <Mark />
              <span hidden={hidden.labels} dir="auto">
                {m.label}
              </span>
            </Button>
          )
        })}
        {pins.map((s) => (
          <Button
            key={s.id}
            isDisabled={!!draft}
            aria-label={sceneLabel(s, numbers.get(s.id)!) + " · " + s.title}
            className="location-pin"
            excludeFromTabOrder={s !== active || !!chosen}
            size="sm"
            style={location(s.pin!)}
            aria-pressed={s === active && !chosen}
            onPress={() => select(s)}
          >
            {sceneLabel(s, numbers.get(s.id)!)}{" "}
            {!hidden.labels && (
              <span dir="auto" className="location-caption">
                {s.title}
              </span>
            )}
          </Button>
        ))}
        {draft?.points.map((p, i) => (
          <div
            key={i}
            style={location(p)}
            data-vertex={i}
            data-active={draft.at === i}
            aria-hidden
            className="at-handle"
          >
            {i + 1}
          </div>
        ))}
      </div>
      <div className="at-camera">
        <Menu
          style="tool"
          label={t("atViews")}
          items={(Object.keys(layers) as Layer[]).map((k) => ({
            id: k,
            label: t(hidden[k] ? "atShow" : "atHide") + " · " + t(layers[k]),
            icon: hidden[k] ? <span /> : <Check />,
          }))}
          select={(k) => hide({ ...hidden, [k]: !hidden[k as Layer] })}
        >
          <Layers />
        </Menu>
        <Tooltip delay={400}>
          <Button
            size="sm"
            isIconOnly
            variant="ghost"
            className="tool"
            aria-label={t("atSnap")}
            aria-pressed={snap}
            onPress={() => magnet(!snap)}
          >
            <Grid2X2 />
          </Button>
          <Tooltip.Content>{t("atSnap")}</Tooltip.Content>
        </Tooltip>
        <Icon label={t("zoomOut")} disabled={view.zoom <= 1} run={() => zoom(0.75)}>
          <Minus />
        </Icon>
        <span>{Math.round(view.zoom * 100)}%</span>
        <Icon label={t("zoomIn")} disabled={view.zoom >= 16} run={() => zoom(4 / 3)}>
          <Plus />
        </Icon>
        <Icon label={t("fit")} run={() => move(home)}>
          <Focus />
        </Icon>
        <Icon
          label={t("atLook")}
          disabled={!chosen && !active?.pin}
          run={() => {
            const p = chosen ? anchor(chosen) : active?.pin
            if (p)
              move(
                bound(size, fit, {
                  zoom: Math.max(view.zoom, 2),
                  x: (0.5 - p.x) * fit.width * Math.max(view.zoom, 2),
                  y: (0.5 - p.y) * fit.height * Math.max(view.zoom, 2),
                }),
              )
          }}
        >
          <LocateFixed />
        </Icon>
        <Icon label={t(expanded ? "atCollapse" : "atWindow")} run={expand}>
          {expanded ? <Minimize /> : <Maximize />}
        </Icon>
      </div>
      {dense && <small className="at-dense">{t("atDense")}</small>}
    </div>
  )
}
