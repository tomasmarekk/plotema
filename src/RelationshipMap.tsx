import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react"
import { Button, Tooltip } from "@heroui/react"
import {
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clapperboard,
  Crosshair,
  Maximize,
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react"
import { Portrait } from "./CastPortrait"
import { useT } from "./i18n"
import type { Asset, Character, Relationship } from "./model"
import { toneColors, toneKeys } from "./relationshipModel"
import {
  arrange,
  captions,
  centerOn,
  endpoint,
  fitMap,
  moveNode,
  pageSize,
  zoomMap,
  type Box,
  type Camera,
  type Point,
  type Size,
} from "./relationLayout"
import { Icon } from "./ui"
import "./relationshipMap.css"

export type MapPeer = {
  character: Character
  shared: number
  links: Relationship[]
}
type Props = {
  focus: Character
  assets: Map<string, Asset>
  peers: MapPeer[]
  selected?: string
  select: (peerId: string) => void
}

const theme = Object.fromEntries(Object.entries(toneColors).map(([name, value]) => ["--rm-" + name, value]))

function connection(peer: MapPeer) {
  const { character, links } = peer
  return {
    ...peer,
    tone: links[0]?.tone,
    outward: links.some((link) => link.to === character.id),
    inward: links.some((link) => link.from === character.id),
  }
}

function position(node: Box, character?: Character): CSSProperties {
  return {
    left: node.x - node.width / 2,
    top: node.y - node.height / 2,
    width: node.width,
    height: node.height,
    "--rm-actor": character?.color,
  } as CSSProperties
}

function arrow(at: Point, from: Point) {
  const angle = (Math.atan2(at.y - from.y, at.x - from.x) * 180) / Math.PI
  return (
    <path
      transform={"translate(" + at.x + " " + at.y + ") rotate(" + angle + ")"}
      d="M-10 -4.7 0 0 -10 4.7 -8 0Z"
      fill="currentColor"
    />
  )
}

type Gesture = {
  pointer: number
  start: Point
  camera: Camera
  index: number
  nodes: Box[]
  moved: boolean
}

export function RelationshipMap(props: Props) {
  const area = useRef<HTMLDivElement>(null)
  const [size, resize] = useState<Size>({ width: 0, height: 0 })
  const paging = useRef(false)
  const { focus, peers, selected } = props
  const t = useT()
  useLayoutEffect(() => {
    const field = area.current!
    const update = () => resize({ width: field.clientWidth, height: field.clientHeight })
    const observer = new ResizeObserver(update)
    observer.observe(field)
    update()
    return () => observer.disconnect()
  }, [])
  const limit = pageSize(size)
  const chosen = peers.findIndex((p) => p.character.id === selected)
  const first = Math.floor(Math.max(0, chosen) / limit) * limit
  const visible = peers.slice(first, first + limit)
  const key = JSON.stringify([focus.id, ...visible.map((p) => p.character.id), size.width, size.height])
  useLayoutEffect(() => {
    if (!paging.current) return
    paging.current = false
    area.current?.parentElement
      ?.querySelector<HTMLButtonElement>('.rm-person[aria-pressed="true"]')
      ?.focus({ preventScroll: true })
  }, [first])

  return (
    <div className="rm-map" style={theme}>
      <div className="rm-measure" ref={area} />
      {!visible.length ? (
        <span className="rm-empty">{t("relMapEmpty")}</span>
      ) : (
        !!size.width &&
        !!size.height && (
          <Network
            key={key}
            {...props}
            peers={visible}
            size={size}
            first={first}
            total={peers.length}
            page={(index) => {
              const next = peers[index]
              if (!next) return
              paging.current = true
              props.select(next.character.id)
            }}
          />
        )
      )}
    </div>
  )
}

type NetworkProps = Props & {
  size: Size
  first: number
  total: number
  page: (index: number) => void
}
function Network({ focus, assets, peers, selected, select, size, first, total, page }: NetworkProps) {
  const t = useT()
  const field = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const initial = useMemo(() => arrange(size, peers.length), [size, peers.length])
  const [nodes, place] = useState(initial)
  const [view, move] = useState(() => fitMap(initial, size))
  const [dragging, drag] = useState<number>()
  const [hover, highlight] = useState("")
  const data = useMemo(() => peers.map(connection), [peers])
  const boxes = useMemo(
    () =>
      captions(
        nodes,
        data.map((p) => p.links.length > 0),
      ),
    [nodes, data],
  )
  const hub = nodes[0]
  const current = 1 + peers.findIndex((p) => p.character.id === selected)
  const center = { x: size.width / 2, y: size.height / 2 }
  const zoom = (factor: number) => move((v) => zoomMap(v, center, factor))
  const fit = () => move(fitMap(nodes, size))
  const focusAt = (i: number) => move((v) => centerOn(nodes[i], size, Math.max(1, v.zoom)))
  const totalHere = first + peers.length
  const help = t("relMapHelp")

  useLayoutEffect(() => {
    if (current) reveal(current)
  }, [current])

  useEffect(() => {
    const el = field.current!
    function wheel(event: WheelEvent) {
      event.preventDefault()
      if (gesture.current) return
      const rect = el.getBoundingClientRect()
      const anchor = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      }
      const dy = event.deltaY * (event.deltaMode ? 16 : 1)
      const factor = Math.exp(Math.max(-0.45, Math.min(0.45, -dy * (event.ctrlKey ? 0.008 : 0.002))))
      move((v) => zoomMap(v, anchor, factor))
    }
    el.addEventListener("wheel", wheel, { passive: false })
    return () => el.removeEventListener("wheel", wheel)
  }, [])

  function reveal(i: number) {
    const node = nodes[i],
      x = view.x + node.x * view.zoom,
      y = view.y + node.y * view.zoom
    const w = (node.width * view.zoom) / 2 + 6,
      h = (node.height * view.zoom) / 2 + 6
    if (x < w || x > size.width - w || y < h || y > size.height - h) move(centerOn(node, size, view.zoom))
  }

  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button > 1 || !e.isPrimary || gesture.current) return
    const element = e.target as Element
    if (!e.currentTarget.contains(element)) return
    const index =
      e.button === 1 ? -1 : Number(element.closest<HTMLElement>("[data-rm-node]")?.dataset.rmNode ?? -1)
    if (!element.closest("button") || e.button === 1) {
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    gesture.current = {
      pointer: e.pointerId,
      start: { x: e.clientX, y: e.clientY },
      camera: view,
      index,
      nodes,
      moved: false,
    }
  }
  function update(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || e.pointerId !== g.pointer) return
    const dx = e.clientX - g.start.x,
      dy = e.clientY - g.start.y
    if (!g.moved) {
      if (Math.hypot(dx, dy) < 5) return
      g.moved = true
      drag(g.index)
      e.currentTarget.setPointerCapture(g.pointer)
    }
    const node = g.nodes[g.index]
    if (node) {
      const target = {
        x: node.x + dx / g.camera.zoom,
        y: node.y + dy / g.camera.zoom,
      }
      place((prev) => moveNode(prev, g.index, target))
    } else move({ ...g.camera, x: g.camera.x + dx, y: g.camera.y + dy })
  }
  function finish(e: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.pointer === e.pointerId) {
      gesture.current = null
      drag(undefined)
    }
  }

  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.altKey || e.metaKey || gesture.current) return
    const next = e.key === "ArrowRight" || e.key === "ArrowDown"
    const prev = e.key === "ArrowLeft" || e.key === "ArrowUp"
    if (e.key === "PageUp" && first > 0) page(first - 1)
    else if (e.key === "PageDown" && totalHere < total) page(totalHere)
    else if (next || prev || e.key === "Home" || e.key === "End") {
      const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>(".rm-person")
      const i = Array.from(buttons).indexOf(document.activeElement as HTMLButtonElement)
      const index =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? buttons.length - 1
            : i < 0
              ? Math.max(0, current - 1)
              : (i + buttons.length + (next ? 1 : -1)) % buttons.length
      buttons[index].focus({ preventScroll: true })
    } else if (e.key === "+" || e.key === "=") zoom(1.25)
    else if (e.key === "-") zoom(0.8)
    else if (e.key === "0") fit()
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <>
      <div
        className="rm-field"
        ref={field}
        role="group"
        tabIndex={0}
        aria-label={t("relMap")}
        aria-description={help}
        data-moving={dragging !== undefined}
        onKeyDownCapture={keys}
        onPointerDownCapture={begin}
        onPointerMove={update}
        onPointerUpCapture={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onDragStart={(e) => e.preventDefault()}
        style={{
          backgroundSize: 20 * view.zoom + "px " + 20 * view.zoom + "px",
          backgroundPosition: view.x + "px " + view.y + "px",
        }}
      >
        <div
          className="rm-world"
          style={{
            transform: "translate(" + view.x + "px," + view.y + "px) scale(" + view.zoom + ")",
          }}
        >
          <svg className="rm-links" aria-hidden="true">
            {data.map(({ character: c, tone, links, inward, outward }, i) => {
              const peer = nodes[i + 1],
                a = endpoint(hub, peer),
                b = endpoint(peer, hub)
              const hot = c.id === hover || c.id === selected
              return (
                <g key={c.id} data-tone={tone} data-hot={hot}>
                  <line
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke="currentColor"
                    strokeDasharray={links.length ? undefined : "4 5"}
                    strokeWidth={hot ? 2.5 : 1.55}
                  />
                  {outward && arrow(b, a)}
                  {inward && arrow(a, b)}
                </g>
              )
            })}
          </svg>
          <div className="rm-hub" style={position(hub, focus)} data-rm-node={0} title={focus.name}>
            <Portrait character={focus} assets={assets} />
            <b className="ellipsis" dir="auto">
              {focus.name}
            </b>
          </div>
          {data.map(({ character: c, shared, links, tone }, i) => {
            const caption = boxes[i],
              connected = links.length > 0,
              dock = connected && !caption
            const picked = c.id === selected
            const same = t("relMapShared") + " · " + shared
            const text = links[0]?.label || t("castRelation")
            const details = links.slice(0, 3).map((link) => {
              const [from, to] = link.to === c.id ? [focus, c] : [c, focus]
              return [
                from.name + " → " + to.name,
                link.label || t("castRelation"),
                link.tone && t(toneKeys[link.tone]),
              ]
                .filter(Boolean)
                .join(" · ")
            })
            if (links.length > details.length) details.push("+" + (links.length - details.length))
            const title = [c.name, same, ...details].join(" · ")
            const name = (
              <>
                <span className="ellipsis" dir="auto">
                  {text}
                </span>
                {links.length > 1 && <b>+{links.length - 1}</b>}
              </>
            )
            const action = {
              "data-tone": tone,
              "data-hot": c.id === hover || picked,
              "aria-label": title,
              "aria-pressed": picked,
              onPress: () => select(c.id),
              onHoverStart: () => highlight(c.id),
              onHoverEnd: () => highlight(""),
            }
            return (
              <div key={c.id} className="rm-pair">
                <Tooltip delay={480}>
                  <Button
                    {...action}
                    variant="ghost"
                    className="rm-person"
                    data-rm-node={i + 1}
                    style={position(nodes[i + 1], c)}
                    onFocus={() => reveal(i + 1)}
                  >
                    <Portrait character={c} assets={assets} />
                    <span className="rm-copy">
                      <span className="rm-first">
                        <b className="ellipsis" dir="auto">
                          {c.name}
                        </b>
                        {dock && (
                          <small>
                            <Clapperboard />
                            {shared}
                          </small>
                        )}
                      </span>
                      {dock ? (
                        <span className="rm-dock">{name}</span>
                      ) : (
                        <small>
                          <Clapperboard />
                          <span className="ellipsis">{shared === 1 ? t("scene") : t("scenes")}</span>
                          {shared}
                        </small>
                      )}
                    </span>
                  </Button>
                  <Tooltip.Content className="rm-tip">{title}</Tooltip.Content>
                </Tooltip>
                {caption && (
                  <Tooltip delay={480}>
                    <Button
                      {...action}
                      aria-label={details.join(" · ")}
                      variant="ghost"
                      excludeFromTabOrder
                      className="rm-label"
                      style={position(caption)}
                    >
                      {name}
                    </Button>
                    <Tooltip.Content className="rm-tip">{title}</Tooltip.Content>
                  </Tooltip>
                )}
              </div>
            )
          })}
        </div>
      </div>
      <div className="rm-tools">
        {total > pageSize(size) && (
          <div className="rm-pages">
            <Icon label={t("relMapPrevious")} run={() => page(first - 1)} disabled={!first}>
              <ChevronLeft />
            </Icon>
            <span>
              {first + 1}–{totalHere} / {total}
            </span>
            <Icon label={t("relMapNext")} run={() => page(totalHere)} disabled={totalHere >= total}>
              <ChevronRight />
            </Icon>
          </div>
        )}
        <Tooltip delay={250}>
          <Button size="sm" isIconOnly variant="ghost" aria-label={help} className="tool rm-help">
            <CircleHelp />
          </Button>
          <Tooltip.Content className="rm-tip">{help}</Tooltip.Content>
        </Tooltip>
        <span className="spacer" />
        <Icon label={t("zoomOut")} disabled={view.zoom <= 0.26} run={() => zoom(0.8)}>
          <Minus />
        </Icon>
        <span className="rm-zoom">{Math.round(view.zoom * 100)}%</span>
        <Icon label={t("zoomIn")} disabled={view.zoom >= 2.5} run={() => zoom(1.25)}>
          <Plus />
        </Icon>
        <Icon label={t("fit")} run={fit}>
          <Maximize />
        </Icon>
        <Icon label={t("relMapFocus")} run={() => focusAt(current)}>
          <Crosshair />
        </Icon>
        <Icon
          label={t("reset")}
          run={() => {
            place(initial)
            move(fitMap(initial, size))
          }}
        >
          <RotateCcw />
        </Icon>
      </div>
    </>
  )
}
