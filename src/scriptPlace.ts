import { useLayoutEffect, useRef } from "react"
import type { Project } from "./model.ts"

export type ScriptPlace = {
  sceneId: string
  blockId: string // Empty only for the scene heading.
  start: number
  end: number
  direction: HTMLTextAreaElement["selectionDirection"]
}

export function scriptPlaceKey(id: string, username?: string) {
  return "scriptPlace/v1/" + (username ? "user/" + encodeURIComponent(username) : "local") + "/" + id
}

export function decodePlace(raw: string | null): ScriptPlace | undefined {
  if (!raw || raw.length > 1024) return
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    return
  }
  if (!value || typeof value !== "object") return
  const { sceneId, blockId, start, end, direction } = value
  if (
    typeof sceneId !== "string" ||
    !/^[a-zA-Z0-9._-]{1,128}$/.test(sceneId) ||
    typeof blockId !== "string" ||
    !/^[a-zA-Z0-9._-]{0,128}$/.test(blockId) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start > end ||
    !["forward", "backward", "none"].includes(direction)
  )
    return
  return { sceneId, blockId, start, end, direction }
}

export function parsePlace(raw: string | null, project: Project): { sceneId: string; place?: ScriptPlace } | undefined {
  const position = decodePlace(raw)
  if (!position) return
  const { sceneId, blockId } = position
  // Follow a moved paragraph even if its old scene no longer exists.
  // Never apply old offsets to a different paragraph.
  const saved = project.scenes.find((s) => s.id === sceneId)
  const scene = blockId ? project.scenes.find((s) => s.blocks.some((b) => b.id === blockId)) : saved
  if (!scene) return saved ? { sceneId } : undefined
  return { sceneId: scene.id, place: { ...position, sceneId: scene.id } }
}

function read(key: string, session = false) {
  try {
    return (session ? sessionStorage : localStorage).getItem(key)
  } catch {
    return null
  }
}

export function pagedPlace(id: string, username: string | undefined, enabled: boolean) {
  return enabled ? decodePlace(read(scriptPlaceKey(id, username))) : undefined
}

export function startWriting(project: Project, username: string | undefined, enabled: boolean) {
  const key = scriptPlaceKey(project.id, username)
  const saved = enabled ? parsePlace(read(key), project) : undefined
  return { key, place: saved?.place, sceneId: saved?.sceneId ?? read("scene/" + project.id, true) }
}

export function rememberScene(id: string, sceneId: string) {
  try {
    sessionStorage.setItem("scene/" + id, sceneId)
  } catch {
    // Per-tab scene memory may be unavailable in private browsing.
  }
}

// Textarea offsets already use UTF-16 and normalized newlines. Clamp against
// the mounted value when another writer shortened the paragraph.
export function caretOffset(text: string, offset: number) {
  const i = Math.min(offset, text.length)
  return i > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(i)) ? i - 1 : i
}

const manuscript = ".script-pane .page-scroll .manuscript .screenplay"

// Both editors retain only IDs and UTF-16 offsets. The live position crosses
// a view change even when persistent resume is turned off.
export function useWritingPosition(key: string, sceneId: string, enabled: boolean | undefined, paged = false) {
  const position = useRef<ScriptPlace | undefined>(undefined)
  useLayoutEffect(() => {
    const scope = paged ? ".scene-writer .manuscript .screenplay, .sw-card" : manuscript
    const prefix = paged ? "scene-write-" : "b-"
    if (enabled === false) {
      try {
        localStorage.removeItem(key)
      } catch {
        // Writing must still work when local preferences are blocked.
      }
    }
    let timer: number | undefined
    let pending = false
    function flush() {
      clearTimeout(timer)
      if (!pending) return
      pending = false
      try {
        localStorage.setItem(key, JSON.stringify(position.current))
      } catch {
        // This is an optional convenience, independent of saving the script.
      }
    }
    function capture(e: Event) {
      // WebKit can unmount a textarea on Escape before it delivers the
      // selectionchange or blur event. Sample before the closing gesture.
      if (e instanceof KeyboardEvent && e.key !== "Escape") return
      const input = e.target === document || e.type === "pointerdown" ? document.activeElement : e.target
      if (!(input instanceof HTMLTextAreaElement) || !input.closest(scope)) return
      if (e.type === "selectionchange" && input !== document.activeElement) return
      const blockId = input.id.startsWith(prefix) ? input.id.slice(prefix.length) : ""
      if (!blockId && !input.classList.contains("slug")) return
      position.current = {
        sceneId, blockId, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection,
      }
      if (!enabled) return
      pending = true
      clearTimeout(timer)
      if (e.type === "blur") flush()
      else timer = window.setTimeout(flush, 150)
    }
    const events = ["focus", "input", "selectionchange", "blur", "keydown", "pointerdown"]
    for (const event of events) document.addEventListener(event, capture, true)
    window.addEventListener("pagehide", flush)
    document.addEventListener("visibilitychange", flush)
    return () => {
      for (const event of events) document.removeEventListener(event, capture, true)
      window.removeEventListener("pagehide", flush)
      document.removeEventListener("visibilitychange", flush)
      flush()
    }
  }, [key, sceneId, enabled, paged])
  return position
}

export function useScriptPlace(
  opening: ReturnType<typeof startWriting>,
  sceneId: string,
  enabled: boolean,
  available: boolean,
) {
  const pending = useRef(opening.place)
  const position = useWritingPosition(opening.key, sceneId, enabled)
  useLayoutEffect(() => {
    const target = pending.current
    if (!target) return
    function cancel() {
      pending.current = undefined
    }
    if (!available || target.sceneId !== sceneId) return cancel()
    const events = ["pointerdown", "keydown", "wheel", "focusin"]
    function stopListening() {
      for (const event of events) window.removeEventListener(event, cancel, true)
    }
    const frame = requestAnimationFrame(() => {
      stopListening()
      if (!pending.current) return
      cancel()
      if (
        document.hidden ||
        document.activeElement !== document.body ||
        document.querySelector('[role="dialog"]')
      )
        return
      const input = target.blockId
        ? document.getElementById("b-" + target.blockId)
        : document.querySelector(manuscript + " textarea.slug")
      if (!(input instanceof HTMLTextAreaElement) || !input.closest(manuscript) || input.closest("[inert]"))
        return
      if (matchMedia("(pointer: fine) and (min-width: 921px)").matches) input.focus({ preventScroll: true })
      input.setSelectionRange(
        caretOffset(input.value, target.start),
        caretOffset(input.value, target.end),
        target.direction,
      )
      input.scrollIntoView({ block: "center", inline: "nearest" })
    })
    for (const event of events) window.addEventListener(event, cancel, true)
    return () => {
      cancelAnimationFrame(frame)
      stopListening()
    }
  }, [available, enabled, sceneId])
  return position
}
