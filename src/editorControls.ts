import type { ChooseFiles, Control, ControlQuery, Controls, Interaction } from "./editorProtocol.ts"
import { activeOverlays } from "./overlays"

// Expose visible controls by temporary references, never DOM selectors, HTML,
// clipboard access or executable code. A background dialog is not a target.
const selector = [
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "[role]",
  "[tabindex]",
  "[contenteditable=true]",
  "[draggable=true]",
  "canvas",
  "svg [aria-label]",
  "audio",
  "video",
].join(",")
const refs = new Map<string, { el: HTMLElement; state: string }>()
let serial = 0

function surface() {
  const overlays = activeOverlays(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
  )
  const last = Array.from(overlays)
    .reverse()
    .find(
      (node) =>
        node.getClientRects().length &&
        !node.closest("[inert], [aria-hidden=true]") &&
        (node.matches('[role="dialog"], [role="alertdialog"]') ||
          (node.closest("[data-placement]") && !node.closest('[role="dialog"], [role="alertdialog"]'))),
    )
  return last ?? document.body
}

function visible(el: HTMLElement) {
  return (
    el.isConnected &&
    !!el.getClientRects().length &&
    getComputedStyle(el).visibility === "visible" &&
    !el.closest("[inert], [hidden], [aria-hidden=true], [data-exiting], a[href], input[type=password], input[type=hidden]")
  )
}
// Some import buttons drive a hidden input. Expose that input for choosing
// files only, and only on the active surface. Never read a local file path.
function upload(el: Element): el is HTMLInputElement {
  return (
    el instanceof HTMLInputElement &&
    el.type === "file" &&
    el.isConnected &&
    !el.closest("[inert], [aria-hidden=true], [data-exiting]") &&
    !!el.parentElement?.getClientRects().length
  )
}
function name(el: HTMLElement) {
  const labelled = el
    .getAttribute("aria-labelledby")
    ?.split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ")
  const label =
    el.getAttribute("aria-label") ||
    labelled ||
    el.title ||
    (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
      ? el.labels?.[0]?.innerText || el.getAttribute("placeholder") || el.name
      : el.innerText || el.textContent)
  return (label ?? "").replace(/\s+/g, " ").trim().slice(0, 200)
}
function value(el: HTMLElement) {
  if (el instanceof HTMLInputElement && el.type === "file") return undefined
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el instanceof HTMLInputElement)
    return el.value
  return undefined
}
function disabled(el: HTMLElement) {
  return el.matches(":disabled") || !!el.closest('[aria-disabled="true"], [data-disabled=true]')
}
function state(el: HTMLElement, label = name(el), content = value(el)) {
  return JSON.stringify([
    label,
    content,
    el.getAttribute("role"),
    el.getAttribute("aria-expanded"),
    el.getAttribute("aria-checked"),
    el.getAttribute("aria-selected"),
    el.getAttribute("aria-pressed"),
    el instanceof HTMLInputElement ? [el.type, el.checked, el.accept, el.multiple] : null,
  ])
}
function center(el: Element) {
  const rect = el.getBoundingClientRect()
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
}

export function inspectControls({ query = "", offset = 0, limit = 60, textOffset = 0 }: ControlQuery): Controls {
  const root = surface()
  const text = root.innerText
  const filter = query.toLowerCase()
  refs.clear()
  const controls: Control[] = []
  let total = 0
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    const input = upload(el)
    if (!input && !visible(el)) continue
    const role = el.getAttribute("role") ?? (el instanceof HTMLInputElement ? el.type : el.localName)
    const label = name(el)
    const content = value(el)
    if (filter && ![role, label, content, input ? el.accept : ""].some((s) => s?.toLowerCase().includes(filter)))
      continue
    if (total++ < offset || controls.length >= Math.min(100, limit)) continue
    const ref = "c" + ++serial
    refs.set(ref, { el, state: state(el, label, content) })
    controls.push({
      ref,
      role,
      label,
      value: content?.slice(0, 500),
      ...center(el),
      ...(input && { accept: el.accept, multiple: el.multiple, hidden: !visible(el) }),
      ...(el instanceof HTMLSelectElement && {
        options: Array.from(el.options)
          .slice(0, 100)
          .map(({ label, value, disabled }) => ({ label, value, disabled })),
      }),
      focused: document.activeElement === el || undefined,
      disabled: disabled(el) || undefined,
      checked:
        el instanceof HTMLInputElement && ["radio", "checkbox"].includes(el.type)
          ? el.checked
          : el.hasAttribute("aria-checked")
            ? el.getAttribute("aria-checked") === "true"
            : undefined,
      selected: el.hasAttribute("aria-selected") ? el.getAttribute("aria-selected") === "true" : undefined,
      expanded: el.hasAttribute("aria-expanded") ? el.getAttribute("aria-expanded") === "true" : undefined,
    })
  }
  return {
    title: document.title,
    width: innerWidth,
    height: innerHeight,
    total,
    offset,
    controls,
    text: text.slice(textOffset, textOffset + 6000),
    textLength: text.length,
  }
}

function fill(el: HTMLElement, next: string) {
  if (
    !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) ||
    (el instanceof HTMLInputElement &&
      ["password", "hidden", "file", "checkbox", "radio", "button", "submit"].includes(el.type)) ||
    ("readOnly" in el && el.readOnly)
  )
    return false
  if (el instanceof HTMLSelectElement && !Array.from(el.options).some((o) => !o.disabled && o.value === next))
    return false
  el.focus()
  // React tracks instance setters. Use the same native value path as a keystroke.
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set
  if (!setter) return false
  setter.call(el, next)
  el.dispatchEvent(new Event("input", { bubbles: true }))
  el.dispatchEvent(new Event("change", { bubbles: true }))
  return true
}

export function interact(event: Interaction | ChooseFiles) {
  const root = surface()
  const saved = event.ref ? refs.get(event.ref) : undefined
  if (event.ref && (!saved || saved.state !== state(saved.el))) return { error: "stale" }
  const el = saved?.el ?? (event.kind === "scroll" ? root : document.activeElement)
  if (
    !(el instanceof HTMLElement || el instanceof SVGElement) ||
    !root.contains(el) ||
    !(event.kind === "files" ? upload(el) : visible(el as HTMLElement)) ||
    disabled(el as HTMLElement)
  )
    return { error: "stale" }
  if (!saved && event.kind !== "key" && event.kind !== "scroll") return { error: "invalid" }
  switch (event.kind) {
    case "files": {
      if (!upload(el) || !event.files.length || (!el.multiple && event.files.length !== 1)) return { error: "invalid" }
      const transfer = new DataTransfer()
      for (const { name, mime, base64 } of event.files) {
        if (!name || /[\\/\u0000]/.test(name)) return { error: "invalid" }
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
        transfer.items.add(new File([bytes], name, { type: mime }))
      }
      el.files = transfer.files
      el.dispatchEvent(new Event("input", { bubbles: true }))
      el.dispatchEvent(new Event("change", { bubbles: true }))
      break
    }
    case "reveal":
      el.scrollIntoView({ block: "center", inline: "nearest" })
      break
    case "focus":
      el.focus()
      break
    case "click":
    case "doubleClick": {
      el.focus()
      const options = {
        bubbles: true,
        cancelable: true,
        ctrlKey: event.ctrl,
        shiftKey: event.shift,
        altKey: event.alt,
        metaKey: event.meta,
      }
      if (el instanceof HTMLElement && !event.ctrl && !event.shift && !event.alt && !event.meta) el.click()
      else el.dispatchEvent(new MouseEvent("click", options))
      if (event.kind === "doubleClick") el.dispatchEvent(new MouseEvent("dblclick", { ...options, detail: 2 }))
      break
    }
    case "fill":
      if (!(el instanceof HTMLElement) || !fill(el, event.value)) return { error: "invalid" }
      break
    case "selectText":
      if (
        !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) ||
        event.start < 0 ||
        event.start > event.end ||
        event.end > el.value.length
      )
        return { error: "invalid" }
      el.focus()
      el.setSelectionRange(event.start, event.end)
      break
    case "key": {
      if (saved) el.focus()
      const key = {
        bubbles: true,
        cancelable: true,
        key: event.key,
        ctrlKey: event.ctrl,
        shiftKey: event.shift,
        altKey: event.alt,
        metaKey: event.meta,
      }
      const accepted = el.dispatchEvent(new KeyboardEvent("keydown", key))
      if (accepted && event.key === "Enter" && el instanceof HTMLButtonElement) el.click()
      el.dispatchEvent(new KeyboardEvent("keyup", key))
      break
    }
    case "scroll": {
      let parent: Element | null = el
      while (
        parent &&
        parent !== root &&
        parent.scrollHeight <= parent.clientHeight &&
        parent.scrollWidth <= parent.clientWidth
      )
        parent = parent.parentElement
      ;(parent === document.body ? window : parent)?.scrollBy(event.x ?? 0, event.y)
      break
    }
    case "drag": {
      const start = center(el)
      for (let i = 0; i <= 9; i++) {
        const part = Math.min(1, i / 8)
        el.dispatchEvent(
          new PointerEvent(i === 0 ? "pointerdown" : i === 9 ? "pointerup" : "pointermove", {
            clientX: start.x + (event.x - start.x) * part,
            clientY: start.y + (event.y - start.y) * part,
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: "mouse",
            buttons: i === 9 ? 0 : 1,
          }),
        )
      }
      break
    }
    default:
      return { error: "invalid" }
  }
  refs.clear()
  return { dispatched: true }
}
