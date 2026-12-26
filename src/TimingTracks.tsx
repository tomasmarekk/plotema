import {
  memo,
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
  AudioLines,
  CircleAlert,
  Crosshair,
  Film,
  Keyboard,
  Maximize,
  Minus,
  Plus,
  Rows3,
  UserRound,
} from "lucide-react"
import { useT } from "./i18n"
import { boundary } from "./emphasis"
import { Icon } from "./ui"
import { formatClock, hasCueAudio, retime, type TimingPlan } from "./timing"
import type { Timing, Character, Scene } from "./model"
import {
  arrangeTracks,
  clamp,
  closest,
  patchAt,
  rulerTicks,
  trackExtent,
  trackScale,
  windowPieces,
  type EditPart,
  type Track,
} from "./timingLanes"
import "./timingTracks.css"

type Props = {
  scene: Scene
  characters: Character[]
  plan: TimingPlan
  selected: string
  position: number
  playing: boolean
  select: (id: string) => void
  seek: (ms: number) => void
  edit: (id: string, patch: Partial<Timing>) => void
  pause: () => void
}

type Gesture = {
  pointer: number
  origin: number
  x: number
  scale: number
  index: number
  part: EditPart | "seek"
  changed: boolean
  scene: Scene
  plan: TimingPlan
}
type Preview = {
  index: number
  part: EditPart
  value: number
  plan: TimingPlan
  scale: number
  rowHeight: number
}
const ruler = 29
const tint = (color: string) => ({ "--tt-tint": color }) as CSSProperties

type VisibleTrack = Track & { row: number; y: number; title: string; color: string; clips: Track["pieces"] }

// The transport updates every animation frame. Keep the printed words and
// accessible descriptions stable while only the playhead and fills move.
const ClipLayer = memo(function ClipLayer({
  visible,
  rowHeight,
  selectedRow,
  scene,
  index,
  left,
  width,
  scale,
  id,
}: {
  visible: VisibleTrack[]
  rowHeight: number
  selectedRow: number
  scene: Scene
  index: number
  left: number
  width: number
  scale: number
  id: string
}) {
  const t = useT()
  const cueKey = (n: number) => id + "-tt-" + n

  return (
    <>
      {visible.map(({ color, title, y, row, clips }) => (
        <div
          className="tt-strip"
          role="presentation"
          key={row}
          data-selected={row === selectedRow}
          style={{ ...tint(color), top: y, height: rowHeight }}
        >
          {clips.map(({ cue: c, index: n }) => {
            const start = c.startMs * scale - left,
              end = c.endMs * scale - left
            const x = Math.max(0, start)
            const w = Math.min(width, end) - x

            const block = scene.blocks[n]
            const audio = hasCueAudio(c, block)
            const duration = (c.estimated ? "≈ " : "") + formatClock(c.endMs - c.startMs)
            const text = c.missing ? t("tmMissing") : c.text || t(block.kind)
            const excerpt = text.length <= 250 ? text : text.slice(0, boundary(text, 250) ? 250 : 249) + "…"
            const name = [t("tmCue"), n + 1, w > 106 && duration, excerpt, "·", title]
              .filter(Boolean)
              .join(" ")
            const details = [
              formatClock(c.startMs) + " – " + formatClock(c.endMs),
              w <= 106 && duration,
              audio && t("audio"),
              c.estimated && t("tmEstimate"),
              c.clamped && t("tmClamped"),
            ]
              .filter(Boolean)
              .join(" · ")
            return (
              <div
                key={n}
                role="option"
                aria-selected={n === index}
                aria-label={name}
                aria-description={details}
                title={name + " · " + details}
                aria-posinset={n + 1}
                aria-setsize={scene.blocks.length}
                data-tt-index={n}
                data-estimated={c.estimated}
                data-start={start >= 0}
                data-end={end <= width}
                className="tt-clip"
                id={cueKey(n)}
                style={{ left: x, width: Math.max(2, w - 1) }}
              >
                {w > 25 && (
                  <div className="tt-content">
                    <div>
                      {(c.clamped || c.missing) && <CircleAlert className="tt-alert" size={12} />}
                      {audio && <AudioLines size={13} />}
                      <span>{n + 1}{" "}</span>
                      {w > 106 && <span>{duration}{" "}</span>}
                    </div>
                    <span className="ellipsis" dir="auto">
                      {excerpt}
                    </span>
                  </div>
                )}
                {end <= width && w >= 14 && <i className="tt-trim" title={t("ttResize")} />}
              </div>
            )
          })}
        </div>
      ))}
    </>
  )
})

export function TimingTracks({
  scene,
  characters,
  plan,
  selected,
  position,
  playing,
  select,
  seek,
  edit,
  pause,
}: Props) {
  const t = useT()
  const id = useId()
  const scroll = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const cursor = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const animator = useRef(0)
  const frame = useRef<() => void>(() => {})
  const [view, resize] = useState({ width: 0, height: 0, x: 0, y: 0 })
  const [follow, toggle] = useState(true)
  const [zoom, setZoom] = useState<number | "auto" | "fit">("auto")
  const [preview, show] = useState<Preview>()
  const zoomAnchor = useRef<{ ms: number; x: number } | null>(null)
  const layout = preview?.plan ?? plan
  const { tracks, rowOf, indices, count } = useMemo(
    () => arrangeTracks(scene, characters, layout),
    [scene, characters, layout],
  )
  const index = indices.get(selected) ?? -1
  const label = view.width < 580 ? 98 : view.width < 980 ? 132 : 166
  const width = Math.max(1, view.width - label)
  const height = Math.max(1, view.height - ruler)
  const rowHeight = preview?.rowHeight ?? clamp(Math.floor(height / Math.max(1, tracks.length)), 40, 53)
  const scale = preview?.scale ?? trackScale(width, plan.durationMs, zoom)
  const fit = trackScale(width, plan.durationMs, "fit")
  const extent = trackExtent(
    width,
    preview ? Math.max(plan.durationMs, layout.durationMs) : layout.durationMs,
    scale,
    preview ? width * 0.4 : 0,
  )
  const left = view.x * extent.ratio
  const playX = position * scale - left
  const ticks = useMemo(
    () => rulerTicks(left, width, scale, layout.durationMs),
    [left, width, scale, layout.durationMs],
  )
  const firstRow = Math.max(0, Math.floor(view.y / rowHeight) - 1)
  const action = t("action"),
    dialogue = t("dialogue")
  const visible = useMemo(
    () =>
      tracks.slice(firstRow, Math.ceil((view.y + height) / rowHeight) + 1).map((track, i) => ({
        ...track,
        row: i + firstRow,
        y: (i + firstRow) * rowHeight - view.y,
        title: track.lane.actor?.name || (track.lane.kind === "action" ? action : dialogue),
        color: track.lane.actor?.color ?? (track.lane.kind === "action" ? "#91a7c7" : "#9d90db"),
        clips: windowPieces(track, left, width, scale, index),
      })),
    [tracks, firstRow, view.y, height, rowHeight, action, dialogue, left, width, scale, index],
  )
  const shown = useMemo(
    () => visible.some((row) => row.clips.some((p) => p.index === index)),
    [visible, index],
  )
  function read() {
    const node = scroll.current
    if (!node) return
    const width = node.clientWidth,
      height = node.clientHeight,
      x = node.scrollLeft,
      y = node.scrollTop
    resize((v) =>
      v.width === width && v.height === height && v.x === x && v.y === y ? v : { width, height, x, y },
    )
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(read)
    observer.observe(scroll.current!)
    read()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(animator.current)
    }
  }, [])
  useLayoutEffect(() => {
    stop()
    setZoom("auto")
    scroll.current!.scrollTo(0, 0)
    read()
  }, [scene.id])
  function pan(x: number) {
    scroll.current!.scrollLeft = clamp(x, 0, extent.range) / extent.ratio
    read()
  }
  function changeZoom(next: number | "fit") {
    const x = playX >= 0 && playX < width ? playX : width / 2
    zoomAnchor.current = next === "fit" ? { ms: 0, x: 0 } : { ms: (left + x) / scale, x }
    setZoom(next)
  }
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current
    if (!anchor) return
    zoomAnchor.current = null
    pan(anchor.ms * scale - anchor.x)
  }, [zoom, scale])
  useLayoutEffect(() => {
    if (playing || gesture.current || index < 0 || !view.width) return
    const node = scroll.current!
    const y = rowOf[index] * rowHeight
    if (y < node.scrollTop) node.scrollTop = y
    else if (y + rowHeight > node.scrollTop + height) node.scrollTop = y + rowHeight - height
    const cue = layout.cues[index]
    const x = cue.startMs * scale
    if (x < left || x >= left + width - 12) pan(x - width * 0.12)
    read()
  }, [selected, scene.id, view.width, view.height, index, rowHeight, rowOf[index]])
  const previous = useRef(position)
  useLayoutEffect(() => {
    const changed = previous.current !== position
    previous.current = position
    if ((!playing && !changed) || !follow || gesture.current || !view.width) return
    if (playX < 0 || playX > width - (playing ? 12 : 0)) pan(position * scale - width * 0.18)
  }, [playing, position, follow, width])

  function stop() {
    gesture.current = null
    cancelAnimationFrame(animator.current)
    animator.current = 0
    show(undefined)
  }
  function move(g: Gesture, commit = false) {
    const node = scroll.current!
    const x = g.x - viewport.current!.getBoundingClientRect().left - label
    const edge = x < 20 ? x - 20 : x > width - 20 ? x - width + 20 : 0
    const before = node.scrollLeft
    if (!commit && edge && (g.changed || g.part === "seek"))
      node.scrollLeft += Math.sign(edge) * Math.min(32, Math.ceil(Math.abs(edge) / 3))
    if (before !== node.scrollLeft) {
      read()
      animator.current = requestAnimationFrame(() => frame.current())
    }
    const offset = node.scrollLeft * extent.ratio
    if (g.part === "seek") {
      seek(clamp(Math.round((offset + clamp(x, 0, width)) / g.scale), 0, plan.durationMs))
      return
    }
    const delta = offset + x - g.origin
    if (!g.changed && Math.abs(delta) < 3) return
    g.changed = true
    const patch = patchAt(g.plan.cues, g.index, g.part, delta / g.scale)
    if (!patch) {
      show(undefined)
      return
    }
    const lineId = g.plan.cues[g.index].lineId
    if (commit) {
      if (scene.blocks[g.index]?.id === lineId) edit(lineId, patch)
      return
    }
    const part = g.part
    show((current) =>
      current?.value === patch[part]
        ? current
        : {
            index: g.index,
            part,
            value: patch[part]!,
            scale: g.scale,
            rowHeight,
            plan: retime(g.plan, g.scene, lineId, patch),
          },
    )
  }
  useLayoutEffect(() => {
    frame.current = () => {
      animator.current = 0
      if (gesture.current) move(gesture.current)
    }
  })
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary || gesture.current) return
    const target = e.target as Element
    const clip = target.closest<HTMLElement>("[data-tt-index]")
    const isRuler = target.closest(".tt-ruler")
    if (!clip && !isRuler) return
    e.preventDefault()
    const n = clip ? Number(clip.dataset.ttIndex) : -1
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left - label
    const g: Gesture = {
      pointer: e.pointerId,
      x: e.clientX,
      origin: left + x,
      scale,
      index: n,
      changed: false,
      plan,
      scene,
      part: !clip ? "seek" : target.closest(".tt-trim") ? "durationMs" : "gapMs",
    }
    gesture.current = g
    e.currentTarget.setPointerCapture(e.pointerId)
    pause()
    if (clip) {
      list.current!.focus({ preventScroll: true })
      select(plan.cues[n].lineId)
    } else {
      cursor.current!.focus({ preventScroll: true })
      seek(clamp(Math.round((left + x) / scale), 0, plan.durationMs))
    }
  }
  function pointer(e: PointerEvent<HTMLDivElement>, commit: boolean) {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    g.x = e.clientX
    if (commit) {
      move(g, true)
      stop()
    } else if (!animator.current) animator.current = requestAnimationFrame(() => frame.current())
  }
  function timelineKeys(e: KeyboardEvent, rulerFocus = false) {
    const key = e.key
    if (gesture.current && key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      stop()
      return
    }
    if (e.metaKey || e.ctrlKey || gesture.current) return
    const dir = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0
    if (rulerFocus) {
      const step = e.shiftKey ? 1000 : 100
      const value = dir
        ? position + dir * step
        : key === "Home"
          ? 0
          : key === "End"
            ? plan.durationMs
            : key === "PageDown"
              ? position + 10000
              : key === "PageUp"
                ? position - 10000
                : undefined
      if (value === undefined) return
      const ms = clamp(Math.round(value), 0, plan.durationMs)
      pause()
      seek(ms)
      if (ms * scale < left || ms * scale > left + width - 8) pan(ms * scale - width / 2)
    } else if (dir && (e.shiftKey || e.altKey)) {
      const patch = patchAt(plan.cues, index, e.altKey ? "durationMs" : "gapMs", dir * 100)
      if (patch) {
        pause()
        edit(selected, patch)
      }
    } else {
      const current = Math.max(index, 0)
      let next = current
      if (dir) next = index < 0 ? 0 : current + dir
      else if (key === "Home") next = 0
      else if (key === "End") next = plan.cues.length - 1
      else if (key === "ArrowUp" || key === "ArrowDown") {
        const track = tracks[rowOf[current] + (key === "ArrowUp" ? -1 : 1)]
        if (track) next = closest(track, plan.cues[current].startMs)
      } else if (key !== "Enter") return
      if (plan.cues[next]) select(plan.cues[next].lineId)
    }
    e.preventDefault()
    e.stopPropagation()
  }
  const cueKey = (n: number) => id + "-tt-" + n
  const previewCue = preview?.plan.cues[preview.index]
  return (
    <section className="tt-tracks" aria-label={t("ttTracks")}>
      <div className="tt-tools">
        <Rows3 size={15} />
        <strong className="ellipsis">{t("ttTracks")}</strong>
        <span>{count}</span>
        <Popover>
          <Button isIconOnly size="sm" variant="ghost" className="tool" aria-label={t("shortcuts")}>
            <Keyboard />
          </Button>
          <Popover.Content placement="top start">
            <Popover.Dialog className="tt-hint" aria-label={t("shortcuts")}>
              <Popover.Heading>{t("ttTracks")}</Popover.Heading>
              <p>{t("ttHint")}</p>
              <Popover.Heading>{t("ttRuler")}</Popover.Heading>
              <p>{t("ttSeekHint")}</p>
            </Popover.Dialog>
          </Popover.Content>
        </Popover>
        <span className="spacer" />
        <Icon label={t("zoomOut")} disabled={scale <= fit} run={() => changeZoom(scale / 1.65)}>
          <Minus />
        </Icon>
        <Icon label={t("zoomIn")} disabled={scale >= 1} run={() => changeZoom(scale * 1.65)}>
          <Plus />
        </Icon>
        <Icon label={t("fit")} run={() => changeZoom("fit")}>
          <Maximize />
        </Icon>
        <i />
        <Tooltip delay={400}>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={follow}
            aria-label={t("ttFollow")}
            className="tt-follow"
            onPress={() => toggle(!follow)}
          >
            <Crosshair />
            <span>{t("ttFollow")}</span>
          </Button>
          <Tooltip.Content>{t("ttFollow")}</Tooltip.Content>
        </Tooltip>
      </div>
      <div ref={scroll} className="tt-scroll" onScroll={read} tabIndex={-1}>
        <div
          style={{
            width: view.width + extent.nativeRange,
            height: Math.max(view.height, ruler + tracks.length * rowHeight),
          }}
        >
          <div
            className="tt-window"
            data-dense={rowHeight < 48}
            style={{ width: view.width, height: view.height }}
            ref={viewport}
            onPointerDown={begin}
            onPointerMove={(e) => pointer(e, false)}
            onPointerUp={(e) => pointer(e, true)}
            onPointerCancel={stop}
            onLostPointerCapture={stop}
          >
            <div className="tt-origin" style={{ width: label, height: ruler }}>
              {formatClock(position)}
            </div>
            <div
              className="tt-ruler"
              ref={cursor}
              style={{ left: label, height: ruler }}
              role="slider"
              aria-label={t("ttRuler")}
              aria-valuemin={0}
              aria-valuemax={plan.durationMs}
              aria-valuenow={Math.round(position)}
              aria-valuetext={formatClock(position)}
              aria-describedby={id + "-ruler"}
              tabIndex={0}
              onKeyDown={(e) => timelineKeys(e, true)}
            >
              {ticks.map((tick) => (
                <span key={tick.time} style={{ left: tick.x }} className={tick.label ? "major" : ""}>
                  {tick.x >= 0 && tick.x + tick.label.length * 7 + 4 <= width && tick.label}
                </span>
              ))}
            </div>
            <div className="tt-labels" style={{ top: ruler, width: label }} aria-hidden="true">
              {visible.map(({ lane, title, y, row, level, color }) => (
                <div
                  key={row}
                  title={title}
                  className="tt-name"
                  data-selected={row === rowOf[index]}
                  style={{ ...tint(color), top: y, height: rowHeight }}
                >
                  <i>{lane.kind === "action" ? <Film size={14} /> : <UserRound size={14} />}</i>
                  <span className="ellipsis">{title}</span>
                  <small>{level ? "·" + (level + 1) : lane.count}</small>
                </div>
              ))}
            </div>
            <div
              className="tt-body"
              role="listbox"
              aria-label={t("tmCues")}
              aria-orientation="horizontal"
              aria-describedby={id + "-help"}
              aria-activedescendant={shown ? cueKey(index) : undefined}
              ref={list}
              style={{ left: label, top: ruler }}
              tabIndex={0}
              onKeyDown={(e) => timelineKeys(e)}
              onClick={(e) => {
                const clip = (e.target as Element).closest<HTMLElement>("[data-tt-index]")
                if (clip) {
                  if (e.detail === 0) select(layout.cues[Number(clip.dataset.ttIndex)].lineId)
                } else {
                  pause()
                  seek(
                    clamp(
                      Math.round((left + e.clientX - e.currentTarget.getBoundingClientRect().left) / scale),
                      0,
                      plan.durationMs,
                    ),
                  )
                }
              }}
            >
              {ticks
                .filter((t) => t.label)
                .map((t) => (
                  <i key={t.time} aria-hidden="true" className="tt-grid" style={{ left: t.x }} />
                ))}
              <i className="tt-after" aria-hidden="true" style={{ left: layout.durationMs * scale - left }} />
              <ClipLayer
                visible={visible}
                rowHeight={rowHeight}
                selectedRow={rowOf[index]}
                scene={scene}
                index={index}
                left={left}
                width={width}
                scale={scale}
                id={id}
              />
              {visible.map((track) => {
                const c = layout.cues[closest(track, position)]
                if (position < c.startMs || position >= c.endMs) return null
                const x = Math.max(0, c.startMs * scale - left)
                const w = Math.min(width, c.endMs * scale - left) - x
                if (w <= 2) return null
                return (
                  <i
                    className="tt-elapsed"
                    key={track.row}
                    aria-hidden="true"
                    style={{
                      ...tint(track.color),
                      left: x,
                      top: track.y + 4,
                      width: w - 1,
                      height: rowHeight - 9,
                    }}
                  >
                    <i style={{ width: clamp(playX - x, 0, w - 1) }} />
                  </i>
                )
              })}
            </div>
            {playX >= 0 && playX <= width && (
              <i
                className="tt-head"
                data-right={playX > width - 7}
                style={{ left: clamp(label + playX, label, view.width - 1.5) }}
              />
            )}
            {preview && previewCue && (
              <div
                className="tt-feedback"
                role="status"
                style={{
                  left: clamp(
                    (preview.part === "durationMs" ? previewCue.endMs : previewCue.startMs) * scale -
                      left +
                      label -
                      70,
                    4,
                    view.width - 198,
                  ),
                }}
              >
                <span>
                  {t(preview.part === "durationMs" ? "tmSpan" : "tmGap")} · {preview.value}
                </span>
                <b>
                  {formatClock(previewCue.startMs)} – {formatClock(previewCue.endMs)}
                </b>
              </div>
            )}
          </div>
        </div>
      </div>
      <span className="tt-a11y" id={id + "-ruler"}>
        {t("ttSeekHint")}
      </span>
      <span className="tt-a11y" id={id + "-help"}>
        {t("ttHint")}
      </span>
    </section>
  )
}
