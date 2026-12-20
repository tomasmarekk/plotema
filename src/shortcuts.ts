export const mac = /^(Mac|iPhone|iPad|iPod)/.test(navigator.platform)
type Modifier = "Alt" | "Shift"
type Binding = { key: string; modifier?: Modifier }

// React Aria filters aria-keyshortcuts from Button props. Attach the
// platform binding directly to each HeroUI trigger.
function primaryShortcut(key: string) {
  return (button: HTMLButtonElement | null) => {
    button?.setAttribute("aria-keyshortcuts", (mac ? "Meta+" : "Control+") + key)
  }
}

export const saveShortcut = primaryShortcut("S")
export const searchShortcut = primaryShortcut("K")
export const navigationShortcut = primaryShortcut("G")

export function accelerator(key: string, modifier?: Modifier) {
  if (mac) return (modifier === "Alt" ? "⌥" : modifier === "Shift" ? "⇧" : "") + "⌘" + key
  return ["Ctrl", modifier, key].filter(Boolean).join(" ")
}

// Hide, Minimize All and Spotlight belong to macOS. Use the same bindings
// for routing, command results, inline tips and keyboard help.
const control: Record<"replace" | "noteAdd" | "wcPrompt", Binding> = {
  replace: { key: "H" },
  noteAdd: { key: "M", modifier: "Alt" },
  wcPrompt: { key: "Space" },
}
const command: typeof control = {
  replace: { key: "F", modifier: "Shift" },
  noteAdd: { key: "M", modifier: "Shift" },
  wcPrompt: { key: "Space", modifier: "Shift" },
}
type KeyEvent = Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key" | "code">

export function matchesShortcut(e: KeyEvent, action: keyof typeof control) {
  if (e.ctrlKey === e.metaKey) return false
  const { key, modifier } = (mac && e.metaKey ? command : control)[action]
  return (
    e.altKey === (modifier === "Alt") &&
    e.shiftKey === (modifier === "Shift") &&
    (key === "Space" ? e.key === " " : e.key.toUpperCase() === key)
  )
}

export function findShortcut(e: KeyEvent) {
  if (matchesShortcut(e, "replace")) return "replace"
  if (e.ctrlKey === e.metaKey || e.altKey || e.shiftKey) return
  const key = e.key.toLowerCase()
  if (key === "f" || key === "k") return "search"
}

// Option can generate a symbol instead of a letter even with Command held.
export function commandKey(e: KeyEvent) {
  if (mac && e.metaKey && e.altKey && !/^[a-z]$/i.test(e.key) && /^Key[A-Z]$/.test(e.code))
    return e.code.slice(3).toLowerCase()
  return e.key.toLowerCase()
}

export type PaletteShortcut = "navAll" | "navCommands"
export function paletteShortcut(e: KeyboardEvent): PaletteShortcut | undefined {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey === e.metaKey || e.altKey) return
  if (!mac && e.getModifierState("AltGraph")) return
  const key = commandKey(e)
  if (key === "g" && !e.shiftKey) return "navAll"
  if (key === "p" && e.shiftKey) return "navCommands"
}

function binding(action: keyof typeof control) {
  const { key, modifier } = (mac ? command : control)[action]
  return accelerator(key, modifier)
}

export const keys = {
  save: accelerator("S"),
  undo: accelerator("Z"),
  redo: accelerator("Z", "Shift"),
  replace: binding("replace"),
  noteAdd: binding("noteAdd"),
  wcPrompt: binding("wcPrompt"),
  showOutline: accelerator("B"),
  search: accelerator("K"),
  dock: accelerator("J"),
  current: accelerator("Enter"),
  spPages: accelerator("P"),
  navPalette: accelerator("G"),
  navCommands: accelerator("P", "Shift"),
  navBack: accelerator("["),
  navForward: accelerator("]"),
  navBookmarkHere: accelerator("B", "Alt"),
  altTitle: accelerator("L", "Shift"),
  pasteScript: accelerator("V", "Alt"),
  refToggle: accelerator("\\"),
  cutTitle: accelerator("X", "Alt"),
  cutRemove: accelerator("X", "Shift"),
  bdTagLine: accelerator("T", "Alt"),
  settings: accelerator(","),
  quitApp: accelerator("Q"),
}
