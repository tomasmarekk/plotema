import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { Button, Tooltip } from "@heroui/react"
import { Columns2, Unlink2, Link2Off, ArrowDown } from "lucide-react"
import { accelerator, mac } from "./shortcuts"
import type { Block } from "./model"
import { desktop } from "./api"
import { useT } from "./i18n"
import { dualLayout, nextPair, pairChange } from "./dualDialogue"
import { Popup } from "./ui"
import "./dual-dialogue.css"

const nativeMac = desktop && mac
export const dualShortcut = nativeMac ? accelerator("D") : mac ? "⌃⌥D" : "Ctrl Alt D"

export function readingRows(blocks: Block[], rows: ReactNode[]) {
  const { paired } = dualLayout(blocks)
  return rows.map((row, i) => {
    const pair = paired[i]
    if (!pair) return row
    if (pair.start !== i) return null
    return (
      <DualRow
        key={blocks[i].id}
        pageBreak={blocks[i].pageBreakBefore}
        left={rows.slice(i, pair.mid)}
        right={rows.slice(pair.mid, pair.end)}
      />
    )
  })
}

export function DualRow({
  left,
  right,
  split,
  pageBreak,
}: {
  left: ReactNode
  right: ReactNode
  split?: () => void
  pageBreak?: boolean
}) {
  const t = useT()
  return (
    <section className="dual-row" data-break={pageBreak} aria-label={t("dualTitle")}>
      <div className="dual-heading">
        <Columns2 size={13} />
        {t("dualTitle")}
        {split && (
          <Tooltip delay={400}>
            <Button size="sm" isIconOnly variant="ghost" aria-label={t("dualSplit")} onPress={split}>
              <Unlink2 size={13} />
            </Button>
            <Tooltip.Content>
              {t("dualSplit")} · {dualShortcut}
            </Tooltip.Content>
          </Tooltip>
        )}
      </div>
      <div className="dual-columns">
        <div className="dual-side" role="group" aria-label={t("dualLeft")}>
          {left}
        </div>
        <div className="dual-side" role="group" aria-label={t("dualRight")}>
          {right}
        </div>
      </div>
    </section>
  )
}

export function DualPending({ open }: { open: () => void }) {
  const t = useT()
  return (
    <Button className="dual-pending" size="sm" variant="ghost" onPress={open}>
      <Link2Off size={12} />
      {t("dualPending")}
    </Button>
  )
}

export function useDualDialogue(
  blocks: Block[],
  pick: (id: string) => void,
  focus: (id: string, offset?: number) => void,
  patch: (id: string, change: Partial<Block>) => void,
) {
  const t = useT()
  const layout = useMemo(() => dualLayout(blocks), [blocks])
  const [hint, explain] = useState<string>()
  const hintIndex = hint ? blocks.findIndex((b) => b.id === hint) : -1
  const pending = hintIndex >= 0 && layout.paused(hintIndex)
  const next = hintIndex >= 0 ? nextPair(layout, hintIndex) : -1

  // Emptying a speech or changing its speaker can switch between flat rows
  // and paired columns. React then creates a fresh textarea at the same ID.
  const caret = useRef<{
    input: HTMLTextAreaElement
    start: number
    end: number
    direction: HTMLTextAreaElement["selectionDirection"]
  } | null>(null)
  function remember(id: string) {
    const input = document.getElementById("b-" + id)
    if (input instanceof HTMLTextAreaElement)
      caret.current = {
        input,
        start: input.selectionStart,
        end: input.selectionEnd,
        direction: input.selectionDirection,
      }
  }
  useLayoutEffect(() => {
    const saved = caret.current
    caret.current = null
    if (!saved || saved.input.isConnected) return
    const input = document.getElementById(saved.input.id)
    if (input instanceof HTMLTextAreaElement && !document.querySelector('[aria-modal="true"]')) {
      input.focus()
      input.setSelectionRange(saved.start, saved.end, saved.direction)
    }
  }, [blocks])

  function toggle(index: number) {
    const target = blocks[index]
    if (!target) return
    const action = pairChange(layout, index)
    if (!action || action.label === "dualClear") {
      explain(target.id)
      return
    }
    const input = document.getElementById("b-" + target.id) as HTMLTextAreaElement | null
    const start = input?.selectionStart
    const end = input?.selectionEnd
    const direction = input?.selectionDirection
    patch(blocks[action.at].id, {
      dualWith: action.partner === undefined ? undefined : blocks[action.partner].id,
    })
    pick(target.id)
    requestAnimationFrame(() => {
      if (document.querySelector('[aria-modal="true"]')) return
      const area = document.getElementById("b-" + target.id) as HTMLTextAreaElement | null
      if (!area) return
      area.focus()
      area.setSelectionRange(start ?? 0, end ?? 0, direction)
    })
  }
  function shortcut(e: KeyboardEvent<HTMLTextAreaElement>, i: number) {
    if (e.shiftKey || e.getModifierState("AltGraph") || e.key.toLowerCase() !== "d") return false
    if (nativeMac ? !e.metaKey || e.ctrlKey || e.altKey : !e.ctrlKey || !e.altKey || e.metaKey) return false
    e.preventDefault()
    if (!e.repeat) toggle(i)
    return true
  }
  const dialog = hintIndex >= 0 && (
    <Popup title={t(pending ? "dualPending" : "dualTitle")} close={() => explain(undefined)}>
      <p>{t(pending ? "dualRecovery" : "dualHelp")}</p>
      <p className="dual-tip">{t("dualTiming")}</p>
      {pending ? (
        <Button
          variant="secondary"
          onPress={() => {
            patch(blocks[hintIndex].id, { dualWith: undefined })
            explain(undefined)
            pick(blocks[hintIndex].id)
            focus(blocks[hintIndex].id)
          }}
        >
          <Link2Off size={16} />
          {t("dualClear")}
        </Button>
      ) : (
        next >= 0 && (
          <Button
            variant="secondary"
            onPress={() => {
              explain(undefined)
              pick(blocks[next].id)
              focus(blocks[next].id, 0)
            }}
          >
            <ArrowDown size={16} />
            {t("dualNext")}
          </Button>
        )
      )}
    </Popup>
  )
  return { layout, toggle, explain, shortcut, dialog, remember }
}
