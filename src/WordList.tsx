import { useLayoutEffect, useRef, type ReactNode } from "react"
import { Button } from "@heroui/react"
import { ArrowRight } from "lucide-react"
import type { Kind } from "./model"
import type { Change } from "./wordReviewModel"
import { useT } from "./i18n"
import { Windowed } from "./Windowed"

export function WordContext({ changes }: { changes: NonNullable<Change["context"]> }) {
  const t = useT()
  return (
    <dl className="wr-context">
      {changes.map(([key, before, after]) => (
        <div key={key}>
          <dt>{t(key === "kind" ? "type" : key)}</dt>
          <dd>
            <span aria-label={t("wrSource")}>{(key === "kind" ? t(before as Kind) : before) || "—"}</span>
            <ArrowRight />
            <span aria-label={t("wrCurrent")}>{(key === "kind" ? t(after as Kind) : after) || "—"}</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function WordList<T extends { id: string | number }>({
  visible,
  at,
  confirm,
  show,
  label,
  children,
}: {
  visible: T[]
  at: number
  confirm: boolean
  show: (id: T["id"]) => void
  label: string
  children: (item: T) => ReactNode
}) {
  const row = visible[at]
  const list = useRef<HTMLElement>(null)
  const moveFocus = useRef(false)
  useLayoutEffect(() => {
    const pane = list.current
    const active = pane?.querySelector<HTMLElement>('.wr-row[aria-current="true"]')
    if (!pane || !active) return
    if (moveFocus.current) active.focus({ preventScroll: true })
    moveFocus.current = false
    active.scrollIntoView({ block: "nearest" })
    // When the list moves above the detail pane, keep the same edit in view
    // without pulling the document away from the reader's scroll position.
    const resize = new ResizeObserver(() => {
      const bounds = pane.getBoundingClientRect()
      const item = active.getBoundingClientRect()
      const top = pane.querySelector(".play-pages")?.getBoundingClientRect().bottom ?? bounds.top
      if (item.top < top) pane.scrollTop += item.top - top
      else if (item.bottom > bounds.bottom) pane.scrollTop += item.bottom - bounds.bottom
    })
    resize.observe(pane)
    return () => resize.disconnect()
  }, [row?.id, confirm])

  return (
    <section
      className="wr-list"
      ref={list}
      aria-label={label}
      onKeyDown={(event) => {
        if (!(event.target instanceof Element) || !event.target.closest(".wr-row")) return
        const dir = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0
        if (!dir) return
        event.preventDefault()
        if (visible[at + dir]) {
          moveFocus.current = true
          show(visible[at + dir].id)
        }
      }}
    >
      <Windowed
        items={visible}
        size={32}
        label={label}
        cursor={{ index: at, select: (first) => show(first.id) }}
      >
        {(item) => (
          <Button
            variant="ghost"
            key={item.id}
            className="wr-row"
            excludeFromTabOrder={row.id !== item.id}
            aria-current={row.id === item.id ? "true" : undefined}
            onPress={() => show(item.id)}
          >
            {children(item)}
          </Button>
        )}
      </Windowed>
    </section>
  )
}
