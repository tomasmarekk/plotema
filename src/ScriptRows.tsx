import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import type { Block } from "./model"
import { rowBounds, type DualLayout, type DualPair } from "./dualDialogue"
import { DualRow } from "./DualRow"

const groupSize = 12
const threshold = 96
type Props = {
  blocks: Block[]
  active: string
  layout: DualLayout
  split?: (pair: DualPair) => void
  children: (block: Block, index: number) => ReactNode
}

// Avoid constructing a textarea, menu and resize observer for every line of a
// long scene. Keep a continuous scroll surface. An explicit navigation target
// must exist before the parent's focus and selection effects run.
export function ScriptRows({ blocks, active, layout, split, children }: Props) {
  const selected = blocks.findIndex((b) => b.id === active)
  const canWindow = typeof IntersectionObserver !== "undefined"
  const lines = (start: number, end: number) => blocks.slice(start, end).map((b, j) => children(b, start + j))
  const column = (start: number, end: number) =>
    end - start > threshold && canWindow ? (
      <LongScene start={start} end={end} selected={selected}>
        {lines}
      </LongScene>
    ) : (
      lines(start, end)
    )
  function section(start: number, end: number) {
    const result: ReactNode[] = []
    for (let i = start; i < end;) {
      const pair = layout.paired[i]
      if (!pair) {
        result.push(children(blocks[i], i))
        i++
        continue
      }
      result.push(
        <DualRow
          key={"pair/" + blocks[pair.right].id}
          split={split ? () => split(pair) : undefined}
          left={column(i, pair.mid)}
          right={column(pair.mid, pair.end)}
        />,
      )
      i = pair.end
    }
    return result
  }
  if (blocks.length <= threshold || !canWindow) return section(0, blocks.length)
  return (
    <LongScene start={0} end={blocks.length} selected={selected} paired={layout.paired}>
      {section}
    </LongScene>
  )
}

function visibleRun(root: HTMLElement, pane: Element) {
  const area = pane.getBoundingClientRect(),
    box = root.getBoundingClientRect()
  if (box.bottom <= area.top || box.top >= area.bottom) return
  let lo = 0,
    hi = root.children.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (root.children[mid].getBoundingClientRect().bottom <= area.top) lo = mid + 1
    else hi = mid
  }
  const el = root.children[lo]
  if (el instanceof HTMLElement)
    return { el, top: el.getBoundingClientRect().top - box.top, scroll: pane.scrollTop }
}

function LongScene({
  start: offset,
  end: limit,
  selected,
  paired,
  children,
}: {
  start: number
  end: number
  selected: number
  paired?: DualLayout["paired"]
  children: (start: number, end: number) => ReactNode
}) {
  const list = useRef<HTMLDivElement>(null)
  const bounds = rowBounds(limit - offset, paired, groupSize)
  const count = bounds.length - 1
  const [{ visible, anchor }, show] = useState<{
    visible: ReadonlySet<number>
    anchor?: { el: HTMLElement; top: number; scroll: number }
  }>(() => ({ visible: new Set([0]) }))
  // Replacing an estimated run above the viewport can move a focused line by
  // several screens. Anchor relative to the run list, independently of any
  // simultaneous scene-level repositioning or user scroll.
  useLayoutEffect(() => {
    const root = list.current
    const pane = root?.closest<HTMLElement>(".page-scroll")
    if (!root || !pane || !anchor?.el.isConnected) return
    const shift = anchor.el.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.top
    if (Math.abs(shift) > 0.5) {
      // The browser may already have clamped scrollTop when the final
      // measured rows made this document shorter than the estimates.
      // A transient clamp can leave it below the final scroll limit.
      const limit = pane.scrollHeight - pane.clientHeight
      const clamped = shift < 0 && anchor.scroll > limit
      pane.scrollTop = (clamped ? anchor.scroll : pane.scrollTop) + shift
    }
  }, [anchor])
  const heights = useRef(new Map<number, number>())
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
        const anchor = pane && visibleRun(root, pane)
        show((previous) => {
          const next = new Set([...previous.visible].filter((i) => i < count))
          for (const [part, add] of changes)
            if (add) next.add(part)
            else next.delete(part)
          return next.size === previous.visible.size && [...next].every((i) => previous.visible.has(i))
            ? previous
            : { visible: next, anchor: anchor ?? undefined }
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
        const start = offset + bounds[part]
        const end = offset + bounds[part + 1]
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
            {live && children(start, end)}
          </div>
        )
      })}
    </div>
  )
}
