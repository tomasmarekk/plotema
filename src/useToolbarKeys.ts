import { useRef, type FocusEvent, type KeyboardEvent } from "react"

// Keep the native selection while the user visits a toolbar. Ignore events
// from portalled menus and dialogs, which have their own Escape handling.
export function useToolbarKeys() {
  const source = useRef<HTMLElement | null>(null)
  function remember(event: FocusEvent) {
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
      source.current = target
      bar.querySelector<HTMLButtonElement>("button:enabled")?.focus()
    } else if (inside && (shortcut || (!event.altKey && event.key === "Escape"))) {
      const field = source.current
      const fallback = event.currentTarget.querySelector<HTMLElement>(".manuscript textarea")
      if (field?.isConnected) field.focus()
      else fallback?.focus()
    } else if (inside && !event.altKey && (event.key === "Home" || event.key === "End")) {
      const buttons = bar.querySelectorAll<HTMLButtonElement>("button:enabled")
      buttons[event.key === "Home" ? 0 : buttons.length - 1]?.focus()
    } else return
    event.stopPropagation()
    event.preventDefault()
  }
  return { remember, handle }
}
