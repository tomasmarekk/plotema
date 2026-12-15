import { ListBox } from "@heroui/react"
import { useId, useLayoutEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { BookOpen, CornerDownLeft, MapPin, UserRound, Clapperboard, Bookmark, ArrowRight } from "lucide-react"
import { useT } from "./i18n"
import type { WritingSuggestion } from "./writingSuggestions"
import { writingLabels } from "./writingWords"
import "./writing-assist.css"

type Props = {
  input: HTMLTextAreaElement
  caret: number
  cursor: number
  rows: WritingSuggestion[]
  dismiss: () => void
  accept: (index: number) => void
}

// Native textareas expose offsets but no range geometry. Lay out a temporary
// text node with identical metrics, including the rest of the line for
// right-aligned transitions. No text is ever inserted in the real input.
function caretBox(input: HTMLTextAreaElement, offset: number) {
  const rect = input.getBoundingClientRect()
  const mirror = document.createElement("div")
  const style = getComputedStyle(input)
  for (const prop of [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-kerning",
    "font-variant-ligatures",
    "letter-spacing",
    "line-height",
    "text-transform",
    "text-align",
    "word-spacing",
    "word-break",
    "direction",
    "tab-size",
    "padding",
    "white-space",
  ])
    mirror.style.setProperty(prop, style.getPropertyValue(prop))
  Object.assign(mirror.style, {
    position: "fixed",
    left: "0",
    top: "0",
    margin: "0",
    visibility: "hidden",
    whiteSpace: style.whiteSpace === "break-spaces" ? "break-spaces" : "pre-wrap",
    overflowWrap: "break-word",
    width: input.clientWidth + "px",
    boxSizing: "border-box",
    pointerEvents: "none",
    unicodeBidi: "plaintext",
  })
  mirror.setAttribute("aria-hidden", "true")
  const node = document.createTextNode(input.value + "\u200b")
  mirror.appendChild(node)
  document.body.appendChild(mirror)
  try {
    const range = document.createRange()
    range.setStart(node, Math.min(offset, input.value.length))
    range.collapse(true)
    const pos = range.getBoundingClientRect()
    return {
      x: rect.left + pos.left - input.scrollLeft,
      y: rect.top + pos.top - input.scrollTop,
      height: pos.height || parseFloat(style.lineHeight),
    }
  } finally {
    mirror.remove()
  }
}

function glyph({ word }: WritingSuggestion) {
  if (word.term) return Bookmark
  if (word.source === "character") return UserRound
  if (word.kind === "place") return MapPin
  if (word.kind === "transition") return ArrowRight
  if (word.kind !== "phrase") return Clapperboard
  return BookOpen
}
export function SuggestionList({ input, caret, cursor, rows, accept, dismiss }: Props) {
  const t = useT(),
    id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const owner = input.closest(".workspace")
  useLayoutEffect(() => {
    const root = ref.current
    const pane = input.closest(".page-scroll")
    if (!root || !pane) return
    const update = () => {
      const point = caretBox(input, caret)
      const bounds = pane.getBoundingClientRect()
      const viewport = window.visualViewport
      const left = Math.max(viewport?.offsetLeft ?? 0, bounds.left) + 6
      const top = Math.max(viewport?.offsetTop ?? 0, bounds.top) + 4
      const right = Math.min(bounds.right, (viewport?.offsetLeft ?? 0) + (viewport?.width ?? innerWidth)) - 6
      const bottom =
        Math.min(bounds.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight)) - 4
      const above = point.y - top - 6
      const below = bottom - point.y - point.height - 6
      const flip = below < Math.min(285, rows.length * 39 + 44) && above > below
      const max = Math.min(314, flip ? above : below)
      const width = Math.min(352, right - left)
      if (max < 48 || width < 80 || point.y + point.height < top || point.y > bottom) {
        dismiss()
        return
      }
      root.toggleAttribute("data-compact", max < 126)
      root.style.width = Math.max(0, width) + "px"
      root.style.maxHeight = Math.max(0, max) + "px"
      root.style.left = Math.max(left, Math.min(point.x - 22, right - width)) + "px"
      root.style.top = (flip ? point.y - 6 : point.y + point.height + 6) + "px"
      root.style.transform = flip ? "translateY(-100%)" : "none"
    }
    update()
    let frame = 0
    function schedule() {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          update()
        })
    }
    const watch = new ResizeObserver(schedule)
    watch.observe(input)
    watch.observe(pane)
    pane.addEventListener("scroll", schedule)
    window.visualViewport?.addEventListener("resize", schedule)
    window.visualViewport?.addEventListener("scroll", schedule)
    window.addEventListener("resize", schedule)
    return () => {
      cancelAnimationFrame(frame)
      watch.disconnect()
      pane.removeEventListener("scroll", schedule)
      window.removeEventListener("resize", schedule)
      window.visualViewport?.removeEventListener("resize", schedule)
      window.visualViewport?.removeEventListener("scroll", schedule)
    }
  }, [input, caret, rows.length])
  useLayoutEffect(() => {
    const root = ref.current
    const list = root?.querySelector<HTMLElement>('[role="listbox"]')
    if (!list) return
    const selected = list.querySelector<HTMLElement>('[data-current="true"]')
    input.setAttribute("aria-autocomplete", "list")
    input.setAttribute("aria-controls", list.id || id)
    if (selected) {
      if (!selected.id) selected.id = id + "-row-" + cursor
      input.setAttribute("aria-activedescendant", selected.id)
      selected.scrollIntoView({ block: "nearest" })
    }
    return () => {
      for (const attribute of ["aria-controls", "aria-autocomplete", "aria-activedescendant"])
        input.removeAttribute(attribute)
    }
  })
  if (!owner) return null
  return createPortal(
    <div className="wc-overlay" ref={ref} onMouseDownCapture={(e) => e.preventDefault()}>
      {rows.length ? (
        <>
          <ListBox id={id} aria-label={t("wcSuggest")} onAction={(key) => accept(Number(key))}>
            {rows.map((row, i) => {
              const { word } = row
              const Glyph = glyph(row)
              const detail =
                word.detail ||
                t(
                  word.source === "wcCustom" || word.source === "wcDefault" || word.source === "wcScript"
                    ? writingLabels[word.kind]
                    : word.source,
                )
              return (
                <ListBox.Item
                  key={i}
                  id={String(i)}
                  textValue={word.text}
                  aria-label={word.text + " · " + detail}
                  className="wc-option"
                  data-current={cursor === i}
                >
                  <Glyph size={15} />
                  <span className="ellipsis wc-spelling" title={word.text} dir="auto">
                    {word.text}
                  </span>
                  {word.term?.shortcut && <kbd className="ellipsis">{word.term.shortcut}</kbd>}
                  <small className="ellipsis">{detail}</small>
                  {cursor === i && <CornerDownLeft size={13} aria-label={t("wcInsert")} />}
                </ListBox.Item>
              )
            })}
          </ListBox>
          <div className="wc-help">{t("wcHint")}</div>
        </>
      ) : (
        <span role="status" className="wc-help">
          {t("wcEmpty")}
        </span>
      )}
    </div>,
    owner,
  )
}
