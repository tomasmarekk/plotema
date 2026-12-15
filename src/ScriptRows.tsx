import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import type { Block } from "./model"

const groupSize = 12
const threshold = 96
type Props = { blocks: Block[]; active: string; children: (block: Block, index: number) => ReactNode }

// Avoid constructing a textarea, menu and resize observer for every line of a
// long scene. Keep a continuous scroll surface. An explicit navigation target
// must exist before the parent's focus and selection effects run.
export function ScriptRows(props: Props) {
  if (props.blocks.length <= threshold || typeof IntersectionObserver === "undefined")
    return props.blocks.map(props.children)
  return <LongScene {...props} />
}

function LongScene({ blocks, active, children }: Props) {
  const list = useRef<HTMLDivElement>(null)
  const count = Math.ceil(blocks.length / groupSize)
  const [visible, show] = useState<ReadonlySet<number>>(() => new Set([0]))
  const heights = useRef(new Map<number, number>())
  const selected = blocks.findIndex((b) => b.id === active)
  useLayoutEffect(() => {
    const root = list.current!
    const pane = root.closest(".page-scroll")
    const watch = new IntersectionObserver(
      (entries) => {
        const changes = new Map<number, boolean>()
        for (const entry of entries) {
          const node = entry.target as HTMLElement
          const part = Number(node.dataset.part)
          if (!entry.isIntersecting && node.childElementCount && entry.boundingClientRect.height > 0) {
            heights.current.set(part, entry.boundingClientRect.height)
          }
          changes.set(part, entry.isIntersecting)
        }
        show((previous) => {
          const next = new Set([...previous].filter((i) => i < count))
          for (const [part, add] of changes)
            if (add) next.add(part)
            else next.delete(part)
          return next.size === previous.size && [...next].every((i) => previous.has(i)) ? previous : next
        })
      },
      { root: pane, rootMargin: "440px 0px" },
    )
    for (const node of root.children) watch.observe(node)
    return () => watch.disconnect()
  }, [count])
  return (
    <div ref={list} className="script-runs">
      {Array.from({ length: count }, (_, part) => {
        const start = part * groupSize
        const end = Math.min(blocks.length, start + groupSize)
        // Retain neighbours across boundaries for keyboard and IME navigation.
        const live = visible.has(part) || (selected >= 0 && selected >= start - 1 && selected <= end)
        const height = heights.current.get(part)
        return (
          <div
            key={part}
            data-part={part}
            aria-hidden={!live || undefined}
            style={{
              display: "flow-root",
              height: live ? undefined : (height ?? (end - start) * 3.95 + "em"),
            }}
          >
            {live && blocks.slice(start, end).map((b, j) => children(b, start + j))}
          </div>
        )
      })}
    </div>
  )
}
