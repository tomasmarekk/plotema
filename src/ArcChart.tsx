import { Button, Tooltip } from "@heroui/react"
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { TriangleAlert } from "lucide-react"
import { level, sceneName, type ArcScene, type ArcVisit } from "./characterArc"
import { sceneLabel } from "./model"
import { useT } from "./i18n"

type Props<V extends ArcVisit<ArcScene>> = {
  rows: V[]
  peer?: V[]
  peerName?: string
  position: number
  move: (i: number) => void
  edit: (v: V) => void
  zoom: number
  path: boolean
}
const y = (n: number) => 50 - n * 8
export function ArcChart<V extends ArcVisit<ArcScene>>({
  rows,
  peer,
  peerName,
  position,
  move,
  edit,
  zoom,
  path,
}: Props<V>) {
  const t = useT(),
    fill = useId()
  const ref = useRef<HTMLDivElement>(null)
  const [width, size] = useState(550)
  const focus = useRef(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // Lay out the first set of targets before pointer and keyboard input.
    size(el.getBoundingClientRect().width)
    const observer = new ResizeObserver(([entry]) => size(entry.contentRect.width))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!focus.current) return
    focus.current = false
    ref.current?.querySelector<HTMLButtonElement>("[aria-current=true]")?.focus({ preventScroll: true })
  }, [position])
  const count = Math.max(2, Math.floor(width / zoom))
  const left = Math.max(0, Math.min(rows.length - count, position - Math.floor(count / 2)))
  const visible = rows.slice(left, left + count)
  const span = 100 / (visible.length + 0.5)
  const x = (i: number) => (i + 1) * span
  function coordinates(data: V[]) {
    let points = "0," + y(data[left].before)
    for (let i = 0; i < visible.length; i++) points += " " + x(i) + "," + y(data[left + i].after)
    return points + " 100," + y(data[left + visible.length - 1].after)
  }
  const points = coordinates(rows)
  function key(e: KeyboardEvent, v: V) {
    const at = v.step
    const destination: Record<string, number> = {
      ArrowLeft: at - 1,
      ArrowRight: at + 1,
      Home: 0,
      End: rows.length - 1,
      PageUp: at - count,
      PageDown: at + count,
    }
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
    if (e.key === "Enter") {
      e.preventDefault()
      edit(v)
      return
    }
    if (!Object.hasOwn(destination, e.key)) return
    e.preventDefault()
    const next = Math.max(0, Math.min(rows.length - 1, destination[e.key]))
    if (next !== position) {
      focus.current = true
      move(next)
    }
  }
  return (
    <div className="ca-chart" aria-label={t("caChart")} role="group">
      <div ref={ref} className="ca-plot">
        {[5, 2, 0, -2, -5].map((n) => (
          <div key={n} className={"ca-rule" + (!n ? " ca-middle" : "")} style={{ top: y(n) + "%" }}>
            <small>{level(n)}</small>
          </div>
        ))}
        <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none">
          <defs>
            <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--ca-color)" stopOpacity=".19" />
              <stop offset="100%" stopColor="var(--ca-color)" stopOpacity=".01" />
            </linearGradient>
          </defs>
          <polygon points={points + " 100,100 0,100"} fill={"url(#" + fill + ")"} />
          {peer && (
            <polyline
              vectorEffect="non-scaling-stroke"
              stroke="var(--ca-peer)"
              strokeWidth="1.8"
              strokeDasharray="5 4"
              fill="none"
              points={coordinates(peer)}
            />
          )}
          <polyline
            vectorEffect="non-scaling-stroke"
            stroke="var(--ca-color)"
            strokeWidth="2.25"
            fill="none"
            points={points}
            strokeLinejoin="round"
          />
        </svg>
        <i aria-hidden className="ca-dot ca-in" style={{ top: y(visible[0].before) + "%" }} />
        {visible.map((row, i) => {
          const current = row.step === position
          const comparison = peer?.[row.step]
          const title = [
            sceneName(row.scene, row.index),
            row.point?.title ?? t("caCarry"),
            level(row.before) + " → " + level(row.after),
            row.mismatch ? t("caMismatch") : "",
            comparison
              ? [
                  peerName,
                  comparison.point?.title,
                  level(comparison.before) + " → " + level(comparison.after),
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "",
          ]
            .filter(Boolean)
            .join(" · ")
          const below =
            comparison && Math.abs(comparison.after - row.after) === 1
              ? comparison.after > row.after
              : row.after < 0
          return (
            <Tooltip key={row.step} delay={350}>
              <Button
                variant="ghost"
                className="ca-column"
                excludeFromTabOrder={!current}
                aria-current={current || undefined}
                aria-label={title}
                style={{ left: x(i) - span / 2 + "%", width: span + "%" }}
                onKeyDown={(e) => key(e, row)}
                onPress={() => move(row.step)}
              >
                {comparison && (
                  <i aria-hidden className="ca-dot ca-second" style={{ top: y(comparison.after) + "%" }} />
                )}
                <i
                  aria-hidden
                  className={"ca-dot" + (row.point ? "" : " ca-in")}
                  style={{ top: y(row.after) + "%" }}
                />
                {(current || row.point) && (
                  <span className="ca-score" style={{ top: y(row.after) + "%" }} data-below={below}>
                    {level(row.after)}
                  </span>
                )}
                <span className="ca-caption">
                  {row.mismatch && <TriangleAlert size={12} />}
                  {path ? row.step + 1 : sceneLabel(row.scene, row.index)}
                </span>
              </Button>
              <Tooltip.Content className="ca-tip">{title}</Tooltip.Content>
            </Tooltip>
          )
        })}
      </div>
    </div>
  )
}
