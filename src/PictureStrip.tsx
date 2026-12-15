import { useLayoutEffect, useRef, useState, useMemo, type PointerEvent } from "react"
import { Maximize, Minus, Plus, ScanLine } from "lucide-react"
import { useT } from "./i18n"
import { Icon } from "./ui"
import { number } from "./model"
import { formatClock, type TimingPlan } from "./timing"
import { timeBands, maximumMs, type Frame, type Track } from "./pictureTrack"

type Drag = { id: number; frame: Frame; at: number; ms: number }
type Props = {
  track: Track
  plan: TimingPlan
  position: number
  playing: boolean
  seek: (ms: number) => void
  trim: (f: Frame, ms: number) => void
  pause: () => void
}
const steps = [
  10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 1800000,
  3600000, 7200000, 21600000, 86400000,
]
export function PictureStrip({ track, plan, position, playing, seek, trim, pause }: Props) {
  const t = useT(),
    view = useRef<HTMLDivElement>(null)
  const [zoom, set] = useState(1),
    [viewport, resize] = useState(700),
    [origin, scroll] = useState(0)
  const [drag, dragging] = useState<Drag>()
  const duration = Math.max(plan.durationMs, track.duration, 1)
  const width = Math.min(viewport * zoom, 4000000),
    scale = width / duration
  const current = track.at(position)
  const x = position * scale
  const interval = steps.find((n) => n * scale > 77) ?? Math.ceil(duration / 4)
  const offset = Math.max(0, origin - 120),
    right = origin + viewport + 120
  const visible = useMemo(() => {
    const start = Math.floor(offset / interval / scale) * interval
    const ticks = Array.from(
      { length: Math.min(200, Math.ceil((right - offset) / (interval * scale)) + 1) },
      (_, i) => start + i * interval,
    ).filter((v) => v < duration)
    const frames = timeBands(track.frames, scale, offset, right)
    const cues = timeBands(plan.cues, scale, offset, right)
    return { ticks, frames, cues }
  }, [origin, viewport, scale, track, plan, interval, duration])
  const holdLabel = t("sbHold"),
    trimLabel = t("sbTrim")
  const segments = useMemo(
    () => (
      <>
        {visible.ticks.map((ms) => (
          <span className="sb-tick" key={ms} style={{ left: ms * scale }}>
            {formatClock(ms).replace(/\.000$/, "")}
          </span>
        ))}
        {visible.frames.map(({ first: f, start, end, count }) => {
          const size = Math.max(1, end - start)
          return (
            <div
              key={f.panel.id}
              className="sb-cell"
              data-picked={
                current !== undefined && f.index <= current.index && current.index < f.index + count
              }
              data-first={!f.p}
              data-odd={f.s % 2 === 1}
              style={{ left: start, width: size }}
              title={f.panel.action || f.shot.title || formatClock(f.start)}
            >
              {size > 56 && (
                <b>
                  {number(f.s)}.{number(f.p)}
                </b>
              )}
              {size > 85 && (
                <span className="ellipsis">{f.shot.title || f.panel.action || f.shot.framing}</span>
              )}
              {size > 18 && <i data-trim={f.index} title={trimLabel} />}
            </div>
          )
        })}
        {track.duration < duration && (
          <span className="sb-hold" title={holdLabel} style={{ left: track.duration * scale }}>
            <span className="ellipsis">{holdLabel}</span>
          </span>
        )}
        {visible.cues.map(({ first: c, start, end, count }) => (
          <span
            key={c.lineId}
            title={count === 1 ? c.text : undefined}
            className="sb-voice"
            style={{ left: start, width: Math.max(1, end - start), paddingInline: end - start < 24 ? 0 : 6 }}
          >
            {end - start > 28 && count === 1 ? c.text.slice(0, 512) : null}
          </span>
        ))}
      </>
    ),
    [visible, scale, current, holdLabel, trimLabel, track.duration, duration],
  )
  useLayoutEffect(() => {
    const box = view.current!
    const update = () => resize(Math.max(1, box.clientWidth))
    const observer = new ResizeObserver(update)
    observer.observe(box)
    update()
    return () => observer.disconnect()
  }, [])
  function focus() {
    const el = view.current!
    el.scrollLeft = x - el.clientWidth / 2
  }
  useLayoutEffect(() => {
    focus()
  }, [zoom, viewport])
  useLayoutEffect(() => {
    const el = view.current!
    if (x > el.scrollLeft + el.clientWidth || x < el.scrollLeft)
      el.scrollLeft = x - el.clientWidth * (playing ? 0.12 : 0.5)
  }, [position, scale, playing])
  function time(e: PointerEvent) {
    const el = view.current!
    return Math.max(
      0,
      Math.min(duration, Math.round((e.clientX - el.getBoundingClientRect().left + el.scrollLeft) / scale)),
    )
  }
  function length(d: Drag, e: PointerEvent) {
    return Math.max(1, Math.min(maximumMs, d.frame.panel.durationMs + Math.round((e.clientX - d.at) / scale)))
  }
  return (
    <section className="sb-strip" aria-label={t("sbStrip")}>
      <div className="row sb-strip-tools">
        <strong>{t("sbStrip")}</strong>
        <time>{formatClock(track.duration)}</time>
        {track.duration !== plan.durationMs && (
          <small className="ellipsis">
            {t(track.duration < plan.durationMs ? "sbHold" : "sbTail")} ·{" "}
            {formatClock(Math.abs(plan.durationMs - track.duration))}
          </small>
        )}
        <span className="spacer" />
        <Icon label={t("sbFocus")} run={focus}>
          <ScanLine />
        </Icon>
        <Icon label={t("sbZoom") + " −"} disabled={zoom === 1} run={() => set(zoom / 2)}>
          <Minus />
        </Icon>
        <Icon label={t("sbFit")} run={() => set(1)}>
          <Maximize />
        </Icon>
        <Icon
          label={t("sbZoom") + " +"}
          disabled={zoom >= 4096 || width >= 4000000}
          run={() => set(zoom * 2)}
        >
          <Plus />
        </Icon>
      </div>
      <div ref={view} className="sb-viewport" onScroll={(e) => scroll(e.currentTarget.scrollLeft)}>
        <div
          className="sb-scale"
          style={{ width }}
          role="slider"
          aria-label={t("sbStrip")}
          aria-valuenow={position}
          aria-valuetext={formatClock(position)}
          aria-valuemin={0}
          aria-valuemax={duration}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.ctrlKey || e.metaKey || e.altKey || !current) return
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault()
              pause()
              const inc = e.key === "ArrowLeft" ? -1 : 1
              if (e.shiftKey)
                trim(current, Math.min(maximumMs, Math.max(1, current.panel.durationMs + 100 * inc)))
              else seek(track.frames[current.index + inc]?.start ?? (inc > 0 ? duration : 0))
            } else if (e.key === "Home" || e.key === "End") {
              e.preventDefault()
              seek(e.key === "Home" ? 0 : duration)
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return
            e.currentTarget.focus({ preventScroll: true })
            e.currentTarget.setPointerCapture(e.pointerId)
            const index = (e.target as HTMLElement).dataset.trim
            const frame = index !== undefined ? track.frames[Number(index)] : undefined
            if (frame) {
              pause()
              dragging({ id: e.pointerId, frame, at: e.clientX, ms: frame.panel.durationMs })
            } else seek(time(e))
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            if (drag?.id === e.pointerId) dragging({ ...drag, ms: length(drag, e) })
            else seek(time(e))
          }}
          onPointerUp={(e) => {
            if (drag?.id === e.pointerId) {
              trim(drag.frame, length(drag, e))
              dragging(undefined)
            }
          }}
          onLostPointerCapture={() => dragging(undefined)}
        >
          {segments}
          <div className="sb-cursor" style={{ left: Math.min(width - 1, x) }} />
          {drag && (
            <div
              className="sb-cursor sb-trimming"
              style={{ left: Math.min(width - 1, (drag.frame.start + drag.ms) * scale) }}
            >
              <span>{formatClock(drag.ms)}</span>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
