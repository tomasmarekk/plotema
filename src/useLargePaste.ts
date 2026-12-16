import { useLayoutEffect, useRef } from "react"

type Selection = { value: string; start: number; end: number }

// Multiline insertion through the browser's editing engine can relayout
// thousands of lines one by one. Keep ordinary typing and IME native.
export function useLargePaste(change: (text: string) => void, limit: number, tooLarge: () => void) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const history = useRef<{ before: Selection; after: Selection }>(undefined)
  useLayoutEffect(() => {
    const field = ref.current
    if (!field || field.disabled || field.readOnly) return
    const insert = (event: Event, data?: string | null) => {
      if (!data || !event.cancelable || event.defaultPrevented) return
      if (data.length < 16384 && data.split(/\r\n?|\n/, 257).length < 257) return
      event.preventDefault()
      const before = { value: field.value, start: field.selectionStart, end: field.selectionEnd }
      const text = data.replace(/\r\n?/g, "\n")
      const value = before.value.slice(0, before.start) + text + before.value.slice(before.end)
      if (value.length > limit || new Blob([value]).size > limit) return tooLarge()
      const end = before.start + text.length
      history.current = { before, after: { value, start: end, end } }
      field.setRangeText(text, before.start, before.end, "end")
      change(value)
    }
    const restore = (event: Event, redo: boolean) => {
      const pair = history.current
      if (!pair || !event.cancelable || event.defaultPrevented) return
      if (field.value !== (redo ? pair.before : pair.after).value) return
      event.preventDefault()
      event.stopPropagation()
      const next = redo ? pair.after : pair.before
      field.value = next.value
      field.setSelectionRange(next.start, next.end)
      change(next.value)
    }
    const paste = (e: ClipboardEvent) => insert(e, e.clipboardData?.getData("text/plain"))
    const input = (e: InputEvent) => {
      if (e.isComposing) return
      if (e.inputType === "insertText") insert(e, e.data)
      if (e.inputType === "historyUndo" || e.inputType === "historyRedo")
        restore(e, e.inputType === "historyRedo")
    }
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.altKey || !(e.metaKey || e.ctrlKey)) return
      const k = e.key.toLowerCase()
      if (k === "z" || (e.ctrlKey && k === "y")) restore(e, e.shiftKey || k === "y")
    }
    field.addEventListener("paste", paste)
    field.addEventListener("beforeinput", input)
    field.addEventListener("keydown", key)
    return () => {
      field.removeEventListener("paste", paste)
      field.removeEventListener("beforeinput", input)
      field.removeEventListener("keydown", key)
    }
  })
  return ref
}
