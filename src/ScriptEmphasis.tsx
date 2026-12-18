import { Button, Popover, Tooltip } from "@heroui/react"
import { Bold, Italic, Underline, RemoveFormatting, Type } from "lucide-react"
import { useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react"
import { accelerator } from "./shortcuts"
import { useT } from "./i18n"
import type { Block } from "./model"
import {
  boundary,
  copyEmphasis,
  editSpan,
  flags,
  formatRange,
  readEmphasis,
  sameEmphasis,
  sharedStyle,
  spliceMarks,
  type Format,
} from "./emphasis"
import "./emphasis.css"

const actions = [
  ["bold", Bold, "B"],
  ["italic", Italic, "I"],
  ["underline", Underline, "U"],
  ["clearFormatting", RemoveFormatting, ""],
] as const

type Draft = { id: string; text: string; offset: number; style: number }
type Patch = (id: string, change: Partial<Block>, editing?: boolean) => void

// Keep the native textarea as the sole input. Selection, IME, spelling,
// quote anchors and navigation all refer to the unadorned source string.
export function useScriptEmphasis(block: Block | undefined, patch: Patch, sceneId: string) {
  const [mask, display] = useState(0)
  const pending = useRef<Draft | undefined>(undefined)
  const range = useRef<{ input: HTMLTextAreaElement; start: number; end: number; value: string } | undefined>(
    undefined,
  )
  const paper = useRef<HTMLDivElement>(null)
  function current() {
    return block && (document.getElementById("b-" + block.id) as HTMLTextAreaElement | null)
  }
  function sync() {
    const input = current()
    if (!input || !block) {
      pending.current = undefined
      display(0)
      return
    }
    const { selectionStart: start, selectionEnd: end } = input
    const draft = pending.current
    if (
      draft &&
      (draft.id !== block.id || draft.text !== block.text || draft.offset !== start || end !== start)
    )
      pending.current = undefined
    display(pending.current?.style ?? sharedStyle(block.emphasis, start, end))
  }
  // A completion is a separate undo step. Restore the insertion point
  // before sync inspects it, including when a paired speech remounts.
  const completion = useRef<{ id: string; text: string; offset: number } | undefined>(undefined)
  useLayoutEffect(() => {
    const next = completion.current
    if (!next) return
    completion.current = undefined
    const input = current()
    if (!input || block?.id !== next.id || input.value !== next.text || document.activeElement !== input)
      return
    input.setSelectionRange(next.offset, next.offset)
  }, [block])
  function complete(b: Block, start: number, end: number, insert: string) {
    if (
      !block ||
      b.id !== block.id ||
      b.text !== block.text ||
      !boundary(b.text, start) ||
      !boundary(b.text, end)
    )
      return
    const draft = pending.current
    const keep =
      draft && draft.id === b.id && draft.text === b.text && draft.offset === end ? draft.style : undefined
    const text = b.text.slice(0, start) + insert + b.text.slice(end)
    // Keep the formatting of already typed letters when only a suffix is
    // inserted. A deliberately enabled caret style applies to new text only.
    const retain = insert.startsWith(b.text.slice(start, end)) ? end - start : 0
    const emphasis = spliceMarks(
      b.emphasis,
      start + retain,
      end,
      insert.length - retain,
      keep ?? sharedStyle(b.emphasis, start, end),
    )
    const offset = start + insert.length
    range.current = undefined
    pending.current = keep === undefined ? undefined : { id: b.id, text, offset, style: keep }
    completion.current = { id: b.id, text, offset }
    patch(b.id, { text, emphasis })
  }
  useLayoutEffect(() => {
    sync()
    // Native selections from accessibility tools and setSelectionRange
    // need not involve the pointer or keyboard events React tracks.
    const root = paper.current!
    function selected() {
      if (document.activeElement === current()) sync()
    }
    root.addEventListener("select", selected)
    document.addEventListener("selectionchange", selected)
    return () => {
      root.removeEventListener("select", selected)
      document.removeEventListener("selectionchange", selected)
    }
  }, [block])
  useLayoutEffect(() => {
    const root = paper.current!
    function before(e: Event) {
      const input = e.target
      if (input instanceof HTMLTextAreaElement)
        range.current = { input, start: input.selectionStart, end: input.selectionEnd, value: input.value }
    }
    root.addEventListener("beforeinput", before)
    return () => root.removeEventListener("beforeinput", before)
  }, [sceneId])

  function toggle(key: Format) {
    const input = current()
    if (!input || !block || input.value !== block.text) return
    const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = input
    if (!boundary(block.text, start) || !boundary(block.text, end)) return
    if (start === end) {
      const style = key === "clearFormatting" ? 0 : mask ^ flags[key]
      pending.current = { id: block.id, text: block.text, offset: start, style }
      display(style)
    } else {
      pending.current = undefined
      const emphasis = formatRange(block.emphasis, start, end, key)
      if (!sameEmphasis(block.emphasis, emphasis)) patch(block.id, { emphasis })
      display(sharedStyle(emphasis, start, end))
    }
    input.focus({ preventScroll: true })
    input.setSelectionRange(start, end, direction)
  }

  function shortcut(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey)) return false
    const action = actions.find(([, , k]) => k && k === e.key.toUpperCase())
    if (!action) return false
    e.preventDefault()
    if (!e.repeat) toggle(action[0])
    return true
  }

  function edit(b: Block, text: string, input: HTMLTextAreaElement) {
    const prior = range.current
    range.current = undefined
    const draft = pending.current
    if (!draft && !b.emphasis?.length) {
      patch(b.id, { text }, true)
      return
    }
    const selection =
      prior?.input === input && prior.value === b.text ? ([prior.start, prior.end] as const) : undefined
    const { start, end, length } = editSpan(b.text, text, input.selectionEnd, selection)
    const style =
      draft && draft.id === b.id && draft.text === b.text && draft.offset === start && start === end
        ? draft.style
        : undefined
    const emphasis = spliceMarks(b.emphasis, start, end, length, style)
    pending.current = style === undefined ? undefined : { id: b.id, text, offset: start + length, style }
    patch(b.id, { text, emphasis }, true)
  }

  function clipboard(e: ClipboardEvent<HTMLDivElement>) {
    const input = current()
    if (!block || !input || e.target !== input || input.value !== block.text) return
    const { selectionStart: start, selectionEnd: end } = input
    if (!boundary(block.text, start) || !boundary(block.text, end)) return
    const paste = e.type === "paste"
    const payload = paste ? readEmphasis(e.clipboardData) : undefined
    if (paste ? !payload : !copyEmphasis(e.clipboardData, block, start, end)) return
    e.preventDefault()
    if (e.type === "copy") return
    const insert = payload?.text ?? ""
    const text = block.text.slice(0, start) + insert + block.text.slice(end)
    const emphasis = spliceMarks(block.emphasis, start, end, insert.length, payload?.marks ?? 0)
    pending.current = undefined
    range.current = undefined
    patch(block.id, { text, emphasis })
    const pos = start + insert.length
    requestAnimationFrame(() => {
      if (input.isConnected && document.activeElement === input && input.value === text)
        input.setSelectionRange(pos, pos)
    })
  }
  return {
    edit,
    complete,
    shortcut,
    tools: { mask, toggle },
    paper: { ref: paper, onSelect: sync, onCopy: clipboard, onCut: clipboard, onPaste: clipboard },
  }
}

export function EmphasisTools({
  mask,
  toggle,
  compact,
}: ReturnType<typeof useScriptEmphasis>["tools"] & { compact: boolean }) {
  const t = useT()
  const [open, show] = useState(false)
  const controls = actions.map(([key, Glyph, letter]) => {
    const pressed = key === "clearFormatting" ? undefined : !!(mask & flags[key])
    const shortcut = letter ? accelerator(letter) : ""
    return (
      <Tooltip key={key} delay={400}>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          className={"tool" + (pressed ? " chosen" : "")}
          aria-label={t(key)}
          aria-pressed={pressed}
          aria-keyshortcuts={letter ? "Control+" + letter + " Meta+" + letter : undefined}
          onPress={() => {
            if (open) {
              show(false)
              requestAnimationFrame(() => toggle(key))
            } else toggle(key)
          }}
        >
          <Glyph />
        </Button>
        <Tooltip.Content>
          {t(key)}
          {shortcut && " · " + shortcut}
        </Tooltip.Content>
      </Tooltip>
    )
  })
  return !compact ? (
    <div role="group" aria-label={t("emphasis")} className="emphasis-tools">
      {controls}
    </div>
  ) : (
    <Popover isOpen={open} onOpenChange={show}>
      <Button
        isIconOnly
        size="sm"
        variant="ghost"
        className={"tool emphasis-compact" + (mask ? " chosen" : "")}
        aria-label={t("emphasis")}
      >
        <Type />
      </Button>
      <Popover.Content placement="bottom" isNonModal>
        <Popover.Dialog className="emphasis-options" aria-label={t("emphasis")}>
          {controls}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  )
}
