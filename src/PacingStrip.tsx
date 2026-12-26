import { Button } from "@heroui/react"
import { resolution, type Axis } from "./pacingModel"
import "./storyPacing.css"

export function PacingStrip({
  axis,
  bars,
  ticks,
  label,
  select,
  move,
}: {
  axis: Axis
  bars: string
  ticks: string
  label: string
  select?: () => void
  move: (at: number) => void
}) {
  return (
    <Button
      variant="ghost"
      className="pc-strip"
      aria-label={label}
      onPress={(e) => {
        select?.()
        if (e.pointerType === "mouse" || e.pointerType === "touch" || e.pointerType === "pen")
          move(axis.locate(e.x / Math.max(1, e.target.getBoundingClientRect().width)))
      }}
    >
      <span className="pc-window" />
      <svg aria-hidden="true" viewBox={"0 0 " + resolution + " 20"} preserveAspectRatio="none">
        <path d={bars} strokeWidth="10" />
        <path d={ticks} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="pc-hair" />
      <span className="pc-probe" />
    </Button>
  )
}
