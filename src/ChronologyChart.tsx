import {
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react"
import { Button, Popover, Tooltip } from "@heroui/react"
import {
  ArrowDownRight,
  CalendarClock,
  CalendarPlus,
  Check,
  ChevronDown,
  CircleAlert,
  Crosshair,
  GitBranch,
  Keyboard,
  Layers,
  ListChecks,
  MapPin,
  Maximize,
  Minus,
  Plus,
  Users,
} from "lucide-react"
import { Language, useT } from "./i18n"
import { Icon, Menu } from "./ui"
import { eventLimit, formatStoryTime, span } from "./chronologyModel"
import {
  adjacentEvent,
  bound,
  calendarTicks,
  eventGroups,
  eventRange,
  eventView,
  moveBy,
  overview,
  packEvents,
  scheduled,
  visibleEvents,
  type Camera,
  type GroupBy,
  type Scheduled,
} from "./chronologyLanes"
import type { Project, StoryEvent } from "./model"
import "./chronologyChart.css"

type Props = {
  project: Project
  events: StoryEvent[]
  selected: string
  focus: number
  warnings: Set<string>
  select: (id: string) => void
  edit: (id: string) => void
  shift: (ids: string[], delta: number) => void
  create: (start: number) => void
}

type Gesture = {
  pointer: number
  origin: number
  center: number
  x: number
  items: Scheduled[]
  primary?: Scheduled
  moving: boolean
  delta: number
}

const groups = ["all", "storylines", "characters", "locations", "chronBranches"] as const
const icons = {
  all: CalendarClock,
  storylines: Layers,
  characters: Users,
  locations: MapPin,
  chronBranches: GitBranch,
}
const tint = (color: string) => ({ "--cx-color": color }) as CSSProperties

export function ChronologyChart({
  project,
  events,
  selected,
  focus,
  warnings,
  select,
  edit,
  shift,
  create,
}: Props) {
  const t = useT(),
    language = useContext(Language),
    id = useId()
  const [group, changeGroup] = useState<GroupBy>(() =>
    events.some((e) => e.storylineIds.length) ? "storylines" : "all",
  )
  const [camera, move] = useState<Camera>()
  const [extra, include] = useState<{ owner: string; keys: Set<string> }>()
  const [multi, toggle] = useState(false)
  const [delta, preview] = useState(0)
  const [cursor, hover] = useState<number>()
  const board = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const request = useRef(0)
  const frame = useRef<() => void>(() => {})
  const lastPress = useRef<string | null>(null)
  const [size, measure] = useState({ w: 0, h: 0, y: 0 })
  const gutter = size.w < 540 ? 88 : size.w < 850 ? 125 : 158
  const width = Math.max(1, size.w - gutter)
  const compact = width < 350
  const card = compact ? Math.min(106, Math.max(58, width - 28)) : 142
  const rowHeight = size.h < 400 ? 55 : 63
  const origin = project.calendarOrigin
  const day = t("storyDay")
  const clock = (minute: number) => formatStoryTime(Math.round(minute), origin, day)
  const items = useMemo(() => scheduled(events), [events])
  const range = useMemo(() => eventRange(items), [items])
  const view = eventView(range, width, card, camera)
  const { scale, left, right, span: windowMinutes, center } = view
  const empty = t(group === "chronBranches" ? "commonBranch" : "none"),
    all = t("all")
  const lanes = useMemo(
    () => eventGroups(project, items, group, empty, all),
    [project, items, group, empty, all],
  )
  const { rows, rowOf } = useMemo(() => packEvents(lanes, scale, card), [lanes, scale, card])
  const laneCursor = useRef<{ id: string; row: number; rows: typeof rows }>(undefined)
  const anchor = laneCursor.current
  const currentRow = anchor?.id === selected && anchor.rows === rows ? anchor.row : rowOf.get(selected)
  const index = items.findIndex((e) => e.id === selected)
  const current = items[index]
  const chosen = useMemo(
    () => items.filter((e) => e.id === selected || (extra?.owner === selected && extra.keys.has(e.id))),
    [items, selected, extra],
  )
  const marked = useMemo(() => new Set(chosen.map((e) => e.id)), [chosen])
  const ticks = useMemo(
    () => calendarTicks(left, width, scale, origin, language, day),
    [left, width, scale, origin, language, day],
  )
  const columns = Math.max(1, Math.round(width / 4))
  const density = useMemo(() => overview(items, columns, range), [items, columns, range])
  const first = Math.max(0, Math.floor(size.y / rowHeight))
  const visible = rows.slice(first, Math.ceil((size.y + size.h) / rowHeight) + 1).map((row, offset) => {
    const entries = visibleEvents(row, left, right, scale, card)
    if (delta)
      for (const e of visibleEvents(row, left - delta, right - delta, scale, card))
        if (marked.has(e.id) && !entries.includes(e)) entries.push(e)
    return { row, entries, i: first + offset, top: (first + offset) * rowHeight - size.y }
  })
  const active =
    visible.find((v) => v.i === currentRow && v.entries.some((e) => e.id === selected)) ??
    visible.find((v) => v.entries.some((e) => e.id === selected))
  const GroupIcon = icons[group]
  const eventKey = (i: number, key: string) => id + "-event-" + i + "-" + key
  const available = view.last > view.first
  const fraction = windowMinutes / (view.last - view.first + windowMinutes)
  const thumb = Math.max(0.022, fraction)
  const thumbLeft = available ? ((left - view.first) / (view.last - view.first)) * (1 - thumb) : 0
  const offset = (x: number) => bound(Math.round(left + x / scale), -eventLimit, eventLimit)
  function read() {
    const el = board.current
    if (!el) return
    const w = el.clientWidth,
      h = el.clientHeight,
      y = el.scrollTop
    measure((p) => (w === p.w && h === p.h && y === p.y ? p : { w, h, y }))
  }
  useLayoutEffect(() => {
    const el = board.current!
    const resize = new ResizeObserver(read)
    resize.observe(el)
    read()
    return () => {
      resize.disconnect()
      cancelAnimationFrame(request.current)
    }
  }, [])
  function pan(to: number) {
    const next = bound(to, view.first + windowMinutes / 2, view.last + windowMinutes / 2)
    if (next !== center) move({ center: next, scale })
  }
  function zoom(factor: number, x = width / 2) {
    const next = bound(scale * factor, view.fit, 64)
    if (next <= view.fit) move(undefined)
    else move({ scale: next, center: left + x / scale + (width / 2 - x) / next })
  }
  function jump() {
    if (!current) return
    const next = bound((width - card - 20) / Math.max(120, current.duration), scale, 64)
    move({ scale: next, center: current.start + Math.max(current.duration / 2, (width * 0.3) / next) })
    const row = currentRow
    if (row !== undefined) board.current!.scrollTop = (row + 0.5) * rowHeight - size.h / 2
  }
  const serial = useRef(focus)
  useLayoutEffect(() => {
    if (!current || !size.w) return
    if (serial.current !== focus) {
      serial.current = focus
      jump()
      return
    }
    if (gesture.current) return
    if (current.start < left || current.start > right - card / scale)
      pan(current.start + windowMinutes * 0.32)
  }, [focus, selected, current?.start, group, size.w, size.h])
  // Zoom can repack the selected event into another row. Reveal that row
  // without disrupting the horizontal position under the pointer.
  useLayoutEffect(() => {
    if (currentRow === undefined || !size.h || gesture.current) return
    const y = currentRow * rowHeight
    const el = board.current!
    if (y < el.scrollTop) el.scrollTop = y
    else if (y + rowHeight > el.scrollTop + size.h) el.scrollTop = y + rowHeight - size.h
  }, [selected, currentRow, group, size.h, scale])
  const handleWheel = useRef<(e: WheelEvent) => void>(() => {})
  useLayoutEffect(() => {
    handleWheel.current = (e) => {
      if (gesture.current) return
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        zoom(
          Math.exp(-e.deltaY * 0.005),
          bound(e.clientX - board.current!.getBoundingClientRect().left - gutter, 0, width),
        )
      } else if (
        available &&
        (e.shiftKey ||
          Math.abs(e.deltaX) > Math.abs(e.deltaY) ||
          (e.target instanceof Element && e.target.closest(".cx-axis")))
      ) {
        e.preventDefault()
        pan(center + ((e.deltaX || e.deltaY) * (e.deltaMode === 1 ? 24 : 1)) / scale)
      }
    }
  })
  useLayoutEffect(() => {
    const node = viewport.current!
    const onWheel = (e: WheelEvent) => handleWheel.current(e)
    node.addEventListener("wheel", onWheel, { passive: false })
    return () => node.removeEventListener("wheel", onWheel)
  }, [])
  function choose(event: Scheduled, add: boolean) {
    let target = event
    const keys = new Set(add ? marked : [])
    if (add && keys.has(event.id) && keys.size > 1) {
      keys.delete(event.id)
      target = items.find((e) => keys.has(e.id))!
    } else keys.add(event.id)
    include(keys.size > 1 ? { owner: target.id, keys } : undefined)
    select(target.id)
    return items.filter((e) => keys.has(e.id))
  }
  function keys(e: KeyboardEvent) {
    const key = e.key
    if (key === "Escape") {
      if (gesture.current) stop()
      else if (multi || extra) {
        toggle(false)
        include(undefined)
      } else return
    } else if (e.ctrlKey || e.metaKey || e.altKey || gesture.current) return
    else if (key === "Enter" && current) edit(current.id)
    else if (key === "+" || key === "=" || key === "-") zoom(key === "-" ? 1 / 2 : 2)
    else if (key === "PageUp" || key === "PageDown")
      pan(center + windowMinutes * (key === "PageDown" ? 0.85 : -0.85))
    else if (key === "ArrowLeft" || key === "ArrowRight") {
      const dir = key === "ArrowLeft" ? -1 : 1
      if (e.shiftKey && current) {
        const amount = moveBy(chosen, dir, eventLimit)
        if (amount)
          shift(
            chosen.map((e) => e.id),
            amount,
          )
      } else if (items.length) choose(items[bound(index + dir, 0, items.length - 1)], false)
    } else if (key === "ArrowUp" || key === "ArrowDown") {
      const next = current && adjacentEvent(rows, currentRow!, current, key === "ArrowUp" ? -1 : 1)
      if (next) {
        laneCursor.current = { id: next.event.id, rows, row: next.row }
        choose(next.event, false)
      }
    } else if ((key === "Home" || key === "End") && items.length)
      choose(items[key === "Home" ? 0 : items.length - 1], false)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  function localX(clientX: number) {
    return clientX - board.current!.getBoundingClientRect().left - gutter
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || gesture.current || !items.length) return
    const x = localX(e.clientX)
    if (x < 0 || x >= width) return
    const target = (e.target as Element).closest<HTMLElement>("[data-event]")?.dataset
    const key = target?.event
    const primary = key ? items.find((item) => item.id === key) : undefined
    e.currentTarget.setPointerCapture(e.pointerId)
    board.current!.focus({ preventScroll: true })
    lastPress.current = key ?? ""
    const add = e.shiftKey || e.ctrlKey || e.metaKey || multi
    let moving: Scheduled[] = []
    if (primary) {
      laneCursor.current = { id: primary.id, rows, row: Number(target?.row) }
      moving = !add && marked.has(primary.id) && marked.size > 1 ? chosen : choose(primary, add)
    }
    gesture.current = {
      pointer: e.pointerId,
      x,
      origin: x,
      center,
      items: moving,
      primary,
      moving: false,
      delta: 0,
    }
  }
  function stop() {
    cancelAnimationFrame(request.current)
    request.current = 0
    gesture.current = null
    preview(0)
    hover(undefined)
  }
  function update(g: Gesture, commit = false) {
    if (!g.moving && Math.abs(g.origin - g.x) < 3) return
    lastPress.current = null
    g.moving = true
    if (g.primary) {
      const requested = (g.x - g.origin) / scale + center - g.center
      g.delta = moveBy(g.items, requested, eventLimit)
      preview(g.delta)
      const edge = g.x < 20 ? g.x - 20 : g.x > width - 20 ? g.x - width + 20 : 0
      if (
        !commit &&
        edge &&
        available &&
        ((edge < 0 && left > view.first) || (edge > 0 && left < view.last))
      ) {
        pan(center + bound(edge / 3, -24, 24) / scale)
        request.current = requestAnimationFrame(() => frame.current())
      }
    } else pan(g.center + (g.origin - g.x) / scale)
  }
  useLayoutEffect(() => {
    frame.current = () => {
      request.current = 0
      if (gesture.current) update(gesture.current)
    }
  })
  function pointer(e: PointerEvent<HTMLDivElement>, commit = false) {
    const g = gesture.current
    const x = localX(e.clientX)
    if (!g) {
      if (!commit) hover(x < 0 || x > width ? undefined : x)
      return
    }
    if (g.pointer !== e.pointerId) return
    g.x = x
    if (commit) {
      update(g, true)
      stop()
      if (g.delta)
        shift(
          g.items.map((e) => e.id),
          g.delta,
        )
    } else if (!request.current) request.current = requestAnimationFrame(() => frame.current())
  }
  function seek(e: PointerEvent<HTMLDivElement>) {
    const bounds = e.currentTarget.getBoundingClientRect()
    const ratio = bound((e.clientX - bounds.left) / bounds.width, 0, 1)
    pan(view.first + (view.last - view.first + windowMinutes) * ratio)
  }
  const hoverTime = cursor !== undefined ? offset(cursor) : (current?.start ?? range.start)
  const title = t("storyTimeline")
  return (
    <section className="cx-chart" aria-label={title}>
      <div className="cx-tools">
        <Menu
          style="cx-group"
          label={t("chronGroup")}
          items={groups.map((k) => {
            const Icon = icons[k]
            return { id: k, label: t(k), icon: k === group ? <Check size={15} /> : <Icon size={15} /> }
          })}
          select={(k) => changeGroup(k as GroupBy)}
        >
          <GroupIcon />
          <span className="ellipsis">{t(group)}</span>
          <ChevronDown />
        </Menu>
        <Popover>
          <Button isIconOnly variant="ghost" size="sm" className="tool" aria-label={t("shortcuts")}>
            <Keyboard />
          </Button>
          <Popover.Content placement="bottom start">
            <Popover.Dialog className="cx-help" aria-label={t("shortcuts")}>
              <Popover.Heading>{title}</Popover.Heading>
              <p>{t("chronHelp")}</p>
              <p>{t("chronAdd")}</p>
              <p>{t("chronRange")}</p>
            </Popover.Dialog>
          </Popover.Content>
        </Popover>
        <span className="spacer" />
        {marked.size > 1 && <b className="cx-count">{marked.size}</b>}
        <Tooltip delay={400}>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            className="tool"
            aria-label={t("chronMove")}
            aria-pressed={multi}
            onPress={() => {
              if (multi) include(undefined)
              toggle(!multi)
            }}
          >
            <ListChecks />
          </Button>
          <Tooltip.Content>{t("chronMove")}</Tooltip.Content>
        </Tooltip>
        <Icon label={t("chronJump")} disabled={!current} run={jump}>
          <Crosshair />
        </Icon>
        <i />
        <Icon label={t("zoomOut")} disabled={scale <= view.fit} run={() => zoom(0.5)}>
          <Minus />
        </Icon>
        <Icon label={t("zoomIn")} disabled={!items.length || scale >= 64} run={() => zoom(2)}>
          <Plus />
        </Icon>
        <Icon label={t("fit")} disabled={!items.length} run={() => move(undefined)}>
          <Maximize />
        </Icon>
      </div>
      <div
        className="cx-viewport"
        ref={viewport}
        onPointerDown={begin}
        onPointerMove={(e) => pointer(e)}
        onPointerUp={(e) => pointer(e, true)}
        onPointerCancel={stop}
        onLostPointerCapture={stop}
        onPointerLeave={() => hover(undefined)}
        onDoubleClick={(e) => {
          const x = localX(e.clientX)
          if (!items.length || x < 0 || lastPress.current === null) return
          if (lastPress.current) edit(lastPress.current)
          else create(offset(x))
        }}
      >
        <div className="cx-axis" style={{ paddingLeft: gutter }}>
          <div className="cx-clock" style={{ width: gutter }}>
            {items.length > 0 && (
              <>
                {clock(hoverTime).split(" ").slice(0, -1).join(" ")}
                <b>{clock(hoverTime).split(" ").at(-1)}</b>
              </>
            )}
          </div>
          {items.length > 0 && (
            <div className="cx-ticks" style={{ width }}>
              {ticks.map(({ time, x, label, header, shortHeader }, i) => {
                const show = header && (i === 0 || ticks[i - 1]?.header !== header)
                const room = show
                  ? (ticks.slice(i + 1).find((t) => t.header !== header)?.x ?? width) - x - 10
                  : 0
                return (
                  <div key={time} style={{ left: x }} className="cx-tick">
                    {room >= 28 && (
                      <b title={header} style={{ maxWidth: room }}>
                        {shortHeader && room < 124 ? shortHeader : header}
                      </b>
                    )}
                    {x + label.length * 6 + 5 < width && <span>{label}</span>}
                  </div>
                )
              })}
            </div>
          )}
        </div>
        <div
          className="cx-board"
          role="listbox"
          aria-label={t("storyEvents")}
          aria-multiselectable="true"
          tabIndex={0}
          ref={board}
          aria-activedescendant={active ? eventKey(active.i, selected) : undefined}
          onScroll={read}
          onKeyDown={keys}
        >
          <div style={{ height: Math.max(size.h, rows.length * rowHeight) }}>
            <div className="cx-screen" style={{ height: size.h }}>
              {items.length > 0 && (
                <>
                  <div className="cx-lines" style={{ left: gutter, width }}>
                    {ticks.map((tick) => (
                      <i key={tick.time} style={{ left: tick.x }} />
                    ))}
                    {range.start < 0 && range.end >= 0 && <b style={{ left: -left * scale }} />}
                  </div>
                  {visible.map(({ row, entries, i, top }) => {
                    const lane = row.lane
                    const label = i === first || lane.first === i
                    return (
                      <div
                        className="cx-row"
                        key={i}
                        style={{ top, height: rowHeight }}
                        data-end={lane.end === i + 1}
                        role="presentation"
                      >
                        {label && (
                          <div
                            className="cx-name"
                            style={{
                              width: gutter,
                              height: (lane.end - i) * rowHeight,
                              ...tint(lane.color ?? "var(--secondary-text)"),
                            }}
                            title={lane.name}
                          >
                            <div style={{ top: Math.max(0, -top) }}>
                              <strong>{lane.name}</strong>
                              <small>{lane.count}</small>
                            </div>
                          </div>
                        )}
                        <div className="cx-rail" style={{ left: gutter, width }}>
                          {entries.map((item) => {
                            const selected = marked.has(item.id)
                            const x = (item.start + (selected ? delta : 0) - left) * scale
                            const w = item.duration * scale
                            const start = Math.max(0, x)
                            const extent = Math.max(0, Math.min(width, x + Math.max(card, w)) - start)
                            if (!extent) return null
                            const instant = item.duration === 0
                            const date = clock(item.start + (selected ? delta : 0))
                            const duration = instant ? "" : span(item.duration, t("storyDays"))
                            const warning = warnings.has(item.id)
                            const title = [item.title, date, duration, warning && t("chronWarning")]
                              .filter(Boolean)
                              .join(" · ")
                            return (
                              <div
                                className="cx-event"
                                key={item.id}
                                id={eventKey(i, item.id)}
                                role="option"
                                title={title}
                                aria-label={title}
                                aria-selected={selected}
                                data-event={item.id}
                                data-row={i}
                                data-point={instant}
                                data-warning={warning}
                                data-moving={selected && !!delta}
                                style={{ ...tint(item.color), left: start, width: extent }}
                              >
                                {x >= 0 && <i className="cx-marker" />}
                                {!instant && (
                                  <i
                                    className="cx-interval"
                                    style={{ width: bound(w + x - start, 0, extent) }}
                                  />
                                )}
                                {extent > 46 && (
                                  <div className="cx-content">
                                    <div>
                                      <strong dir="auto" className="ellipsis">
                                        {item.title}
                                      </strong>
                                      {warning ? (
                                        <CircleAlert size={13} className="cx-warning" />
                                      ) : item.after.length > 0 ? (
                                        <ArrowDownRight size={13} />
                                      ) : null}
                                    </div>
                                    <span className="ellipsis">
                                      {extent >= 135
                                        ? date
                                        : windowMinutes >= 2880
                                          ? date.slice(0, -6)
                                          : date.slice(-5)}
                                      {duration && extent > 230 ? "  ·  " + duration : ""}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                  {cursor !== undefined && !delta && (
                    <i className="cx-cursor" style={{ left: gutter + cursor }} />
                  )}
                </>
              )}
            </div>
          </div>
        </div>
        {!items.length && (
          <div className="cx-empty">
            <CalendarClock size={23} />
            <p>{t("chronUndated")}</p>
            <Button variant="tertiary" size="sm" onPress={() => create(0)}>
              <CalendarPlus />
              {t("newEvent")}
            </Button>
          </div>
        )}
        {!!delta && gesture.current?.primary && (
          <div className="cx-preview" role="status">
            {clock(gesture.current.primary.start + delta)}
            <span>
              {delta > 0 ? "+" : "−"}
              {span(Math.abs(delta), t("storyDays"))}
            </span>
          </div>
        )}
      </div>
      <div className="cx-foot">
        <span style={{ width: gutter }}>{t("chronOverview")}</span>
        <div
          role="slider"
          aria-label={t("chronOverview")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={available ? Math.round(((left - view.first) / (view.last - view.first)) * 100) : 0}
          aria-valuetext={clock(center)}
          aria-disabled={!available}
          tabIndex={available ? 0 : -1}
          onKeyDown={(e) => {
            if (e.key === "Home") pan(view.first)
            else if (e.key === "End") pan(view.last + windowMinutes)
            else if (e.key === "ArrowLeft" || e.key === "ArrowRight")
              pan(center + windowMinutes * (e.key === "ArrowLeft" ? -0.4 : 0.4))
            else return
            e.preventDefault()
            e.stopPropagation()
          }}
          onPointerDown={(e) => {
            if (available && e.button === 0) {
              e.currentTarget.setPointerCapture(e.pointerId)
              seek(e)
            }
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e)
          }}
        >
          <svg viewBox={"0 0 " + columns + " 20"} preserveAspectRatio="none" aria-hidden="true">
            {density.map((d, i) =>
              d > 0 ? <rect x={i} y={18 - 16 * d} key={i} width={0.8} height={16 * d} /> : null,
            )}
          </svg>
          {items.length > 0 && (
            <i className="cx-thumb" style={{ left: thumbLeft * 100 + "%", width: thumb * 100 + "%" }} />
          )}
          {current && (
            <b
              style={{
                left:
                  bound((current.start - range.start) / Math.max(1, range.end - range.start), 0, 0.998) *
                    100 +
                  "%",
              }}
            />
          )}
        </div>
      </div>
    </section>
  )
}
