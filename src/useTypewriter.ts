import { useLayoutEffect, useRef, type RefObject } from "react"
import { caretBox } from "./caretBox"
import "./typewriter.css"

type Mode = "off" | "upper" | "middle"
const navigation = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
])

function reveal(pane: HTMLElement, input: HTMLTextAreaElement, mode: Mode) {
  const visual = window.visualViewport
  const area = pane.getBoundingClientRect()
  const top = Math.max(area.top, visual?.offsetTop ?? 0)
  const bottom = Math.min(
    area.top + pane.clientHeight,
    (visual?.offsetTop ?? 0) + (visual?.height ?? innerHeight),
  )
  const height = bottom - top
  if (height <= 0) return

  const box = input.getBoundingClientRect()
  if (!box.height || (mode === "off" && box.top >= top && box.bottom <= bottom)) return
  // With ordinary scrolling the browser and the editor already bring a
  // short field into view. A delayed selectionchange or resize after the
  // writer scrolls away must not pull that whole field back on screen.
  if (mode === "off" && box.height <= height && (box.bottom <= top || box.top >= bottom)) return
  const offset = input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd
  const line = parseFloat(getComputedStyle(input).lineHeight) || 20
  // The overwhelmingly common case (appending text) needs no mirror at all.
  // For interior offsets we need the real soft wraps, including dual columns.
  let center: number
  if (!offset) center = box.top + line / 2
  else if (offset === input.value.length) center = box.bottom - line / 2
  else {
    const point = caretBox(input, offset)
    center = point.y + point.height / 2
  }

  const margin = Math.min(height / 2, line / 2 + 3)
  const target =
    mode === "off"
      ? Math.max(top + margin, Math.min(bottom - margin, center))
      : top + height * (mode === "upper" ? 1 / 3 : 1 / 2)
  const delta = center - target
  if (Math.abs(delta) > (mode === "off" ? 1 : line * 0.4)) pane.scrollTop += delta
}

// Follow an edit or a deliberate caret move. Never follow scrolling itself:
// the author can look away from the insertion point for as long as needed.
export function useTypewriter(ref: RefObject<HTMLElement | null>, mode: Mode, sceneId: string) {
  // Focusing a neighbouring scene switches the active manuscript between
  // pointerdown and pointerup. Keep that gesture across controller changes.
  const pointing = useRef(false)
  useLayoutEffect(() => {
    const pane = ref.current?.querySelector<HTMLElement>(".page-scroll")
    if (!pane) return
    if (mode !== "off") pane.dataset.typewriter = mode
    return () => {
      delete pane.dataset.typewriter
    }
  }, [ref, mode])

  useLayoutEffect(() => {
    const pane = ref.current?.querySelector<HTMLElement>(".page-scroll")
    if (!pane) return
    const events = new AbortController()
    const options = { signal: events.signal, capture: true }
    let frame = 0
    let composing = false
    let following = false
    let last: HTMLTextAreaElement | undefined
    let offset = -1
    let end = -1
    let direction = ""

    const current = () => {
      const field = document.activeElement
      if (
        field instanceof HTMLTextAreaElement &&
        pane.contains(field) &&
        field.matches(".manuscript .screenplay textarea")
      )
        return field
    }
    function remember(input: HTMLTextAreaElement) {
      last = input
      offset = input.selectionStart
      end = input.selectionEnd
      direction = input.selectionDirection
    }
    function cancel() {
      cancelAnimationFrame(frame)
      frame = 0
      following = false
    }
    const schedule = () => {
      if (frame || pointing.current || composing || !current()) return
      following = true
      frame = requestAnimationFrame(() => {
        frame = 0
        const input = current()
        if (!input || input.closest("[data-composing]") || pointing.current || composing) return
        remember(input)
        reveal(pane, input, mode)
      })
    }

    pane.addEventListener(
      "pointerdown",
      (e) => {
        cancel()
        pointing.current = e.target instanceof HTMLTextAreaElement
      },
      options,
    )
    function release() {
      if (!pointing.current) return
      pointing.current = false
      const input = current()
      if (input) remember(input)
    }
    document.addEventListener("pointerup", release, options)
    document.addEventListener("pointercancel", release, options)
    window.addEventListener("blur", release, { signal: events.signal })
    const manual = () => {
      cancel()
      const input = current()
      if (input) remember(input)
    }
    pane.addEventListener("wheel", manual, { ...options, passive: true })
    pane.addEventListener("touchmove", manual, { ...options, passive: true })
    pane.addEventListener("focusin", schedule, options)
    pane.addEventListener(
      "focusout",
      () => {
        cancel()
        composing = false
        last = undefined
      },
      options,
    )
    pane.addEventListener(
      "compositionstart",
      () => {
        composing = true
        cancel()
      },
      options,
    )
    pane.addEventListener(
      "compositionend",
      () => {
        composing = false
        schedule()
      },
      options,
    )
    pane.addEventListener(
      "input",
      (e) => {
        if (!(e as InputEvent).isComposing) schedule()
      },
      options,
    )
    pane.addEventListener(
      "keydown",
      (e) => {
        if (!e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && navigation.has(e.key)) schedule()
      },
      options,
    )
    // Includes assistive technology and programmatic selection after a jump
    // from Search, review or navigation history.
    document.addEventListener(
      "selectionchange",
      () => {
        const input = current()
        if (
          !input ||
          (input === last &&
            offset === input.selectionStart &&
            end === input.selectionEnd &&
            direction === input.selectionDirection)
        )
          return
        schedule()
      },
      options,
    )
    const resize = () => {
      if (following) schedule()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(pane)
    window.visualViewport?.addEventListener("resize", resize, options)
    schedule()
    return () => {
      cancel()
      events.abort()
      observer.disconnect()
    }
  }, [ref, mode, sceneId])
}
