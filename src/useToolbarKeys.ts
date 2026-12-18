import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from "react"

function returnToText(root: Element, field: HTMLElement | null) {
  if (field && root.contains(field)) field.focus()
  else root.querySelector<HTMLElement>(".manuscript textarea")?.focus()
}

// Keep the native selection while the user visits a toolbar. Ignore events
// from portalled menus and dialogs, which have their own Escape handling.
export function useToolbarKeys() {
  const source = useRef<HTMLElement | null>(null)
  const scope = useRef<Element | null>(null)
  // A tooltip can consume Escape at document capture, before the editor
  // sees it. Only intercept keys from our own toolbar, never its popovers.
  useLayoutEffect(() => {
    const escape = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "Escape" || event.isComposing || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      ) return
      const root = scope.current
      const target = event.target
      if (!root || !(target instanceof HTMLElement) || !root.querySelector(".st-bar")?.contains(target)) return
      event.stopPropagation()
      event.preventDefault()
      returnToText(root, source.current)
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [])
  function remember(event: FocusEvent) {
    scope.current = event.currentTarget
    if (event.target instanceof HTMLTextAreaElement && event.currentTarget.contains(event.target))
      source.current = event.target
  }
  function handle(event: KeyboardEvent) {
    if (!["F10", "Escape", "Home", "End"].includes(event.key)) return
    const target = event.target
    if (
      !(target instanceof HTMLElement) ||
      !event.currentTarget.contains(target) ||
      event.nativeEvent.isComposing ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return
    const bar = event.currentTarget.querySelector<HTMLElement>(".st-bar")
    if (!bar) return
    const inside = bar.contains(target)
    const shortcut = event.altKey && event.key === "F10"
    if (shortcut && !inside && target.matches("textarea")) {
      // A background desktop WebView can update activeElement without
      // dispatching a focus event. The shortcut's target is authoritative.
      scope.current = event.currentTarget
      source.current = target
      bar.querySelector<HTMLButtonElement>("button:enabled")?.focus()
    } else if (inside && (shortcut || (!event.altKey && event.key === "Escape"))) {
      returnToText(event.currentTarget, source.current)
    } else if (inside && !event.altKey && (event.key === "Home" || event.key === "End")) {
      const buttons = bar.querySelectorAll<HTMLButtonElement>("button:enabled")
      buttons[event.key === "Home" ? 0 : buttons.length - 1]?.focus()
    } else return
    event.stopPropagation()
    event.preventDefault()
  }
  return { remember, handle }
}
