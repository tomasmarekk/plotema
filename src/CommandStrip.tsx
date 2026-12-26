import { useRef, useState, type ReactNode } from "react"
import { ScrollShadow } from "@heroui/react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { useT } from "./i18n"
import { Icon } from "./ui"
import "./commandStrip.css"

export function CommandStrip({ children, className = "pg-toolbar" }: { children: ReactNode; className?: string }) {
  const t = useT()
  const bar = useRef<HTMLDivElement>(null)
  const [edges, show] = useState("none")
  function move(direction: number) {
    const row = bar.current
    if (row) row.scrollLeft += direction * Math.max(1, row.clientWidth - 96)
  }
  return (
    <div className="pg-commands">
      {(edges === "both" || edges === "left") && (
        <Icon className="pg-back" label={t("pgToolsBack")} run={() => move(-1)}>
          <ChevronLeft />
        </Icon>
      )}
      <ScrollShadow
        ref={bar}
        orientation="horizontal"
        size={48}
        hideScrollBar
        className={"pg-strip " + className}
        onVisibilityChange={show}
        onFocusCapture={(event) => {
          const item = event.target.closest("button, .pg-query")
          if (item) item.scrollIntoView({ block: "nearest", inline: "nearest" })
        }}
      >
        {children}
      </ScrollShadow>
      {(edges === "both" || edges === "right") && (
        <Icon className="pg-forward" label={t("pgToolsNext")} run={() => move(1)}>
          <ChevronRight />
        </Icon>
      )}
    </div>
  )
}
